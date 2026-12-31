// Usage: npm run create-admin -- <phone> <password> [name]
import { openDb } from '../server/db.js';
import { hashPassword } from '../server/auth.js';
import { now, phone, text } from '../server/util.js';

const [ph, pw, name = 'Admin'] = process.argv.slice(2);
if (!ph || !pw) { console.error('Usage: npm run create-admin -- <phone> <password> [name]'); process.exit(1); }
try {
  const db = openDb(process.env.DB_PATH || 'data/app.db');
  const row = { role: 'admin', name, phone: phone(ph), password_hash: await hashPassword(text(pw, 'Password', { min: 10 })), created_at: now() };
  if (db.get('SELECT 1 FROM users WHERE phone = ?', row.phone)) throw new Error('That phone number already has an account.');
  db.insert('users', row);
  console.log('Admin created. Log in with', row.phone);
} catch (e) { console.error(e.message); process.exit(1); }
