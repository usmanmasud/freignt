import { cityByName } from './cities.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const fail = (status, message) => {
  throw new HttpError(status, message);
};

export const now = () => new Date().toISOString();
/** Calendar date in Nigeria, YYYY-MM-DD. */
export const today = (offsetDays = 0) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos' }).format(Date.now() + offsetDays * 864e5);
export const naira = (n) => '₦' + Number(n).toLocaleString('en-NG');

/** Nigerian mobile number in any common form -> +234XXXXXXXXXX */
export function phone(value, label = 'Phone number') {
  const digits = String(value ?? '').replace(/\D/g, '').replace(/^234/, '').replace(/^0/, '');
  if (!/^[789]\d{9}$/.test(digits)) fail(400, `${label} must be a Nigerian mobile number, like 0803 123 4567.`);
  return '+234' + digits;
}
export function text(value, label, { max = 200, min = 1, optional = false } = {}) {
  const s = typeof value === 'string' ? value.trim() : '';
  if (!s && optional) return null;
  if (s.length < min) fail(400, min > 1 ? `${label} must be at least ${min} characters.` : `${label} is required.`);
  if (s.length > max) fail(400, `${label} is too long (${max} characters at most).`);
  return s;
}
export function number(value, label, { min, max, int = false, optional = false }) {
  if (optional && (value === '' || value == null)) return null;
  const n = value === '' || value == null ? NaN : Number(value);
  if (!Number.isFinite(n) || (int && !Number.isInteger(n))) fail(400, `${label} must be a ${int ? 'whole ' : ''}number.`);
  if (n < min || n > max) fail(400, `${label} must be between ${min.toLocaleString()} and ${max.toLocaleString()}.`);
  return n;
}
export function city(value, label) {
  if (!cityByName.has(value)) fail(400, `Choose a city for ${label}.`);
  return value;
}
export function date(value, label, { from = today(), to = today(180) } = {}) {
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(value ?? '') && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().startsWith(value);
  if (!ok) fail(400, `Choose a date for ${label}.`);
  if (value < from) fail(400, `${label}: the date can't be before ${from}.`);
  if (value > to) fail(400, `${label}: the date can't be after ${to}.`);
  return value;
}
export function oneOf(value, options, label) {
  if (!options.includes(value)) fail(400, `Choose a valid ${label}.`);
  return value;
}
export function email(value, { optional = true } = {}) {
  const s = text(value, 'Email', { max: 254, optional });
  if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail(400, 'Enter a valid email address.');
  return s;
}

/** Small in-memory limiter. Enough for one server process. */
export function limiter(max, windowMs) {
  const hits = new Map();
  return {
    check(key) {
      const t = Date.now();
      if (hits.size > 10000) for (const [k, v] of hits) if (v.until < t) hits.delete(k);
      const h = hits.get(key);
      if (!h || h.until < t) return void hits.set(key, { n: 1, until: t + windowMs });
      if (++h.n > max) fail(429, 'Too many attempts. Wait a few minutes and try again.');
    },
    clear: (key) => hits.delete(key),
  };
}
