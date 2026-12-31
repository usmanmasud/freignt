import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, role TEXT NOT NULL CHECK (role IN ('driver','shipper','admin')),
  name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, email TEXT, password_hash TEXT NOT NULL,
  company TEXT, plan TEXT NOT NULL DEFAULT 'standard', plan_requested INTEGER NOT NULL DEFAULT 0,
  verification TEXT NOT NULL DEFAULT 'none', truck_type TEXT, plate TEXT, licence_no TEXT, capacity_t REAL,
  bank_name TEXT, bank_account TEXT, bank_account_name TEXT,
  demo INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS trips (
  id INTEGER PRIMARY KEY, driver_id INTEGER NOT NULL REFERENCES users(id), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS legs (
  id INTEGER PRIMARY KEY, trip_id INTEGER NOT NULL REFERENCES trips(id), driver_id INTEGER NOT NULL REFERENCES users(id),
  direction TEXT NOT NULL CHECK (direction IN ('outbound','return')),
  origin TEXT NOT NULL, destination TEXT NOT NULL, depart_date TEXT NOT NULL, truck_type TEXT NOT NULL,
  capacity_t REAL NOT NULL, left_t REAL NOT NULL CHECK (left_t >= 0), price INTEGER NOT NULL,
  part_loads INTEGER NOT NULL DEFAULT 1, notes TEXT, status TEXT NOT NULL DEFAULT 'open'
);
CREATE INDEX IF NOT EXISTS legs_open ON legs(status, depart_date);
CREATE TABLE IF NOT EXISTS loads (
  id INTEGER PRIMARY KEY, shipper_id INTEGER NOT NULL REFERENCES users(id),
  origin TEXT NOT NULL, destination TEXT NOT NULL, ready_date TEXT NOT NULL, latest_date TEXT NOT NULL,
  tonnes REAL NOT NULL, goods TEXT NOT NULL, budget INTEGER,
  pickup_address TEXT NOT NULL, drop_address TEXT NOT NULL, receiver_name TEXT NOT NULL, receiver_phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY, ref TEXT NOT NULL UNIQUE,
  leg_id INTEGER NOT NULL REFERENCES legs(id), load_id INTEGER REFERENCES loads(id),
  shipper_id INTEGER NOT NULL REFERENCES users(id), driver_id INTEGER NOT NULL REFERENCES users(id),
  origin TEXT NOT NULL, destination TEXT NOT NULL, goods TEXT NOT NULL, tonnes REAL NOT NULL, reserved_t REAL NOT NULL,
  pickup_address TEXT NOT NULL, drop_address TEXT NOT NULL, receiver_name TEXT NOT NULL, receiver_phone TEXT NOT NULL,
  price INTEGER NOT NULL, fee INTEGER NOT NULL, total INTEGER NOT NULL,
  initiated_by TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'requested',
  delivery_code TEXT NOT NULL, code_attempts INTEGER NOT NULL DEFAULT 0,
  payout TEXT NOT NULL DEFAULT 'none', refund TEXT NOT NULL DEFAULT 'none', dispute_reason TEXT,
  created_at TEXT NOT NULL, accepted_at TEXT, paid_at TEXT
);
CREATE INDEX IF NOT EXISTS bookings_shipper ON bookings(shipper_id);
CREATE INDEX IF NOT EXISTS bookings_driver ON bookings(driver_id);
CREATE INDEX IF NOT EXISTS bookings_leg ON bookings(leg_id);
CREATE TABLE IF NOT EXISTS payments (
  reference TEXT PRIMARY KEY, booking_id INTEGER NOT NULL REFERENCES bookings(id), amount INTEGER NOT NULL,
  provider TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, booking_id INTEGER NOT NULL REFERENCES bookings(id), text TEXT NOT NULL, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ratings (
  booking_id INTEGER PRIMARY KEY REFERENCES bookings(id), driver_id INTEGER NOT NULL REFERENCES users(id),
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5), comment TEXT, at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), text TEXT NOT NULL, link TEXT NOT NULL,
  read INTEGER NOT NULL DEFAULT 0, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const raw = new DatabaseSync(path);
  raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  raw.exec(SCHEMA);
  const cache = new Map();
  const prep = (sql) => {
    if (!cache.has(sql)) cache.set(sql, raw.prepare(sql));
    return cache.get(sql);
  };
  return {
    get: (sql, ...args) => prep(sql).get(...args),
    all: (sql, ...args) => prep(sql).all(...args),
    run: (sql, ...args) => prep(sql).run(...args),
    /** Insert an object as a row and return its id. Keys are always our own column names. */
    insert(table, row) {
      const keys = Object.keys(row);
      const sql = `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`;
      return Number(prep(sql).run(...Object.values(row)).lastInsertRowid);
    },
    /** Run synchronous work atomically. */
    tx(fn) {
      raw.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        raw.exec('COMMIT');
        return out;
      } catch (e) {
        raw.exec('ROLLBACK');
        throw e;
      }
    },
    close: () => raw.close(),
  };
}
