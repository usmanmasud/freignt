import { api, cityOptions, day, html, naira } from './shared.js';
const $ = (id) => document.getElementById(id);

const cfg = await api('GET', '/config');
$('f-from').innerHTML = cityOptions(cfg.cities, '', 'Any city');
$('f-to').innerHTML = cityOptions(cfg.cities, '', 'Any city');
$('f-date').min = cfg.today;
if (cfg.user) {
  Object.assign($('navlogin'), { href: '/dashboard', textContent: 'Dashboard' });
  $('navjoin').hidden = true;
  $('navjoin').style.display = 'none';
}

$('c-from').innerHTML = cityOptions(cfg.cities, 'Lagos');
$('c-to').innerHTML = cityOptions(cfg.cities, 'Kano');
let turn = 0;
async function calc() {
  const [from, to, rate] = [$('c-from').value, $('c-to').value, Number($('c-rate').value)];
  if (!from || !to || from === to || !(rate > 0)) {
    $('c-save').textContent = '';
    $('c-both').textContent = $('c-one').textContent = '–';
    $('c-text').textContent = 'Choose two different cities and a rate.';
    return;
  }
  const mine = ++turn;
  const { km } = await api('GET', `/distance?${new URLSearchParams({ from, to })}`);
  if (mine !== turn) return;
  const one = km * rate * (1 + cfg.plans.standard.feeRate);
  $('c-save').textContent = naira(km * rate * 2 - one) + ' less';
  $('c-text').textContent = `${from} to ${to} is about ${km.toLocaleString()} km by road. This assumes the return driver charges the same rate for one direction.`;
  $('c-both').textContent = naira(km * rate * 2);
  $('c-one').textContent = naira(one);
}
for (const id of ['c-from', 'c-to', 'c-rate']) $(id).addEventListener('input', () => calc().catch((e) => { $('c-text').textContent = e.message; }));
calc();

try {
  const { legs } = await api('GET', '/search?direction=return');
  $('board').innerHTML = legs.length
    ? html`${legs.slice(0, 6).map((l) => html`<li><a href="/book/${l.id}"><span class="dim">${day(l.depart_date)}</span><span class="place">${l.origin} to ${l.destination}</span><span class="dim opt">${l.truck_type}</span><span class="dim opt">${l.left_t}t free</span><span class="cost num">${naira(l.ask)}</span></a></li>`)}`
    : html`<li><p>No return trips are posted right now. <a href="/post-load">Post your load</a> and drivers on your route will be told.</p></li>`;
  if (cfg.demo) $('board').insertAdjacentHTML('afterend', '<p class="small" style="margin:18px 0 0;color:#c9beb9">These are sample trips for testing.</p>');
} catch (e) { $('board').textContent = e.message; }
