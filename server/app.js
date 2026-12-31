import express from 'express';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { cities } from './cities.js';
import { detourKm, isNear, roadKm } from './match.js';
import { askingPrice, PAYMENT_WINDOW_HOURS, PLANS, withFee } from './pricing.js';
import { bookingService } from './bookings.js';
import { paystack } from './paystack.js';
import { checkPassword, endSession, hashPassword, loadUser, need, startSession } from './auth.js';
import { city, date, email, fail, HttpError, limiter, now, number, oneOf, phone, text, today } from './util.js';

const dir = (p) => fileURLToPath(new URL(p, import.meta.url));
export const TRUCKS = ['Flatbed', 'Covered body', 'Box truck', 'Container carrier', 'Tipper', 'Refrigerated', 'Tanker'];
const TERMINAL_ACTIVE = `('accepted','paid','in_transit','disputed')`;

export function createApp(db, { production = false, baseUrl = 'http://localhost:3000', paystackKey = '', trustProxy = 0 } = {}) {
  const app = express();
  const bookings = bookingService(db);
  const gateway = paystackKey ? paystack(paystackKey) : null;
  const canSimulate = !gateway && !production;
  const loginLimit = limiter(10, 15 * 60e3);
  // Mobile networks put many phones behind one address, so keep this generous.
  const signupLimit = limiter(200, 60 * 60e3);
  const postLimit = limiter(60, 60 * 60e3);

  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', trustProxy);
  app.use((_req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
    });
    if (production) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  // Paystack signs the exact bytes it sent, so this route reads the raw body.
  app.post('/api/payments/webhook', express.raw({ type: '*/*' }), (req, res) => {
    if (!gateway || !gateway.validSignature(req.body, req.headers['x-paystack-signature'])) return res.sendStatus(401);
    const { event, data } = JSON.parse(req.body);
    if (event === 'charge.success' && data.currency === 'NGN' && db.get('SELECT 1 FROM payments WHERE reference = ?', data.reference)) {
      bookings.settle(data.reference, data.amount);
    }
    res.sendStatus(200);
  });

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET') {
      // Block requests that other sites make with a visitor's cookie.
      const origin = req.headers.origin;
      if (origin && origin !== new URL(baseUrl).origin && URL.parse(origin)?.host !== req.headers.host) fail(403, 'Request blocked.');
      if (!req.is('application/json')) fail(415, 'Send JSON.');
    }
    next();
  }, express.json({ limit: '50kb' }), loadUser(db));

  // ---------- Shapes sent to the browser ----------
  const self = ({ password_hash, ...u }) => u;
  const rating = (driverId) => db.get('SELECT ROUND(AVG(stars), 1) AS stars, COUNT(*) AS ratings FROM ratings WHERE driver_id = ?', driverId);
  const shortName = (name) => name.split(/\s+/).map((p, i) => (i ? p[0] + '.' : p)).slice(0, 2).join(' ');
  const driverCard = (id) => ({
    name: shortName(db.get('SELECT name FROM users WHERE id = ?', id).name), ...rating(id),
    jobs: db.get(`SELECT COUNT(*) AS n FROM bookings WHERE driver_id = ? AND status = 'delivered'`, id).n,
  });
  const legView = ({ driver_id, ...leg }) => ({ ...leg, km: roadKm(leg.origin, leg.destination), driver: driverCard(driver_id) });

  /** Hide contacts, addresses and the delivery code until the viewer should have them. */
  function bookingView(b, user) {
    const leg = db.get('SELECT * FROM legs WHERE id = ?', b.leg_id);
    const isDriver = user.id === b.driver_id;
    const shared = Boolean(b.paid_at) && b.status !== 'cancelled';
    const { delivery_code, pickup_address, drop_address, receiver_name, receiver_phone, code_attempts, ...pub } = b;
    const view = { ...pub, km: roadKm(b.origin, b.destination), depart_date: leg.depart_date, truck_type: leg.truck_type, viewer: user.role, driver: driverCard(b.driver_id) };
    if (!isDriver || shared) Object.assign(view, { pickup_address, drop_address, receiver_name, receiver_phone });
    if (!isDriver && shared) view.delivery_code = delivery_code;
    const contact = (id) => db.get('SELECT name, phone, plate, company FROM users WHERE id = ?', id);
    if (shared) view.contact = contact(isDriver ? b.shipper_id : b.driver_id);
    return view;
  }

  // ---------- Public ----------
  api.get('/config', (req, res) => res.json({
    cities: [...cities].sort((a, b) => a.name.localeCompare(b.name)), trucks: TRUCKS, plans: PLANS, today: today(), paymentWindowHours: PAYMENT_WINDOW_HOURS,
    demo: Boolean(db.get('SELECT 1 FROM users WHERE demo = 1')), user: req.user ? self(req.user) : null,
    unread: req.user ? db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read = 0', req.user.id).n : 0,
  }));

  const openLegs = () => db.all(
    `SELECT l.* FROM legs l JOIN users u ON u.id = l.driver_id
     WHERE l.status = 'open' AND l.depart_date >= ? AND l.left_t > 0 AND (l.part_loads = 1 OR l.left_t = l.capacity_t) AND u.verification = 'verified'
     ORDER BY l.depart_date, l.id`, today());

  api.get('/search', (req, res) => {
    const q = req.query;
    const from = q.from ? city(q.from, 'pickup') : null;
    const to = q.to ? city(q.to, 'drop-off') : null;
    const day = q.date ? date(q.date, 'Pickup date') : null;
    const tonnes = number(q.tonnes, 'Weight', { min: 0.1, max: 60, optional: true });
    const until = day && new Date(Date.parse(day) + 7 * 864e5).toISOString().slice(0, 10);
    if (from && from === to) fail(400, 'Pickup and drop-off must be different cities.');
    const found = [];
    for (const leg of openLegs()) {
      if (day && (leg.depart_date < day || leg.depart_date > until)) continue;
      if (tonnes && leg.left_t < tonnes) continue;
      if (q.truck && leg.truck_type !== q.truck) continue;
      if (q.direction && leg.direction !== q.direction) continue;
      let detour = 0;
      if (from && to) detour = detourKm(leg.origin, leg.destination, from, to);
      else if ((from && !isNear(leg.origin, from)) || (to && !isNear(leg.destination, to))) detour = null;
      if (detour === null) continue;
      const exact = (!from || leg.origin === from) && (!to || leg.destination === to);
      found.push({ leg, detour, exact });
    }
    found.sort((a, b) => b.exact - a.exact || a.leg.depart_date.localeCompare(b.leg.depart_date) || a.detour - b.detour);
    res.json({
      total: found.length,
      legs: found.slice(0, 60).map(({ leg, detour, exact }) => ({ ...legView(leg), detour, exact, ask: askingPrice(leg.price, leg.capacity_t, tonnes ?? leg.left_t, leg.part_loads) })),
    });
  });

  api.get('/legs/:id', (req, res) => {
    const leg = openLegs().find((l) => l.id === Number(req.params.id)) ?? fail(404, 'This trip is no longer available.');
    res.json(legView(leg));
  });
  api.get('/distance', (req, res) => res.json({ km: roadKm(city(req.query.from, 'pickup'), city(req.query.to, 'drop-off')) }));

  // ---------- Accounts ----------
  const password = (v) => text(v, 'Password', { min: 8, max: 200 });
  const truckFields = (b) => ({
    truck_type: oneOf(b.truck_type, TRUCKS, 'truck type'), plate: text(b.plate, 'Plate number', { min: 5, max: 12 }).toUpperCase(),
    licence_no: text(b.licence_no, "Driver's licence number", { min: 6, max: 20 }).toUpperCase(), capacity_t: number(b.capacity_t, 'Capacity', { min: 0.5, max: 60 }),
  });

  api.post('/signup', async (req, res) => {
    signupLimit.check(req.ip);
    const b = req.body;
    const role = oneOf(b.role, ['driver', 'shipper'], 'account type');
    const row = {
      role, name: text(b.name, 'Full name', { min: 3, max: 80 }), phone: phone(b.phone),
      email: email(b.email, { optional: role === 'driver' }), company: text(b.company, 'Business name', { max: 100, optional: true }),
      ...(role === 'driver' ? { ...truckFields(b), verification: 'pending' } : {}),
      password_hash: await hashPassword(password(b.password)), created_at: now(),
    };
    if (db.get('SELECT 1 FROM users WHERE phone = ?', row.phone)) fail(409, 'This phone number already has an account. Log in instead.');
    const id = db.insert('users', row);
    if (role === 'driver') for (const a of db.all(`SELECT id FROM users WHERE role = 'admin'`)) bookings.notify(a.id, `New driver to check: ${row.name}`, '/admin');
    startSession(db, res, id, production);
    res.status(201).json(self(db.get('SELECT * FROM users WHERE id = ?', id)));
  });
  api.post('/login', async (req, res) => {
    const ph = phone(req.body.phone);
    const key = req.ip + ph;
    loginLimit.check(key);
    const user = db.get('SELECT * FROM users WHERE phone = ?', ph);
    if (!(await checkPassword(req.body.password ?? '', user?.password_hash)) || !user) fail(401, 'Wrong phone number or password.');
    loginLimit.clear(key);
    startSession(db, res, user.id, production);
    res.json(self(user));
  });
  api.post('/logout', (req, res) => {
    endSession(db, req, res);
    res.json({ ok: true });
  });
  api.put('/account', need(), (req, res) => {
    const b = req.body;
    const u = req.user;
    const set = { name: text(b.name, 'Full name', { min: 3, max: 80 }), email: email(b.email, { optional: u.role !== 'shipper' }), company: text(b.company, 'Business name', { max: 100, optional: true }) };
    if (u.role === 'driver') {
      Object.assign(set, truckFields(b), {
        bank_name: text(b.bank_name, 'Bank name', { max: 60, optional: true }), bank_account: text(b.bank_account, 'Account number', { max: 10, optional: true }),
        bank_account_name: text(b.bank_account_name, 'Account name', { max: 100, optional: true }),
      });
      if (set.bank_account && !/^\d{10}$/.test(set.bank_account)) fail(400, 'Account number must be 10 digits.');
      // A different truck, licence or name has to be checked again.
      if (['name', 'plate', 'licence_no', 'truck_type'].some((k) => set[k] !== u[k])) set.verification = 'pending';
    }
    db.run(`UPDATE users SET ${Object.keys(set).map((k) => k + ' = ?').join(', ')} WHERE id = ?`, ...Object.values(set), u.id);
    res.json(self(db.get('SELECT * FROM users WHERE id = ?', u.id)));
  });
  api.post('/account/password', need(), async (req, res) => {
    loginLimit.check('pw' + req.user.id);
    if (!(await checkPassword(req.body.current ?? '', req.user.password_hash))) fail(400, 'Your current password is wrong.');
    const hash = await hashPassword(password(req.body.next));
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', hash, req.user.id);
    db.run('DELETE FROM sessions WHERE user_id = ?', req.user.id);
    startSession(db, res, req.user.id, production);
    res.json({ ok: true });
  });
  api.post('/account/plan', need('shipper'), (req, res) => {
    db.run('UPDATE users SET plan_requested = 1 WHERE id = ?', req.user.id);
    for (const a of db.all(`SELECT id FROM users WHERE role = 'admin'`)) bookings.notify(a.id, `${req.user.name} asked for the Business plan`, '/admin');
    res.json({ ok: true });
  });
  api.get('/notifications', need(), (req, res) => {
    const list = db.all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 50', req.user.id);
    db.run('UPDATE notifications SET read = 1 WHERE user_id = ?', req.user.id);
    res.json(list);
  });

  // ---------- Matching between trips and loads ----------
  const openLoads = () => db.all(`SELECT * FROM loads WHERE status = 'open' AND latest_date >= ? ORDER BY ready_date, id`, today());
  function fits(leg, load) {
    if (leg.depart_date < load.ready_date || leg.depart_date > load.latest_date || leg.left_t < load.tonnes) return null;
    if (!leg.part_loads && leg.left_t < leg.capacity_t) return null;
    return detourKm(leg.origin, leg.destination, load.origin, load.destination);
  }

  // ---------- Drivers ----------
  api.post('/trips', need('driver'), (req, res) => {
    postLimit.check('trip' + req.user.id);
    const b = req.body;
    const base = {
      origin: city(b.origin, 'where you are leaving from'), destination: city(b.destination, 'where you are going'),
      capacity: number(b.capacity_t, 'Capacity', { min: 0.5, max: 60 }), notes: text(b.notes, 'Notes', { max: 300, optional: true }), part: b.part_loads ? 1 : 0,
    };
    if (base.origin === base.destination) fail(400, 'Choose two different cities.');
    const leave = date(b.leave_date, 'Leaving date');
    const legs = [];
    const add = (direction, origin, destination, depart_date, price) => legs.push({
      driver_id: req.user.id, direction, origin, destination, depart_date, truck_type: req.user.truck_type,
      capacity_t: base.capacity, left_t: base.capacity, price: number(price, direction === 'return' ? 'Return price' : 'Going price', { min: 1000, max: 20e6, int: true }),
      part_loads: base.part, notes: base.notes,
    });
    if (b.outbound_open) add('outbound', base.origin, base.destination, leave, b.outbound_price);
    if (b.return_date) add('return', base.destination, base.origin, date(b.return_date, 'Return date', { from: leave }), b.return_price);
    if (!legs.length) fail(400, 'Add a return date, or say that you have space on the way there.');
    const result = db.tx(() => {
      const trip_id = db.insert('trips', { driver_id: req.user.id, created_at: now() });
      let matches = 0;
      for (const l of legs) {
        l.id = db.insert('legs', { trip_id, ...l });
        if (req.user.verification !== 'verified') continue;
        for (const load of openLoads()) {
          if (fits(l, load) === null) continue;
          matches++;
          bookings.notify(load.shipper_id, `A truck can carry your ${load.goods}: ${l.origin} to ${l.destination}, ${l.depart_date}`, `/book/${l.id}?load=${load.id}`);
        }
      }
      return { trip_id, legs: legs.map((l) => l.id), matches };
    });
    res.status(201).json(result);
  });
  api.get('/my/legs', need('driver'), (req, res) => {
    const legs = db.all(`SELECT * FROM legs WHERE driver_id = ? AND status = 'open' ORDER BY depart_date >= ? DESC, depart_date LIMIT 60`, req.user.id, today());
    const loads = openLoads();
    res.json(legs.map((l) => ({ ...l, km: roadKm(l.origin, l.destination), past: l.depart_date < today(), matches: l.depart_date < today() ? 0 : loads.filter((x) => fits(l, x) !== null).length })));
  });
  api.post('/legs/:id/cancel', need('driver'), (req, res) => {
    db.tx(() => {
      const leg = db.get('SELECT * FROM legs WHERE id = ? AND driver_id = ?', Number(req.params.id), req.user.id) ?? fail(404, 'Trip not found.');
      if (db.get(`SELECT 1 FROM bookings WHERE leg_id = ? AND status IN ${TERMINAL_ACTIVE}`, leg.id)) fail(409, 'This trip has a confirmed booking. Cancel the booking first.');
      for (const b of db.all(`SELECT * FROM bookings WHERE leg_id = ? AND status = 'requested'`, leg.id)) bookings.cancel(b.id, req.user);
      db.run(`UPDATE legs SET status = 'cancelled' WHERE id = ?`, leg.id);
    });
    res.json({ ok: true });
  });

  // ---------- Loads ----------
  const cargo = (b) => ({
    goods: text(b.goods, 'What you are sending', { max: 100 }), tonnes: number(b.tonnes, 'Weight', { min: 0.1, max: 60 }),
    pickup_address: text(b.pickup_address, 'Pickup address', { min: 5 }), drop_address: text(b.drop_address, 'Delivery address', { min: 5 }),
    receiver_name: text(b.receiver_name, "Receiver's name", { max: 80 }), receiver_phone: phone(b.receiver_phone, "Receiver's phone"),
  });
  api.post('/loads', need('shipper'), (req, res) => {
    postLimit.check('load' + req.user.id);
    const b = req.body;
    const ready = date(b.ready_date, 'Ready date');
    const row = {
      shipper_id: req.user.id, origin: city(b.origin, 'pickup'), destination: city(b.destination, 'drop-off'),
      ready_date: ready, latest_date: date(b.latest_date, 'Latest pickup date', { from: ready }),
      budget: number(b.budget, 'Budget', { min: 1000, max: 20e6, int: true, optional: true }), ...cargo(b), created_at: now(),
    };
    if (row.origin === row.destination) fail(400, 'Pickup and drop-off must be different cities.');
    const out = db.tx(() => {
      const id = db.insert('loads', row);
      const drivers = new Set();
      for (const leg of openLegs()) if (fits(leg, row) !== null) drivers.add(leg.driver_id);
      for (const d of drivers) bookings.notify(d, `New load on your route: ${row.tonnes}t ${row.goods}, ${row.origin} to ${row.destination}`, '/loads');
      return { id, matches: drivers.size };
    });
    res.status(201).json(out);
  });
  api.get('/my/loads', need('shipper'), (req, res) => {
    const legs = openLegs();
    res.json(db.all(`SELECT * FROM loads WHERE shipper_id = ? AND status IN ('open','matched') ORDER BY id DESC LIMIT 60`, req.user.id).map((load) => ({
      ...load, trucks: load.status === 'open' ? legs.map((l) => ({ l, detour: fits(l, load) })).filter((x) => x.detour !== null).slice(0, 5)
        .map(({ l, detour }) => ({ ...legView(l), detour, ask: askingPrice(l.price, l.capacity_t, load.tonnes, l.part_loads) })) : [],
    })));
  });
  api.post('/loads/:id/cancel', need('shipper'), (req, res) => {
    db.tx(() => {
      const load = db.get(`SELECT * FROM loads WHERE id = ? AND shipper_id = ? AND status = 'open'`, Number(req.params.id), req.user.id) ?? fail(404, 'Load not found.');
      for (const b of db.all(`SELECT * FROM bookings WHERE load_id = ? AND status = 'requested'`, load.id)) bookings.cancel(b.id, req.user);
      db.run(`UPDATE loads SET status = 'cancelled' WHERE id = ?`, load.id);
    });
    res.json({ ok: true });
  });
  // The load board. Addresses and receiver details stay out of it.
  api.get('/loads', need('driver'), (req, res) => {
    const mine = db.all(`SELECT * FROM legs WHERE driver_id = ? AND status = 'open' AND depart_date >= ?`, req.user.id, today());
    const list = openLoads().map((x) => ({
      id: x.id, origin: x.origin, destination: x.destination, ready_date: x.ready_date, latest_date: x.latest_date, tonnes: x.tonnes, goods: x.goods, budget: x.budget,
      km: roadKm(x.origin, x.destination),
      offered: Boolean(db.get(`SELECT 1 FROM bookings WHERE load_id = ? AND driver_id = ? AND status = 'requested'`, x.id, req.user.id)),
      legs: mine.filter((l) => fits(l, x) !== null).map((l) => ({ id: l.id, origin: l.origin, destination: l.destination, depart_date: l.depart_date, ask: askingPrice(l.price, l.capacity_t, x.tonnes, l.part_loads) })),
    }));
    res.json(list.sort((a, b) => Boolean(b.legs.length) - Boolean(a.legs.length)).slice(0, 100));
  });

  // ---------- Bookings ----------
  const id = (req) => Number(req.params.id);
  const offerOf = (b) => number(b.price, 'Price', { min: 1000, max: 20e6, int: true, optional: true });

  api.post('/bookings', need('shipper'), (req, res) => {
    postLimit.check('book' + req.user.id);
    const b = req.body;
    const load = b.load_id ? db.get(`SELECT * FROM loads WHERE id = ? AND shipper_id = ? AND status = 'open'`, Number(b.load_id), req.user.id) ?? fail(404, 'Load not found.') : null;
    const details = load ?? { origin: city(b.origin, 'pickup'), destination: city(b.destination, 'drop-off'), ...cargo(b) };
    if (details.origin === details.destination) fail(400, 'Pickup and drop-off must be different cities.');
    const made = db.tx(() => {
      const leg = openLegs().find((l) => l.id === Number(b.leg_id)) ?? fail(409, 'This trip is no longer available.');
      if (detourKm(leg.origin, leg.destination, details.origin, details.destination) === null) fail(400, 'This truck does not pass near those cities.');
      return bookings.create({ leg, load, shipper: req.user, initiatedBy: 'shipper', offer: offerOf(b), details });
    });
    res.status(201).json({ id: made.id });
  });
  api.post('/loads/:id/offer', need('driver'), (req, res) => {
    if (req.user.verification !== 'verified') fail(403, 'We need to verify your truck and licence before you can send offers.');
    const made = db.tx(() => {
      const load = openLoads().find((l) => l.id === id(req)) ?? fail(409, 'This load is no longer open.');
      const leg = db.get('SELECT * FROM legs WHERE id = ? AND driver_id = ?', Number(req.body.leg_id), req.user.id) ?? fail(404, 'Trip not found.');
      if (fits(leg, load) === null) fail(400, 'That trip does not fit this load.');
      const shipper = db.get('SELECT * FROM users WHERE id = ?', load.shipper_id);
      return bookings.create({ leg, load, shipper, initiatedBy: 'driver', offer: offerOf(req.body), details: load });
    });
    res.status(201).json({ id: made.id });
  });
  api.get('/bookings', need('shipper', 'driver'), (req, res) => {
    const col = req.user.role === 'driver' ? 'driver_id' : 'shipper_id';
    res.json(db.all(`SELECT * FROM bookings WHERE ${col} = ? ORDER BY id DESC LIMIT 200`, req.user.id).map((b) => bookingView(b, req.user)));
  });
  api.get('/bookings/:id', need(), (req, res) => {
    const b = req.user.role === 'admin' ? bookings.get(id(req)) : bookings.party(id(req), req.user);
    res.json({
      ...bookingView(b, req.user), events: db.all('SELECT text, at FROM events WHERE booking_id = ? ORDER BY id', b.id),
      rating: db.get('SELECT stars, comment FROM ratings WHERE booking_id = ?', b.id) ?? null,
    });
  });
  const action = (path, role, fn) => api.post(`/bookings/:id/${path}`, need(...role), (req, res) => {
    db.tx(() => fn(id(req), req));
    res.json({ ok: true });
  });
  const both = ['shipper', 'driver'];
  action('accept', both, (i, r) => bookings.respond(i, r.user, true));
  action('decline', both, (i, r) => bookings.respond(i, r.user, false));
  action('cancel', both, (i, r) => bookings.cancel(i, r.user));
  action('pickup', ['driver'], (i, r) => bookings.pickup(i, r.user));
  action('dispute', both, (i, r) => bookings.dispute(i, r.user, text(r.body.reason, 'What went wrong', { min: 10, max: 1000 })));
  action('rate', ['shipper'], (i, r) => {
    const b = bookings.party(i, r.user);
    if (b.status !== 'delivered') fail(409, 'You can rate a driver after delivery.');
    if (db.get('SELECT 1 FROM ratings WHERE booking_id = ?', i)) fail(409, 'You already rated this trip.');
    db.insert('ratings', { booking_id: i, driver_id: b.driver_id, stars: number(r.body.stars, 'Rating', { min: 1, max: 5, int: true }), comment: text(r.body.comment, 'Comment', { max: 500, optional: true }), at: now() });
  });
  api.post('/bookings/:id/deliver', need('driver'), (req, res) => {
    const ok = db.tx(() => bookings.deliver(id(req), req.user, req.body.code));
    if (!ok) fail(400, 'That code is wrong. Ask the receiver to read it again.');
    res.json({ ok: true });
  });

  // ---------- Payments ----------
  api.post('/bookings/:id/pay', need('shipper'), async (req, res) => {
    const b = bookings.party(id(req), req.user);
    if (b.status !== 'accepted') fail(409, 'This booking is not waiting for payment.');
    if (!gateway && !canSimulate) fail(503, 'Payments are not set up yet.');
    const reference = b.ref + '-' + randomBytes(6).toString('hex');
    db.insert('payments', { reference, booking_id: b.id, amount: b.total, provider: gateway ? 'paystack' : 'simulated', created_at: now() });
    if (!gateway) return res.json({ url: '/checkout/' + reference });
    const started = await gateway.start({ email: req.user.email, amount: b.total, reference, callbackUrl: baseUrl + '/payment/return' });
    res.json({ url: started.authorization_url });
  });
  const ownPayment = (req) => db.get(
    'SELECT p.*, b.ref, b.origin, b.destination, b.price, b.fee FROM payments p JOIN bookings b ON b.id = p.booking_id WHERE p.reference = ? AND b.shipper_id = ?',
    String(req.params.reference), req.user.id) ?? fail(404, 'Payment not found.');
  api.get('/payments/:reference', need('shipper'), (req, res) => res.json(ownPayment(req)));
  api.post('/payments/:reference/verify', need('shipper'), async (req, res) => {
    const p = ownPayment(req);
    if (p.status !== 'success') {
      if (!gateway) fail(409, 'This payment has not been completed.');
      const data = await gateway.verify(p.reference);
      if (data.status !== 'success' || data.currency !== 'NGN') fail(402, 'This payment did not go through. You have not been booked in; try paying again.');
      bookings.settle(p.reference, data.amount);
    }
    res.json({ booking_id: p.booking_id });
  });
  api.post('/payments/:reference/simulate', need('shipper'), (req, res) => {
    if (!canSimulate) fail(404, 'Not found.');
    const p = ownPayment(req);
    bookings.settle(p.reference, p.amount * 100);
    res.json({ booking_id: p.booking_id });
  });

  // ---------- Admin ----------
  api.use('/admin', need('admin'));
  api.get('/admin/overview', (_req, res) => {
    const list = (where) => db.all(
      `SELECT b.*, d.name AS driver_name, d.phone AS driver_phone, d.bank_name, d.bank_account, d.bank_account_name, s.name AS shipper_name, s.phone AS shipper_phone,
        (SELECT reference FROM payments p WHERE p.booking_id = b.id AND p.status = 'success' LIMIT 1) AS reference
       FROM bookings b JOIN users d ON d.id = b.driver_id JOIN users s ON s.id = b.shipper_id WHERE ${where} ORDER BY b.id DESC LIMIT 100`).map(({ delivery_code, ...b }) => b);
    res.json({
      stats: db.get(`SELECT
        (SELECT COUNT(*) FROM users WHERE role = 'driver' AND verification = 'verified') AS drivers,
        (SELECT COUNT(*) FROM users WHERE role = 'shipper') AS shippers,
        (SELECT COUNT(*) FROM legs WHERE status = 'open' AND depart_date >= ?) AS open_trips,
        (SELECT COUNT(*) FROM bookings WHERE status = 'delivered') AS delivered,
        (SELECT COALESCE(SUM(price), 0) FROM bookings WHERE status = 'delivered') AS moved,
        (SELECT COALESCE(SUM(fee), 0) FROM bookings WHERE status = 'delivered') AS fees`, today()),
      drivers: db.all(`SELECT id, name, phone, truck_type, plate, licence_no, capacity_t, created_at FROM users WHERE verification = 'pending' ORDER BY id`),
      plans: db.all('SELECT id, name, company, phone, email, plan FROM users WHERE plan_requested = 1 ORDER BY id'),
      disputes: list(`b.status = 'disputed'`), payouts: list(`b.payout = 'due'`), refunds: list(`b.refund = 'due'`), recent: list('1 = 1').slice(0, 25),
    });
  });
  const adminAction = (path, fn) => api.post('/admin/' + path, async (req, res) => res.json((await fn(req)) ?? { ok: true }));
  adminAction('drivers/:id', (req) => {
    const v = req.body.approve ? 'verified' : 'rejected';
    const r = db.run(`UPDATE users SET verification = ? WHERE id = ? AND role = 'driver' AND verification = 'pending'`, v, id(req));
    if (!r.changes) fail(409, 'This driver was already checked.');
    bookings.notify(id(req), v === 'verified' ? 'You are verified. Cargo owners can now see your trips' : 'We could not verify your details. Check your licence and plate number, then save them again', v === 'verified' ? '/dashboard' : '/account');
  });
  adminAction('plans/:id', (req) => {
    db.run('UPDATE users SET plan = ?, plan_requested = 0 WHERE id = ?', oneOf(req.body.plan, Object.keys(PLANS), 'plan'), id(req));
    bookings.notify(id(req), `You are on the ${PLANS[req.body.plan].name} plan`, '/account');
  });
  adminAction('bookings/:id/resolve', (req) => db.tx(() => bookings.resolve(id(req), oneOf(req.body.outcome, ['pay_driver', 'refund'], 'outcome'))));
  adminAction('bookings/:id/money', (req) => db.tx(() => {
    const kind = oneOf(req.body.kind, ['payout', 'refund'], 'type');
    const b = bookings.get(id(req));
    if (b[kind] !== 'due') fail(409, 'This was already recorded.');
    db.run(`UPDATE bookings SET ${kind} = 'paid' WHERE id = ?`, b.id);
    bookings.log(b.id, kind === 'payout' ? 'Driver paid' : 'Refund sent');
    bookings.notify(kind === 'payout' ? b.driver_id : b.shipper_id, kind === 'payout' ? `Payment sent to your bank for ${b.ref}` : `Refund sent for ${b.ref}`, `/bookings/${b.id}`);
  }));
  adminAction('reset-password', async (req) => {
    const u = db.get(`SELECT id FROM users WHERE phone = ? AND role <> 'admin'`, phone(req.body.phone)) ?? fail(404, 'No account has that number.');
    const temporary = randomBytes(6).toString('base64url');
    db.run('UPDATE users SET password_hash = ? WHERE id = ?', await hashPassword(temporary), u.id);
    db.run('DELETE FROM sessions WHERE user_id = ?', u.id);
    return { temporary };
  });

  api.use((_req, _res) => fail(404, 'Not found.'));

  // ---------- Pages ----------
  app.use('/fonts', express.static(dir('../node_modules/@fontsource-variable/overpass/files'), { maxAge: '30d' }));
  app.use(express.static(dir('../public')));
  const pages = /^\/(find|loads|login|signup|dashboard|post-trip|post-load|account|admin|notifications|book\/\d+|bookings\/\d+|checkout\/[\w-]+|payment\/return)$/;
  app.get(pages, (_req, res) => res.sendFile(dir('../public/app.html')));
  app.use((_req, res) => res.status(404).sendFile(dir('../public/app.html')));

  app.use((err, _req, res, _next) => {
    const status = err instanceof HttpError ? err.status : err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: err instanceof HttpError ? err.message : status === 500 ? 'Something went wrong on our side. Try again.' : 'That request could not be read.' });
  });

  return { app, bookings };
}
