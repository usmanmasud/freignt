import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { hashPassword } from '../server/auth.js';
import { detourKm, roadKm } from '../server/match.js';
import { askingPrice, withFee } from '../server/pricing.js';
import { now, phone, today } from '../server/util.js';

let db, server, base, svc, driver, shipper, shipper2, admin;
const listen = (app) => new Promise((ok) => { const s = app.listen(0, () => ok(s)); });

function client() {
  let cookie = '';
  return async (method, path, body, headers = {}) => {
    const res = await fetch(base + '/api' + path, { method, headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body && JSON.stringify(body) });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = await res.json();
    return { ...(Array.isArray(data) ? { list: data } : data), status: res.status };
  };
}
const ok = (r, status = 200) => { assert.equal(r.status, status, r.error); return r; };
const cargo = { goods: 'Rice', tonnes: 10, pickup_address: '1 Test Road', drop_address: '2 Test Road', receiver_name: 'Ade', receiver_phone: '08031234567' };
const trip = (over = {}) => ({ origin: 'Kano', destination: 'Lagos', leave_date: today(1), return_date: today(3), return_price: 900000, capacity_t: 30, part_loads: true, ...over });
const newLeg = async (over) => ok(await driver('POST', '/trips', trip(over)), 201).legs[0];
const book = async (leg_id, over = {}, who = shipper) => who('POST', '/bookings', { leg_id, origin: 'Lagos', destination: 'Kano', ...cargo, ...over });
const paid = async (leg) => {
  const { id } = ok(await book(leg), 201);
  ok(await driver('POST', `/bookings/${id}/accept`, {}));
  const { url } = ok(await shipper('POST', `/bookings/${id}/pay`, {}));
  ok(await shipper('POST', `/payments/${url.split('/').pop()}/simulate`, {}));
  return id;
};
const left = (leg) => db.get('SELECT left_t FROM legs WHERE id = ?', leg).left_t;

before(async () => {
  db = openDb(':memory:');
  const made = createApp(db);
  svc = made.bookings;
  server = await listen(made.app);
  base = `http://localhost:${server.address().port}`;
  [driver, shipper, shipper2, admin] = [client(), client(), client(), client()];
  db.insert('users', { role: 'admin', name: 'Admin', phone: '+2347000000001', password_hash: await hashPassword('password1'), created_at: now() });
  ok(await admin('POST', '/login', { phone: '07000000001', password: 'password1' }));
  ok(await driver('POST', '/signup', { role: 'driver', name: 'Musa Ibrahim', phone: '08030000001', password: 'password1', truck_type: 'Flatbed', plate: 'KAN-1XA', licence_no: 'ABC12345', capacity_t: 30 }), 201);
  ok(await shipper('POST', '/signup', { role: 'shipper', name: 'Amina Yusuf', phone: '08030000002', email: 'a@example.com', password: 'password1' }), 201);
  ok(await shipper2('POST', '/signup', { role: 'shipper', name: 'Bola Ade', phone: '08030000003', email: 'b@example.com', password: 'password1' }), 201);
});
after(() => { server.close(); server.closeAllConnections(); db.close(); });

test('unverified drivers stay out of search until approved', async () => {
  await newLeg();
  assert.equal((await shipper('GET', '/search?from=Lagos&to=Kano')).total, 0);
  const { drivers } = ok(await admin('GET', '/admin/overview'));
  ok(await admin('POST', `/admin/drivers/${drivers[0].id}`, { approve: true }));
  assert.equal((await shipper('GET', '/search?from=Lagos&to=Kano')).total, 1);
});

test('matching follows the route and its direction', () => {
  assert.equal(detourKm('Lagos', 'Kano', 'Lagos', 'Kano'), 0);
  assert.notEqual(detourKm('Lagos', 'Kano', 'Ibadan', 'Kaduna'), null);
  assert.equal(detourKm('Lagos', 'Kano', 'Kano', 'Lagos'), null);
  assert.equal(detourKm('Lagos', 'Kano', 'Lagos', 'Port Harcourt'), null);
  assert.ok(roadKm('Lagos', 'Kano') > 900 && roadKm('Lagos', 'Kano') < 1200);
});

test('prices and phone numbers', () => {
  assert.equal(askingPrice(900000, 30, 10, 1), 300000);
  assert.equal(askingPrice(900000, 30, 10, 0), 900000);
  assert.deepEqual(withFee(300000, 'standard'), { price: 300000, fee: 24000, total: 324000 });
  assert.equal(withFee(300000, 'business').fee, 12000);
  for (const p of ['0803 123 4567', '+2348031234567', '2348031234567']) assert.equal(phone(p), '+2348031234567');
  assert.throws(() => phone('12345'));
});

test('full journey: book, accept, pay, load, deliver, rate, pay out', async () => {
  const leg = await newLeg();
  const { id } = ok(await book(leg), 201);
  assert.equal(left(leg), 30);
  assert.equal((await shipper('POST', `/bookings/${id}/accept`, {})).status, 403);
  let v = ok(await driver('GET', `/bookings/${id}`));
  assert.equal(v.pickup_address, undefined);
  assert.equal(v.contact, undefined);
  ok(await driver('POST', `/bookings/${id}/accept`, {}));
  assert.equal(left(leg), 20);
  assert.equal((await driver('POST', `/bookings/${id}/pickup`, {})).status, 409);
  const { url } = ok(await shipper('POST', `/bookings/${id}/pay`, {}));
  const ref = url.split('/').pop();
  assert.equal((await shipper2('POST', `/payments/${ref}/simulate`, {})).status, 404);
  ok(await shipper('POST', `/payments/${ref}/simulate`, {}));
  ok(await shipper('POST', `/payments/${ref}/simulate`, {}));
  v = ok(await driver('GET', `/bookings/${id}`));
  assert.equal(v.contact.phone, '+2348030000002');
  assert.equal(v.delivery_code, undefined);
  const { delivery_code } = ok(await shipper('GET', `/bookings/${id}`));
  ok(await driver('POST', `/bookings/${id}/pickup`, {}));
  const wrong = delivery_code === '000000' ? '111111' : '000000';
  assert.equal((await driver('POST', `/bookings/${id}/deliver`, { code: wrong })).status, 400);
  assert.equal(db.get('SELECT code_attempts AS n FROM bookings WHERE id = ?', id).n, 1);
  ok(await driver('POST', `/bookings/${id}/deliver`, { code: delivery_code }));
  ok(await shipper('POST', `/bookings/${id}/rate`, { stars: 5 }));
  assert.equal((await shipper('POST', `/bookings/${id}/rate`, { stars: 1 })).status, 409);
  const over = ok(await admin('GET', '/admin/overview'));
  assert.equal(over.stats.fees, 24000);
  assert.equal(over.payouts[0].delivery_code, undefined);
  ok(await admin('POST', `/admin/bookings/${id}/money`, { kind: 'payout' }));
  assert.equal((await admin('POST', `/admin/bookings/${id}/money`, { kind: 'payout' })).status, 409);
});

test('a truck cannot be overbooked', async () => {
  const leg = await newLeg();
  const a = ok(await book(leg, { tonnes: 20 }), 201).id;
  const b = ok(await book(leg, { tonnes: 20 }, shipper2), 201).id;
  ok(await driver('POST', `/bookings/${a}/accept`, {}));
  assert.equal((await driver('POST', `/bookings/${b}/accept`, {})).status, 409);
  assert.equal(left(leg), 10);
});

test('cancelling a paid booking frees space and flags a refund', async () => {
  const leg = await newLeg();
  const id = await paid(leg);
  assert.equal((await driver('POST', `/legs/${leg}/cancel`, {})).status, 409);
  ok(await shipper('POST', `/bookings/${id}/cancel`, {}));
  assert.equal(left(leg), 30);
  assert.ok(ok(await admin('GET', '/admin/overview')).refunds.some((b) => b.id === id));
});

test('unpaid bookings expire; a late payment is refunded', async () => {
  const leg = await newLeg();
  const { id } = ok(await book(leg), 201);
  ok(await driver('POST', `/bookings/${id}/accept`, {}));
  const { url } = ok(await shipper('POST', `/bookings/${id}/pay`, {}));
  db.run('UPDATE bookings SET accepted_at = ? WHERE id = ?', '2020-01-01T00:00:00Z', id);
  svc.sweep();
  assert.equal(left(leg), 30);
  ok(await shipper('POST', `/payments/${url.split('/').pop()}/simulate`, {}));
  const b = svc.get(id);
  assert.deepEqual([b.status, b.refund], ['expired', 'due']);
});

test('disputes hold the payout until an admin settles them', async () => {
  const id = await paid(await newLeg());
  ok(await driver('POST', `/bookings/${id}/pickup`, {}));
  ok(await shipper('POST', `/bookings/${id}/dispute`, { reason: 'Goods arrived damaged' }));
  assert.equal((await driver('POST', `/bookings/${id}/deliver`, { code: svc.get(id).delivery_code })).status, 409);
  ok(await admin('POST', `/admin/bookings/${id}/resolve`, { outcome: 'refund' }));
  assert.deepEqual([svc.get(id).refund, svc.get(id).payout], ['due', 'none']);
});

test('loads: matching drivers are told, offer accepted, others declined', async () => {
  const leg = await newLeg();
  const leg2 = await newLeg();
  const load = ok(await shipper('POST', '/loads', { origin: 'Ibadan', destination: 'Kaduna', ready_date: today(), latest_date: today(5), ...cargo }), 201);
  assert.equal(load.matches, 1);
  const board = ok(await driver('GET', '/loads')).list;
  assert.equal(board[0].receiver_phone, undefined);
  const a = ok(await driver('POST', `/loads/${load.id}/offer`, { leg_id: leg, price: 250000 }), 201).id;
  const b = ok(await driver('POST', `/loads/${load.id}/offer`, { leg_id: leg2, price: 240000 }), 201).id;
  assert.equal((await driver('POST', `/bookings/${a}/accept`, {})).status, 403);
  ok(await shipper('POST', `/bookings/${b}/accept`, {}));
  assert.deepEqual([svc.get(a).status, svc.get(b).status, svc.get(b).total], ['declined', 'accepted', 259200]);
});

test('access: strangers, wrong roles, other sites', async () => {
  const { id } = ok(await book(await newLeg()), 201);
  assert.equal((await shipper2('GET', `/bookings/${id}`)).status, 404);
  assert.equal((await shipper2('POST', `/bookings/${id}/cancel`, {})).status, 404);
  assert.equal((await shipper('GET', '/admin/overview')).status, 403);
  assert.equal((await client()('GET', '/bookings')).status, 401);
  assert.equal((await shipper('POST', '/logout', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await client()('POST', '/login', { phone: '08030000002', password: 'nope' })).status, 401);
  assert.equal((await client()('POST', '/signup', { role: 'admin', name: 'Bad Actor', phone: '08039999999', password: 'password1' })).status, 400);
});

test('bad input is refused with a clear message', async () => {
  for (const over of [{ leave_date: '2020-01-01' }, { leave_date: '2027-02-31' }, { destination: 'Kano' }, { return_price: -5 }, { return_date: '' }, { origin: 'Atlantis' }]) {
    const r = await driver('POST', '/trips', trip(over));
    assert.equal(r.status, 400, JSON.stringify(over));
    assert.ok(r.error);
  }
});

test('Paystack webhook needs a valid signature; production never simulates', async () => {
  const key = 'sk_test_fake';
  const live = await listen(createApp(db, { paystackKey: key }).app);
  const prod = await listen(createApp(db, { production: true }).app);
  try {
    const { id } = ok(await book(await newLeg()), 201);
    ok(await driver('POST', `/bookings/${id}/accept`, {}));
    const b = svc.get(id);
    db.insert('payments', { reference: 'hook-1', booking_id: id, amount: b.total, provider: 'paystack', created_at: now() });
    const send = (amount, sign) => {
      const body = JSON.stringify({ event: 'charge.success', data: { reference: 'hook-1', amount, currency: 'NGN' } });
      return fetch(`http://localhost:${live.address().port}/api/payments/webhook`, { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'x-paystack-signature': sign ?? createHmac('sha512', key).update(body).digest('hex') } });
    };
    assert.equal((await send(b.total * 100, 'ab')).status, 401);
    assert.equal((await send(100)).status, 400);
    assert.equal(svc.get(id).status, 'accepted');
    assert.equal((await send(b.total * 100)).status, 200);
    assert.equal(svc.get(id).status, 'paid');
    const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ phone: '08030000002', password: 'password1' }) });
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const r = await fetch(`http://localhost:${prod.address().port}/api/payments/hook-1/simulate`, { method: 'POST', headers: { 'Content-Type': 'application/json', cookie }, body: '{}' });
    assert.equal(r.status, 404);
  } finally { for (const s of [live, prod]) { s.close(); s.closeAllConnections(); } }
});
