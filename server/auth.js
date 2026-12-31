import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { fail, now } from './util.js';

const scryptAsync = promisify(scrypt);
const COOKIE = 'sid';
const DAYS = 30;
const sha = (s) => createHash('sha256').update(s).digest('hex');

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return salt.toString('hex') + ':' + (await scryptAsync(password, salt, 64)).toString('hex');
}
const DUMMY = '00'.repeat(16) + ':' + '00'.repeat(64);
export async function checkPassword(password, stored = DUMMY) {
  const [salt, hash] = stored.split(':');
  const got = await scryptAsync(String(password), Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(got, Buffer.from(hash, 'hex'));
}

const readCookie = (req) =>
  (req.headers.cookie ?? '').split(/;\s*/).find((c) => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);

export function startSession(db, res, userId, secure) {
  const token = randomBytes(32).toString('base64url');
  db.run('DELETE FROM sessions WHERE expires_at < ?', now());
  db.insert('sessions', { token_hash: sha(token), user_id: userId, expires_at: new Date(Date.now() + DAYS * 864e5).toISOString() });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, maxAge: DAYS * 864e5, path: '/' });
}
export function endSession(db, req, res) {
  const token = readCookie(req);
  if (token) db.run('DELETE FROM sessions WHERE token_hash = ?', sha(token));
  res.clearCookie(COOKIE, { path: '/' });
}
export const loadUser = (db) => (req, _res, next) => {
  const token = readCookie(req);
  req.user = token
    ? db.get('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?', sha(token), now())
    : undefined;
  next();
};
export const need = (...roles) => (req, _res, next) => {
  if (!req.user) fail(401, 'Log in to continue.');
  if (roles.length && !roles.includes(req.user.role)) fail(403, `This is only for ${roles.map((r) => ({ shipper: 'cargo owner', driver: 'driver', admin: 'admin' })[r]).join(' or ')} accounts.`);
  next();
};
