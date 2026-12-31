// Helpers used by the landing page and the app.
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
const part = (v) => (v == null || v === false ? '' : Array.isArray(v) ? v.map(part).join('') : v instanceof Raw ? v.s : esc(v));
/** Tagged template that escapes every value unless it came from html`` itself. */
export const html = (s, ...v) => new Raw(s.reduce((out, str, i) => out + part(v[i - 1]) + str));

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch('/api' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again.'), { status: res.status });
  return data;
}
export const naira = (n) => '₦' + Math.round(n).toLocaleString('en-NG');
export const day = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-NG', { weekday: 'short', day: 'numeric', month: 'short' });
export const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
export const cityOptions = (cities, chosen, blank = 'Choose a city') =>
  html`<option value="">${blank}</option>${cities.map((c) => html`<option value="${c.name}" ${c.name === chosen ? new Raw('selected') : ''}>${c.name}${c.name === c.state ? '' : ', ' + c.state}</option>`)}`;
export const attr = (on, name) => (on ? new Raw(name) : '');
