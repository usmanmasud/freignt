import { randomBytes, randomInt } from 'node:crypto';
import { askingPrice, withFee, PAYMENT_WINDOW_HOURS } from './pricing.js';
import { fail, naira, now, today } from './util.js';

/*
 * Life of a booking:
 *   requested -> accepted -> paid -> in_transit -> delivered
 * Side exits: declined, cancelled, expired, disputed (settled by an admin).
 * Capacity is held from `accepted` onwards and given back on cancel or expiry.
 */
export function bookingService(db) {
  const notify = (userId, text, link) => db.insert('notifications', { user_id: userId, text, link, at: now() });
  const log = (id, text) => db.insert('events', { booking_id: id, text, at: now() });
  const get = (id) => db.get('SELECT * FROM bookings WHERE id = ?', id) ?? fail(404, 'Booking not found.');
  const link = (b) => `/bookings/${b.id}`;
  const route = (b) => `${b.origin} to ${b.destination}`;
  const other = (b, user) => (user.id === b.driver_id ? b.shipper_id : b.driver_id);

  function party(id, user) {
    const b = get(id);
    if (user.id !== b.shipper_id && user.id !== b.driver_id) fail(404, 'Booking not found.');
    return b;
  }
  function expect(b, ...states) {
    if (!states.includes(b.status)) fail(409, 'This booking has moved on since you opened it. Refresh to see where it is now.');
  }

  /** Check a leg can take `tonnes`, and how much space that uses up. */
  function space(leg, tonnes) {
    if (!leg || leg.status !== 'open' || leg.depart_date < today()) fail(409, 'This trip is no longer available.');
    if (!leg.part_loads && leg.left_t < leg.capacity_t) fail(409, 'This truck is already taken.');
    if (tonnes > leg.left_t) fail(409, `This truck has ${leg.left_t} tonnes left.`);
    return leg.part_loads ? tonnes : leg.left_t;
  }

  function create({ leg, load = null, shipper, initiatedBy, offer, details }) {
    const reserved = space(leg, details.tonnes);
    const dup = db.get(
      `SELECT 1 FROM bookings WHERE leg_id = ? AND shipper_id = ? AND status = 'requested' AND load_id IS ? AND origin = ? AND destination = ?`,
      leg.id, shipper.id, load?.id ?? null, details.origin, details.destination);
    if (dup) fail(409, 'There is already a request waiting for an answer on this trip.');
    const cost = withFee(offer ?? askingPrice(leg.price, leg.capacity_t, details.tonnes, leg.part_loads), shipper.plan);
    const id = db.insert('bookings', {
      ref: 'KM-' + randomBytes(4).toString('hex').toUpperCase(),
      leg_id: leg.id, load_id: load?.id ?? null, shipper_id: shipper.id, driver_id: leg.driver_id,
      origin: details.origin, destination: details.destination, goods: details.goods, tonnes: details.tonnes, reserved_t: reserved,
      pickup_address: details.pickup_address, drop_address: details.drop_address,
      receiver_name: details.receiver_name, receiver_phone: details.receiver_phone,
      ...cost, initiated_by: initiatedBy, delivery_code: String(randomInt(1e6)).padStart(6, '0'), created_at: now(),
    });
    const b = get(id);
    log(id, initiatedBy === 'shipper' ? `Cargo owner asked to book at ${naira(b.price)}` : `Driver offered to carry this at ${naira(b.price)}`);
    notify(initiatedBy === 'shipper' ? b.driver_id : b.shipper_id,
      initiatedBy === 'shipper' ? `New booking request: ${b.tonnes}t, ${route(b)}, ${naira(b.price)}` : `A driver offered to carry your ${b.goods}, ${route(b)}, for ${naira(b.price)}`, link(b));
    return b;
  }

  function release(b) {
    db.run('UPDATE legs SET left_t = MIN(capacity_t, left_t + ?) WHERE id = ?', b.reserved_t, b.leg_id);
    if (b.load_id) db.run(`UPDATE loads SET status = 'open' WHERE id = ? AND status = 'matched'`, b.load_id);
  }

  function respond(id, user, accept) {
    const b = party(id, user);
    expect(b, 'requested');
    if (user.role === b.initiated_by) fail(403, 'The other side has to answer this one.');
    if (!accept) {
      db.run(`UPDATE bookings SET status = 'declined' WHERE id = ?`, id);
      log(id, `${user.role === 'driver' ? 'Driver' : 'Cargo owner'} declined`);
      notify(other(b, user), `Declined: ${b.goods}, ${route(b)}`, link(b));
      return;
    }
    const leg = db.get('SELECT * FROM legs WHERE id = ?', b.leg_id);
    const reserved = space(leg, b.tonnes);
    if (b.load_id) {
      const load = db.get('SELECT status FROM loads WHERE id = ?', b.load_id);
      if (load.status !== 'open') fail(409, 'This load is no longer open.');
      db.run(`UPDATE loads SET status = 'matched' WHERE id = ?`, b.load_id);
      for (const o of db.all(`SELECT * FROM bookings WHERE load_id = ? AND status = 'requested' AND id <> ?`, b.load_id, id)) {
        db.run(`UPDATE bookings SET status = 'declined' WHERE id = ?`, o.id);
        log(o.id, 'The cargo owner chose another truck');
        notify(o.driver_id, `The cargo owner chose another truck for ${o.goods}, ${route(o)}`, link(o));
      }
    }
    db.run('UPDATE legs SET left_t = left_t - ? WHERE id = ?', reserved, b.leg_id);
    db.run(`UPDATE bookings SET status = 'accepted', accepted_at = ?, reserved_t = ? WHERE id = ?`, now(), reserved, id);
    log(id, `${user.role === 'driver' ? 'Driver' : 'Cargo owner'} accepted. Payment due within ${PAYMENT_WINDOW_HOURS} hours`);
    notify(b.shipper_id, `${user.role === 'driver' ? 'The driver accepted. ' : ''}Pay ${naira(b.total)} to confirm ${route(b)}`, link(b));
    if (user.role === 'shipper') notify(b.driver_id, `Your offer was accepted: ${b.goods}, ${route(b)}. Wait for payment before loading`, link(b));
  }

  function cancel(id, user) {
    const b = party(id, user);
    expect(b, 'requested', 'accepted', 'paid');
    if (b.status !== 'requested') release(b);
    db.run(`UPDATE bookings SET status = 'cancelled', refund = ? WHERE id = ?`, b.status === 'paid' ? 'due' : 'none', id);
    log(id, `${user.role === 'driver' ? 'Driver' : 'Cargo owner'} cancelled${b.status === 'paid' ? '. Full refund due' : ''}`);
    notify(other(b, user), `Cancelled: ${b.goods}, ${route(b)}`, link(b));
  }

  /** Record money received. Safe to call twice for the same reference. */
  const settle = (reference, amountKobo) => db.tx(() => {
    const p = db.get('SELECT * FROM payments WHERE reference = ?', reference) ?? fail(404, 'Payment not found.');
    const b = get(p.booking_id);
    if (p.status === 'success') return b;
    if (amountKobo < p.amount * 100) fail(400, 'The amount paid does not match this booking.');
    db.run(`UPDATE payments SET status = 'success' WHERE reference = ?`, reference);
    if (b.status === 'accepted') {
      db.run(`UPDATE bookings SET status = 'paid', paid_at = ? WHERE id = ?`, now(), b.id);
      log(b.id, `Payment of ${naira(p.amount)} received`);
      notify(b.driver_id, `Paid. Collect ${b.goods} in ${b.origin}`, link(b));
      notify(b.shipper_id, 'Payment received. Driver contact and delivery code are ready', link(b));
    } else if (['cancelled', 'expired', 'declined'].includes(b.status)) {
      // Money arrived after the booking closed: give it back.
      db.run(`UPDATE bookings SET refund = 'due' WHERE id = ?`, b.id);
      log(b.id, 'Payment arrived after the booking closed. Full refund due');
    } else {
      log(b.id, `Second payment of ${naira(p.amount)} received (${reference}). Support must refund it`);
      for (const a of db.all(`SELECT id FROM users WHERE role = 'admin'`)) notify(a.id, `Duplicate payment on ${b.ref}: refund ${reference}`, '/admin');
    }
    return get(b.id);
  });

  function pickup(id, user) {
    const b = party(id, user);
    expect(b, 'paid');
    db.run(`UPDATE bookings SET status = 'in_transit' WHERE id = ?`, id);
    log(id, 'Goods loaded. Truck on the road');
    notify(b.shipper_id, `Your ${b.goods} left ${b.origin}`, link(b));
  }

  /** Returns false on a wrong code, so the failed attempt is still saved. */
  function deliver(id, user, code) {
    const b = party(id, user);
    expect(b, 'in_transit');
    if (b.code_attempts >= 5) fail(429, 'Too many wrong codes. Report a problem and support will help you close this delivery.');
    if (String(code ?? '').trim() !== b.delivery_code) {
      db.run('UPDATE bookings SET code_attempts = code_attempts + 1 WHERE id = ?', id);
      return false;
    }
    db.run(`UPDATE bookings SET status = 'delivered', payout = 'due' WHERE id = ?`, id);
    log(id, 'Delivered. Receiver gave the correct code');
    notify(b.shipper_id, `Delivered in ${b.destination}. Rate your driver`, link(b));
    notify(b.driver_id, `Delivery confirmed. ${naira(b.price)} is due to you`, link(b));
    return true;
  }

  function dispute(id, user, reason) {
    const b = party(id, user);
    if (!(b.status === 'delivered' && b.payout === 'due' && user.role === 'shipper')) expect(b, 'paid', 'in_transit');
    db.run(`UPDATE bookings SET status = 'disputed', payout = 'none', dispute_reason = ? WHERE id = ?`, reason, id);
    log(id, `${user.role === 'driver' ? 'Driver' : 'Cargo owner'} reported a problem. Payment on hold`);
    notify(other(b, user), `A problem was reported on ${b.ref}. Payment is on hold`, link(b));
    for (const a of db.all(`SELECT id FROM users WHERE role = 'admin'`)) notify(a.id, `Problem reported on ${b.ref}`, '/admin');
  }

  function resolve(id, outcome) {
    const b = get(id);
    expect(b, 'disputed');
    const pay = outcome === 'pay_driver';
    db.run(`UPDATE bookings SET status = ?, payout = ?, refund = ? WHERE id = ?`, pay ? 'delivered' : 'cancelled', pay ? 'due' : 'none', pay ? 'none' : 'due', id);
    log(id, pay ? 'Support settled this: driver to be paid' : 'Support settled this: cargo owner to be refunded');
    for (const u of [b.shipper_id, b.driver_id]) notify(u, `${b.ref} settled: ${pay ? 'driver to be paid' : 'cargo owner to be refunded'}`, link(b));
  }

  /** Close requests nobody answered and accepted bookings nobody paid for. */
  const sweep = () => db.tx(() => {
    const cutoff = new Date(Date.now() - PAYMENT_WINDOW_HOURS * 36e5).toISOString();
    const stale = db.all(
      `SELECT b.* FROM bookings b JOIN legs l ON l.id = b.leg_id
       WHERE (b.status = 'requested' AND l.depart_date < ?) OR (b.status = 'accepted' AND (b.accepted_at < ? OR l.depart_date < ?))`, today(), cutoff, today());
    for (const b of stale) {
      if (b.status === 'accepted') release(b);
      db.run(`UPDATE bookings SET status = 'expired' WHERE id = ?`, b.id);
      log(b.id, b.status === 'accepted' ? 'Expired: not paid in time' : 'Expired: no answer before departure');
      for (const u of [b.shipper_id, b.driver_id]) notify(u, `Expired: ${b.goods}, ${route(b)}`, link(b));
    }
    db.run(`UPDATE loads SET status = 'expired' WHERE status = 'open' AND latest_date < ?`, today());
    return stale.length;
  });

  return { get, party, create, respond, cancel, settle, pickup, deliver, dispute, resolve, sweep, notify, log };
}
