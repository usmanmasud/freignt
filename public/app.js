import { addDays, api, attr, cityOptions, day, html, naira } from './shared.js';

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const toastEl = document.getElementById('toast');
let cfg;
let params;

const STATUS = {
  requested: ['Waiting for an answer', 'wait'], accepted: ['Waiting for payment', 'wait'], paid: ['Paid, ready to load', 'go'], in_transit: ['On the road', 'go'],
  delivered: ['Delivered', 'good'], declined: ['Declined', ''], cancelled: ['Cancelled', ''], expired: ['Expired', ''], disputed: ['Problem reported', 'bad'],
};
const tag = (s) => html`<span class="tag ${STATUS[s][1]}">${STATUS[s][0]}</span>`;
const when = (iso) => new Date(iso).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const localPhone = (p) => p.replace(/^\+234(\d{3})(\d{3})(\d{4})$/, '0$1 $2 $3');
const stars = (d) => (d.ratings ? `${d.stars} out of 5 (${d.ratings})` : 'No ratings yet');
const trips = (n) => (n === 1 ? '1 delivery' : `${n} deliveries`);
const cities = (chosen, blank) => cityOptions(cfg.cities, chosen, blank);
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.textContent = ''; }, 5000);
}
const show = (view) => { main.innerHTML = view; };

function drawNav() {
  const u = cfg.user;
  const links = !u ? [['/find', 'Find a truck'], ['/login', 'Log in'], ['/signup', 'Sign up']]
    : u.role === 'admin' ? [['/admin', 'Admin'], ['/find', 'Trucks']]
    : u.role === 'driver' ? [['/dashboard', 'My trips'], ['/loads', 'Loads'], ['/post-trip', 'Post a trip']]
    : [['/dashboard', 'My bookings'], ['/find', 'Find a truck'], ['/post-load', 'Post a load']];
  if (u) links.push(['/notifications', 'Alerts', cfg.unread], ['/account', 'Account']);
  nav.innerHTML = html`${links.map(([h, t, n]) => html`<a href="${h}" ${attr(h === location.pathname, 'aria-current="page"')}>${t}${n ? html`<span class="dot">${n}</span>` : ''}</a>`)}`;
}
async function refreshConfig() {
  cfg = await api('GET', '/config');
  drawNav();
}

/** Wire a form: collects fields, blocks double sends, shows errors in place. */
function onSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.submitter ?? form.querySelector('button');
    const err = form.querySelector('.err');
    if (err) err.textContent = '';
    const data = Object.fromEntries(new FormData(form));
    for (const c of form.querySelectorAll('input[type=checkbox]')) data[c.name] = c.checked;
    btn.disabled = true;
    try { await fn(data); } catch (x) {
      if (err) { err.textContent = x.message; err.scrollIntoView({ block: 'nearest' }); } else toast(x.message);
    } finally { btn.disabled = false; }
  });
}
function onClick(selector, fn) {
  for (const b of main.querySelectorAll(selector)) b.addEventListener('click', async () => {
    if (b.dataset.sure && !confirm(b.dataset.sure)) return;
    b.disabled = true;
    try { await fn(b); } catch (e) { toast(e.message); } finally { b.disabled = false; }
  });
}
function go(path, replace) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  return render();
}
function requireRole(...roles) {
  if (!cfg.user) { go('/login?next=' + encodeURIComponent(location.pathname + location.search), true); return false; }
  if (roles.length && !roles.includes(cfg.user.role)) {
    show(html`<div class="empty"><h1>Not available on this account</h1><p>This page is for ${roles.includes('driver') ? 'drivers' : roles.includes('admin') ? 'the Komawa team' : 'people sending goods'}. <a href="/dashboard">Go to your dashboard</a></p></div>`);
    return false;
  }
  return true;
}
const nextPath = () => { const n = params.get('next'); return n && /^\/(?![/\\])/.test(n) ? n : cfg.user.role === 'admin' ? '/admin' : '/dashboard'; };

const cargoFields = (v = {}) => html`
  <div class="two"><label>What are you sending?<input id="goods" name="goods" required maxlength="100" value="${v.goods ?? ''}" placeholder="Bags of rice"></label>
  <label>Weight in tonnes<input id="tonnes" name="tonnes" type="number" inputmode="decimal" required min="0.1" max="60" step="0.1" value="${v.tonnes ?? ''}"></label></div>
  <label>Pickup address<input id="pickup_address" name="pickup_address" required maxlength="200" autocomplete="off"><span class="hint">Drivers see this only after you pay.</span></label>
  <label>Delivery address<input id="drop_address" name="drop_address" required maxlength="200" autocomplete="off"></label>
  <div class="two"><label>Receiver's name<input id="receiver_name" name="receiver_name" required maxlength="80" autocomplete="off"></label>
  <label>Receiver's phone<input id="receiver_phone" name="receiver_phone" type="tel" required autocomplete="off" placeholder="0803 123 4567"></label></div>`;
const truckFields = (u = {}) => html`
  <div class="two"><label>Truck type<select id="truck_type" name="truck_type" required><option value="">Choose</option>${cfg.trucks.map((t) => html`<option ${attr(t === u.truck_type, 'selected')}>${t}</option>`)}</select></label>
  <label>Most it can carry, in tonnes<input id="capacity_t" name="capacity_t" type="number" inputmode="decimal" min="0.5" max="60" step="0.5" required value="${u.capacity_t ?? ''}"></label></div>
  <div class="two"><label>Plate number<input id="plate" name="plate" required maxlength="12" value="${u.plate ?? ''}" placeholder="KAN-123XY"></label>
  <label>Driver's licence number<input id="licence_no" name="licence_no" required maxlength="20" value="${u.licence_no ?? ''}"></label></div>`;

const pages = {
  async find() {
    const q = Object.fromEntries(params);
    const search = new URLSearchParams(Object.entries(q).filter(([, v]) => v));
    let out = null, error = '';
    try { out = await api('GET', '/search?' + search); } catch (e) { error = e.message; }
    show(html`<h1>Find a truck</h1>
      <form class="finder" id="finder"><label>Pick up in<select name="from" id="from">${cities(q.from, 'Any city')}</select></label><label>Deliver to<select name="to" id="to">${cities(q.to, 'Any city')}</select></label>
      <label>Ready from<input type="date" name="date" id="date" min="${cfg.today}" value="${q.date ?? ''}"></label><label>Tonnes<input type="number" inputmode="decimal" min="0.1" max="60" step="0.1" name="tonnes" id="tonnes" value="${q.tonnes ?? ''}"></label><button>Search</button></form>
      ${error ? html`<p class="err">${error}</p>` : ''}
      ${out && !out.total ? html`<div class="empty"><h2>No truck fits this yet</h2><p>Post your load and we'll tell every driver whose trip fits, now and as new trips come in.</p><p><a class="btn" href="/post-load?${search}">Post this load</a></p></div>` : ''}
      ${out?.total ? html`<p class="mute">${out.total === 1 ? '1 trip' : out.total + ' trips'}${q.date ? ' leaving within a week of your date' : ''}${out.total > out.legs.length ? `, showing the first ${out.legs.length}` : ''}${cfg.demo ? '. Includes sample trips for testing' : ''}</p>
      <div class="list">${out.legs.map((l) => html`<article class="item"><div><h3>${l.origin} to ${l.destination}</h3>
        <p>Leaves ${day(l.depart_date)}. ${l.truck_type}, ${l.left_t}t free${l.part_loads ? '' : ', full truck only'}</p>
        <p class="mute small">${l.driver.name}, ${stars(l.driver)}, ${trips(l.driver.jobs)}</p>
        ${l.exact || !(q.from && q.to) ? '' : html`<p><span class="tag go">${l.detour > 10 ? `Passes your route, about ${l.detour} km extra` : 'Passes your route'}</span></p>`}</div>
        <div class="side"><p class="price num">${naira(l.ask)}</p><p class="mute small">${!l.part_loads || !q.tonnes ? 'for all the space' : `for ${q.tonnes}t`}</p>
        ${!cfg.user || cfg.user.role === 'shipper' ? html`<a class="btn" style="margin-top:8px" href="/book/${l.id}?${search}">Book</a>` : ''}</div></article>`)}</div>` : ''}`);
    onSubmit(document.getElementById('finder'), (d) => go('/find?' + new URLSearchParams(Object.entries(d).filter(([k, v]) => typeof v === 'string' && v))));
  },

  async book(legId) {
    const leg = await api('GET', '/legs/' + legId);
    const q = Object.fromEntries(params);
    const loadId = q.load;
    const load = loadId && cfg.user?.role === 'shipper' ? (await api('GET', '/my/loads')).find((x) => x.id === Number(loadId) && x.status === 'open') : null;
    const rate = cfg.plans[cfg.user?.plan ?? 'standard'].feeRate;
    show(html`<h1>${leg.origin} to ${leg.destination}</h1><div class="split"><div>
      ${cfg.user?.role === 'shipper' ? html`<form class="stack" id="f">
        ${load ? html`<div class="note"><p><strong>${load.goods}, ${load.tonnes}t</strong><br>${load.origin} to ${load.destination}. We'll use the details from the load you posted.</p></div>` : html`
        <fieldset><legend>Your goods</legend><div class="two"><label>Pick up in<select name="origin" id="origin" required>${cities(q.from || leg.origin)}</select></label><label>Deliver to<select name="destination" id="destination" required>${cities(q.to || leg.destination)}</select></label></div>${cargoFields({ tonnes: q.tonnes })}</fieldset>`}
        <fieldset><legend>Price</legend><label>Your offer in naira<input name="price" id="price" type="number" inputmode="numeric" min="1000" step="1"><span class="hint" id="askhint"></span></label></fieldset>
        <p class="err" role="alert"></p><button>Send request</button><p class="mute small">You pay only after the driver accepts.</p></form>`
      : cfg.user ? html`<div class="empty"><p>Only accounts that send goods can book trucks.</p></div>`
      : html`<div class="empty"><h2>Log in to book this truck</h2><p>It takes a minute to open an account.</p><div class="row"><a class="btn" href="/signup?role=shipper&next=${encodeURIComponent(location.pathname + location.search)}">Sign up</a><a class="btn alt" href="/login?next=${encodeURIComponent(location.pathname + location.search)}">Log in</a></div></div>`}</div>
      <aside><div class="panel"><dl class="kv"><dt>Leaves</dt><dd>${day(leg.depart_date)}</dd><dt>Truck</dt><dd>${leg.truck_type}</dd><dt>Free space</dt><dd>${leg.left_t} of ${leg.capacity_t} tonnes</dd><dt>Full truck</dt><dd>${naira(leg.price)}</dd><dt>Part loads</dt><dd>${leg.part_loads ? 'Yes' : 'No, full truck only'}</dd><dt>Distance</dt><dd>About ${leg.km.toLocaleString()} km</dd><dt>Driver</dt><dd>${leg.driver.name}</dd><dt>Rating</dt><dd>${stars(leg.driver)}</dd>${leg.notes ? html`<dt>Notes</dt><dd>${leg.notes}</dd>` : ''}</dl></div>
      <div class="panel" id="sum"></div></aside></div>`);
    const form = document.getElementById('f');
    const quote = () => {
      const t = load?.tonnes ?? Number(form?.tonnes.value || q.tonnes || 0);
      const whole = !leg.part_loads || t >= leg.capacity_t;
      const ask = !t && leg.part_loads ? 0 : whole ? leg.price : Math.ceil((leg.price * t) / leg.capacity_t / 100) * 100;
      const price = Number(form?.price.value) || ask;
      if (form) {
        document.getElementById('askhint').textContent = ask ? `The driver asks ${naira(ask)}. Leave this empty to accept that price.` : 'Enter the weight to see the driver\'s price.';
      }
      document.getElementById('sum').innerHTML = price
        ? html`<dl class="sum num"><div><dt>Driver's price</dt><dd>${naira(price)}</dd></div><div><dt>Komawa fee (${rate * 100}%)</dt><dd>${naira(price * rate)}</dd></div><div class="tot"><dt>You pay</dt><dd>${naira(price + Math.round(price * rate))}</dd></div></dl>`
        : html`<p style="margin:0">Enter the weight to see what you'll pay.</p>`;
    };
    quote();
    if (!form) return;
    form.addEventListener('input', quote);
    onSubmit(form, async (d) => {
      const { id } = await api('POST', '/bookings', { ...d, leg_id: leg.id, load_id: load?.id });
      toast('Request sent to the driver');
      await go('/bookings/' + id);
    });
  },

  async login() {
    if (cfg.user) return go(nextPath(), true);
    show(html`<div class="narrow"><h1>Log in</h1><form class="stack" id="f"><label>Phone number<input id="phone" name="phone" type="tel" autocomplete="username" required></label><label>Password<input id="password" name="password" type="password" autocomplete="current-password" required></label><p class="err" role="alert"></p><button>Log in</button></form>
      <p style="margin-top:24px">New here? <a href="/signup?${params}">Sign up</a></p></div>`);
    onSubmit(document.getElementById('f'), async (d) => {
      await api('POST', '/login', d);
      await refreshConfig();
      await go(nextPath(), true);
    });
  },

  async signup() {
    if (cfg.user) return go(nextPath(), true);
    const role = params.get('role');
    if (role !== 'driver' && role !== 'shipper') {
      const link = (r) => { const p = new URLSearchParams(params); p.set('role', r); return '/signup?' + p; };
      show(html`<div class="narrow"><h1>What do you want to do?</h1><div class="row"><a class="btn" href="${link('shipper')}">Send goods</a><a class="btn alt" href="${link('driver')}">Find loads for my truck</a></div><p style="margin-top:24px">Have an account? <a href="/login?${params}">Log in</a></p></div>`);
      return;
    }
    const driver = role === 'driver';
    show(html`<div class="narrow"><h1>${driver ? 'Join as a driver' : 'Open an account to send goods'}</h1><form class="stack" id="f">
      <label>Full name<input id="name" name="name" autocomplete="name" required minlength="3" maxlength="80">${driver ? html`<span class="hint">As it appears on your licence.</span>` : ''}</label>
      <label>Phone number<input id="phone" name="phone" type="tel" autocomplete="tel" required placeholder="0803 123 4567"></label>
      ${driver ? truckFields() : html`<label>Email<input id="email" name="email" type="email" autocomplete="email" required><span class="hint">Your payment receipts go here.</span></label><label>Business name (optional)<input id="company" name="company" autocomplete="organization" maxlength="100"></label>`}
      <label>Password<input id="password" name="password" type="password" autocomplete="new-password" required minlength="8"><span class="hint">At least 8 characters.</span></label>
      <p class="err" role="alert"></p><button>Create account</button></form><p style="margin-top:24px">Have an account? <a href="/login?${params}">Log in</a></p></div>`);
    onSubmit(document.getElementById('f'), async (d) => {
      await api('POST', '/signup', { ...d, role });
      if (!driver && params.get('plan') === 'business') await api('POST', '/account/plan', {});
      await refreshConfig();
      await go(nextPath(), true);
    });
  },

  async dashboard() {
    if (!requireRole()) return;
    if (cfg.user.role === 'admin') return go('/admin', true);
    const driver = cfg.user.role === 'driver';
    const [bookings, mine] = await Promise.all([api('GET', '/bookings'), api('GET', driver ? '/my/legs' : '/my/loads')]);
    const myTurn = (b) => (b.status === 'requested' && b.initiated_by !== cfg.user.role) || (driver ? ['paid', 'in_transit'].includes(b.status) : b.status === 'accepted');
    const todo = bookings.filter(myTurn);
    const rest = bookings.filter((b) => !myTurn(b));
    const label = (b) => (b.status === 'requested' && myTurn(b) ? 'Answer' : b.status === 'accepted' && !driver ? 'Pay' : 'Open');
    const row = (b) => html`<article class="item"><div><h3>${b.origin} to ${b.destination}</h3><p>${b.goods}, ${b.tonnes}t. Leaves ${day(b.depart_date)}</p><p>${tag(b.status)}</p></div><div class="side"><p class="price num">${naira(driver ? b.price : b.total)}</p><a class="btn ${myTurn(b) ? '' : 'alt'}" style="margin-top:8px" href="/bookings/${b.id}">${label(b)}</a></div></article>`;
    const legRow = (l) => html`<article class="item"><div><h3>${l.origin} to ${l.destination}</h3><p>Leaves ${day(l.depart_date)}. ${l.left_t} of ${l.capacity_t}t free, ${naira(l.price)} for the full truck</p>
      ${l.past ? html`<p><span class="tag">Date passed</span></p>` : l.matches ? html`<p><a href="/loads">${l.matches === 1 ? '1 load fits' : l.matches + ' loads fit'} this trip</a></p>` : ''}</div>
      <div class="side row">${l.past ? '' : html`<a class="btn alt" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`My truck is going ${l.origin} to ${l.destination} on ${day(l.depart_date)}. ${l.left_t} tonnes free. Book here: ${location.origin}/book/${l.id}`)}">Share on WhatsApp</a>`}
      <button class="link" data-leg="${l.id}" data-sure="Remove this trip? Waiting requests will be declined.">Remove</button></div></article>`;
    const loadRow = (l) => html`<article class="item"><div><h3>${l.goods}, ${l.tonnes}t</h3><p>${l.origin} to ${l.destination}, pickup ${day(l.ready_date)} to ${day(l.latest_date)}</p>
      ${l.status === 'matched' ? html`<p><span class="tag good">Truck found</span></p>` : l.trucks.length ? l.trucks.map((t) => html`<p><a href="/book/${t.id}?load=${l.id}">${t.origin} to ${t.destination}, ${day(t.depart_date)}, ${naira(t.ask)}</a></p>`) : html`<p class="mute">No truck fits yet. We'll tell you when one does.</p>`}</div>
      <div class="side">${l.status === 'open' ? html`<button class="link" data-load="${l.id}" data-sure="Remove this load?">Remove</button>` : ''}</div></article>`;
    show(html`<div class="headrow"><h1>${driver ? 'My trips' : 'My bookings'}</h1><div class="row">${driver ? html`<a class="btn" href="/post-trip">Post a trip</a>` : html`${cfg.user.plan === 'business' && bookings.length ? html`<button class="alt" id="csv">Download</button>` : ''}<a class="btn" href="/find">Find a truck</a>`}</div></div>
      ${driver && cfg.user.verification === 'pending' ? html`<div class="note warn"><p><strong>We're checking your licence and plate number.</strong> You can post trips now. They will show in search once you're approved.</p></div>` : ''}
      ${driver && cfg.user.verification === 'rejected' ? html`<div class="note warn"><p><strong>We couldn't verify your details.</strong> <a href="/account">Check your licence and plate number</a>, then save them again.</p></div>` : ''}
      ${driver && !cfg.user.bank_account ? html`<div class="note"><p><a href="/account">Add your bank account</a> so we can pay you after delivery.</p></div>` : ''}
      ${todo.length ? html`<section class="block"><h2>Needs your attention</h2><div class="list">${todo.map(row)}</div></section>` : ''}
      <section class="block"><h2>${driver ? 'Posted trips' : 'Posted loads'}</h2>${mine.length ? html`<div class="list">${mine.map(driver ? legRow : loadRow)}</div>` : html`<div class="empty"><p>${driver ? html`You have no trips posted. <a href="/post-trip">Post where you're going</a> and when you'll be back.` : html`You have no loads posted. <a href="/post-load">Post one</a> and drivers on that route will be told.`}</p></div>`}</section>
      ${rest.length ? html`<section class="block"><h2>${driver ? 'Bookings' : 'All other bookings'}</h2><div class="list">${rest.map(row)}</div></section>` : ''}`);
    onClick('[data-leg]', async (b) => { await api('POST', `/legs/${b.dataset.leg}/cancel`, {}); await render(); toast('Trip removed'); });
    onClick('[data-load]', async (b) => { await api('POST', `/loads/${b.dataset.load}/cancel`, {}); await render(); toast('Load removed'); });
    onClick('#csv', () => {
      const cols = ['ref', 'created_at', 'depart_date', 'origin', 'destination', 'goods', 'tonnes', 'price', 'fee', 'total', 'status'];
      // Quote every cell, and stop spreadsheets running text as a formula.
      const cell = (v) => '"' + String(v ?? '').replace(/^[=+\-@\t\r]/, "'$&").replaceAll('"', '""') + '"';
      const csv = '\ufeff' + [cols, ...bookings.map((b) => cols.map((c) => b[c]))].map((r) => r.map(cell).join(',')).join('\r\n');
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `bookings-${cfg.today}.csv` });
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  },

  async 'post-trip'() {
    if (!requireRole('driver')) return;
    const u = cfg.user;
    show(html`<div class="narrow"><h1>Post a trip</h1><form class="stack" id="f">
      <fieldset><legend>Where are you going?</legend><div class="two"><label>Leaving from<select name="origin" id="origin" required>${cities()}</select></label><label>Going to<select name="destination" id="destination" required>${cities()}</select></label></div>
      <label>Leaving on<input type="date" name="leave_date" id="leave_date" required min="${cfg.today}" max="${addDays(cfg.today, 180)}"></label>
      <label class="check"><input type="checkbox" name="outbound_open" id="outbound_open"><span>I still have space on the way there<span class="hint">Leave this off if the truck is already loaded for that trip.</span></span></label>
      <label id="outp" hidden>Price for the full truck going, in naira<input type="number" inputmode="numeric" name="outbound_price" id="outbound_price" min="1000" step="1"></label></fieldset>
      <fieldset><legend id="backtitle">Coming back</legend><div class="two"><label>Coming back on<input type="date" name="return_date" id="return_date" min="${cfg.today}" max="${addDays(cfg.today, 180)}"></label>
      <label>Price for the full truck back, in naira<input type="number" inputmode="numeric" name="return_price" id="return_price" min="1000" step="1"></label></div></fieldset>
      <fieldset><legend>Your truck</legend><label>Space in tonnes<input type="number" inputmode="decimal" name="capacity_t" id="capacity_t" min="0.5" max="60" step="0.5" required value="${u.capacity_t}"></label>
      <label class="check"><input type="checkbox" name="part_loads" id="part_loads" checked><span>Accept part loads<span class="hint">Each cargo owner pays for the share they use.</span></span></label>
      <label>Notes (optional)<textarea name="notes" id="notes" maxlength="300" placeholder="I can pick up from Mile 12 market"></textarea></label></fieldset>
      <p class="err" role="alert"></p><button>Post trip</button></form></div>`);
    const f = document.getElementById('f');
    const sync = () => {
      const open = f.outbound_open.checked;
      document.getElementById('outp').hidden = !open;
      f.outbound_price.required = open;
      f.return_date.required = !open;
      f.return_price.required = Boolean(f.return_date.value);
      f.return_date.min = f.leave_date.value || cfg.today;
      document.getElementById('backtitle').textContent = f.origin.value && f.destination.value ? `Coming back, ${f.destination.value} to ${f.origin.value}` : 'Coming back';
    };
    f.addEventListener('input', sync);
    sync();
    onSubmit(f, async (d) => {
      const r = await api('POST', '/trips', d);
      await go('/dashboard');
      toast(r.matches ? `Trip posted. ${r.matches === 1 ? '1 load fits' : r.matches + ' loads fit'} it` : 'Trip posted');
    });
  },

  async 'post-load'() {
    if (!requireRole('shipper')) return;
    const q = Object.fromEntries(params);
    const ready = q.date || cfg.today;
    show(html`<div class="narrow"><h1>Post a load</h1><form class="stack" id="f">
      <fieldset><legend>Route and dates</legend><div class="two"><label>Pick up in<select name="origin" id="origin" required>${cities(q.from)}</select></label><label>Deliver to<select name="destination" id="destination" required>${cities(q.to)}</select></label></div>
      <div class="two"><label>Ready from<input type="date" name="ready_date" id="ready_date" required min="${cfg.today}" value="${ready}"></label><label>Latest pickup<input type="date" name="latest_date" id="latest_date" required min="${cfg.today}" value="${addDays(ready, 7)}"></label></div></fieldset>
      <fieldset><legend>Your goods</legend>${cargoFields({ tonnes: q.tonnes })}<label>Budget in naira (optional)<input type="number" inputmode="numeric" name="budget" id="budget" min="1000" step="1"><span class="hint">Drivers see this and can offer their own price.</span></label></fieldset>
      <p class="err" role="alert"></p><button>Post load</button></form></div>`);
    onSubmit(document.getElementById('f'), async (d) => {
      const r = await api('POST', '/loads', d);
      await go('/dashboard');
      toast(r.matches ? `Load posted. We told ${r.matches === 1 ? '1 driver' : r.matches + ' drivers'}` : "Load posted. We'll tell you when a truck fits");
    });
  },

  async loads() {
    if (!requireRole('driver')) return;
    const list = await api('GET', '/loads');
    const verified = cfg.user.verification === 'verified';
    show(html`<div class="headrow"><h1>Loads looking for a truck</h1><a class="btn" href="/post-trip">Post a trip</a></div>
      ${verified ? '' : html`<div class="note warn"><p>You can send offers once we've verified your licence and plate number.</p></div>`}
      ${list.length ? html`<div class="list">${list.map((l) => html`<article class="item"><div><h3>${l.origin} to ${l.destination}</h3><p>${l.goods}, ${l.tonnes}t, about ${l.km.toLocaleString()} km</p><p class="mute">Pickup ${day(l.ready_date)} to ${day(l.latest_date)}${l.budget ? `. Budget ${naira(l.budget)}` : ''}</p></div>
        <div class="side">${l.offered ? html`<span class="tag wait">Offer sent</span>` : !l.legs.length ? html`<p class="mute small">None of your trips fit this</p>` : !verified ? html`<span class="tag good">Fits your trip</span>` : html`
          <form class="stack offer" data-id="${l.id}" style="gap:10px;text-align:left;max-width:300px"><label>Your trip<select name="leg_id" id="leg-${l.id}">${l.legs.map((t) => html`<option value="${t.id}" data-ask="${t.ask}">${day(t.depart_date)}, ${t.origin} to ${t.destination}</option>`)}</select></label><label>Your price in naira<input name="price" id="price-${l.id}" type="number" inputmode="numeric" min="1000" step="1" required value="${l.legs[0].ask}"></label><p class="err" role="alert"></p><button>Send offer</button></form>`}</div></article>`)}</div>`
      : html`<div class="empty"><h2>No loads are waiting right now</h2><p>Post your next trip and we'll tell you as soon as a load fits it.</p></div>`}`);
    for (const f of main.querySelectorAll('.offer')) {
      f.leg_id.addEventListener('change', () => { f.price.value = f.leg_id.selectedOptions[0].dataset.ask; });
      onSubmit(f, async (d) => { await api('POST', `/loads/${f.dataset.id}/offer`, d); await render(); toast('Offer sent'); });
    }
  },

  async bookings(id) {
    if (!requireRole()) return;
    const b = await api('GET', '/bookings/' + id);
    const driver = b.viewer === 'driver';
    const admin = b.viewer === 'admin';
    const mine = !admin && b.initiated_by !== b.viewer;
    const act = (name, text, cls = '', sure = '') => html`<button class="${cls}" data-act="${name}" data-sure="${sure}">${text}</button>`;
    let next = '';
    if (admin) next = '';
    else if (b.status === 'requested') next = mine ? html`<p>${driver ? `The cargo owner offers you ${naira(b.price)}.` : `The driver offers to carry this for ${naira(b.price)}. With our fee you pay ${naira(b.total)}.`}</p><div class="row">${act('accept', 'Accept')}${act('decline', 'Decline', 'alt', 'Decline this?')}</div>` : html`<p>Waiting for the ${driver ? 'cargo owner' : 'driver'} to answer.</p>`;
    else if (b.status === 'accepted') next = driver ? html`<p>Waiting for payment. Don't load until this says paid.</p>` : html`<p>Pay by ${when(new Date(Date.parse(b.accepted_at) + cfg.paymentWindowHours * 36e5))} to keep this truck.</p>${act('pay', `Pay ${naira(b.total)}`)}`;
    else if (b.status === 'paid') next = driver ? html`<p>Collect the goods from ${b.pickup_address}, ${b.origin}.</p>${act('pickup', 'Goods are loaded', '', 'Confirm that the goods are on your truck?')}` : html`<p>Call the driver to arrange pickup. Send the delivery code to your receiver.</p>`;
    else if (b.status === 'in_transit') next = driver ? html`<form class="stack" id="deliver"><label>Code from the receiver<input id="code" name="code" inputmode="numeric" autocomplete="off" required pattern="[0-9]{6}" maxlength="6"><span class="hint">Ask for it once the goods are off the truck.</span></label><p class="err" role="alert"></p><button>Confirm delivery</button></form>` : html`<p>Your goods are on the road. The receiver gives the driver the code on arrival.</p>`;
    else if (b.status === 'disputed') next = html`<p>Our team is looking into this. No money moves until it's settled.</p><p class="mute">${b.dispute_reason}</p>`;
    else if (b.status === 'delivered') next = driver ? html`<p>${b.payout === 'paid' ? `We've sent ${naira(b.price)} to your bank.` : `${naira(b.price)} is due to you.`} ${cfg.user.bank_account ? '' : html`<a href="/account">Add your bank account</a> to receive it.`}</p>`
      : b.rating ? html`<p>You rated this trip ${b.rating.stars} out of 5.</p>` : html`<form class="stack" id="rate"><fieldset><legend>How was the driver?</legend><div class="stars">${[1, 2, 3, 4, 5].map((n) => html`<label><input type="radio" name="stars" value="${n}" required aria-label="${n} out of 5"><span>${n}</span></label>`)}</div></fieldset><label>Comment (optional)<input name="comment" id="comment" maxlength="500"></label><p class="err" role="alert"></p><button>Send rating</button></form>`;
    if (b.refund !== 'none' && !driver) next = html`${next}<p>${b.refund === 'paid' ? 'Your refund has been sent.' : `Your refund of ${naira(b.total)} is being processed.`}</p>`;
    const canCancel = !admin && ['requested', 'accepted', 'paid'].includes(b.status) && !(b.status === 'requested' && mine);
    const canReport = !admin && (['paid', 'in_transit'].includes(b.status) || (!driver && b.status === 'delivered' && b.payout === 'due'));
    show(html`<div class="headrow"><div><h1>${b.origin} to ${b.destination}</h1><p style="margin:8px 0 0">${tag(b.status)} <span class="mute">${b.ref}</span></p></div></div><div class="split"><div>
      ${next ? html`<section class="block panel">${next}</section>` : ''}
      ${b.delivery_code && !['delivered', 'expired'].includes(b.status) ? html`<section class="block"><h2>Delivery code</h2><p class="code num">${b.delivery_code}</p><p>Give this to ${b.receiver_name} only. The driver needs it to get paid, so hand it over after the goods arrive.</p></section>` : ''}
      ${b.contact ? html`<section class="block"><h2>${driver ? 'Cargo owner' : 'Driver'}</h2><p><strong>${b.contact.name}</strong>${driver ? (b.contact.company ? `, ${b.contact.company}` : '') : `, plate ${b.contact.plate}`}</p><a class="btn alt" href="tel:${b.contact.phone}">Call ${localPhone(b.contact.phone)}</a></section>` : ''}
      <section class="block"><h2>What has happened</h2><ol class="log">${b.events.map((e) => html`<li>${e.text}<br><span class="mute small">${when(e.at)}</span></li>`)}</ol></section>
      ${canReport ? html`<details><summary>Report a problem</summary><form class="stack" id="dispute" style="padding-bottom:20px"><label>What went wrong?<textarea name="reason" id="reason" required minlength="10" maxlength="1000"></textarea></label><p class="err" role="alert"></p><button class="alt">Send report</button></form></details>` : ''}
      ${canCancel ? act('cancel', 'Cancel booking', 'link', b.status === 'paid' ? 'Cancel this paid booking? The cargo owner gets a full refund.' : 'Cancel this booking?') : ''}</div>
      <aside><div class="panel"><dl class="kv"><dt>Goods</dt><dd>${b.goods}</dd><dt>Weight</dt><dd>${b.tonnes} tonnes</dd><dt>Leaves</dt><dd>${day(b.depart_date)}</dd><dt>Truck</dt><dd>${b.truck_type}</dd><dt>Driver</dt><dd>${b.driver.name}, ${stars(b.driver)}</dd>
      ${b.pickup_address ? html`<dt>Pickup</dt><dd>${b.pickup_address}, ${b.origin}</dd><dt>Delivery</dt><dd>${b.drop_address}, ${b.destination}</dd><dt>Receiver</dt><dd>${b.receiver_name}, ${localPhone(b.receiver_phone)}</dd>` : html`<dt>Addresses</dt><dd>Shown after payment</dd>`}</dl></div>
      <div class="panel"><dl class="sum num">${driver ? html`<div class="tot" style="border:0;padding:0"><dt>You earn</dt><dd>${naira(b.price)}</dd></div>` : html`<div><dt>Driver's price</dt><dd>${naira(b.price)}</dd></div><div><dt>Komawa fee</dt><dd>${naira(b.fee)}</dd></div><div class="tot"><dt>Total</dt><dd>${naira(b.total)}</dd></div>`}</dl></div></aside></div>`);
    onClick('[data-act]', async (el) => {
      const r = await api('POST', `/bookings/${id}/${el.dataset.act}`, {});
      if (el.dataset.act !== 'pay') return render();
      if (r.url.startsWith('/')) return go(r.url);
      location.href = r.url;
    });
    for (const [name, msg] of [['deliver', 'Delivery confirmed'], ['rate', 'Thank you'], ['dispute', 'Report sent']]) {
      const f = document.getElementById(name);
      if (f) onSubmit(f, async (d) => { await api('POST', `/bookings/${id}/${name}`, d); await render(); toast(msg); });
    }
  },

  async checkout(reference) {
    if (!requireRole('shipper')) return;
    const p = await api('GET', '/payments/' + reference);
    show(html`<div class="narrow"><h1>Test payment</h1><div class="note warn"><p>Paystack is not connected, so this page stands in for it. No money moves.</p></div><div class="panel"><dl class="sum num"><div><dt>${p.origin} to ${p.destination}</dt><dd>${naira(p.price)}</dd></div><div><dt>Komawa fee</dt><dd>${naira(p.fee)}</dd></div><div class="tot"><dt>Total</dt><dd>${naira(p.amount)}</dd></div></dl></div>
      <div class="row" style="margin-top:22px"><button id="ok">Complete test payment</button><a class="btn alt" href="/bookings/${p.booking_id}">Go back</a></div></div>`);
    onClick('#ok', async () => { const r = await api('POST', `/payments/${reference}/simulate`, {}); await go('/bookings/' + r.booking_id, true); toast('Test payment complete'); });
  },
  async payment() {
    if (!requireRole('shipper')) return;
    show(html`<p>Checking your payment…</p>`);
    try {
      const r = await api('POST', `/payments/${encodeURIComponent(params.get('reference') ?? '')}/verify`, {});
      await go('/bookings/' + r.booking_id, true);
    } catch (e) { show(html`<div class="empty"><h1>We couldn't confirm your payment</h1><p>${e.message}</p><p><a class="btn" href="/dashboard">Go to my bookings</a></p></div>`); }
  },

  async notifications() {
    if (!requireRole()) return;
    const list = await api('GET', '/notifications');
    cfg.unread = 0;
    drawNav();
    show(html`<div class="narrow"><h1>Alerts</h1>${list.length ? html`<ol class="log">${list.map((n) => html`<li><a href="${n.link}">${n.read ? n.text : html`<strong>${n.text}</strong>`}</a><br><span class="mute small">${when(n.at)}</span></li>`)}</ol>` : html`<div class="empty"><p>Nothing yet. Requests, offers and matching trips will show up here.</p></div>`}</div>`);
  },

  async account() {
    if (!requireRole()) return;
    const u = cfg.user;
    const driver = u.role === 'driver';
    const biz = cfg.plans.business;
    show(html`<div class="narrow"><h1>Account</h1><form class="stack" id="f"><fieldset><legend>Your details</legend><label>Full name<input id="name" name="name" required minlength="3" maxlength="80" value="${u.name}"></label><label>Phone number<input id="phone" value="${localPhone(u.phone)}" disabled></label>
      <label>Email${driver ? ' (optional)' : ''}<input id="email" name="email" type="email" ${attr(u.role === 'shipper', 'required')} value="${u.email ?? ''}"></label><label>Business name (optional)<input id="company" name="company" maxlength="100" value="${u.company ?? ''}"></label></fieldset>
      ${driver ? html`<fieldset><legend>Your truck</legend>${truckFields(u)}<p class="mute small" style="margin:0">Changing your name, truck, plate or licence means we check them again.</p></fieldset>
      <fieldset><legend>Where we pay you</legend><div class="two"><label>Bank<input id="bank_name" name="bank_name" maxlength="60" value="${u.bank_name ?? ''}"></label><label>Account number<input id="bank_account" name="bank_account" inputmode="numeric" pattern="[0-9]{10}" maxlength="10" value="${u.bank_account ?? ''}"></label></div><label>Account name<input id="bank_account_name" name="bank_account_name" maxlength="100" value="${u.bank_account_name ?? ''}"></label></fieldset>` : ''}
      <p class="err" role="alert"></p><button>Save</button></form>
      ${u.role === 'shipper' ? html`<section class="block" style="margin-top:44px"><h2>Your plan</h2><p>You're on ${cfg.plans[u.plan].name}, with a ${cfg.plans[u.plan].feeRate * 100}% fee per booking.</p>${u.plan === 'business' ? '' : u.plan_requested ? html`<p>We've received your request for Business and will contact you.</p>` : html`<p>Business costs ${naira(biz.monthly)} a month and lowers the fee to ${biz.feeRate * 100}%.</p><button class="alt" id="biz">Ask for Business</button>`}</section>` : ''}
      <section class="block" style="margin-top:44px"><h2>Change password</h2><form class="stack" id="pw"><div class="two"><label>Current password<input id="current" name="current" type="password" autocomplete="current-password" required></label><label>New password<input id="next" name="next" type="password" autocomplete="new-password" minlength="8" required></label></div><p class="err" role="alert"></p><button class="alt">Change password</button></form></section>
      <button class="link" id="out">Log out</button></div>`);
    onSubmit(document.getElementById('f'), async (d) => { await api('PUT', '/account', d); await refreshConfig(); toast('Saved'); });
    onSubmit(document.getElementById('pw'), async (d) => { await api('POST', '/account/password', d); await render(); toast('Password changed'); });
    onClick('#biz', async () => { await api('POST', '/account/plan', {}); await refreshConfig(); await render(); });
    onClick('#out', async () => { await api('POST', '/logout', {}); location.href = '/'; });
  },

  async admin() {
    if (!requireRole('admin')) return;
    const d = await api('GET', '/admin/overview');
    const block = (title, items, row, none) => html`<section class="block"><h2>${title}</h2>${items.length ? html`<div class="list">${items.map(row)}</div>` : html`<p class="mute">${none}</p>`}</section>`;
    const btn = (path, body, text, cls = '', sure = '') => html`<button class="${cls}" data-post="${path}" data-body="${JSON.stringify(body)}" data-sure="${sure}">${text}</button>`;
    const item = (title, lines, side) => html`<article class="item"><div><h3>${title}</h3>${lines.map((l) => html`<p>${l}</p>`)}</div><div class="side row">${side}</div></article>`;
    const people = (b) => `Driver ${b.driver_name} ${localPhone(b.driver_phone)}. Cargo owner ${b.shipper_name} ${localPhone(b.shipper_phone)}`;
    show(html`<h1>Admin</h1><dl class="stats num">${[['Verified drivers', d.stats.drivers], ['Cargo owners', d.stats.shippers], ['Open trips', d.stats.open_trips], ['Deliveries', d.stats.delivered], ['Paid for haulage', naira(d.stats.moved)], ['Fees earned', naira(d.stats.fees)]].map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
      ${block('Drivers to check', d.drivers, (x) => item(x.name, [`Licence ${x.licence_no}, plate ${x.plate}`, `${x.truck_type}, ${x.capacity_t}t, ${localPhone(x.phone)}`], html`${btn('drivers/' + x.id, { approve: true }, 'Approve')}${btn('drivers/' + x.id, { approve: false }, 'Reject', 'alt', 'Reject this driver?')}`), 'No drivers are waiting.')}
      ${block('Problems to settle', d.disputes, (b) => item(html`<a href="/bookings/${b.id}">${b.ref}</a>`, [b.dispute_reason, people(b)], html`${btn(`bookings/${b.id}/resolve`, { outcome: 'pay_driver' }, 'Pay driver', '', 'Settle this and pay the driver?')}${btn(`bookings/${b.id}/resolve`, { outcome: 'refund' }, 'Refund owner', 'alt', 'Settle this and refund the cargo owner?')}`), 'No open problems.')}
      ${block('Drivers to pay', d.payouts, (b) => item(`${naira(b.price)} to ${b.driver_name}`, [b.bank_account ? `${b.bank_name ?? 'Bank not given'}, ${b.bank_account}, ${b.bank_account_name ?? 'no account name'}` : `No bank account yet. Call ${localPhone(b.driver_phone)}`, html`<a href="/bookings/${b.id}">${b.ref}</a>`], btn(`bookings/${b.id}/money`, { kind: 'payout' }, 'Mark as paid', '', 'Have you sent this transfer?')), 'No payouts are due.')}
      ${block('Refunds to send', d.refunds, (b) => item(`${naira(b.total)} to ${b.shipper_name}`, [`Payment reference ${b.reference ?? 'none'}`, html`<a href="/bookings/${b.id}">${b.ref}</a>`], btn(`bookings/${b.id}/money`, { kind: 'refund' }, 'Mark as refunded', '', 'Have you sent this refund?')), 'No refunds are due.')}
      ${block('Business plan requests', d.plans, (x) => item(x.company || x.name, [`${x.name}, ${localPhone(x.phone)}, ${x.email ?? 'no email'}`], html`${btn('plans/' + x.id, { plan: 'business' }, 'Switch to Business')}${btn('plans/' + x.id, { plan: x.plan }, 'Dismiss', 'alt')}`), 'No requests.')}
      ${block('Latest bookings', d.recent, (b) => item(html`<a href="/bookings/${b.id}">${b.origin} to ${b.destination}</a>`, [`${b.goods}, ${b.tonnes}t. ${people(b)}`], html`${tag(b.status)} <span class="price num">${naira(b.total)}</span>`), 'No bookings yet.')}
      <section class="block narrow"><h2>Reset a password</h2><form class="stack" id="reset"><label>Account phone number<input id="phone" name="phone" type="tel" required><span class="hint">Call the person on this number first to be sure it's them.</span></label><p class="err" role="alert"></p><button class="alt">Create a temporary password</button><p id="temp" role="status"></p></form></section>`);
    onClick('[data-post]', async (b) => { await api('POST', '/admin/' + b.dataset.post, JSON.parse(b.dataset.body)); await render(); toast('Done'); });
    onSubmit(document.getElementById('reset'), async (x) => { document.getElementById('temp').textContent = 'Temporary password: ' + (await api('POST', '/admin/reset-password', x)).temporary; });
  },
};

const titles = { find: 'Find a truck', book: 'Book a truck', login: 'Log in', signup: 'Sign up', dashboard: 'Dashboard', 'post-trip': 'Post a trip', 'post-load': 'Post a load', loads: 'Loads', bookings: 'Booking', checkout: 'Test payment', payment: 'Payment', notifications: 'Alerts', account: 'Account', admin: 'Admin' };
let shown = '';
async function render() {
  params = new URLSearchParams(location.search);
  const [, page, arg] = location.pathname.split('/');
  const here = location.pathname + location.search;
  drawNav();
  document.title = (Object.hasOwn(titles, page) ? titles[page] : 'Page not found') + ' | Komawa';
  try {
    if (!Object.hasOwn(pages, page)) show(html`<div class="empty"><h1>Page not found</h1><p><a href="/">Go to the home page</a></p></div>`);
    else await pages[page](arg);
  } catch (e) {
    if (e.status === 401) { cfg.user = null; return go('/login?next=' + encodeURIComponent(here), true); }
    show(html`<div class="empty"><h1>${e.status === 404 ? 'Not available' : 'Something went wrong'}</h1><p>${e.message}</p><p><a class="btn" href="/find">Find a truck</a></p></div>`);
  }
  if (shown !== here) { if (shown) main.focus({ preventScroll: true }); scrollTo(0, 0); }
  shown = here;
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || a.target || e.ctrlKey || e.metaKey || e.shiftKey || e.button || a.origin !== location.origin || a.pathname === '/' || a.hash) return;
  e.preventDefault();
  go(a.pathname + a.search);
});
addEventListener('popstate', render);
// Keep the alert count fresh without disturbing the page.
setInterval(() => { if (cfg?.user && !document.hidden) refreshConfig().catch(() => {}); }, 30000);

try { await refreshConfig(); await render(); } catch (e) { show(html`<div class="empty"><h1>Can't load the page</h1><p>${e.message}</p></div>`); }
