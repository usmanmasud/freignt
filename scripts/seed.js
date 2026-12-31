// Fills an empty database with demo accounts, trips and loads for local use.
import { openDb } from '../server/db.js';
import { hashPassword } from '../server/auth.js';
import { bookingService } from '../server/bookings.js';
import { now, today } from '../server/util.js';

if (process.env.NODE_ENV === 'production') { console.error('Refusing to add demo data in production.'); process.exit(1); }
const db = openDb(process.env.DB_PATH || 'data/app.db');
if (db.get('SELECT 1 FROM users')) { console.error('The database already has accounts, so nothing was added. Delete the data folder to start again.'); process.exit(1); }
const svc = bookingService(db);
const password_hash = await hashPassword('demo1234');
const user = (row) => db.insert('users', { password_hash, demo: 1, created_at: now(), ...row });

db.tx(() => {
  user({ role: 'admin', name: 'Demo Admin', phone: '+2347000000001' });
  const shipper = user({ role: 'shipper', name: 'Amina Yusuf', phone: '+2347000000002', email: 'amina@example.com', company: 'Yusuf Grains' });
  const trucks = [
    ['Musa Ibrahim', 'Flatbed', 'KAN-101XA', 30, 'Kano', 'Lagos', 1, 4, 900000],
    ['Chinedu Okafor', 'Covered body', 'ENU-202XA', 20, 'Onitsha', 'Kaduna', 0, 3, 520000],
    ['Tunde Bello', 'Box truck', 'LAG-303XA', 10, 'Lagos', 'Abuja', 2, 5, 380000],
    ['Garba Sani', 'Covered body', 'KTS-404XA', 30, 'Katsina', 'Port Harcourt', 1, 6, 980000],
    ['Emeka Nwosu', 'Container carrier', 'RIV-505XA', 28, 'Port Harcourt', 'Kano', 3, 7, 940000],
    ['Yakubu Danjuma', 'Tipper', 'PLA-606XA', 25, 'Jos', 'Ibadan', 2, 6, 650000],
    ['Sule Abdullahi', 'Refrigerated', 'BOR-707XA', 15, 'Maiduguri', 'Lagos', 2, 8, 1100000],
  ];
  const legs = [];
  trucks.forEach(([name, truck_type, plate, cap, from, to, leave, back, price], i) => {
    const driver_id = user({ role: 'driver', name, phone: '+234700000001' + i, truck_type, plate, licence_no: 'DEMO00000' + i, capacity_t: cap, verification: 'verified' });
    const trip_id = db.insert('trips', { driver_id, created_at: now() });
    const base = { trip_id, driver_id, truck_type, capacity_t: cap, left_t: cap, part_loads: i % 4 === 3 ? 0 : 1 };
    if (i % 3 === 0) db.insert('legs', { ...base, direction: 'outbound', origin: from, destination: to, depart_date: today(leave), price: Math.round(price * 1.4 / 10000) * 10000 });
    legs.push(db.insert('legs', { ...base, direction: 'return', origin: to, destination: from, depart_date: today(back), price }));
  });
  user({ role: 'driver', name: 'Ibrahim Lawal', phone: '+2347000000030', truck_type: 'Flatbed', plate: 'KAD-808XA', licence_no: 'DEMO000008', capacity_t: 30, verification: 'pending' });

  const cargo = { pickup_address: '12 Sample Road, Mile 12', drop_address: '4 Example Street, Sabon Gari', receiver_name: 'Bashir Sample', receiver_phone: '+2347000000099' };
  const load = (row) => db.insert('loads', { shipper_id: shipper, ...cargo, created_at: now(), ...row });
  load({ origin: 'Lagos', destination: 'Kaduna', ready_date: today(2), latest_date: today(7), tonnes: 8, goods: 'Cartons of noodles', budget: 300000 });
  load({ origin: 'Ibadan', destination: 'Jos', ready_date: today(3), latest_date: today(9), tonnes: 12, goods: 'Bags of cement', budget: null });

  const person = db.get('SELECT * FROM users WHERE id = ?', shipper);
  const book = (leg, details) => svc.create({ leg: db.get('SELECT * FROM legs WHERE id = ?', leg), shipper: person, initiatedBy: 'shipper', details: { ...cargo, ...details } });
  book(legs[0], { origin: 'Lagos', destination: 'Kano', tonnes: 10, goods: 'Plastic chairs' });
});
console.log(`Demo data added. Password for every account: demo1234
  Cargo owner  0700 000 0002
  Driver       0700 000 0010
  Admin        0700 000 0001`);
