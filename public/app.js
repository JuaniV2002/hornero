'use strict';
/* API contract this page codes against (the backend is built to match):
   a phone is in by its session cookie (email accounts) or by the house code it stores and sends as X-Hornero-Code;
   any 401 forgets the account on this phone and shows the gate. /api/me alone says it with 200 and nulls (a 401 is a console error on the landing).
   POST /api/login {email}             -> 200 {} for any valid email; 400, 429 or 502 with {error}.
   POST /api/login/verify {email, code} -> 200 {} and the session cookie (HttpOnly); 400 (wrong or expired) or 429 with {error}.
   POST /api/logout                    -> 200 {}.
   POST /api/account/delete {}         -> 200 {} and the session cookie dropped: the account and all it had are gone. 4xx or 5xx with {error} and nothing is.
   POST /api/feedback {text}           -> 200 {}: mailed to Hornero, kept nowhere. 400, 429 (5 a day) or 502 with {error}.
   GET  /api/me                        -> {email | null, house, recipes_left}; {email: null, house: null} when signed out. Never asked for by a phone with a house code.
                                          recipes_left: the recipes an account has left; null for the household.
   POST /api/suggest {dish, quantity, fresh?, id?} -> the plan at top level plus {id, favorite, note, recipe, recipe_src}:
                                          {id, dish, assumption, steps[], tip, favorite, note, recipe, recipe_src}, or {error}.
                                          If the same dish+quantity was asked before it answers from history, adding
                                          {cached: true}; fresh: true with the row's id forces a new answer that replaces that row's plan (same id).
   GET  /api/history                   -> [{id, dish, quantity, plan, favorite, note, recipe, recipe_src, created_at}], newest first.
                                          plan and recipe may be objects or JSON strings; favorite may be 0/1;
                                          created_at may be ISO, "YYYY-MM-DD HH:MM:SS" (read as UTC) or epoch.
                                          recipe is null or {servings, ingredients[], steps[]}: from the assistant (recipe_src 'sonnet')
                                          ingredients are {qty, unit, item} and steps {text, oven: plan step index | null}, oven or stove;
                                          their own (recipe_src 'mine') are plain strings, and the dish is their title.
   A plan step is {program, purpose, temp_c, minutes, position, preheat_min, accessory, note, reminders?}. On the stove program is "Hornalla",
                                          position "fuego bajo" | "fuego medio" | "fuego fuerte", accessory the pan, temp_c and preheat_min 0. steps is [] when nothing is heated.
   POST /api/ideas {items}             -> {ideas: [{dish, why, missing}]}: 1 to 3 dishes from what they have; not saved.
                                          422 {error} when nothing edible comes out of it (the error says why).
   POST /api/history/:id {favorite?, note?} -> any 2xx; only {adjusting} is read: true when a note the plan does not reflect yet
     started adjusting that row's plan in the background (about 30 s); GET /api/history then has the new plan.
   POST /api/history/:id {dish, servings, ingredients[], steps[]} -> edits their own recipe; answers the row.
   POST /api/history {dish, servings, ingredients[], steps[]} -> saves their own recipe, with a plan; answers the row.
   POST /api/history/:id/recipe        -> {recipe, recipe_src}: the assistant's recipe for that row's plan, made once and kept.
   POST /api/recipe/read {text} | {image: {media_type, data}} -> {dish, servings, ingredients[], steps[]} read from it, not saved.
   DELETE /api/history/:id             -> any 2xx; the body is ignored.
   GET  /api/memory                    -> {lines: [{text, mine}], updated_at}: Memoria de la cocina; mine = they wrote or corrected it.
   POST /api/memory {lines[], base[]}  -> the same shape, merged against base (what the editor opened with); or {error}.
   An account has a number of recipes and a daily limit of AI requests: past them, 402 (suggest) and 429 with {error}; 429 too when all the accounts together used up the day's. Not a phone with a house code.
   A pack is 50 more recipes for one payment of $ 5.000 through Mercado Pago; accounts only, the household is refused.
   POST /api/pack {nombre, apellido, dni} -> {url}: Mercado Pago's checkout for one pack, which gets those three and they are not stored; 400 {error} when
                                          one can't be right. The page goes there only when it is https on mercadopago.com or
                                          mercadopago.com.ar; 502 {error} when Mercado Pago is not set up or does not answer.
   POST /api/pack/check                -> {recipes_left}, after asking Mercado Pago for this account's payments. Asked on coming back to the front with a
                                          purchase open and once after a 402, before the sheet that sells; not otherwise.
   POST /api/pack/paid {type: 'order', data: {id}} -> always {}; no session. Sent from the return screen: Mercado Pago comes back to /?pago=1 adding
                                          order_id (letters and digits, 64 at most) and status. The status only picks the words on that screen:
                                          that the recipes were added is said from recipes_left alone.
   Everything that comes from the API reaches the DOM through textContent only.
   ?demo answers all of the above from memory, with no network. */

// Copy of PROGRAMS in src/oven.js, then the two of a plan for any oven (GENERAL there): [name, what the manual's symbol shows]. t top outer, T top inner, b bottom, r ring, f fan,
// s spit turning, d defrost mark.
const PROGRAMS = {
  P01: ['Convencional con convección', 'Tbf'],
  P02: ['Convencional', 'Tb'],
  P03: ['Convección + resistencia inferior', 'bf'],
  P04: ['Resistencia inferior', 'b'],
  P05: ['Inferior, central y convección', 'brf'],
  P06: ['Grill máximo', 'tT'],
  P07: ['Convección + grill máximo', 'tTf'],
  P08: ['Grill mediano', 't'],
  P09: ['Convección + grill máximo + spiedo', 'tTfs'],
  P10: ['Grill máximo + spiedo', 'tTs'],
  P11: ['Convección + grill mediano + spiedo', 'trfs'],
  P12: ['Convección + grill mediano', 'trf'],
  P13: ['Resistencia central + convección', 'rf'],
  P14: ['Descongelar', 'fd'],
  Horno: ['', 'Tb'],
  Grill: ['', 'tT'],
};
// A plan for any oven, told by its own words: it has no codes nor level letters, and its texts can't talk of programs.
const isAny = (s) => s.program === 'Horno' || s.program === 'Grill';
// Same as in src/oven.js: a step on the stove, and an oven step that comes after one (that oven is still off).
const isStove = (s) => s.program === 'Hornalla';
const rems = (s) => (Array.isArray(s.reminders) ? s.reminders : []);
const afterStove = (steps, i) => i > 0 && i < steps.length && !isStove(steps[i]) && isStove(steps[i - 1]);
const coldOven = (steps, i) => afterStove(steps, i) && !rems(steps[i - 1]).some((r) => /^Prendé el (horno|grill)/.test(r.text)); // not lit ahead
const EL = { t: '.el-top', T: '.el-top2', b: '.el-bot', r: '.el-ring', f: '.fan', s: '.turn', d: '.frost' };
const LEVELS = { A: 38, B: 52, C: 66, D: 80, arriba: 38, medio: 52, abajo: 80 }; // y of the load in the oven drawing
const ACC = {
  'bandeja lisa': ['tray', 'Bandeja lisa'],
  'bandeja acanalada': ['tray', 'Bandeja acanalada'],
  'rejilla': ['grid', 'Directo sobre la rejilla'],
  'pizzera perforada': ['pan', 'Pizzera perforada'],
  'bandeja': ['tray', 'Bandeja'],
  'asadera': ['tray', 'Asadera'],
  'molde': ['tray', 'Molde'],
  'spiedo': ['spit', 'Spiedo con la espada y su soporte'], // only in plans saved before: they have no spit
};
const FIRES = { 'fuego bajo': ['bajo', '.95 .45'], 'fuego medio': ['medio', '1.05 .72'], 'fuego fuerte': ['fuerte', '1.2 1'] }; // [word, scale of the flame in the stove drawing]
const PANS = { 'sartén': ['skillet', 'Sartén'], 'olla': ['pot', 'Olla'], 'cacerola': ['pot', 'Cacerola'], 'plancha': ['griddle', 'Plancha'] };
const KEY = 'hornero_code';
const CACHE = 'hornero_history'; // last history, so the notebook paints before the network answers
const TODAY = 'hornero_today'; // last day of ideas, painted at once while it is still that day
const WHO = 'hornero_email';   // the email signed in on this phone; phones with the house code have none
const FLASH = 'hornero_flash'; // why the page reloaded to the gate ('house' | 'mail' | 'gone': the account was deleted), read once
const PACK = 'hornero_pack';   // {at, left}: they went to Mercado Pago to pay a pack, and the answer is still to come
const DEMO = new URLSearchParams(location.search).has('demo');
const DEMO_ANY = DEMO && new URLSearchParams(location.search).has('recetas'); // the demo of an account: plans for any oven
let launch = new URLSearchParams(location.search).get('v'); // ?v=today from the push, read once after the gate
if (launch) history.replaceState(history.state, '', location.pathname + location.search.replace(/[?&]v=[^&]*/, '').replace(/^&/, '?') + location.hash);
// Back from Mercado Pago: /?pago=1 plus what it adds. Read once and taken off the address; the demo keeps its address.
const pago = (() => {
  const q = new URLSearchParams(location.search);
  if (q.get('pago') !== '1') return null;
  if (!DEMO) history.replaceState(history.state, '', location.pathname);
  return { status: q.get('status'), id: q.get('order_id') || '' };
})();
const $ = (id) => document.getElementById(id);
const LAND = !document.documentElement.classList.contains('app'); // decided in the page's head, before the first paint
$('v-land').hidden = !LAND;
const ABOUT = location.pathname === '/conocer'; // the landing's own address: it shows even to someone signed in
// No pinch zoom in the installed app (they asked): iOS ignores user-scalable=no, but not a cancelled gesture. In a browser, zoom stays.
document.addEventListener('gesturestart', (e) => { if (standalone()) e.preventDefault(); });
// Keyboard open = the visible height drops well below the page's; times scale, so a pinch zoom is not taken for one.
window.visualViewport?.addEventListener('resize', () => {
  const root = document.documentElement;
  const was = root.classList.contains('typing');
  const now = root.classList.toggle('typing', visualViewport.height * visualViewport.scale < root.clientHeight * 0.75);
  // Safari leaves the top bar out of view when the keyboard closes, until something scrolls.
  if (was && !now) requestAnimationFrame(() => { scrollBy(0, 1); scrollBy(0, -1); });
});
const key = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase().normalize('NFC'); // same as the server's cache key
const h = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};

let rows = null;      // history cache, null until first load
let current = null;   // row open in the plan view
let from = 'home';    // where "back" returns to
let bookErr = '';

class AuthError extends Error {}
const keep = () => { if (!DEMO) try { localStorage.setItem(CACHE, JSON.stringify(rows)); } catch {} }; // full or blocked storage only costs the instant paint

// Out, or another account's turn (next): nothing of this one stays on the phone, and the reload empties what is in memory.
let gone = false; // reloading: answers still on their way are dropped, so they cannot write the old account back
const never = new Promise(() => {});
function forget(flash, next) {
  gone = true;
  if (!DEMO) for (const k of [KEY, CACHE, TODAY, WHO, PACK]) localStorage.removeItem(k); // the demo keeps nothing, and leaves the real app's alone
  try {
    if (next) localStorage.setItem(WHO, next);
    if (flash) sessionStorage.setItem(FLASH, flash);
  } catch {}
  location.reload();
}

// Every call goes through here. A 402 is an account out of recipes: a payment may have come in that this phone has not heard of,
// so the server is asked once; if it had, the call is made again, and if not, the sheet that sells the pack opens over the caller's error.
async function api(path, body, method = body ? 'POST' : 'GET') {
  try { return await send(path, body, method); } catch (err) {
    if (err.status !== 402 || !who) throw err; // never a phone with the house code
    if (await packCheck(0)) return send(path, body, method);
    openPack(true, asker);
    throw err;
  }
}
let delLost = false; // a delete of the account whose answer never came: it may well be done
async function send(path, body, method) {
  if (gone) return never;
  if (DEMO) return demoApi(path, body, method);
  const house = localStorage.getItem(KEY) || '';
  let res;
  // the server gives up on the assistant before this; past it the phone would just spin
  const ctl = new AbortController();
  const slow = (method === 'POST' && /^\/api\/(suggest|ideas|recipe\/read|history(\/\d+\/recipe)?)$/.test(path)) || path === '/api/today'; // the calls that wait on the assistant
  // A row's recipe searches the web first: up to 70 s, then 50 s more if it has to ask again without search.
  const timer = slow ? setTimeout(() => ctl.abort(), /^\/api\/history\/\d+\/recipe$/.test(path) ? 130000 : 60000) : 0;
  try {
    res = await fetch(path, {
      method,
      headers: { ...(body && { 'Content-Type': 'application/json' }), 'X-Hornero-Code': house },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctl.signal,
    });
  } catch {
    if (path === '/api/account/delete') delLost = true;
    // net: the request never got an answer (dropped or given up), unlike an error the server sent
    throw Object.assign(new Error(ctl.signal.aborted ? 'Tardó demasiado. Probá de nuevo.' : 'No hay conexión. Revisá el wifi y probá de nuevo.'), { net: true });
  } finally {
    clearTimeout(timer);
  }
  if (gone) return never;
  if (res.status === 401) {
    // At the gate or the landing nothing of an account is loaded yet: the form that asked says so. Inside, everything goes.
    if (signedOut()) localStorage.removeItem(KEY); else forget(delLost ? 'gone' : house ? 'house' : 'mail');
    throw new AuthError();
  }
  if (res.ok) delLost = false; // the account is still there: a 401 after this is an ordinary one
  const data = await res.json().catch(() => null);
  if (!res.ok || (data && data.error)) {
    const said = !!data && typeof data.error === 'string' && !!data.error; // the server's own words; without them the gate has its own for each status
    throw Object.assign(new Error(said ? data.error : 'El servidor no respondió bien. Probá de nuevo en un rato.'), { status: res.status, said });
  }
  return data;
}

function toRow(r) {
  let plan = r && r.plan;
  if (typeof plan === 'string') { try { plan = JSON.parse(plan); } catch { plan = null; } }
  if (!plan || !Array.isArray(plan.steps)) return null;
  let recipe = r.recipe;
  if (typeof recipe === 'string') { try { recipe = JSON.parse(recipe); } catch { recipe = null; } }
  if (!recipe || !Array.isArray(recipe.ingredients) || !Array.isArray(recipe.steps)) recipe = null;
  return { id: r.id, dish: String(r.dish ?? ''), quantity: String(r.quantity ?? ''), plan, favorite: !!r.favorite, note: String(r.note ?? ''),
    recipe, recipe_src: recipe ? r.recipe_src ?? null : null, created_at: r.created_at };
}
// Their own recipe keeps the title they wrote; the rest show the assistant's name for the dish.
const title = (r) => (r.recipe_src === 'mine' ? r.dish : r.plan.dish || r.dish) || 'Plato';

async function loadHistory() {
  const data = await api('/api/history');
  if (!Array.isArray(data)) throw new Error('El cuaderno llegó en un formato que no entiendo.');
  rows = data.map(toRow).filter(Boolean);
  if (current) current = rows.find((r) => r.id === current.id) || current;
  keep();
}

document.addEventListener('touchstart', () => {}, { passive: true }); // iOS Safari applies :active only with a touch listener

/* Views */
const signedOut = () => !$('v-gate').hidden || !$('v-land').hidden;
let bookY = 0; // notebook scroll, restored when coming back from a plan or an added recipe
let editRow = null; // the row whose recipe v-redit is editing; null while adding a new one
function show(view, back) {
  if ($('sure').open) $('sure').close(); // its question was about the screen being left
  if (!$('v-book').hidden && view !== 'book') bookY = scrollY;
  const lit = document.querySelector('.tab[aria-current]');
  // a class set as the view unhides plays its animation once; the next show() sets it again or takes it off
  endPeel();
  if (view === 'plan' && !$('v-book').hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches) peel();
  $('v-book').classList.toggle('fade', view === 'book' && !!back);
  for (const v of ['land', 'gate', 'home', 'plan', 'book', 'rnew', 'redit', 'today', 'cook', 'mem', 'more']) $('v-' + v).hidden = v !== view;
  $('tabs').hidden = $('bell').hidden = view === 'gate' || view === 'land';
  const form = view === 'rnew' || view === 'redit' || view === 'mem' || view === 'more';
  $('back').hidden = view !== 'plan' && view !== 'today' && view !== 'cook' && !form;
  $('back').textContent = view === 'cook' || (view === 'redit' && editRow) ? 'Volver' : from === 'book' ? 'Cuaderno' : 'Cocinar';
  guard();
  const tab = view === 'cook' ? lit && lit.dataset.go : view === 'plan' || form ? from : view === 'today' ? 'home' : view;
  paintLive();
  wake();
  if (view !== 'cook') paintCookStart();
  if (view === 'home') { paintUsing(); paintIdeas(); } // the Cuaderno may have changed since it was typed; the slot is read now
  if (view === 'home' || view === 'today') freshToday();
  if (view === 'plan') paintRecipe(); // a recipe may have landed while it was away
  for (const t of document.querySelectorAll('.tab')) {
    if (t.dataset.go === tab) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  }
  if (view !== 'land') $('v-' + view).querySelector('h1').focus({ preventScroll: true });
  if (view === 'book') readLeft();
  if (back && view === 'book') { renderBook(); scrollTo(0, bookY); return; } // repaint local changes, no refetch
  scrollTo(0, 0);
  if (view === 'book') refreshBook();
}

// The phone's Back is the in-app one: while #back shows, the page sits on one extra history entry (the guard), and leaving that entry is the tap.
let moving = false; // a history move of our own is on its way: its popstate is not the user's
const inside = () => !$('back').hidden || (LAND && !$('v-gate').hidden); // the sign-in has no #back: over the landing, it returns there
function guard() {
  if (moving) return; // its popstate calls here again
  const on = !!history.state?.guard, need = inside();
  if (need && !on) {
    history.scrollRestoration = 'manual'; // of this entry and the guard: show() places the scroll
    history.pushState({ guard: true }, '');
  } else if (on && !need) { moving = true; history.back(); }
}
function popped() {
  const ours = moving;
  moving = false;
  if (!ours && inside()) {
    moving = true; // a show() in here must not push
    const d = [...document.querySelectorAll('dialog[open]')].at(-1); // the question can be over another sheet
    if (d) d.close(); else if ($('back').hidden) show('land'); else $('back').click();
    // Still inside (they cancelled, or the screen before has a Back too): return to the same guard. Chrome's Back skips one pushed with no tap.
    if (inside()) return history.forward();
    moving = false;
  }
  guard();
}
addEventListener('popstate', popped);

// The screen stays on while they read a plan or the timer. iOS drops the lock in the background: resume() asks again.
let wakeLock = null; // the lock, or its request in flight
function wake() {
  if (!('wakeLock' in navigator)) return;
  const on = !document.hidden && ['cook', 'plan', 'today'].some((v) => !$('v-' + v).hidden) && ($('v-cook').hidden || !cook || cook.state !== 'scheduled'); // hours to wait: let it sleep
  if (!on && wakeLock) { wakeLock.then((l) => l && l.release()).catch(() => {}); wakeLock = null; }
  if (!on || wakeLock) return;
  const p = wakeLock = navigator.wakeLock.request('screen').then((l) => {
    l.addEventListener('release', () => { if (wakeLock === p) wakeLock = null; });
    return l;
  }, () => { if (wakeLock === p) wakeLock = null; });
}

/* Page peel: a copy of the Cuaderno, between the bars, is cut along a fold that sweeps to the left spine; the cut-off
   part is drawn mirrored across the fold as the back of the sheet. The fold is the perpendicular bisector of the
   corner (w,h) and the point P it is pulled to. */
let peeling = null;
function endPeel() {
  if (!peeling) return;
  cancelAnimationFrame(peeling.raf);
  peeling.el.remove();
  peeling = null;
}
function peel() {
  const top = document.querySelector('.bar').getBoundingClientRect().bottom, r = $('v-book').getBoundingClientRect();
  const el = document.createElement('div');
  el.className = 'peel';
  el.inert = true;
  el.style.cssText = `top:${top}px;height:${$('tabs').getBoundingClientRect().top - top}px`;
  el.innerHTML = '<div class="peel-shade"></div><div class="peel-page"></div><div class="peel-fl"><div><div></div></div></div>';
  const [shade, page, fl] = el.children, flap = fl.firstChild, lit = flap.firstChild;
  const copy = $('v-book').cloneNode(true); // appended after <main>, so $() still finds the real ids first
  for (const e of copy.querySelectorAll('[name]')) e.removeAttribute('name'); // a checked radio copy would uncheck the real one
  copy.style.cssText = `position:absolute;margin:0;left:${r.left}px;top:${r.top - top}px;width:${r.width}px`;
  page.style.backgroundPosition = `0 ${-top - scrollY}px`; // the body's noise, where it was
  page.append(copy);
  document.body.append(el);
  const w = el.clientWidth, h = el.clientHeight, D = Math.ceil(Math.hypot(w, h)), t0 = performance.now();
  shade.style.cssText = lit.style.cssText = `top:${-D}px;height:${2 * D}px`;
  lit.style.width = D + 'px';
  const rect = [[0, 0], [w, 0], [w, h], [0, h]];
  // keep the part of a polygon where f <= 0 (one Sutherland-Hodgman pass)
  const cut = (pts, f) => pts.flatMap((a, i) => {
    const b = pts[(i + 1) % pts.length], fa = f(a), fb = f(b), out = fa <= 0 ? [a] : [];
    if (fa * fb < 0) out.push([a[0] + (b[0] - a[0]) * fa / (fa - fb), a[1] + (b[1] - a[1]) * fa / (fa - fb)]);
    return out;
  });
  const poly = (pts) => pts.length > 2 ? `polygon(${pts.map((p) => `${p[0]}px ${p[1]}px`)})` : 'inset(50%)';
  const frame = (now) => {
    const t = Math.min((now - t0) / 700, 1), e = (1 - Math.cos(Math.PI * t)) / 2;
    // P ends at (-w,h): the fold, halfway between, then lies on the spine and the page is gone
    const px = w - 2 * w * e, py = h - Math.min(w, h) * .45 * Math.sin(Math.PI * e);
    const d = Math.hypot(w - px, h - py) / 2; // corner to fold
    if (d > .5) {
      const nx = (w - px) / d / 2, ny = (h - py) / d / 2, mx = (w + px) / 2, my = (h + py) / 2;
      const f = (p) => (p[0] - mx) * nx + (p[1] - my) * ny; // distance past the fold, toward the corner
      page.style.clipPath = poly(cut(rect, f));
      flap.style.clipPath = poly(cut(rect, (p) => -f(p)).map((p) => [p[0] - 2 * f(p) * nx, p[1] - 2 * f(p) * ny]));
      // both strips start on the fold: the shade runs toward the corner, the light across the back toward P
      const a = Math.atan2(ny, nx) * 180 / Math.PI, at = `translate(${mx}px,${my}px) rotate(`;
      shade.style.transform = at + a + 'deg)';
      shade.style.opacity = 1 - e;
      lit.style.transform = at + (a + 180) + 'deg)';
      lit.style.background = `linear-gradient(90deg,rgba(var(--shade),.3),rgba(255,255,255,.55) ${d * .4}px,rgba(var(--shade),.22) ${d}px)`;
    }
    if (t < 1) peeling.raf = requestAnimationFrame(frame);
    else endPeel();
  };
  peeling = { el, raf: 0 };
  frame(t0);
}

// The gate shows one step at a time: 'mail', 'code' (the 6 digits sent to it) or 'house' (the code a house shares).
// msg is the step's error. Focus goes to the step's field, or to its title when the page opens on it (no keyboard jumping up unasked).
function gate(step, msg) {
  const el = document.querySelector(`#v-gate [data-step="${step}"]`);
  const opening = $('v-gate').hidden;
  if (opening) show('gate');
  for (const s of document.querySelectorAll('#v-gate [data-step]')) s.hidden = s !== el;
  for (const e of document.querySelectorAll('#v-gate .err')) { e.textContent = e.id === step + '-err' ? msg || '' : ''; e.hidden = !e.textContent; }
  if (opening && !msg) el.querySelector('h1').focus({ preventScroll: true }); else el.querySelector('.field').focus();
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}

// The bell rings once. Off and on with a reflow between, so a second ring starts over.
function swing() {
  const b = $('bell');
  b.classList.remove('swing');
  void b.offsetWidth;
  b.classList.add('swing');
}
// Lines the assistant just wrote come in one after another, ~60 ms apart and all in by ~1.2 s. The class goes
// afterwards: left on, the lines would play again whenever their tab or view is unhidden.
function writeIn(box) {
  const lines = [...box.querySelectorAll('h2, li, .step')], gap = Math.min(60, 900 / lines.length);
  lines.forEach((l, i) => { l.style.animationDelay = Math.round(i * gap) + 'ms'; l.classList.add('write'); });
  setTimeout(() => { for (const l of lines) { l.classList.remove('write'); l.style.animationDelay = ''; } }, 1300);
}

const levelOf = (s) => 'nivel ' + (s.position === 'arriba' || s.position === 'abajo' ? 'de ' : '') + (s.position ?? '?');
// What to do to start step `i` after the one before it (same as changePush in src/cook.js).
function changeTo(steps, i) {
  const s = steps[i], prev = steps[i - 1];
  if (!prev) return ''; // paintCook asks on every step, step 1 too
  if (coldOven(steps, i)) return 'Prendé el ' + (s.program === 'Grill' ? 'grill' : 'horno') + (isAny(s) ? '' : ' en ' + s.program + ',') + ' a ' + s.temp_c + ' °C';
  if (afterStove(steps, i)) return 'Pasá al horno, ' + s.temp_c + ' °C';
  if (isStove(s)) return !isStove(prev) ? 'Pasá a la hornalla, ' + s.position : prev.accessory !== s.accessory ? 'Pasá a la ' + s.accessory + ', ' + s.position : (prev.position === s.position ? 'Seguí' : 'Cambiá') + ' a ' + s.position;
  return !isAny(s) ? 'Cambiá a ' + s.program : s.program === 'Grill' ? 'Pasá al grill' : 'Cambiá el horno a ' + s.temp_c + ' °C';
}
// How the first step starts.
const startWith = (s) => isStove(s) ? 'Poné la ' + s.accessory + ' al fuego' : s.preheat_min > 0 ? 'Prendé el horno' : 'Prendé el horno y meté la comida';
// Many gas ovens have no degrees on the knob.
const heatWord = (t) => t <= 150 ? 'bajo' : t <= 190 ? 'medio' : t <= 220 ? 'fuerte' : 'máximo';

/* Oven window: every class and offset comes from the lookups above, never from API text. */
function oven(step) {
  const svg = $('t-oven').content.firstElementChild.cloneNode(true);
  if (!step) { svg.classList.toggle('any', DEMO ? DEMO_ANY : !localStorage.getItem(KEY)); return svg; } // the A to D levels are the household oven's
  const prog = PROGRAMS[step.program];
  for (const k of prog ? prog[1] : '') svg.querySelector(EL[k]).classList.add('on');
  const lv = LEVELS[step.position];
  if (lv != null) {
    svg.classList.add('has-lv');
    svg.querySelector('.load').setAttribute('transform', 'translate(0 ' + lv + ')');
    svg.querySelector('.dot').setAttribute('transform', 'translate(0 ' + lv + ')');
    if (isAny(step)) svg.classList.add('any');
    else svg.querySelector('[data-lv="' + step.position + '"]').classList.add('on');
    svg.dataset.acc = (ACC[step.accessory] || ACC['bandeja lisa'])[0];
  }
  return svg;
}

// The same for the stove: a pan or a pot over the flame.
function stove(step) {
  const svg = $('t-stove').content.firstElementChild.cloneNode(true);
  svg.querySelector('.flame').setAttribute('transform', 'translate(71 76) scale(' + (FIRES[step.position] || FIRES['fuego medio'])[1] + ')');
  svg.dataset.pan = (PANS[step.accessory] || PANS.olla)[0];
  return svg;
}

function fact(label, value, word) {
  const d = h('div'), dd = h('dd', '', value);
  if (word) dd.append(h('small', '', word));
  d.append(h('dt', '', label), dd);
  return d;
}

function stepCard(s, i, total) {
  const prog = PROGRAMS[s.program], fire = isStove(s), any = isAny(s) || fire;
  const card = h('article', 'ficha step');
  card.setAttribute('aria-label', 'Paso ' + (i + 1) + ' de ' + total);
  const head = h('h3');
  if (total > 1) head.append(h('span', 'n', String(i + 1)));
  head.append(h('span', '', s.purpose || 'Cocción'));

  const top = h('div', 'step-top');
  const left = h('div');
  left.append(h('p', fire ? 'code any fire' : any ? 'code any' : 'code', String(s.program ?? '?')));
  if (!any) left.append(h('p', 'pname', prog ? prog[0] : 'Este programa no figura en el horno'));
  top.append(left, fire ? stove(s) : oven(s));

  const facts = h('dl', 'facts');
  if (fire) facts.append(fact('Fuego', (FIRES[s.position] || ['?'])[0]), fact('Tiempo', (s.minutes || 0) + ' min'), fact('Recipiente', (PANS[s.accessory] || [, '?'])[1]));
  else facts.append(fact('Temperatura', s.temp_c + ' °C', any && heatWord(s.temp_c)), fact('Tiempo', (s.minutes || 0) + ' min'), fact('Nivel', String(s.position ?? '?')));

  const how = h('ul', 'how');
  if (!fire) how.append(h('li', '', s.preheat_min > 0 ? 'Precalentar ' + s.preheat_min + ' min' : 'Sin precalentar'));
  if (s.program === 'Horno') how.append(h('li', '', 'Si tu horno tiene ventilador, ponelo a ' + (s.temp_c - 20) + ' °C.'));
  for (const r of Array.isArray(s.reminders) ? s.reminders : []) how.append(h('li', '', (r.at_min === 1 ? 'Al minuto: ' : 'A los ' + r.at_min + ' min: ') + r.text.charAt(0).toLowerCase() + r.text.slice(1).replace(/\.?$/, '.')));
  if (s.accessory && !fire) how.append(h('li', '', ACC[s.accessory] ? ACC[s.accessory][1] : s.accessory));
  if (s.note) how.append(h('li', '', s.note));

  card.append(head, top, facts);
  if (how.childElementCount) card.append(how);
  return card;
}

function summary(steps) {
  const cook = steps.reduce((t, s) => t + (+s.minutes || 0), 0);
  const pre = planMin(steps) - cook; // only the preheats the timer waits for
  const on = steps.every(isStove) ? 'hornalla' : steps.some(isStove) ? 'cocción' : 'horno';
  return (steps.length === 1 ? '1 paso' : steps.length + ' pasos') + ', ' + cook + ' min de ' + on + (pre ? ' más ' + pre + ' de precalentado' : '') + '.';
}

function openPlan(row, origin, cached, onRecipe) {
  let draft = current && current.id === row.id && noteOpen() && $('note-input').value.trim() !== (current.note || '').trim() ? $('note-input').value : null; // this plan repainted under a note they are writing
  if (noteLost.has(row.id)) { draft ??= noteLost.get(row.id); noteLost.delete(row.id); }
  current = row;
  planStale = false;
  freshRecipe = null;
  from = origin;
  const plan = row.plan, steps = plan.steps;
  $('plan-dish').textContent = title(row);

  const meta = $('plan-meta');
  meta.replaceChildren();
  if (row.quantity) meta.append(h('p', '', 'Cantidad: ' + row.quantity));
  if (plan.assumption) meta.append(h('p', '', plan.assumption));
  const saved = cached || origin === 'book';
  if (row.recipe_src === 'mine') meta.append(h('p', 'from', 'Con tu receta'));
  else if (saved) meta.append(h('p', 'from', 'De tu cuaderno'));
  if (steps.length) meta.append(h('p', 'sum', summary(steps)));

  const box = $('plan-steps');
  box.replaceChildren();
  if (steps.length) {
    steps.forEach((s, i) => box.append(stepCard(s || {}, i, steps.length)));
  } else {
    const cold = h('article', 'ficha cold');
    cold.append(oven(null), h('h3', '', 'Va sin horno ni reloj'), h('p', '', plan.tip || 'Se hace sin prender nada.'));
    box.append(cold);
  }
  $('plan-tip').hidden = !steps.length || !plan.tip;
  $('plan-tip-text').textContent = plan.tip || '';

  // a saved note is the first thing to read before cooking it again
  if (row.note) box.before($('note-sec')); else $('plan-own').prepend($('note-sec'));
  $('plan-own').hidden = $('plan-tabs').hidden = row.id == null; // no row, nowhere to keep a recipe
  $('pt-oven').checked = !onRecipe;
  $('pt-recipe').checked = !!onRecipe;
  $('fav').hidden = row.recipe_src === 'mine'; // always in Recetas; the way out is deleting it
  paintFav();
  paintNote(draft !== null);
  show('plan');
  if (draft !== null) { $('note-input').value = draft; memFit($('note-input')); } // sized once visible
}
let planStale = false; // its recipe changed while the plan was under a timer or the form
const backToPlan = () => (planStale || noteLost.has(current.id) ? openPlan(current, from, true, $('pt-recipe').checked) : show('plan'));

function paintFav() {
  $('fav').setAttribute('aria-pressed', String(current.favorite));
  $('fav-txt').textContent = current.favorite ? 'En recetas' : 'Guardar en recetas';
}

/* Receta tab. The recipe is asked for in the background once the plan is on screen, and kept on the row. */
const recipeReq = new Map(); // row id -> {plan, err} of the last request; an answer for a plan since replaced is dropped
let freshRecipe = null; // the recipe that just came in, written line by line the first time its tab shows it (openPlan forgets it)
const planOf = (r) => JSON.stringify(r.plan);
function getRecipe(row) {
  const id = row.id, plan = planOf(row), prev = recipeReq.get(id);
  if (row.recipe || (prev && prev.plan === plan && !prev.err)) return; // there, or on its way
  const req = { plan, err: '' };
  recipeReq.set(id, req);
  paintRecipe();
  api('/api/history/' + encodeURIComponent(id) + '/recipe', null, 'POST').then((data) => {
    const r = toRow({ plan: { steps: [] }, recipe: data && data.recipe, recipe_src: 'sonnet' });
    if (!r.recipe) throw new Error('No pude armar la receta. Probá de nuevo.');
    if (recipeReq.get(id) === req) recipeReq.delete(id);
    for (const x of [rows && rows.find((x) => x.id === id), current]) {
      if (x && x.id === id && planOf(x) === plan) Object.assign(x, { recipe: r.recipe, recipe_src: data.recipe_src || 'sonnet' });
    }
    keep();
    freshRecipe = r.recipe;
    paintRecipe();
  }).catch((e) => {
    if (recipeReq.get(id) !== req) return;
    if (e instanceof AuthError) { recipeReq.delete(id); return; } // the gate is up; painting would ask again
    req.err = e.message; // shown only when the tab is open
    req.net = !!e.net;
    // Dropped while the app slept, failing only now that it is back: ask again (a run the server kept going answers it).
    // An error the server sent waits for "Reintentar": asking again by itself could pay for another run.
    if (req.slept && req.net && !document.hidden) { getRecipe(row); return; }
    paintRecipe();
  });
}

function paintRecipe() {
  if (!current || current.id == null || $('v-plan').hidden) return; // show('plan') paints it
  const r = current.recipe, req = recipeReq.get(current.id), live = req && req.plan === planOf(current) ? req : null;
  if (!r && !live && $('pt-recipe').checked) { getRecipe(current); return; } // a row from before recipes: ask now
  $('recipe-wait').hidden = !!r || !live || !!live.err;
  $('recipe-err').hidden = $('recipe-retry').hidden = !!r || !live || !live.err;
  $('recipe-err').textContent = !r && live ? live.err : '';
  const meta = $('recipe-meta'), page = $('recipe-page');
  meta.replaceChildren();
  page.hidden = !r;
  $('recipe-edit').hidden = !r || current.recipe_src !== 'mine';
  $('recipe-share').hidden = !r || !(r.ingredients.length || r.steps.length);
  if (r) {
    if (r.servings) meta.append(h('p', '', 'Rinde ' + r.servings + '.'));
    if (current.recipe_src === 'mine') meta.append(h('p', 'from', 'Tu receta'));
    if (r.ingredients.length || r.steps.length) {
      recipePage(page, r, current.plan.steps);
      if (r === freshRecipe && $('pt-recipe').checked) { freshRecipe = null; writeIn(page); }
    } else page.replaceChildren(h('p', '', 'Para esto no hace falta receta.'));
  }
  meta.hidden = !meta.childElementCount;
}

// The oven or stove setting, quoted from the plan step itself: the recipe text never carries these numbers.
function slip(st) {
  // A button, not a <label for="pt-oven">: a label would add every slip to the first tab's accessible name.
  const b = h('button', 'slip'), go = h('span', 'go', '›');
  b.type = 'button';
  go.setAttribute('aria-hidden', 'true');
  b.append(h('b', '', String(st.program ?? '?')), h('span', '', isStove(st) ? st.position + ', ' + (st.minutes || 0) + ' min, ' + st.accessory : st.temp_c + ' °C, ' + (st.minutes || 0) + ' min, ' + levelOf(st)), h('span', 'sr', 'Ver la cocción'), go);
  return b;
}
// `slips` off on v-today, where the step cards follow on the same screen (6.2).
function recipePage(page, r, steps, slips = true) {
  page.replaceChildren();
  if (r.ingredients.length) {
    const ul = h('ul');
    for (const g of r.ingredients) {
      const li = h('li'), amount = g && typeof g === 'object' ? [g.qty, g.unit].filter(Boolean).join(' ') : '';
      if (amount) li.append(h('b', '', amount), ' ');
      li.append(String((g && typeof g === 'object' ? g.item : g) ?? ''));
      ul.append(li);
    }
    page.append(h('h2', '', 'Ingredientes'), ul);
  }
  const used = new Set(), ol = h('ol');
  for (const st of r.steps) {
    const obj = st && typeof st === 'object', li = h('li', '', String((obj ? st.text : st) ?? ''));
    const i = obj ? st.oven : null;
    if (slips && Number.isInteger(i) && steps[i] && !used.has(i)) { li.append(slip(steps[i])); used.add(i); }
    ol.append(li);
  }
  if (r.steps.length) page.append(h('h2', '', 'Pasos'), ol);
  // Plan steps no recipe step points to (always the case for a recipe of their own) close the page.
  const rest = slips ? steps.filter((_, i) => !used.has(i)) : [];
  if (rest.length) {
    const list = h(rest.length > 1 ? 'ol' : 'ul');
    for (const st of rest) { const li = h('li', '', (st && st.purpose) || 'Cocción'); li.append(slip(st || {})); list.append(li); }
    page.append(h('h2', '', 'Cocción'), list);
  }
  // The pages the assistant compared (server-checked against what the search returned). An empty list: the search
  // failed or no page passed the check. No list at all: no search was tried (their own recipe, a phone-made day, or older).
  if (Array.isArray(r.sources)) {
    const ul = h('ul', 'src');
    for (const s of r.sources) {
      let url = null;
      try { url = new URL(String(s && s.url)); } catch {}
      if (!url || url.protocol !== 'https:') continue;
      const a = h('a', '', String((s && s.title) || url.hostname));
      a.href = url.href;
      a.target = '_blank';
      a.rel = 'noopener';
      const li = h('li');
      li.append(a);
      ul.append(li);
    }
    page.append(...(ul.childElementCount ? [h('h2', '', 'Fuentes'), ul] : [h('p', 'src', 'Sin fuentes.')]));
  }
}

$('recipe-page').addEventListener('click', (e) => {
  if (!e.target.closest('.slip')) return;
  $('pt-oven').checked = true;
  $('pt-oven').focus(); // the tapped slip is now in a hidden panel
  scrollTo(0, 0);
});
$('plan-tabs').addEventListener('change', () => { scrollTo(0, 0); paintRecipe(); });
$('recipe-retry').addEventListener('click', () => getRecipe(current));

// The recipe as a WhatsApp message (*bold*, _italic_, lists) for someone with another oven: temperature and time only,
// no program, level, accessory or reminder of this one. The grill is told: every oven calls it that. A stove step tells its fire and pan.
function shareText(dish, r, steps) {
  const one = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();
  const heat = (st) => isStove(st) ? st.position + ', ' + (st.minutes || 0) + ' min, en la ' + st.accessory : (st.program === 'Grill' ? 'al grill, ' : '') + st.temp_c + ' °C, ' + (st.minutes || 0) + ' min' + (st.preheat_min > 0 ? ', con el horno precalentado' : '');
  const out = ['*' + one(dish) + '*'];
  if (r.servings) out.push('_Rinde ' + one(r.servings) + '._');
  if (r.ingredients.length) {
    out.push('', '*Ingredientes*');
    for (const g of r.ingredients) {
      const obj = g && typeof g === 'object', amount = obj ? [g.qty, g.unit].map(one).filter(Boolean).join(' ') : '';
      out.push('- ' + (amount ? '*' + amount + '* ' : '') + one(obj ? g.item : g));
    }
  }
  const used = new Set();
  if (r.steps.length) {
    out.push('', '*Pasos*');
    r.steps.forEach((st, n) => {
      const obj = st && typeof st === 'object', i = obj ? st.oven : null;
      let line = (n + 1) + '. ' + one(obj ? st.text : st);
      if (Number.isInteger(i) && steps[i] && !used.has(i)) { line += (isStove(steps[i]) ? ' _Hornalla: ' : ' _Horno: ') + heat(steps[i]) + '._'; used.add(i); }
      out.push(line);
    });
  }
  const rest = steps.filter((st, i) => st && !used.has(i));
  if (rest.length) {
    out.push('', rest.some(isStove) ? '*Cocción*' : '*En el horno*');
    for (const st of rest) out.push('- ' + (st.purpose ? one(st.purpose) + ': ' : '') + heat(st) + '.');
  }
  if (!steps.every(isStove)) out.push('', steps.some(isAny) ? '_Tiempos de un horno común, sin ventilador. Cada horno calienta distinto: fijate antes de sacarlo._'
    : '_Tiempos de un horno con ventilador: en uno común puede tardar unos minutos más. Fijate antes de sacarlo._');
  const links = (Array.isArray(r.sources) ? r.sources : []).map((x) => {
    try { const u = new URL(String(x && x.url)); return u.protocol === 'https:' ? '- ' + (one(x.title) || u.hostname) + ': ' + u.href : null; } catch { return null; }
  }).filter(Boolean);
  if (links.length) out.push('', '*Fuentes*', ...links);
  return out.join('\n');
}
$('recipe-share').addEventListener('click', async () => {
  const text = shareText(title(current), current.recipe, current.plan.steps);
  if (navigator.share) {
    try { await navigator.share({ text }); } catch (e) { if (e.name !== 'AbortError') toast('No pude compartirla.'); }
    return;
  }
  try { await navigator.clipboard.writeText(text); toast('Receta copiada.'); } catch { toast('No pude compartirla.'); }
});
$('recipe-edit').addEventListener('click', () => {
  const r = current.recipe;
  openRedit(current, { title: current.dish, servings: r.servings, ingredients: r.ingredients, steps: r.steps });
});

function paintNote(editing) {
  const note = current.note;
  $('note-text').textContent = note;
  $('note-text').hidden = editing || !note;
  $('note-empty').hidden = editing || !!note;
  $('note-form').hidden = !editing;
  $('note-acts').hidden = editing;
  $('note-edit').textContent = note ? 'Editar nota' : 'Agregar nota';
  if (editing) { $('note-input').value = noteOut && noteOut.id === current.id ? noteOut.note : note; memFit($('note-input')); $('note-input').focus(); }
}
$('note-input').addEventListener('input', (e) => memFit(e.target));

// A quick pick adds to the note, never saves it: a saved note replaces the last one.
$('note-picks').addEventListener('click', (e) => {
  const b = e.target.closest('.chip'), t = $('note-input');
  if (!b) return;
  const v = t.value.trimEnd(), c = b.textContent;
  // The same pick twice says nothing new ("Perfecto. Perfecto"); one that would not fit whole is left out, never cut mid-word.
  if (!v.replace(/[.!?]+$/, '').endsWith(c)) {
    const s = v ? v + (/[.!?]$/.test(v) ? ' ' : '. ') + c : c;
    if (s.length > t.maxLength) toast('La nota ya está llena.');
    else { t.value = s; memFit(t); }
  }
  t.focus();
});

const update = (id, patch) => api('/api/history/' + encodeURIComponent(id), patch);
// Applied by id after the server says yes: a history refresh that landed mid-save swapped the objects.
function patchRow(id, patch) {
  const r = rows && rows.find((x) => x.id === id);
  if (r) Object.assign(r, patch);
  if (current && current.id === id) Object.assign(current, patch);
  keep();
  if (!$('v-book').hidden) renderBook();
}

$('fav').addEventListener('click', async () => {
  const id = current.id, favorite = !current.favorite;
  current.favorite = favorite;
  paintFav();
  if (favorite) getRecipe(current); // everything in Recetas ends up with its recipe, opened or not
  $('fav').disabled = true;
  try {
    await update(id, { favorite });
    patchRow(id, { favorite });
    toast(favorite ? 'Guardado en recetas' : 'Sacado de recetas');
  } catch (e) {
    if (current && current.id === id) current.favorite = !favorite;
    patchRow(id, { favorite: !favorite });
    if (!(e instanceof AuthError)) toast(e.message);
  } finally {
    $('fav').disabled = false;
    if (current && current.id === id) paintFav();
  }
});

$('del').addEventListener('click', async () => {
  const { id } = current;
  if (!(await sure('¿Borrar ' + $('plan-dish').textContent + ' del cuaderno?' + (current.favorite ? ' También se va de tus recetas.' : ''), 'Sí, borrar'))) return;
  $('del').disabled = true;
  try {
    await api('/api/history/' + encodeURIComponent(id), null, 'DELETE');
    if (rows) rows = rows.filter((r) => r.id !== id);
    keep();
    show('book', from === 'book');
    toast('Borrado del cuaderno');
    if (cook?.plan_id === id) loadCook(); // the server closed or unplanned its cooking
  } catch (e) {
    if (!(e instanceof AuthError)) toast(e.message);
  } finally {
    $('del').disabled = false;
  }
});

$('note-edit').addEventListener('click', () => paintNote(true));
// The one on its way to the server, { id, note }; and by plan, what a failed save left after they moved on (the plan opens with it)
let noteOut = null;
const noteLost = new Map();
// Open, or under the recipe form or a timer opened from here
const noteOpen = () => (!$('v-plan').hidden || (editRow && !$('v-redit').hidden) || (!$('v-cook').hidden && (cookBack === 'plan' || (editRow && cookBack === 'redit'))))
  && !$('note-form').hidden;
const noteDirty = () => noteOpen() && ![(current.note || '').trim(), noteOut && noteOut.id === current.id ? noteOut.note : null].includes($('note-input').value.trim());
$('note-cancel').addEventListener('click', async () => { if (!noteDirty() || (await memSure())) paintNote(false); });
$('note-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { id } = current, note = $('note-input').value.trim();
  $('note-save').disabled = true;
  noteOut = { id, note };
  try {
    const adjusting = (await update(id, { note }))?.adjusting === true; // the server started adjusting this row's plan to the note
    patchRow(id, { note });
    if (current && current.id === id && ($('note-form').hidden || $('note-input').value.trim() === note)) paintNote(false); // what they typed meanwhile stays open
    if (cook?.plan_id === id) loadCook(); // a note may have closed its finished cooking
    toast(!note ? 'Nota borrada' : adjusting ? 'Nota guardada. Ajusto el plan para la próxima.' : 'Nota guardada');
    if (adjusting) setTimeout(() => adjusted(id), DEMO ? 3500 : 30_000); // the server gives it about 30 s
  } catch (e) {
    if (e instanceof AuthError) return;
    // what they wrote is not lost: the editor stays open, or opens with it when they come back to this plan
    if (current && current.id === id && noteOpen()) toast(e.message);
    else {
      noteLost.set(id, note);
      if (current && current.id === id && !$('v-plan').hidden) { openPlan(current, from, true, $('pt-recipe').checked); toast(e.message); }
      else toast('No pude guardar la nota. Quedó escrita en el plan.');
    }
  } finally {
    noteOut = null;
    $('note-save').disabled = false;
  }
});
// One refresh once the adjusted plan should be there: the Cuaderno repaints, and this row's plan if it is open and changed
// (not while they edit the note again). Later visits get it from the normal load.
async function adjusted(id) {
  const was = current && current.id === id ? planOf(current) : null;
  try { await loadHistory(); } catch { return; }
  if (!$('v-book').hidden) renderBook();
  if (!was || current.id !== id || planOf(current) === was) return;
  if ($('v-plan').hidden) planStale = true; // under a timer or the recipe form: repainted on the way back
  else if ($('note-form').hidden) {
    const y = scrollY;
    openPlan(current, from, true, $('pt-recipe').checked);
    scrollTo(0, y);
  }
}

/* Ask */
const WAITING_IDEAS = ['Pensando qué te puede gustar…', 'Mirando qué hay de estación…', 'Revisando tus recetas…', 'Buscando algo rico para hoy…'];
const WAITING = ['Pensando cómo se cocina…', 'Eligiendo los pasos…', 'Calculando el calor y el tiempo…', 'Repasando los detalles…'];
const WAITING_FRIDGE = ['Mirando qué tenés…', 'Pensando qué sale con eso…', 'Eligiendo las mejores ideas…'];
function setAsking(on, dish, texts = WAITING) {
  $('ask').hidden = on;
  const wait = $('wait');
  wait.hidden = !on;
  wait.replaceChildren();
  if (!on) return;
  const o = oven(null);
  o.classList.add('heating');
  o.querySelector('.fan').classList.add('on');
  const rot = h('p', 'rot');
  rot.setAttribute('aria-hidden', 'true');
  for (const t of texts) rot.append(h('span', '', t));
  wait.append(o, h('h2', '', dish), h('span', 'sr', texts === WAITING ? 'Pensando cómo hacerlo. Tarda unos segundos.' : 'Pensando qué cocinar con eso. Tarda unos segundos.'), rot);
}

let asking = 0; // the latest ask or list owns the home screen; an older reply that lands late paints nothing
// The field set by the app (examples, ideas): a dish, never read as a list, even with a comma.
let setByApp = '';
function setDish(dish, quantity) { $('dish').value = setByApp = dish; $('qty').value = quantity; paintFridge(null); }

let asker = null; // the button that asked: focus goes back to it when the sheet that sells the pack closes
async function ask(dish, quantity, by = $('ask-btn')) {
  const n = ++asking;
  asker = by;
  $('ask-err').hidden = true;
  setAsking(true, dish);
  try {
    const data = await api('/api/suggest', { dish, quantity });
    if (!data || !Array.isArray(data.steps)) throw new Error('La respuesta llegó incompleta. Probá de nuevo.');
    const { id, cached, favorite, note, recipe, recipe_src, ...plan } = data;
    const old = rows && id != null ? rows.find((r) => r.id === id) : null;
    // the server keeps the stored dish/quantity; a cached hit keeps its date and place
    const row = { ...old, id, dish: old ? old.dish : dish, quantity: old ? old.quantity : quantity, plan, favorite: !!favorite, note: String(note ?? '') };
    ({ recipe: row.recipe, recipe_src: row.recipe_src } = toRow({ plan, recipe, recipe_src }));
    if (!cached) row.created_at = new Date().toISOString();
    if (old && cached) rows[rows.indexOf(old)] = row;
    else if (!cached && rows && id != null) rows = [row, ...rows.filter((r) => r !== old)];
    keep();
    if (n === asking) {
      $('ask').reset();
      paintUsing();
      paintFridge(null);
      if (!$('v-home').hidden) openPlan(row, 'home', !!cached); // they may have gone to the Cuaderno meanwhile
      else if (!$('v-book').hidden) renderBook();
      else if (!$('v-plan').hidden && current && current.id === id) openPlan(row, from, !!cached, $('pt-recipe').checked); // this dish's old plan is open
      if (!cached && current === row) writeIn($('plan-steps')); // a plan just written, not one from the notebook
    }
    if (id != null) getRecipe(row); // in the background, for when they open "Receta"
  } catch (err) {
    if (n === asking && !(err instanceof AuthError)) { $('ask-err').textContent = err.message; $('ask-err').hidden = false; }
  } finally {
    if (n === asking) setAsking(false);
  }
}

$('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const dish = $('dish').value.trim();
  if (!dish) { $('dish').focus(); return; }
  const saved = dish === setByApp || (rows || []).some((r) => key(r.dish) === key(dish)); // a retry or a saved name stays a dish
  if (!saved && isList(dish)) fridge(dish);
  else ask(dish, $('qty').value.trim());
});

/* Lo que tengo en la heladera: the same field, read as a list, asks for a few dishes; tapping one asks its plan. */
// A list: 2+ items split by commas, or it starts with "tengo"/"hay". " y " alone is a dish ("Tarta de jamón y queso"),
// and so are a decimal comma ("pollo de 1,5 kg") and a part that is only a quantity ("pollo, 1 kg", "pizza, para 4");
// "2 tomates" is an item.
const QTY = /^\s*(((\d+\s*(y\s+)?)?(\d+([.\/]\d+)?|[½¼¾])|medi[ao])\s*(kg|kilos?|g|grs?|gramos?|l|litros?|ml|cc|porcion(es)?|porción|unidad(es)?|u|tazas?|cucharadas?|cdas?|cucharaditas?|cditas?|cdtas?|docenas?|latas?|paquetes?|pizcas?|oz|lbs?|libras?)?\.?|para\b.*)\s*$/i;
const isList = (s) => /^(tengo|hay)\b/i.test(s.trim()) || s.replace(/(\d),(\d)/g, '$1.$2').split(',').filter((p) => p.trim() && !QTY.test(p)).length >= 2;
function paintFridge(ideas) {
  const box = $('fridge');
  box.replaceChildren(...(ideas || []).map((i) => {
    // straight to ask, not through the form: a dish name must never be read as a list again
    // the options stay until a plan comes, so a failed one leaves the others to pick from
    const b = ideaBtn(i.dish, false, (e) => { $('dish').value = setByApp = i.dish; ask(i.dish, $('qty').value.trim(), e.currentTarget); });
    const more = [i.why, i.missing && 'Falta: ' + i.missing].filter(Boolean).join(' ');
    if (more) b.firstChild.append(h('small', '', more));
    return b;
  }));
  box.hidden = !box.childElementCount;
}
async function fridge(items) {
  const n = ++asking;
  $('ask-err').hidden = true;
  paintFridge(null);
  setAsking(true, items, WAITING_FRIDGE);
  try {
    const data = await api('/api/ideas', { items });
    const ideas = data && Array.isArray(data.ideas) ? data.ideas.filter((i) => i && typeof i.dish === 'string' && i.dish) : [];
    if (!ideas.length) throw new Error('La respuesta llegó incompleta. Probá de nuevo.');
    if (n === asking) paintFridge(ideas.map((i) => ({ dish: i.dish, why: String(i.why ?? ''), missing: String(i.missing ?? '') })));
  } catch (err) {
    if (n === asking && !(err instanceof AuthError)) { $('ask-err').textContent = err.message; $('ask-err').hidden = false; }
  } finally {
    if (n === asking) setAsking(false);
  }
  if (n === asking && !$('fridge').hidden) $('fridge').querySelector('button').focus();
}

for (const b of document.querySelectorAll('[data-ex]')) {
  b.addEventListener('click', () => { setDish(b.dataset.ex, b.dataset.qty || ''); ask(b.dataset.ex, b.dataset.qty || '', b); });
}

/* Notebook */
function when(v) {
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v)
    : new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d/.test(v) ? String(v).replace(' ', 'T') + 'Z' : v);
  if (isNaN(d)) return '';
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  return days === 0 ? 'hoy' : days === 1 ? 'ayer' : d.toLocaleDateString('es-AR', { day: 'numeric', month: 'short' });
}

function blank(text, btnText, onClick) {
  const p = h('div', 'blank');
  p.append(h('p', '', text));
  if (btnText) { const b = h('button', 'btn', btnText); b.type = 'button'; b.addEventListener('click', onClick); p.append(b); }
  return p;
}

function renderBook() {
  const box = $('book');
  const onlyFav = $('f-fav').checked;
  if (!rows) {
    box.replaceChildren(bookErr ? blank(bookErr, 'Reintentar', refreshBook) : blank('Abriendo el cuaderno…'));
    return;
  }
  const list = onlyFav ? rows.filter((r) => r.favorite) : rows;
  if (!list.length) {
    if (!onlyFav) { box.replaceChildren(blank('El cuaderno está vacío. Cada plato que consulten queda anotado acá.', 'Consultar un plato', () => show('home'))); return; }
    const b = blank('Todavía no hay recetas. Abrí un plato y tocá "Guardar en recetas", o agregá una tuya.', 'Agregar receta', openRnew);
    b.querySelector('.btn').classList.add('btn-main');
    box.replaceChildren(b);
    return;
  }
  const ul = h('ul');
  if (onlyFav) { // first line of Recetas, written like a line of the notebook
    const add = h('button', 'row add'), plus = h('span', 'plus', '+'), mid = h('span', 'mid'), li = h('li');
    add.type = 'button';
    add.id = 'rec-add';
    plus.setAttribute('aria-hidden', 'true');
    mid.append(h('b', '', 'Agregar receta'));
    add.append(plus, mid);
    add.addEventListener('click', openRnew);
    li.append(add);
    ul.append(li);
  }
  for (const r of list) {
    const b = h('button', 'row');
    b.type = 'button';
    if (r.favorite && !onlyFav) { // on Recetas every row is saved: the star only tells rows apart on Historial
      const star = $('fav').querySelector('svg').cloneNode(true);
      b.append(star, h('span', 'sr', 'En recetas: '));
    }
    const mid = h('span', 'mid');
    mid.append(h('b', '', title(r)));
    const info = h('span', 'info');
    if (r.plan.steps.length) for (const s of r.plan.steps) info.append(h('span', 'pill', String((s && s.program) ?? '?')));
    else info.append(h('span', 'pill', 'Sin horno'));
    info.append(h('span', '', [when(r.created_at), r.quantity].filter(Boolean).join(', ')));
    mid.append(info);
    if (r.note) mid.append(h('span', 'hand', r.note));
    const go = h('span', 'go', '›');
    go.setAttribute('aria-hidden', 'true');
    b.append(mid, go);
    b.addEventListener('click', () => openPlan(r, 'book'));
    const li = h('li');
    li.append(b);
    ul.append(li);
  }
  box.replaceChildren(ul);
}

async function refreshBook() {
  bookErr = '';
  renderBook();
  try { await loadHistory(); } catch (e) {
    if (e instanceof AuthError) return;
    bookErr = e.message;
    if (rows) toast(e.message);
  }
  renderBook();
}

$('f-all').addEventListener('change', renderBook);
$('f-fav').addEventListener('change', renderBook);
for (const t of document.querySelectorAll('.tab')) t.addEventListener('click', async () => { if (await canLeave()) show(t.dataset.go); });
$('back').addEventListener('click', () => {
  if (!$('v-rnew').hidden) show(from, true);
  else if (!$('v-redit').hidden) leaveRedit();
  else if (!$('v-cook').hidden) leaveCook();
  else if (!$('v-mem').hidden) leaveMem();
  else if (noteDirty()) memSure().then((ok) => { if (ok) show(from, true); });
  else show(from, true);
});

/* Idea of the day and "Ideas para ahora" (spec 6, 7): one GET a day; the slot comes from this phone's clock. */
let today = null;   // { day, idea, slots } as GET /api/today answers it
let todayReq = null, todayErr = '', todayAt = 0;
const pad2 = (n) => String(n).padStart(2, '0');
const dayNow = () => { const d = new Date(Date.now() - 6 * 3600e3); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }; // a day of ideas runs 6:00 to 5:59
const slotNow = () => { const hr = new Date().getHours(); return hr >= 6 && hr < 11 ? 'manana' : hr >= 11 && hr < 15 ? 'mediodia' : hr >= 15 && hr < 19 ? 'tarde' : 'noche'; };
const todayNow = () => (today && today.day === dayNow() ? today : null);
// The idea as a row (null if malformed), and the saved Cuaderno row it names, if it is still in Recetas.
const ideaRow = (t) => t && t.idea && toRow({ id: null, dish: t.idea.dish, quantity: '', plan: t.idea.plan, recipe: t.idea.recipe, recipe_src: t.idea.recipe_src });
const savedRow = (id) => (id != null && rows && rows.find((r) => r.id === id && r.favorite)) || null;

function loadToday() {
  if (todayReq) return todayReq;
  todayErr = '';
  todayAt = Date.now();
  todayReq = api('/api/today').then((data) => {
    if (!data || typeof data.day !== 'string' || !data.slots || !ideaRow(data)) throw new Error('La idea de hoy llegó incompleta. Probá de nuevo.');
    today = data;
    if (!DEMO) try { localStorage.setItem(TODAY, JSON.stringify(data)); } catch {}
  }).catch((e) => {
    if (!(e instanceof AuthError)) todayErr = e.message; // Cocinar shows no message; v-today does
  }).finally(() => {
    todayReq = null;
    paintIdeas();
    paintToday();
  });
  paintIdeas();
  paintToday();
  return todayReq;
}
// The other phone may have saved it, or the day turned at 6:00. A failed load waits a minute before asking again.
function freshToday() {
  if (!todayReq && (todayNow() ? Date.now() - todayAt > 600e3 : Date.now() - todayAt > 60e3)) loadToday();
}

function ideaBtn(text, star, onClick) {
  const b = h('button', 'idea'), go = h('span', 'go', '›');
  b.type = 'button';
  go.setAttribute('aria-hidden', 'true');
  b.append(h('span', '', text));
  if (star) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', 'De tus recetas');
    use.setAttribute('href', '#i-star');
    svg.append(use);
    b.append(svg);
  }
  b.append(go);
  b.addEventListener('click', onClick);
  return b;
}
function paintIdeas() {
  const t = todayNow(), list = [];
  const slot = t && t.slots && Array.isArray(t.slots[slotNow()]) ? t.slots[slotNow()] : [];
  for (const i of slot) {
    if (!i || typeof i.dish !== 'string' || !i.dish) continue;
    if (i.id != null) {
      const r = savedRow(i.id);
      if (r) list.push(ideaBtn(title(r), true, () => openPlan(r, 'home', true))); // deleted or taken out of Recetas: left out
    } else {
      list.push(ideaBtn(i.dish, false, (e) => { setDish(i.dish, ''); ask(i.dish, '', e.currentTarget); })); // as if typed, never read as a list
    }
  }
  const idea = ideaRow(t);
  if (idea) {
    const b = ideaBtn('Hoy: ' + idea.dish.charAt(0).toLowerCase() + idea.dish.slice(1), false, goToday);
    b.id = 'today-row';
    list.push(b);
  }
  const busy = !list.length && !!todayReq; // first load of the day: lines that pulse while the ideas are made
  if (busy) {
    const rot = h('p', 'rot');
    rot.setAttribute('aria-hidden', 'true');
    for (const w of WAITING_IDEAS) rot.append(h('span', '', w));
    list.push(rot, h('span', 'sr', 'Armando ideas para ahora.'));
    for (let n = 0; n < 3; n++) { const k = h('div', 'skel'); k.setAttribute('aria-hidden', 'true'); k.append(h('i')); list.push(k); }
  }
  $('ideas').replaceChildren($('ideas-h'), ...list);
  $('ideas').setAttribute('aria-busy', busy);
  $('ideas').hidden = !list.length;
}

function goToday() {
  const t = todayNow(), r = t && savedRow(t.idea.row_id);
  if (r) { openPlan(r, 'home', true); return; } // one of their saved dishes: its plan screen, not v-today (6.1)
  from = 'home';
  show('today');
  paintToday();
}

function paintToday() {
  if ($('v-today').hidden) return;
  const t = todayNow(), idea = ideaRow(t), state = $('today-state');
  if (t && savedRow(t.idea.row_id)) { goToday(); return; }
  $('today-idea').hidden = !idea;
  if (idea) {
    state.replaceChildren();
    const r = idea.recipe, steps = idea.plan.steps;
    $('today-dish').textContent = idea.dish;
    $('today-sub').textContent = 'La idea de hoy.' + (r && r.servings ? ' Rinde ' + r.servings + '.' : '');
    const page = $('today-page');
    page.hidden = !r || !(r.ingredients.length || r.steps.length);
    if (!page.hidden) recipePage(page, r, steps, false);
    $('today-sec').hidden = !steps.length;
    $('today-steps').replaceChildren(...steps.map((s, i) => stepCard(s || {}, i, steps.length)));
    $('today-tip').hidden = !idea.plan.tip;
    $('today-tip-text').textContent = idea.plan.tip || '';
    paintCookStart();
    return;
  }
  $('today-dish').textContent = 'Idea del día';
  if (todayReq) {
    const w = h('div', 'ficha wait');
    w.setAttribute('role', 'status');
    w.append(h('h2', '', 'Buscando la idea de hoy'));
    state.replaceChildren(w);
  } else if (todayErr) {
    const err = h('p', 'err', todayErr), b = h('button', 'btn btn-wide', 'Reintentar');
    err.setAttribute('role', 'alert');
    b.type = 'button';
    b.addEventListener('click', loadToday);
    state.replaceChildren(err, b);
  } else {
    const b = blank('Hoy no hay idea del día. Llega a la mañana, a la hora que elijan en Avisos.', 'Ir a Cocinar', () => show('home'));
    b.classList.add('pad');
    state.replaceChildren(b);
  }
}

$('today-save').addEventListener('click', async () => {
  const t = todayNow(), b = $('today-save');
  if (!t) return;
  b.disabled = true;
  b.textContent = 'Guardando…';
  try {
    const row = toRow(await api('/api/today/save', { day: t.day }));
    if (!row) throw new Error('El servidor no respondió bien. Probá de nuevo en un rato.');
    if (rows) rows = [row, ...rows.filter((x) => x.id !== row.id)];
    keep();
    t.idea.row_id = row.id; // from now on the "Hoy" row opens the saved dish
    if (!DEMO) try { localStorage.setItem(TODAY, JSON.stringify(t)); } catch {}
    if (!$('v-today').hidden) { openPlan(row, 'home', true); toast('Guardado en recetas'); }
  } catch (e) {
    if (!(e instanceof AuthError)) toast(e.message);
  } finally {
    b.disabled = false;
    b.textContent = 'Guardar en recetas';
  }
});

// ?v=today: once, after the gate, with the Cuaderno at hand to tell a saved dish from a new idea.
function consumeLaunch() {
  if (!launch || !$('v-gate').hidden) return;
  const v = launch;
  launch = null;
  if (v === 'today' && !$('v-home').hidden) goToday();
  if (v === 'cook') cookLaunch();
}

// Once past the gate: the cooking (if any), this phone's avisos, and the sheet by itself the first time.
async function afterGate() {
  const opening = launch;
  loadCook();
  await checkPush().catch(() => {});
  if (!pushOn && !opening && !seen(AV_SEEN) && !$('v-home').hidden && !(seen(INS_SEEN) && avPanel() === 'install')) openAvisos(false); // not the install steps twice
}

/* Cocinar: a chip to a dish already in Recetas. Reads the phone's copy of the Cuaderno, no request. */
let usingRow = null;
function paintUsing() {
  const k = key($('dish').value);
  usingRow = null;
  let best = Infinity;
  if (k.length >= 4 && rows) {
    for (const r of rows) {
      if (!r.favorite) continue;
      const names = [key(title(r)), key(r.dish)].filter((n) => n.length >= 4); // a short saved name ("pan") would sit inside too many dishes
      const exact = names.includes(k);
      if (!exact && !names.some((n) => n.includes(k) || k.includes(n))) continue;
      const rank = (exact ? 0 : 2e3) + (r.recipe_src === 'mine' ? 0 : 1e3) + title(r).length; // exact, then theirs, then shortest
      if (rank < best) { best = rank; usingRow = r; }
    }
  }
  $('using').hidden = !usingRow;
  if (usingRow) $('using').querySelector('b').textContent = title(usingRow);
}
$('dish').addEventListener('input', () => { paintUsing(); paintFridge(null); });
$('using-btn').addEventListener('click', () => { if (usingRow) openPlan(usingRow, 'home', true); });

/* Their own recipe: read it from text or a photo, review it, save it. */
const READ_ERR = 'No pude leer la receta. Probá con una foto más nítida o pegá el texto.';
function rnewBusy(on) {
  for (const id of ['rnew', 'rnew-or', 'rnew-file', 'rnew-hand']) $(id).hidden = on;
  $('rnew-wait').hidden = !on;
}
function openRnew(origin) { // from the Cuaderno the listener passes a click event
  from = origin === 'home' ? 'home' : 'book';
  rnewBusy(false);
  $('rnew-err').hidden = true;
  show('rnew');
}
async function readRecipe(getBody) {
  $('rnew-err').hidden = true;
  rnewBusy(true);
  try {
    const r = await api('/api/recipe/read', await getBody());
    if (!r || !Array.isArray(r.ingredients) || !Array.isArray(r.steps)) throw new Error(READ_ERR);
    if ($('v-rnew').hidden) return; // they left while it was reading
    $('rtext').value = '';
    openRedit(null, { title: r.dish, servings: r.servings, ingredients: r.ingredients, steps: r.steps });
  } catch (e) {
    if (!(e instanceof AuthError)) { $('rnew-err').textContent = e.message; $('rnew-err').hidden = false; }
  } finally {
    rnewBusy(false);
    $('rphoto').value = ''; // the same photo can be chosen again
  }
}
// Long side down to 1600 px as JPEG: enough to read, and small enough for the request. The CSP has no blob:, so no preview.
async function photoData(file) {
  try {
    const img = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.round(img.width * k);
    c.height = Math.round(img.height * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    if (img.close) img.close();
    return { image: { media_type: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.85).split(',')[1] } };
  } catch {
    throw new Error(READ_ERR);
  }
}
$('rnew').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('rtext').value.trim();
  if (!text) { $('rtext').focus(); return; }
  readRecipe(async () => ({ text }));
});
$('rphoto').addEventListener('change', () => {
  const file = $('rphoto').files[0];
  if (file) readRecipe(() => photoData(file));
});
$('rnew-hand').addEventListener('click', () => openRedit(null, {}));
$('ask-mine').addEventListener('click', () => openRnew('home'));

const lines = (v) => v.split('\n').map((l) => l.trim()).filter(Boolean);
const reditFields = ['r-title', 'r-yield', 'r-ing', 'r-steps'];
const reditText = () => reditFields.map((id) => $(id).value).join('\0');
let reditWas = ''; // what the form was filled with: an edit asks before it is dropped only when the text changed
let reditFlow = 0, reditSaving = false, savingId = null; // which form is open; one save at a time, so no duplicate row; the row an edit save is writing
const reditLost = new Map(); // by row id (null: a new recipe), what a failed save left after they moved on; the form opens with it
const putRedit = (text) => text.split('\0').forEach((v, i) => { $(reditFields[i]).value = v; });
function reditBusy(on) {
  $('redit').hidden = $('redit-drop').hidden = on && !editRow;
  $('redit-wait').hidden = !on || !!editRow; // an edit is a plain write: the button waits instead
  $('redit-save').disabled = on;
  for (const id of reditFields) $(id).readOnly = on; // what is typed now would not be in the save
  $('redit-save').textContent = on && editRow ? 'Guardando…' : editRow ? 'Guardar cambios' : 'Guardar receta';
}
function openRedit(row, f) {
  editRow = row;
  $('redit-title').textContent = row ? 'Editar receta' : 'Revisá la receta';
  $('redit-drop').textContent = row ? 'Cancelar' : 'Descartar';
  fillRedit(f);
  const id = row ? row.id : null;
  if (reditLost.has(id) && (row || !f.title)) { putRedit(reditLost.get(id)); reditLost.delete(id); }
  $('redit-err').hidden = true;
  reditFlow++;
  reditBusy(!!row && savingId === row.id); // this row's last edit is still being saved: wait, then refill
  $('redit-save').disabled = reditSaving; // the last form's save is still out
  show('redit');
}
function fillRedit(f) {
  $('r-title').value = f.title || '';
  $('r-yield').value = f.servings || '';
  $('r-ing').value = (f.ingredients || []).map(String).join('\n');
  $('r-steps').value = (f.steps || []).map(String).join('\n');
  reditWas = reditText();
}
// Open, or under a timer opened from here; text already on its way to the server is not lost (reditLost)
const reditOpen = () => !$('v-redit').hidden || (!$('v-cook').hidden && cookBack === 'redit');
const reditDirty = () => reditOpen()
  && (editRow ? savingId !== editRow.id && reditText() !== reditWas : $('redit-wait').hidden && reditFields.some((id) => $(id).value.trim()));
const reditSure = () => (editRow ? memSure() : sure('¿Descartar esta receta?', 'Sí, descartar'));
async function leaveRedit() {
  if (reditDirty() && !(await reditSure())) return;
  if (editRow) backToPlan(); else show(from, true);
}
// The tab bar and "Listo" on a timer leave whatever is open: true when nothing typed is lost, or they said yes
const canLeave = async () => (reditDirty() ? reditSure() : memDirty() || noteDirty() ? memSure() : true);
$('redit-drop').addEventListener('click', leaveRedit);
$('redit').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (reditSaving) return;
  const flow = reditFlow, here = () => flow === reditFlow && !$('v-redit').hidden; // still on this form
  const under = () => flow === reditFlow && !$('v-cook').hidden && cookBack === 'redit'; // or under a timer opened from it
  const err = (msg) => { $('redit-err').textContent = msg; $('redit-err').hidden = false; };
  const body = { dish: $('r-title').value.trim(), servings: $('r-yield').value.trim(), ingredients: lines($('r-ing').value), steps: lines($('r-steps').value) };
  if (!body.dish) { err('Ponele un título.'); $('r-title').focus(); return; }
  if (!body.ingredients.length && !body.steps.length) { err('Falta al menos un ingrediente o un paso.'); $('r-ing').focus(); return; }
  $('redit-err').hidden = true;
  const edit = editRow, text = reditText();
  reditSaving = true;
  savingId = edit ? edit.id : null;
  reditBusy(true);
  try {
    if (edit) {
      const row = toRow(await api('/api/history/' + encodeURIComponent(edit.id), body));
      if (!row) throw new Error('No pude guardar la receta. Probá de nuevo.');
      patchRow(edit.id, { dish: row.dish, quantity: row.quantity, recipe: row.recipe });
      // Edit reopened on this row while saving: it shows the old text, so a second save would undo this one
      if (flow !== reditFlow && editRow && editRow.id === edit.id) fillRedit({ title: row.dish, ...row.recipe });
      // still on the form, or already back on this plan (left while saving): show the edited recipe
      if (current && current.id === edit.id) {
        if (here() || !$('v-plan').hidden) openPlan(current, from, true, true);
        else { planStale = true; if (under()) cookBack = 'plan'; }
      }
    } else {
      const row = toRow(await api('/api/history', body));
      if (!row) throw new Error('No pude guardar la receta. Probá de nuevo.');
      if (rows) rows = [row, ...rows.filter((r) => r.id !== row.id)];
      keep();
      if (here()) openPlan(row, from, true);
      else if (under()) cookBack = 'book'; // saved: "Volver" must not bring back a form that would save it twice
      else if (!$('v-book').hidden) renderBook();
    }
    toast('Receta guardada');
  } catch (e) {
    if (e instanceof AuthError) return;
    if (here()) err(e.message); // the form comes back with everything that was typed
    else if (under()) toast(e.message);
    else if (edit && editRow && editRow.id === edit.id && reditOpen()) { putRedit(text); err(e.message); } // reopened on this row meanwhile, locked: it gets the text back
    else {
      reditLost.set(edit ? edit.id : null, text);
      toast('No pude guardar la receta. Quedó escrita en "' + (edit ? 'Editar receta' : $('rnew-hand').textContent.trim()) + '".');
    }
  } finally {
    reditSaving = false;
    savingId = null;
    reditBusy(false); // whichever form is open now, this one or one opened meanwhile
  }
});

/* Gate: an email and the 6-digit code sent to it, or the code a house shares. */
let who = DEMO ? (new URLSearchParams(location.search).has('recetas') ? 'vos@ejemplo.com' : null) : localStorage.getItem(WHO); // the account's email, shown next to "Cerrar sesión"; null with a house code
let mail = '';                       // where the code went
let againAt = 0, againTimer = 0;     // "Mandar otro código" waits, so a slow email is not asked for twice
const AGAIN_S = 30;
const WRONG = 'Ese código no es o ya venció. Probá de nuevo o pedí otro.';
// The server's own words when it sent any; ours for that status when it did not.
const why = (err, ours) => (err.net || err.said ? err.message : ours[err.status] || err.message);
const digits = (s) => s.replace(/\D/g, '').slice(0, 6);
// While a form waits for its answer, its button says so and cannot be tapped twice.
async function busy(btn, label, work) {
  const text = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try { await work(); } finally { btn.disabled = false; btn.textContent = text; }
}

// A new account on this phone: nothing kept from the one before (memory is already empty: every way out reloads the page).
function arrive(email) {
  who = email;
  if (DEMO) return;
  localStorage.removeItem(CACHE);
  localStorage.removeItem(TODAY);
  if (!email) localStorage.removeItem(WHO); else { localStorage.removeItem(KEY); try { localStorage.setItem(WHO, email); } catch {} }
}
function paintAcct() {
  $('out').hidden = $('acct-del-box').hidden = $('legal').hidden = !who;
  $('out-mail').textContent = who || '';
  $('acct').hidden = !who || left == null;
  $('acct-left').textContent = left == null ? '' : leftText();
}

/* The recipes of an account, and the pack of 50 it pays for with Mercado Pago. None of this for a phone with the house code. */
let left = null;   // recipes left; null with a house code, or until /api/me says
let buying = null; // {at, left}: gone to Mercado Pago to pay, the answer still to come. Kept on the phone: paying leaves this page.
if (!DEMO) try { buying = JSON.parse(localStorage.getItem(PACK)); } catch {}
const leftText = () => (left === 0 ? 'No te quedan recetas' : left === 1 ? 'Te queda 1 receta' : `Te quedan ${left} recetas`);
function setLeft(n) { left = typeof n === 'number' ? n : null; paintAcct(); }
function setBuying(b) {
  buying = b;
  if (!DEMO) try { if (b) localStorage.setItem(PACK, JSON.stringify(b)); else localStorage.removeItem(PACK); } catch {}
}
// Asked again each time the Cuaderno opens: the line under it is never an old count.
function readLeft() { if (who) whoAmI().then((me) => { if (me && me !== 401) setLeft(me.recipes_left); }); }

// The address to pay at comes in an answer: the page goes only to Mercado Pago's own, over https.
function mpUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && /(^|\.)mercadopago\.com(\.ar)?$/.test(u.hostname) ? u.href : null;
  } catch { return null; }
}
if (DEMO) console.assert(mpUrl('https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=1') && mpUrl('https://mercadopago.com/x')
  && !['http://www.mercadopago.com.ar/', 'https://mercadopago.com.evil.com/', 'https://evilmercadopago.com/', 'https://mercadopago.com@evil.com/', 'https://evil.com/?mercadopago.com',
    'javascript:alert(1)', '/checkout', '', undefined].some(mpUrl), 'mpUrl lets a wrong address through');

// POST /api/pack/check: the server asks Mercado Pago whether a payment came in. True, and said, when there are more recipes than `base`.
async function packCheck(base) {
  let n;
  try { n = (await send('/api/pack/check', {}, 'POST')).recipes_left; } catch { return false; } // no answer: nothing is known, nothing is said
  if (typeof n !== 'number') return false;
  setLeft(n);
  if (typeof base !== 'number' || n <= base) return false;
  setBuying(null);
  $('pack').close();
  $('ask-err').hidden = true; // "Ya usaste todas tus recetas" is no longer so
  toast(`Entró tu pago. ${leftText()}.`);
  return true;
}
// In front again with a purchase open (back from Mercado Pago, or the page opened anew): did it come in? The address to pay at lasts a day.
let checking = false; // coming to the front can be told twice (visibilitychange and pageshow): one question, one toast
function packBack() {
  if (!buying || !who || checking) return;
  if (!(Date.now() - buying.at < 864e5)) return setBuying(null);
  checking = true;
  packCheck(buying.left).finally(() => { checking = false; });
}
let packBy = null;
function openPack(out, by) {
  packBy = by;
  $('pack-title').textContent = out ? 'Te quedaste sin recetas' : 'Sumá 50 recetas';
  $('pack-err').hidden = true;
  const d = $('pack');
  if (!d.open) { if (typeof d.showModal === 'function') d.showModal(); else d.open = true; }
  $('pack-title').focus();
}
$('pack-open').addEventListener('click', () => openPack(left === 0, $('pack-open')));
// The browser gives focus back by itself, except to a button that was hidden when the sheet opened, as after a 402.
$('pack').addEventListener('close', () => {
  $('pack-form').reset(); // a DNI doesn't wait on the screen for whoever opens it next
  for (const el of [packBy, $('dish')]) if (el && document.activeElement === document.body) el.focus();
});
$('pack-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if ($('pack-go').disabled) return;
  const nombre = $('pay-name').value.trim(), apellido = $('pay-last').value.trim(), dni = $('pay-dni').value.replace(/[.\s]/g, '');
  const wrong = !nombre ? ['pay-name', 'Escribí tu nombre.'] : !apellido ? ['pay-last', 'Escribí tu apellido.']
    : !/^\d{7,8}$/.test(dni) ? ['pay-dni', 'El DNI tiene 7 u 8 números.'] : null;
  $('pack-err').hidden = !wrong;
  if (wrong) {
    $('pack-err').textContent = wrong[1];
    return $(wrong[0]).focus();
  }
  try {
    await busy($('pack-go'), 'Abriendo Mercado Pago…', async () => {
      const url = mpUrl((await send('/api/pack', { nombre, apellido, dni }, 'POST')).url);
      if (!url) throw new Error('No pude abrir Mercado Pago. Probá de nuevo en un rato.');
      setBuying({ at: Date.now(), left });
      if (DEMO) setTimeout(packBack, 1500); else location.assign(url); // the demo goes nowhere: its payment comes in by itself
      await new Promise((r) => setTimeout(r, 3000)); // the button still says so while the page leaves
    });
  } catch (err) {
    $('pack-err').textContent = err.message || 'No pude abrir Mercado Pago. Probá de nuevo en un rato.';
    $('pack-err').hidden = false;
  }
});

// The screen Mercado Pago comes back to, a step of the gate so nothing of the app starts under it. It may be a browser that is not signed in
// (an installed app on the iPhone pays in another one): it only tells the server which order to look at, and repeats what Mercado Pago said.
// The status in the address is anyone's to write: it picks the words and nothing else, and the words never say the recipes were added.
// Only recipes_left says that, in the app (packBack, and the line under the Cuaderno). A status it does not know reads as still waiting.
function showPago() {
  const ok = pago.status === 'approved', no = ['rejected', 'failure', 'failed', 'cancelled', 'canceled', 'expired', 'null'].includes(pago.status);
  const say = (text) => { $('pago-sub').textContent = text + (who ? '' : ' Ya podés cerrar esta ventana y volver a Hornero.'); };
  $('pago-title').textContent = ok ? 'Pago aprobado' : no ? 'El pago no se hizo' : 'Tu pago está en camino';
  if (ok) say('Hornero suma tus 50 recetas apenas lo confirma con Mercado Pago.');
  else if (no) say('Mercado Pago no lo aprobó. Podés probar de nuevo cuando quieras.');
  else say('Cuando Mercado Pago lo confirme, tus 50 recetas aparecen solas.');
  $('pago-back').hidden = !who;
  gate('pago');
  if (!/^[A-Za-z0-9]{1,64}$/.test(pago.id) || pago.id === 'null') return; // no order in the address: the app asks by itself once they are back in it (packBack)
  const body = { type: 'order', data: { id: pago.id } };
  // Not through api(): signed out is the usual case here, and a 401 there forgets the phone.
  (DEMO ? demoApi('/api/pack/paid', body, 'POST') : fetch('/api/pack/paid', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => { if (!r.ok) throw 0; }))
    .catch(() => { if (!no) say('Tus 50 recetas pueden tardar unos minutos en aparecer.'); });
}
$('pago-back').addEventListener('click', () => location.replace(DEMO ? '?demo&recetas=' + demo.left : location.pathname));
// Inside: what the phone kept is on screen at once, and the first call checks the house code or the session in the background.
function comeIn() {
  paintAcct();
  show('home');
  afterGate();
  const first = loadHistory().catch(() => {}); // a 401 already reloaded to the gate
  first.then(paintIdeas);
  if (rows) consumeLaunch(); else first.then(consumeLaunch);
  packBack();
}
// GET /api/me, outside api(): nobody signed in (no house) is an answer here, not an error. Resolves to the body, 401, or null when nothing useful came in 6 s
// (no server yet, no network, a hang), and nobody is thrown out for that.
function whoAmI() {
  if (DEMO) return Promise.resolve(who ? { email: who, recipes_left: demo.left } : null);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 6000);
  return fetch('/api/me', { signal: ctl.signal })
    .then((r) => (r.status === 401 ? 401 : r.ok ? r.json().then((me) => (me.house ? me : 401)) : null))
    .catch(() => null)
    .finally(() => clearTimeout(timer));
}

function paintAgain() {
  const left = Math.ceil((againAt - Date.now()) / 1000);
  $('code-again').disabled = left > 0;
  $('code-again').textContent = left > 0 ? `Mandar otro código en 0:${String(left).padStart(2, '0')}` : 'Mandar otro código';
  if (left <= 0) { clearInterval(againTimer); againTimer = 0; }
}
async function sendCode(to, btn) {
  const step = btn === $('mail-btn') ? 'mail' : 'code';
  // Got in or went to another step meanwhile: a late answer must not pull them back.
  const left = () => $('v-gate').hidden || document.querySelector(`#v-gate [data-step="${step}"]`).hidden;
  try {
    await busy(btn, 'Mandando…', () => api('/api/login', { email: to }));
  } catch (err) {
    paintAgain();
    if (left()) return;
    return gate(step, err instanceof AuthError ? 'No pude mandar el código. Probá de nuevo.' : why(err, {
      400: 'Ese email no parece válido. Revisalo.',
      429: 'Pediste demasiados códigos. Esperá unos minutos y probá de nuevo.',
      502: 'No pude mandar el email. Probá de nuevo en un rato.',
    }));
  }
  if (left()) return;
  mail = to.toLowerCase(); // as the server keeps it and /api/me answers it
  $('code-to').textContent = to;
  againAt = Date.now() + AGAIN_S * 1000;
  clearInterval(againTimer);
  againTimer = setInterval(paintAgain, 1000);
  paintAgain();
  if (step === 'code') toast('Listo, te mandé otro código.'); else $('otp').value = '';
  gate('code');
}
$('mail-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if ($('mail-btn').disabled) return;
  const to = $('email').value.trim();
  if (!to) return gate('mail', 'Escribí tu email.');
  if (!$('email').checkValidity() || !to.includes('.')) return gate('mail', 'A ese email le falta algo. Revisalo.');
  sendCode(to, $('mail-btn'));
});
$('code-again').addEventListener('click', () => sendCode(mail, $('code-again')));

async function verify() {
  if ($('code-btn').disabled) return;
  const code = digits($('otp').value);
  if (code.length < 6) return gate('code', 'El código tiene 6 números.');
  const email = mail; // "Cambiar el email" can change it before the answer
  try {
    await busy($('code-btn'), 'Comprobando…', () => api('/api/login/verify', { email, code }));
  } catch (err) {
    gate('code', err instanceof AuthError ? WRONG : why(err, { 400: WRONG, 429: 'Demasiados intentos. Esperá unos minutos y pedí otro código.' }));
    return $('otp').select();
  }
  clearInterval(againTimer);
  $('otp').value = '';
  arrive(email);
  comeIn();
}
$('code-form').addEventListener('submit', (e) => { e.preventDefault(); verify(); });
// Typed, pasted or filled in by the phone from the email: only its digits stay, and the sixth one sends it.
$('otp').addEventListener('input', () => {
  const v = digits($('otp').value);
  if ($('otp').value !== v) $('otp').value = v;
  if (v.length === 6) verify();
});
for (const b of document.querySelectorAll('#v-gate [data-to]')) b.addEventListener('click', () => gate(b.dataset.to));

$('gate-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const code = $('code').value.trim();
  if (!code) return gate('house', 'Escribí el código.');
  arrive(null);
  if (!DEMO) localStorage.setItem(KEY, code);
  try {
    await busy($('gate-btn'), 'Comprobando…', loadHistory); // no verify endpoint: the first real call checks the code
  } catch (err) {
    if (!DEMO) localStorage.removeItem(KEY); // not in with it yet: a reload must come back to the gate
    return gate('house', err instanceof AuthError ? 'Ese código no es. Probá de nuevo.' : err.message);
  }
  $('code').value = '';
  paintAcct();
  show('home');
  afterGate();
  consumeLaunch();
});

$('out').addEventListener('click', async () => {
  if (!(await sure('¿Cerrar sesión en este teléfono?', 'Sí, cerrar sesión'))) return;
  $('out').disabled = true;
  // While the session still answers: this phone stops getting the account's avisos. Best effort, the server drops a dead subscription anyway.
  if (avSub) await api('/api/push/sub', { endpoint: avSub.endpoint }, 'DELETE').catch(() => {});
  try {
    await api('/api/logout', {});
  } catch (err) {
    if (err instanceof AuthError) return; // already out: api() is reloading to the gate
    // the cookie is the server's to drop: without its answer this phone is still in, and says so
    $('out').disabled = false;
    pushSaved = false; // still in, so checkPush gives the server its subscription back
    checkPush().catch(() => {});
    return toast(err.net ? 'No hay conexión: la sesión sigue abierta. Probá de nuevo.' : err.message);
  }
  signedOff();
});
// The server said the session is over, by logout or with the account deleted: the avisos stop here and nothing of it stays on this phone.
async function signedOff(flash) {
  if (avSub) await avSub.unsubscribe().catch(() => {});
  if (DEMO_ANY) return location.assign('/'); // a visitor goes back to the landing; a reload would open the same demo
  forget(flash);
}
const openMore = () => { from = 'book'; show('more'); };
$('more-open').addEventListener('click', openMore);
if (DEMO) for (const a of $('legal').children) a.search = location.search; // so their Volver comes back to the demo
function fbOpen(open) {
  $('fb-form').hidden = !open;
  $('fb-open').setAttribute('aria-expanded', open);
}
$('fb-open').addEventListener('click', () => { fbOpen($('fb-form').hidden); if (!$('fb-form').hidden) $('fb-text').focus(); });
$('fb-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!$('fb-text').value.trim()) return $('fb-text').focus();
  try {
    await busy($('fb-send'), 'Enviando…', () => api('/api/feedback', { text: $('fb-text').value }));
    $('fb-text').value = '';
    fbOpen(false);
    $('fb-open').focus(); // the field that had it is now hidden
    toast('Gracias por tu opinión');
  } catch (err) {
    // the form stays open so what they wrote is not lost
    if (!(err instanceof AuthError)) toast(err.message);
  }
});
$('acct-del').addEventListener('click', async () => {
  if (!(await sure('¿Borrar la cuenta de ' + who + '? Se borran tu Cuaderno con todas sus recetas, la Memoria de la cocina y las recetas que te quedan por usar, aunque las hayas pagado. No se puede deshacer.', 'Sí, borrar la cuenta'))) return;
  $('acct-del').disabled = $('out').disabled = true;
  try {
    // Nothing is taken from this phone before the answer: the server drops the account's subscriptions with it.
    await api('/api/account/delete', {});
  } catch (err) {
    if (err instanceof AuthError) return; // already out: api() is reloading to the gate
    $('acct-del').disabled = $('out').disabled = false;
    return toast(err.message); // no connection and the server each have their own words; an answer lost on the way is found out on the next try (delLost)
  }
  signedOff('gone');
});
// The account changed in another tab: this one starts over instead of mixing two accounts.
addEventListener('storage', (e) => { if ((e.key === WHO || e.key === KEY) && $('v-gate').hidden) location.reload(); });

/* Cooking (spec 3): one per house, owned by the server. The phone draws from its timestamps, corrected by the server's "now",
   and asks again when a moment passes (the server moves the state on), on coming back, and on every tap. */
const MIN = 60000;
let cook = null;          // as GET /api/cook answers it, or null
let cookLoaded = false;   // the first answer arrived
let cookErr = false;      // the last refetch failed: keep drawing from the last timestamps
let cookBusy = false;     // a tap in flight
let cookReq = null, cookReqGen = 0, cookPolled = 0, cookTimer = 0;
let cookGen = 0;          // bumped by every tap and start: a GET sent before one answers an older state, and is dropped
let skew = 0;             // server clock minus this phone's
let cookBack = 'home';    // view "Volver" returns to
let nowDone = '';         // reminder card closed with "Hecho" on this phone
const srvNow = () => Date.now() + skew;
const lowFirst = (s) => s.charAt(0).toLowerCase() + s.slice(1);
const hhmm = (ms) => { const d = new Date(Math.round((ms - skew) / MIN) * MIN); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }; // a server moment on this phone's clock
const fmtH = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return s < 3600 ? fmt(ms) : Math.floor(s / 3600) + ':' + pad2(Math.floor(s / 60) % 60) + ':' + pad2(s % 60); }; // a scheduled start, up to 24 h
const fmt = (ms) => { const s = Math.max(0, Math.ceil(ms / 1000)); return pad2(Math.floor(s / 60)) + ':' + pad2(s % 60); }; // minutes up to 300, no hours
const setText = (id, t) => { if ($(id).textContent !== t) $(id).textContent = t; }; // live regions speak only on a change

function setCook(data) {
  if (!data || typeof data.now !== 'number') throw new Error('El servidor no respondió bien. Probá de nuevo en un rato.');
  skew = data.now - Date.now();
  const c = data.cook;
  cook = c && c.plan && Array.isArray(c.plan.steps) && c.plan.steps[c.step] ? c : null;
  cookLoaded = true;
  cookErr = false;
  clearInterval(cookTimer);
  cookTimer = cook ? setInterval(tickCook, 1000) : 0;
  paintCookAll();
}

function loadCook() {
  if (cookReq && cookReqGen === cookGen) return cookReq;
  cookPolled = Date.now();
  const had = cook, gen = cookReqGen = cookGen;
  const req = cookReq = api('/api/cook').then((d) => {
    if (gen !== cookGen) return;
    setCook(d);
    if (!cook && had && !$('v-cook').hidden) { leaveCook(); toast('No hay ninguna cocción en marcha'); } // the other phone closed it
  }).catch((e) => {
    if (gen === cookGen && !(e instanceof AuthError)) { cookErr = true; paintCook(); }
  }).finally(() => { if (cookReq === req) cookReq = null; });
  return req;
}

// The next moment the server moves the state on, or null when only a tap does.
function cookNextAt(c) {
  if (c.state === 'preheat' || c.state === 'scheduled') return c.ends_at;
  if (c.state !== 'run') return null;
  const s = c.plan.steps[c.step], r = rems(s)[c.rem];
  return r ? Math.min(c.ends_at - (s.minutes - r.at_min) * MIN, c.ends_at) : c.ends_at;
}

function tickCook() {
  if (!cook) return;
  paintCook();
  paintLive();
  const at = cookNextAt(cook);
  // also every 20 s on the timer: a tap on the other phone (pause, confirm, close) has no moment of its own
  if ((at != null && srvNow() >= at && Date.now() - cookPolled > 3000) || (!$('v-cook').hidden && Date.now() - cookPolled > 20000)) loadCook();
}

function paintCookAll() {
  wake();
  paintCook();
  paintLive();
  paintCookStart();
  paintBell();
}

function setClock(t) {
  const el = $('cook-clock');
  if (el.dataset.t === t) return;
  el.dataset.t = t;
  if (t === 'Listo') el.textContent = t;
  else el.replaceChildren(...[...t].map((ch) => h('i', ch === ':' ? 'c' : '', ch))); // one cell per character: the face has no tabular figures
}

function setNext(pre, b) {
  const el = $('cook-next'), k = pre + '|' + (b || '');
  if (el.dataset.k === k) return;
  el.dataset.k = k;
  el.replaceChildren(pre, ...(b ? [h('b', '', b)] : []));
}

const infinitive = (t) => lowFirst(t.replace(/[áéí]/, (v) => ({ 'á': 'ar', 'é': 'er', 'í': 'ir' })[v])); // "Cambiá a…" -> "cambiar a…"
function paintCook() {
  if ($('v-cook').hidden) return;
  const c = cook, glass = $('cook-glass');
  $('cook-err').hidden = !(cookErr && c);
  $('cook-nopush').hidden = pushOn || !c;
  if (!c) { // cold: the first answer has not arrived
    setText('cook-dish', '');
    glass.classList.add('idle');
    setText('cook-what', 'Abriendo el reloj…');
    setClock('--:--');
    setNext('');
    for (const id of ['cook-burn', 'cook-ends', 'cook-now', 'cook-go', 'cook-hint', 'cook-tip', 'cook-pause', 'cook-cancel', 'cook-step']) $(id).hidden = true;
    return;
  }
  const steps = c.plan.steps, s = steps[c.step], mins = s.minutes || 0, st = c.state, now = srvNow(), fire = isStove(s), cold = coldOven(steps, c.step), moved = afterStove(steps, c.step);
  const left = st === 'paused' ? c.left_ms : c.ends_at != null ? c.ends_at - now : mins * MIN;
  const fromRun = st === 'run' || (st === 'paused' && c.paused_from === 'run');
  setText('cook-dish', c.dish);
  glass.classList.toggle('idle', st !== 'preheat' && st !== 'run' && st !== 'done');
  setText('cook-what', {
    scheduled: startWith(steps[0]) + ' a las ' + hhmm(c.ends_at),
    preheat: 'Precalentando',
    wait_food: steps[0].preheat_min > 0 ? 'Meté la comida' : startWith(steps[0]),
    wait_change: cold ? changeTo(steps, c.step) + ' y meté la comida cuando esté caliente' : isAny(s) || fire || moved ? changeTo(steps, c.step) : 'Cambiá el programa',
    paused: 'En pausa',
    done: 'Se cumplió el tiempo',
  }[st] || (steps.length > 1 ? 'Paso ' + (c.step + 1) + ' de ' + steps.length + ': ' : '') + (s.purpose || 'Cocción'));
  setClock(st === 'done' ? 'Listo' : st === 'scheduled' ? fmtH(left) : fmt(left));

  if (st === 'run') { // always the nearest event
    const r = rems(s)[c.rem], at = cookNextAt(c), n = steps[c.step + 1], ms = at - now;
    setNext(ms < MIN ? 'En menos de 1 min: ' : 'En ' + Math.floor(ms / MIN) + ' min: ',
      r && at < c.ends_at ? lowFirst(r.text) : n && (isStove(n) || fire) ? infinitive(changeTo(steps, c.step + 1)) : n ? (n.program === 'Grill' ? 'pasar al grill, ' : 'cambiar a ' + (isAny(n) ? '' : n.program + ', ')) + n.temp_c + ' °C, ' + levelOf(n) : 'listo');
  } else {
    setNext({ scheduled: 'Para comer a las ' + hhmm(c.ready_by), preheat: 'Después: meter la comida', paused: 'Los avisos también están en pausa', done: fire ? 'Ya se puede apagar el fuego' : 'Ya se puede sacar del horno' }[st] || 'El reloj arranca cuando toques el botón');
  }

  // what is left, confirmations not counted
  $('cook-ends').hidden = st !== 'preheat' && st !== 'run';
  if (!$('cook-ends').hidden) {
    const rest = steps.reduce((t, x, i) => t + (i > c.step || (st === 'preheat' && i === c.step) ? (x.minutes || 0) + (coldOven(steps, i) ? x.preheat_min || 0 : 0) : 0), 0);
    const end = new Date(c.ends_at + rest * MIN - skew);
    setText('cook-ends', 'Termina a eso de las ' + pad2(end.getHours()) + ':' + pad2(end.getMinutes()));
  }

  const burn = $('cook-burn'), prog = $('cook-progress');
  burn.hidden = !fromRun;
  if (fromRun) {
    prog.max = mins;
    prog.value = Math.min(mins, Math.max(0, mins - left / MIN));
    const k = c.started_at + ':' + c.step;
    if (burn.dataset.k !== k) {
      burn.dataset.k = k;
      burn.replaceChildren(prog, ...rems(s).map((r) => { const i = h('i'); i.style.left = (r.at_min / s.minutes) * 100 + '%'; return i; }));
    }
  }

  // the last reminder that came due, until "Hecho" here or the next event
  const due = fromRun && c.rem > 0 ? rems(s)[c.rem - 1] : null, dueKey = c.started_at + ':' + c.step + ':' + c.rem;
  $('cook-now').hidden = !due || nowDone === dueKey;
  if (due) {
    setText('cook-now-title', due.text);
    setText('cook-now-sub', 'Quedan ' + (s.minutes - due.at_min) + ' min de este paso.');
    $('cook-now-ok').dataset.k = dueKey;
  }

  const go = $('cook-go');
  go.hidden = st === 'run';
  go.textContent = { scheduled: 'Empezar ya', preheat: 'Ya está en el horno', wait_food: fire ? 'Ya está al fuego' : 'Ya está en el horno', wait_change: fire ? 'Ya está al fuego' : moved ? 'Ya está en el horno' : isAny(s) ? 'Ya lo cambié' : 'Ya cambié el programa', paused: 'Seguir',
    done: c.plan_id != null ? 'Anotar cómo salió' : 'Cerrar' }[st] || '';
  go.classList.toggle('btn-main', st !== 'preheat' && st !== 'scheduled'); // cream while the oven heats: the food can go in early
  const hint = st === 'scheduled' ? 'Te avisamos cuando sea la hora.' : st === 'preheat' ? '¿Ya está caliente? Meté la comida y tocá el botón.'
    : st === 'wait_change' && (cold || (!moved && s.preheat_min > 0)) ? 'El horno tarda unos minutos en llegar a ' + s.temp_c + ' °C.' : '';
  $('cook-hint').hidden = !hint;
  setText('cook-hint', hint);

  const card = $('cook-step'), ck = c.started_at + ':' + c.step;
  card.hidden = st === 'done';
  if (card.dataset.k !== ck) { card.dataset.k = ck; card.replaceChildren(stepCard(s, c.step, steps.length)); }
  $('cook-tip').hidden = st !== 'done' || !c.plan.tip;
  setText('cook-tip-text', c.plan.tip || '');
  $('cook-pause').hidden = st !== 'preheat' && st !== 'run';
  const cancel = $('cook-cancel');
  cancel.textContent = st === 'done' ? 'Cerrar' : 'Cancelar cocción';
  cancel.hidden = st === 'done' && c.plan_id == null; // the main button already says Cerrar
  for (const b of [go, $('cook-pause'), cancel]) b.disabled = cookBusy;
}

// Header strip on every view but the timer (and the gate).
function paintLive() {
  const live = $('live'), c = cook;
  document.querySelector('.brand').classList.toggle('steam', !!c && c.state !== 'done' && c.state !== 'scheduled' && $('v-gate').hidden); // done waits to be closed, not cooking
  live.hidden = !c || !$('v-cook').hidden || !$('v-gate').hidden;
  if (live.hidden) return;
  const s = c.plan.steps[c.step], st = c.state;
  setText('live-text', { scheduled: (isStove(s) ? startWith(s) : 'Prendé el horno') + ' a las ' + hhmm(c.ends_at), preheat: 'Precalentando', wait_food: isStove(s) ? startWith(s) : 'Meté la comida', wait_change: changeTo(c.plan.steps, c.step), paused: 'En pausa', done: 'Listo: ' + lowFirst(c.dish) }[st] || c.dish);
  const t = st === 'paused' ? c.left_ms : st === 'preheat' || st === 'run' ? c.ends_at - srvNow() : null;
  $('live-time').hidden = t == null;
  setText('live-time', t == null ? '' : fmt(t));
}

function openCook() {
  if ($('v-cook').hidden) cookBack = ['home', 'plan', 'book', 'today', 'rnew', 'redit', 'more', 'mem'].find((v) => !$('v-' + v).hidden) || 'home';
  show('cook');
  paintCook();
}

function leaveCook() {
  if (cookBack === 'today') goToday();
  else if (cookBack === 'plan' && current) backToPlan();
  else show(cookBack === 'plan' ? 'home' : cookBack, true);
}

// ?v=cook from a push: the timer, or Cocinar when nothing runs.
async function cookLaunch() {
  await loadCook();
  if (cook) openCook();
  else if (cookLoaded) { if (await canLeave()) show('home'); toast('No hay ninguna cocción en marcha'); }
}

async function cookAct(action) {
  if (!cook || cookBusy) return false;
  cookBusy = true;
  cookGen++;
  paintCook();
  try {
    const d = await api('/api/cook/act', { action, step: cook.step, started_at: cook.started_at, ...(cook.state === 'scheduled' ? { state: 'scheduled' } : {}) });
    cookGen++; // a GET sent while this was in flight may answer after it
    setCook(d);
    if (!cook && action !== 'cancel') { leaveCook(); toast('No hay ninguna cocción en marcha'); return false; } // the other phone closed it
    return action !== 'cancel' || !cook; // a cancel for an older cooking leaves the newer one running
  } catch (e) {
    if (!(e instanceof AuthError)) toast(e.message);
    return false;
  } finally {
    cookBusy = false;
    paintCook();
  }
}

$('cook-go').addEventListener('click', async () => {
  if (!cook) return;
  if (cook.state === 'scheduled' && srvNow() >= cook.ends_at) { loadCook(); return; } // already started: a go now would skip the preheat
  if (cook.state === 'paused') { cookAct('resume'); return; }
  if (cook.state !== 'done') { cookAct('go'); return; }
  const id = cook.plan_id, at = cook.started_at;
  const ours = noteDirty() && current.id === id && !reditDirty(); // the note being written is this plan's: it opens with it
  if (id != null && !ours && !(await canLeave())) return; // with no plan it only goes back
  if (!cook || cook.started_at !== at) return; // the other phone started another one under the question
  if (!(await cookAct('cancel'))) return;
  if (id != null && !(rows && rows.some((r) => r.id === id))) await loadHistory().catch(() => {});
  const row = id != null && rows && rows.find((r) => r.id === id);
  if (!row) { leaveCook(); return; }
  openPlan(row, cookBack === 'book' ? 'book' : 'home', true); // "Anotar cómo salió": the plan with its note open
  if ($('note-form').hidden) paintNote(true);
});
$('cook-pause').addEventListener('click', () => cookAct('pause'));
$('cook-cancel').addEventListener('click', async () => {
  if (!cook) return;
  if (cook.state === 'done') { if (await cookAct('cancel')) leaveCook(); return; }
  const at = cook.started_at;
  if (!(await sure(cook.state === 'scheduled' ? '¿Cancelar la cocción programada? No te vamos a avisar.' : '¿Cancelar la cocción? Se apagan los avisos, ' + (cook.plan.steps.every(isStove) ? 'el fuego' : cook.plan.steps.some(isStove) ? 'el horno y el fuego' : 'el horno') + ' no.', 'Sí, cancelar'))) return;
  if (!cook || cook.started_at !== at || cook.state === 'done') return; // it ended, or the other phone started another one, under the question
  if (await cookAct('cancel')) { leaveCook(); toast('Cocción cancelada'); }
});
$('cook-now-ok').addEventListener('click', (e) => { nowDone = e.currentTarget.dataset.k; paintCook(); });
$('live').addEventListener('click', openCook);

// "Empezar cocción" on the plan screen and on the idea of the day (3.1).
function cookBtns(btn, busy, busyText, steps, same, canStart, when, key) {
  const other = !!cook && !same;
  btn.hidden = !steps.length || !canStart || other;
  busy.hidden = !steps.length || !other;
  if (other) {
    const word = cook.state === 'scheduled' ? 'programada' : 'en marcha';
    busyText.textContent = 'Ya hay una cocción ' + word + ': ' + cook.dish + '.';
    busy.querySelector('button').textContent = 'Ver la cocción ' + word;
  }
  if (when.dataset.k !== key) { when.dataset.k = key; when.querySelector('input').value = ''; } // another plan: start now again
  when.hidden = btn.hidden || !!cook;
  if (!when.hidden) paintWhen(when, steps);
  if (!btn.disabled) btn.textContent = cook && same ? 'Ver el reloj' : 'Empezar cocción';
}
function paintCookStart() {
  if (current) cookBtns($('cook-start'), $('cook-busy'), $('cook-busy-text'), current.plan.steps, !!cook && cook.plan_id != null && cook.plan_id === current.id, current.id != null,
    $('cook-when'), String(current.id));
  const t = todayNow(), idea = ideaRow(t);
  if (idea) cookBtns($('today-cook'), $('today-busy'), $('today-busy-text'), idea.plan.steps,
    !!cook && (cook.day === t.day || (cook.plan_id != null && cook.plan_id === t.idea.row_id)), true, $('today-when'), t.day);
}

// "Para comer a las": an empty time starts now. A time more than an hour ago is tomorrow's; one too close starts now.
// The same sum as begin in src/cook.js: the preheat of step 1, and of an oven lit after the stove.
const planMin = (steps) => steps.reduce((t, s, i) => t + (s.minutes || 0) + ((i === 0 || coldOven(steps, i)) && Number.isInteger(s.preheat_min) && s.preheat_min > 0 ? Math.min(s.preheat_min, 30) : 0), 0);
function readyAt(when, steps) {
  const v = when.querySelector('input').value;
  if (!v) return null;
  const [hh, mm] = v.split(':').map(Number), d = new Date();
  d.setHours(hh, mm, 0, 0);
  let ready = d.getTime() + skew;
  if (ready < srvNow() - 60 * MIN) ready += 24 * 60 * MIN;
  const start = ready - planMin(steps) * MIN;
  return { ready, start, late: start <= srvNow() };
}
function paintWhen(when, steps) {
  const r = readyAt(when, steps), hint = when.querySelector('.hint');
  when.querySelector('input').classList.toggle('set', !!r);
  hint.hidden = !r;
  if (r) hint.textContent = r.late ? 'No llega a tiempo: empieza ya.' : startWith(steps[0]) + ' a las ' + hhmm(r.start) + '.';
}
const readyBody = (when, steps) => {
  const r = readyAt(when, steps);
  if (!cook && r && r.late) { toast('No llega a tiempo: empieza ya.'); paintWhen(when, steps); } // the start passed while the hint sat there
  return r && !r.late ? { ready_by: r.ready } : {};
};
for (const w of ['cook-when', 'today-when']) $(w).querySelector('input').addEventListener('input', paintCookStart);

async function startCooking(body, btn) {
  if (cook) { openCook(); return; } // the button only shows over another dish's cooking as "Ver el reloj" of this one
  if (!pushOn && !seen(AV_START)) { markSeen(AV_START); await openAvisos(true); } // once, whatever the answer
  btn.disabled = true;
  btn.textContent = 'Empezando…';
  cookGen++;
  try {
    const d = await api('/api/cook', body);
    cookGen++;
    setCook(d);
    for (const w of ['cook-when', 'today-when']) $(w).querySelector('input').value = '';
    openCook();
  } catch (e) {
    if (!(e instanceof AuthError)) { toast(e.message); loadCook(); } // another dish may have started on the other phone
  } finally {
    btn.disabled = false;
    paintCookStart();
  }
}
$('cook-start').addEventListener('click', () => { if (current && current.id != null) startCooking({ id: current.id, ...readyBody($('cook-when'), current.plan.steps) }, $('cook-start')); });
$('today-cook').addEventListener('click', () => { const t = todayNow(), i = t && ideaRow(t); if (i) startCooking({ day: t.day, ...readyBody($('today-when'), i.plan.steps) }, $('today-cook')); });
$('cook-busy-open').addEventListener('click', openCook);
$('today-busy-open').addEventListener('click', openCook);

/* Avisos (spec 4): this phone's push subscription and the house's hour for the idea of the day. */
const AV_SEEN = 'hornero_avisos_seen';   // opened by itself once, the first time Cocinar shows
const AV_START = 'hornero_avisos_start'; // and once more on the first "Empezar cocción"
const demoSeen = new Set(DEMO_ANY ? [AV_SEEN, AV_START] : []); // a stranger's first look: no avisos sheet by itself
const seen = (k) => (DEMO ? demoSeen.has(k) : !!localStorage.getItem(k));
const markSeen = (k) => { if (DEMO) demoSeen.add(k); else try { localStorage.setItem(k, '1'); } catch {} };
const DEMO_AV = DEMO && new URLSearchParams(location.search).get('avisos'); // ?demo&avisos=install|unsup|nokey|ask|blocked|set shows that panel
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const pushable = () => DEMO || ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
const swReg = !DEMO && 'serviceWorker' in navigator ? navigator.serviceWorker.register('/sw.js').then(() => navigator.serviceWorker.ready).catch(() => null) : Promise.resolve(null);
const DEMO_SUB = { endpoint: 'https://web.push.apple.com/demo', keys: { p256dh: 'demo', auth: 'demo' } };
let pushOn = false;      // this phone gets the pushes
let pushSaved = false;   // checkPush re-sent the subscription this load
let pushKey;             // the server's public key; null when the house has none yet (scripts/vapid.mjs not run)
let avSub = null, avDone = null, avFromStart = false, avHour = 9;
const subBody = () => (DEMO ? DEMO_SUB : avSub.toJSON());
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (ch) => ch.charCodeAt(0));
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function paintBell() {
  $('bell').classList.toggle('off', !pushOn);
  paintCook();
}

// Every save of this phone's subscription, one at a time. A 409 means the server has this endpoint under another house with other
// keys: a new subscription is a new endpoint, tried once. If that fails too, the phone keeps none, so the bell is off on the next load as well.
let saving = null;
const saveSub = () => (saving ||= saveSubOnce().finally(() => { saving = null; }));
async function saveSubOnce() {
  try { return await api('/api/push/sub', subBody()); } catch (e) { if (DEMO || e.status !== 409) throw e; }
  if (!pushKey) await loadPushKey();
  if (!pushKey) throw new Error('no key'); // without it there is no subscribing again, so the old one stays
  try {
    await avSub.unsubscribe();
    avSub = await (await swReg).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(pushKey) });
    return await api('/api/push/sub', subBody());
  } catch (e) {
    if (avSub) await avSub.unsubscribe().catch(() => {});
    avSub = null;
    pushOn = false;
    paintBell();
    throw e;
  }
}

async function checkPush() {
  if (DEMO || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  const reg = await swReg;
  avSub = reg && (await reg.pushManager.getSubscription().catch(() => null));
  pushOn = !!avSub;
  paintBell();
  // Once a load, the server is told again: heals a save that failed and a phone it forgot after a 410. Keeps the daily switch.
  if (avSub && !pushSaved) { pushSaved = true; saveSub().catch(() => { pushSaved = false; }); }
}

function loadPushKey() {
  return api('/api/push').then((d) => {
    pushKey = d && typeof d.key === 'string' ? d.key : null;
    if (d && Number.isInteger(d.hour)) avHour = d.hour;
  }).catch(() => {});
}

function avPanel() {
  if (DEMO_AV) return DEMO_AV;
  if (!pushable()) return IOS && !standalone() ? 'install' : 'unsup'; // only the iPhone gets push by installing
  if (pushKey === null) return 'nokey';
  const p = DEMO ? (pushOn ? 'granted' : 'default') : Notification.permission;
  return p === 'denied' ? 'blocked' : p === 'granted' && pushOn ? 'set' : 'ask';
}
const AV_TITLES = { install: 'Primero, Hornero a la pantalla de inicio', ask: '¿Te aviso?', set: 'Avisos', blocked: 'Avisos bloqueados', unsup: 'Acá no llegan avisos', nokey: 'Avisos' };
function avShow(p, settings) {
  for (const k of Object.keys(AV_TITLES)) $('av-' + k).hidden = k !== p;
  $('av-title').textContent = AV_TITLES[p];
  $('av-skip').hidden = !avFromStart;
  $('av-on-err').hidden = true;
  if (p === 'set') { if (settings) avPaint(settings); else avLoad(); }
  $('av-title').focus();
}

function openAvisos(fromStart) {
  avFromStart = !!fromStart;
  markSeen(AV_SEEN);
  const d = $('avisos');
  if (!d.open) { if (typeof d.showModal === 'function') d.showModal(); else d.open = true; }
  avShow(avPanel());
  if (pushKey === undefined && pushable()) loadPushKey().then(() => { const p = avPanel(); if (d.open && $('av-' + p).hidden) avShow(p); });
  return new Promise((r) => (avDone = r));
}
$('avisos').addEventListener('close', () => { const r = avDone; avDone = null; avFromStart = false; if (r) r(); });
for (const d of document.querySelectorAll('.sheet')) {
  d.addEventListener('click', (e) => { // a tap on the backdrop closes it
    const r = d.getBoundingClientRect();
    if (e.target === d && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) d.close();
  });
  for (const b of d.querySelectorAll('[data-close]')) b.addEventListener('click', () => d.close());
}

// The app's own question, true only from its "Sí". Not confirm(): after one Back on our entry, Safari answers false to every one without showing it.
let sureDone = null;
function sure(msg, yes) {
  if (sureDone) return Promise.resolve(false);
  const d = $('sure'), end = msg.lastIndexOf('?') + 1;
  $('sure-title').textContent = msg.slice(0, end);
  $('sure-more').textContent = msg.slice(end).trim();
  $('sure-more').hidden = end === msg.length;
  $('sure-yes').textContent = yes;
  if (typeof d.showModal === 'function') d.showModal(); else d.open = true;
  $('sure-title').focus();
  return new Promise((r) => (sureDone = r));
}
const sureEnd = (yes) => { const r = sureDone; sureDone = null; if (r) r(yes); };
$('sure-yes').addEventListener('click', () => { sureEnd(true); $('sure').close(); });
$('sure').addEventListener('close', () => sureEnd(false));

$('bell').addEventListener('click', () => openAvisos(false));
$('bell').addEventListener('animationend', (e) => e.currentTarget.classList.remove('swing')); // or it rings again when the bell unhides

$('av-on').addEventListener('click', async () => {
  const b = $('av-on');
  const asked = DEMO ? Promise.resolve('granted') : Notification.requestPermission(); // straight from the tap, before any await: iOS asks only then
  b.disabled = true;
  b.textContent = 'Activando…';
  $('av-on-err').hidden = true;
  try {
    const perm = await asked;
    if (perm === 'denied') { avShow('blocked'); return; }
    if (perm !== 'granted') return; // closed without an answer: still Ask
    if (!DEMO) {
      if (pushKey === undefined) await loadPushKey();
      if (!pushKey) throw new Error('no key');
      const reg = await swReg;
      let sub = await reg.pushManager.getSubscription();
      if (sub && sub.options.applicationServerKey && b64u(sub.options.applicationServerKey) !== pushKey) { await sub.unsubscribe(); sub = null; } // a new house key
      avSub = sub || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(pushKey) }));
    }
    const s = await saveSub();
    pushOn = true;
    paintBell();
    swing();
    toast('Avisos activados');
    avShow('set', s);
  } catch (e) {
    if (!(e instanceof AuthError)) $('av-on-err').hidden = false;
  } finally {
    b.disabled = false;
    b.textContent = 'Activar avisos';
  }
});

for (let n = 6; n <= 21; n++) { const o = h('option', '', n + ':00'); o.value = String(n); $('daily-hour').append(o); }
function avPaint(s) {
  avHour = s.hour;
  $('daily-on').checked = !!s.daily;
  $('daily-hour').value = String(s.hour);
  $('daily-on').disabled = false;
  $('daily-hour').disabled = !s.daily;
}
// The settings come back from saving the subscription again (it keeps the switch): no read route per phone.
async function avLoad() {
  $('daily-on').disabled = $('daily-hour').disabled = true;
  $('av-load-err').hidden = $('av-retry').hidden = true;
  try {
    avPaint(await saveSub());
  } catch (e) {
    if (e instanceof AuthError) return;
    if (!pushOn) { avShow('ask'); $('av-on-err').hidden = false; return; } // the server refused this phone: back to asking
    $('av-load-err').hidden = $('av-retry').hidden = false;
  }
}
$('av-retry').addEventListener('click', avLoad);
// Saved on change, optimistic: a failure puts the control back.
async function avSet(patch, undo) {
  $('daily-hour').disabled = !$('daily-on').checked;
  try {
    const s = await api('/api/push/settings', { endpoint: subBody().endpoint, ...patch });
    avHour = s.hour;
  } catch (e) {
    undo();
    $('daily-hour').disabled = !$('daily-on').checked;
    if (!(e instanceof AuthError)) toast(e.message);
  }
}
$('daily-on').addEventListener('change', (e) => avSet({ daily: e.target.checked }, () => { e.target.checked = !e.target.checked; }));
$('daily-hour').addEventListener('change', (e) => avSet({ hour: +e.target.value }, () => { e.target.value = String(avHour); }));
$('av-test').addEventListener('click', async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  try {
    await api('/api/push/test', { endpoint: subBody().endpoint });
    swing();
    toast('Aviso enviado. Tiene que llegar en unos segundos.');
  } catch (err) {
    if (!(err instanceof AuthError)) toast(err.message);
  } finally {
    b.disabled = false;
  }
});
$('av-off').addEventListener('click', async () => {
  if (!(await sure('¿Desactivar los avisos en este teléfono?', 'Sí, desactivar'))) return;
  const { endpoint } = subBody();
  if (avSub) await avSub.unsubscribe().catch(() => {});
  // a row the server keeps by mistake goes at the next push: the push service answers 410
  await api('/api/push/sub', { endpoint }, 'DELETE').catch((e) => { if (!(e instanceof AuthError)) toast(e.message); });
  avSub = null;
  pushOn = false;
  paintBell();
  avShow('ask');
});

// A push tapped while the app is open: the service worker says where it points.
if (!DEMO && 'serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', (e) => {
  const u = e.data && e.data.open;
  if (typeof u !== 'string' || signedOut()) return;
  const v = new URL(u, location.href).searchParams.get('v');
  if (v === 'cook') cookLaunch();
  else if (v === 'today') canLeave().then((ok) => { if (ok) goToday(); });
});

/* Demo backend (?demo): canned answers, changes live in memory until reload.
   Error triggers: a dish with "error" fails its recipe ("Receta" tab) and fails saving or editing a recipe of their own;
   reading a text with "borroso" fails as unreadable, one with "hola" as not a recipe.
   A pasted text with US measures (US_PASTE: cup, tbsp, oz, lb, stick, °F, preheat...) reads as the brownies, translated and converted.
   ?demo&recetas=N opens as an account with N recipes left (12 after signing in at the gate); at 0 a new dish answers 402 and the sheet that sells the pack opens.
   Paying goes nowhere: the payment comes in by itself. &mp=caido: Mercado Pago does not answer. &mp=pagado: a payment came in that the phone has not heard of.
   ?demo&pago=1&status=approved|pending|rejected&order_id=ORD1 is the screen Mercado Pago comes back to; with &recetas=N, as in a browser that is signed in. */
const DEMO_MP = new URLSearchParams(location.search).get('mp');
const demo = { next: 100, rows: null, left: Math.max(0, parseInt(new URLSearchParams(location.search).get('recetas') ?? 12) || 0), paid: DEMO_MP === 'pagado' };
const EMPANADAS = { dish: 'Empanadas de atún', assumption: 'Calculé 12 empanadas en una bandeja.', tip: 'Pinchalas con un tenedor antes de hornear para que no se inflen.',
  steps: [{ program: 'P01', purpose: 'Cocción', temp_c: 200, minutes: 20, position: 'C', preheat_min: 15, accessory: 'bandeja lisa', note: 'Rotá la bandeja a mitad de cocción.' }] };
const R_EMPANADAS = { dish: 'Empanadas de atún', servings: '12 empanadas',
  ingredients: ['12 tapas para horno', '2 latas de atún al natural', '1 cebolla grande', '1/2 morrón rojo', '2 huevos duros', 'Aceitunas verdes, sal y pimentón'],
  steps: ['Rehogá la cebolla y el morrón picados hasta que estén tiernos.', 'Mezclá con el atún escurrido, los huevos duros picados y las aceitunas.', 'Rellená las tapas, cerrá con repulgue y pintá con huevo.', 'Al horno hasta que estén doradas.'] };
const US_PASTE = /\b(cups?|tbsp|tsp|tablespoons?|teaspoons?|oz|ounces?|lbs?|pounds?|sticks?|preheat)\b|°F|\d ?F\b/i;
const R_US = { dish: 'Brownies húmedos', servings: '16 brownies',
  ingredients: ['113 g de manteca sin sal, derretida', '225 g de chocolate semiamargo', '1 taza de azúcar (200 g)', '2 huevos', '1/2 taza de harina 000 (65 g)', '1/2 cucharadita de bicarbonato', 'Una pizca de sal'],
  steps: ['Precalentá el horno a 180 °C. Enmantecá un molde de 23x33 cm.', 'Derretí la manteca con el chocolate.', 'Sumá el azúcar y los huevos batiendo; después la harina, el bicarbonato y la sal, con movimientos envolventes.', 'Horneá 25 minutos, hasta que esté firme.'] };
// What the assistant would write for a plan: the oven lines point at plan steps by index, never with numbers.
function demoRecipe(row) {
  const steps = row.plan.steps;
  if (!steps.length) return { servings: '2 porciones', ingredients: [{ qty: '2', unit: '', item: 'tomates' }, { qty: '250', unit: 'g', item: 'muzzarella fresca' }, { qty: '', unit: '', item: 'Albahaca, sal y aceite de oliva' }],
    steps: [{ text: 'Cortá los tomates y la muzzarella en rodajas.', oven: null }, { text: 'Intercalalos en una fuente con la albahaca.', oven: null }, { text: 'Salá y rociá con aceite al servir.', oven: null }], sources: [] };
  return { servings: row.quantity || '2 porciones',
    ingredients: [{ qty: '1', unit: 'kg', item: 'de lo principal' }, { qty: '500', unit: 'g', item: 'papas' }, { qty: '3', unit: 'cdas', item: 'aceite de oliva' }, { qty: '', unit: '', item: 'Sal y pimienta' }],
    steps: [...(steps[0].preheat_min ? [{ text: 'Prendé el horno así va calentando.', oven: null }] : []),
      { text: 'Cortá las papas en gajos, sin pelar.', oven: null }, { text: 'Condimentá todo con el aceite, sal y pimienta.', oven: null },
      ...steps.map((s, i) => ({ text: isStove(s) ? 'En la ' + s.accessory + ', para ' + String(s.purpose || 'cocinar').toLowerCase() + '.' : afterStove(steps, i) ? 'Al horno ya caliente, hasta que esté.' : i ? (isAny(s) ? 'Pasá al grill' : 'Cambiá el programa') + ' para ' + String(s.purpose || 'terminar').toLowerCase() + '.' : 'Al horno en la bandeja, con las papas alrededor.', oven: i })),
      { text: 'Dejalo reposar 5 min antes de servir.', oven: null }],
    sources: [{ title: 'Paulina Cocina', url: 'https://www.paulinacocina.net/' }, { title: 'Cookpad Argentina', url: 'https://cookpad.com/ar' }] };
}
// The canned plans are for the household's oven; an account gets them for any oven.
const DEMO_GRILL = ['P07', 'P08', 'P13'];
function demoAny(plan) {
  if (DEMO_ANY) for (const s of plan.steps) if (!isStove(s)) Object.assign(s, { program: DEMO_GRILL.includes(s.program) ? 'Grill' : 'Horno', position: { A: 'arriba', B: 'arriba', C: 'medio', D: 'abajo' }[s.position], accessory: 'asadera' });
  return plan;
}
const demoPlan = (dish) => demoAny(demoCanned(dish));
function demoCanned(dish) {
  const d = dish.toLowerCase();
  if (/empanada/.test(d)) return structuredClone(EMPANADAS);
  if (/ensalada|mate|sándwich|sandwich/.test(d)) {
    return { dish: 'Ensalada caprese', assumption: '', steps: [], tip: 'La caprese va fría, recién armada. Sacá los tomates de la heladera un rato antes: fríos pierden sabor.' };
  }
  const fire = (purpose, position, minutes, accessory, note, reminders = []) => ({ program: 'Hornalla', purpose, temp_c: 0, minutes, position, preheat_min: 0, accessory, note, reminders });
  if (/huevos? frito/.test(d)) return { dish: 'Huevo frito', assumption: 'Calculé 2 huevos.', tip: 'Sacá los huevos de la heladera un rato antes.', steps: [fire('Freír', 'fuego medio', 4, 'sartén', 'Con el aceite ya caliente; la clara tiene que quedar firme.')] };
  if (/risotto/.test(d)) {
    return { dish: 'Risotto de hongos', assumption: 'Calculé 160 g de arroz, para 2.', tip: 'Dejalo reposar 2 minutos tapado, con la manteca y el queso.', steps: [
      fire('Nacarar el arroz', 'fuego medio', 3, 'olla', 'Con la cebolla ya rehogada.'),
      fire('Cocinar con el caldo', 'fuego bajo', 18, 'olla', 'El caldo siempre caliente, de a un cucharón.', [{ at_min: 5, text: 'Agregá caldo y revolvé' }, { at_min: 14, text: 'Probá el punto del arroz' }])] };
  }
  if (/lomo/.test(d)) {
    return { dish: 'Lomo sellado y al horno', assumption: 'Calculé una pieza de 800 g.', tip: 'Dejalo reposar 10 minutos antes de cortarlo.', steps: [
      fire('Sellar', 'fuego fuerte', 12, 'sartén', 'De todos los lados, sin moverlo de más.', [{ at_min: 2, text: 'Prendé el horno a 200 °C' }]),
      { program: 'P01', purpose: 'Terminar', temp_c: 200, minutes: 25, position: 'C', preheat_min: 10, accessory: 'bandeja lisa', note: '', reminders: [{ at_min: 20, text: 'Fijate el punto de la carne' }] }] };
  }
  if (/pollo/.test(d)) {
    return {
      dish: 'Pollo al horno con papas',
      assumption: 'Calculé 1 pollo de 1,5 kg trozado y 500 g de papas, para 2 con sobras.',
      steps: [
        { program: 'P01', purpose: 'Cocción', temp_c: 200, minutes: 50, position: 'C', preheat_min: 10, accessory: 'bandeja lisa', note: 'Papas en gajos alrededor del pollo. Dalo vuelta a mitad de cocción.', reminders: [{ at_min: 25, text: 'Dalo vuelta' }] },
        { program: 'P07', purpose: 'Dorar', temp_c: 230, minutes: 8, position: 'B', preheat_min: 0, accessory: 'bandeja lisa', note: 'Mirá por el vidrio: se dora rápido.' },
      ],
      tip: 'Secá bien la piel antes de salar y dejalo reposar 10 minutos al sacarlo: queda más jugoso.',
    };
  }
  return {
    dish: dish.charAt(0).toUpperCase() + dish.slice(1),
    assumption: 'Calculé una porción para 2 personas.',
    steps: [
      { program: 'P02', purpose: 'Cocción', temp_c: 180, minutes: 35, position: 'C', preheat_min: 10, accessory: 'bandeja lisa', note: '' },
      { program: 'P13', purpose: 'Gratinar', temp_c: 200, minutes: 6, position: 'B', preheat_min: 0, accessory: 'bandeja lisa', note: 'Hasta que dore arriba.' },
    ],
    tip: 'Respuesta de ejemplo: en la demo los valores no cambian según el plato.',
  };
}
function demoSeed() {
  const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();
  const rows = [
    { id: 5, dish: 'Empanadas de atún', quantity: '12 empanadas', favorite: 1, created_at: ago(0), note: '', plan: structuredClone(EMPANADAS),
      recipe: { servings: R_EMPANADAS.servings, ingredients: R_EMPANADAS.ingredients, steps: R_EMPANADAS.steps }, recipe_src: 'mine' },
    { id: 4, dish: 'lasaña', quantity: 'para 4', favorite: 1, created_at: ago(1), note: 'Salió seca arriba. La próxima 10° menos y tapada con papel los primeros 20 min.',
      plan: { dish: 'Lasaña de carne', assumption: '', tip: 'Dejala reposar 10 minutos antes de cortar, así no se desarma.', steps: [
        { program: 'P01', purpose: 'Cocción', temp_c: 180, minutes: 35, position: 'C', preheat_min: 10, accessory: 'bandeja lisa', note: '' },
        { program: 'P13', purpose: 'Gratinar', temp_c: 200, minutes: 6, position: 'B', preheat_min: 0, accessory: 'bandeja lisa', note: 'Con el queso recién puesto.' } ] } },
    { id: 3, dish: 'pizza casera', quantity: '', favorite: 0, created_at: ago(3), note: '',
      plan: { dish: 'Pizza casera', assumption: 'Calculé 1 pizza de 30 cm.', tip: 'Primero la masa con salsa; la muzzarella va los últimos 5 minutos.', steps: [
        { program: 'P05', purpose: 'Cocción', temp_c: 210, minutes: 22, position: 'D', preheat_min: 15, accessory: 'pizzera perforada', note: 'La pizzera no pasa de 210 °C: un poco más de tiempo, bien abajo para que la base quede crocante.' } ] } },
    { id: 2, dish: 'pollo al horno', quantity: '1 pollo de 2 kg', favorite: 1, created_at: ago(9), note: 'Quedó bárbaro. Atarlo bien con hilo.',
      plan: { dish: 'Pollo al horno', assumption: '', tip: 'Dejalo reposar 10 minutos antes de trozarlo.', steps: [
        { program: 'P01', purpose: 'Asar', temp_c: 200, minutes: 75, position: 'C', preheat_min: 5, accessory: 'bandeja lisa', note: 'Pechuga para arriba; rocialo con su jugo a mitad de cocción.' } ] },
      recipe_src: 'sonnet', recipe: { servings: '1 pollo de 2 kg', ingredients: [{ qty: '1', unit: '', item: 'pollo de 2 kg, entero' }, { qty: '2', unit: 'cdas', item: 'aceite' }, { qty: '1', unit: '', item: 'limón' }, { qty: '', unit: '', item: 'Sal, pimienta y pimentón' }],
        steps: [{ text: 'Prendé el horno así va calentando.', oven: null }, { text: 'Untá el pollo con aceite, limón y los condimentos.', oven: null },
          { text: 'Atale las patas con hilo y ponelo en la bandeja.', oven: null }, { text: 'Al horno en la bandeja.', oven: 0 }] } },
    { id: 1, dish: 'tostadas', quantity: '', favorite: 0, created_at: ago(20), note: '',
      plan: { dish: 'Tostadas', assumption: 'Calculé 4 rebanadas de pan.', tip: 'No te alejes: pasan de doradas a quemadas en segundos.', steps: [
        { program: 'P08', purpose: 'Tostar', temp_c: 280, minutes: 3, position: 'A', preheat_min: 5, accessory: 'rejilla', note: 'Dalas vuelta al minuto y medio.' } ] } },
  ];
  if (!DEMO_ANY) return rows;
  const any = rows.filter((r) => r.id !== 1 && r.id !== 3); // the toast and the pizza only make sense in the household's oven
  for (const r of any) demoAny(r.plan);
  return any;
}
// The cooking of src/cook.js in short (no pushes, no nudges), in real minutes. From the console: demo.cook.ends_at = Date.now() moves it on.
const demoFirst = (plan, at) => (plan.steps[0].preheat_min > 0 ? { state: 'preheat', ends_at: at + plan.steps[0].preheat_min * 60000 } : { state: 'wait_food', ends_at: null });
function demoCookNow() {
  const c = demo.cook, now = Date.now();
  for (let more = true; c && more; ) {
    more = false;
    const s = c.plan.steps[c.step], r = (s.reminders || [])[c.rem];
    if (c.state === 'scheduled' && now >= c.ends_at) { Object.assign(c, demoFirst(c.plan, c.ends_at)); more = true; }
    else if (c.state === 'preheat' && now >= c.ends_at) { Object.assign(c, { state: 'wait_food', ends_at: null }); more = true; }
    else if (c.state === 'run' && now >= c.ends_at) {
      Object.assign(c, c.plan.steps[c.step + 1] ? { state: 'wait_change', step: c.step + 1, rem: 0, ends_at: null } : { state: 'done', done_at: c.ends_at, ends_at: null });
      more = true;
    } else if (c.state === 'run' && r && now >= c.ends_at - (s.minutes - r.at_min) * 60000) { c.rem += 1; more = true; }
  }
  return { cook: demo.cook ? structuredClone(demo.cook) : null, now };
}
function demoCook(path, body, method) {
  if (path === '/api/cook' && method === 'POST') {
    demoCookNow();
    if (demo.cook) throw new Error('Ya hay una cocción en marcha.');
    const row = body.id != null ? demo.rows.find((r) => r.id === body.id) : demo.today && body.day === demo.today.day ? { ...demo.today.idea, id: demo.today.idea.row_id } : null;
    if (!row) throw new Error(body.id != null ? 'Ese plato ya no está en el cuaderno.' : 'No hay idea para ese día.');
    const plan = structuredClone(row.plan), now = Date.now(), at = body.ready_by ? body.ready_by - planMin(plan.steps) * 60000 : 0;
    demo.cook = { dish: row.recipe_src === 'mine' ? row.dish : plan.dish || row.dish, plan, plan_id: row.id ?? null, day: body.day || null, step: 0, rem: 0, started_at: now,
      ...(at > now ? { state: 'scheduled', ends_at: at, ready_by: body.ready_by } : demoFirst(plan, now)) };
    if (body.id != null) row.plan_base = null; // the plan they cook is what their next note is about, like the server's startCook
  } else if (path === '/api/cook/act') {
    demoCookNow();
    const c = demo.cook, now = Date.now();
    if (c && body.started_at != null && body.started_at !== c.started_at) return demoCookNow(); // a tap for an older cooking
    if (c && body.action === 'cancel') demo.cook = null;
    else if (c && body.step === c.step) {
      if (body.action === 'go' && body.state === 'scheduled' && c.state !== 'scheduled') {} // the oven already started
      else if (body.action === 'go' && c.state === 'scheduled') Object.assign(c, demoFirst(c.plan, now));
      else if (body.action === 'go' && ['preheat', 'wait_food', 'wait_change'].includes(c.state)) Object.assign(c, { state: 'run', ends_at: now + (c.plan.steps[c.step].minutes || 0) * 60000, rem: 0 });
      if (body.action === 'pause' && (c.state === 'preheat' || c.state === 'run')) Object.assign(c, { state: 'paused', paused_from: c.state, left_ms: Math.max(0, c.ends_at - now), ends_at: null });
      if (body.action === 'resume' && c.state === 'paused') Object.assign(c, { state: c.paused_from, ends_at: now + c.left_ms, left_ms: null, paused_from: null });
    }
  }
  return demoCookNow();
}

if (DEMO_ANY) console.assert([...demoSeed().map((r) => r.plan), ...['empanadas', 'pollo', 'lasaña', 'risotto', 'lomo'].map(demoPlan)].every((p) => p.steps.every((s) => isStove(s) || isAny(s) && s.temp_c <= 250 && ['arriba', 'medio', 'abajo'].includes(s.position))), 'the demo of an account shows the household\'s oven');
async function demoApi(path, body, method) {
  demo.rows = demo.rows || demoSeed();
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  await wait(250);
  if (path.startsWith('/api/log')) { // any email and any code get in, except 000000: the wrong-code state, to look at
    if (body.code === '000000') throw Object.assign(new Error(WRONG), { status: 400 });
    return {};
  }
  if (path.startsWith('/api/pack')) {
    if (DEMO_MP === 'caido') throw Object.assign(new Error('Mercado Pago no responde. Probá de nuevo en un rato.'), { status: 502 });
    if (path === '/api/pack') { demo.paid = true; return { url: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=demo' }; }
    if (path === '/api/pack/check') { if (demo.paid) { demo.paid = false; demo.left += 50; } return { recipes_left: demo.left }; }
    return {};
  }
  if (path === '/api/account/delete' || path === '/api/feedback') return {};
  if (path.startsWith('/api/cook')) return demoCook(path, body, method);
  if (path === '/api/push')return { key: 'demo', hour: demo.hour ?? 9 };
  if (path.startsWith('/api/push/')) { // the subscription is pretend: no service worker in the demo
    if (path === '/api/push/settings') { if ('daily' in body) demo.daily = body.daily; if ('hour' in body) demo.hour = body.hour; }
    return path === '/api/push/test' || method === 'DELETE' ? { ok: true } : { daily: demo.daily ?? true, hour: demo.hour ?? 9 };
  }
  if (path === '/api/history' && method === 'GET') return structuredClone(demo.rows);
  if (path === '/api/today') { // a new idea; the slots mix saved dishes (by id) and new ones
    if (!demo.today || demo.today.day !== dayNow()) {
      await wait(1200);
      const plan = demoPlan('Pastel de papas');
      demo.today = { day: dayNow(), idea: { id: null, dish: 'Pastel de papas', plan, recipe: demoRecipe({ plan, quantity: '6 porciones' }), recipe_src: 'sonnet', row_id: null },
        slots: { manana: [{ id: null, dish: 'Budín de limón' }, { id: null, dish: 'Scones de queso' }, { id: 1, dish: 'Tostadas' }, { id: null, dish: 'Granola casera' }], // id 1 is not in Recetas: left out
          mediodia: [{ id: 5, dish: 'Empanadas de atún' }, { id: null, dish: 'Tarta de jamón y queso' }, { id: 4, dish: 'Lasaña' }],
          tarde: [{ id: null, dish: 'Budín de limón' }, { id: null, dish: 'Medialunas' }, { id: null, dish: 'Chipá' }],
          noche: [{ id: 2, dish: 'Pollo al horno' }, { id: null, dish: 'Pizza casera' }, { id: 4, dish: 'Lasaña' }, { id: null, dish: 'Calzone de verdura' }] } };
    }
    return structuredClone(demo.today);
  }
  if (path === '/api/today/save') {
    if (!demo.today || body.day !== demo.today.day) throw new Error('Esa idea ya no está. Volvé a Cocinar.');
    const i = demo.today.idea;
    let row = demo.rows.find((r) => r.id === i.row_id);
    if (row) row.favorite = 1;
    else {
      row = { id: demo.next++, dish: i.dish, quantity: i.recipe.servings, plan: structuredClone(i.plan), favorite: 1, note: '', created_at: new Date().toISOString(), recipe: structuredClone(i.recipe), recipe_src: i.recipe_src };
      demo.rows = [row, ...demo.rows];
      i.row_id = row.id;
    }
    return structuredClone(row);
  }
  if (path === '/api/suggest') {
    const old = body.fresh && body.id != null ? demo.rows.find((r) => r.id === body.id)
      : demo.rows.find((r) => key(r.dish) === key(body.dish) && key(r.quantity) === key(body.quantity));
    const answer = (r, extra) => ({ id: r.id, ...structuredClone(r.plan), ...extra, favorite: !!r.favorite, note: r.note, recipe: structuredClone(r.recipe ?? null), recipe_src: r.recipe_src ?? null });
    if (old && !body.fresh) return answer(old, { cached: true });
    if (who && !demo.left) throw Object.assign(new Error('Ya usaste todas tus recetas. Las que ya tenés siguen en tu Cuaderno.'), { status: 402 });
    if (who) demo.left--;
    await wait(2600);
    const row = old || { id: demo.next++, dish: body.dish, quantity: body.quantity, favorite: 0, note: '' };
    Object.assign(row, { plan: demoPlan(body.dish), created_at: new Date().toISOString(), plan_base: null, note_applied: row.note }); // a fresh plan is its own base, and read the note
    if (row.recipe_src !== 'mine') Object.assign(row, { recipe: null, recipe_src: null }); // the assistant's recipe went with the old plan
    demo.rows = [row, ...demo.rows.filter((r) => r !== row)];
    return answer(row);
  }
  if (path === '/api/ideas') {
    await wait(1800);
    return { ideas: [
      { dish: 'Tarta de acelga y queso', why: 'Rehogás la acelga, la mezclás con huevo y queso y va en la masa.', missing: '' },
      { dish: 'Budín de acelga', why: 'Acelga, huevos y queso batidos, en molde.', missing: 'molde de budín' },
      { dish: 'Huevos al horno con acelga', why: 'Acelga salteada de base y los huevos arriba, con queso.', missing: '' } ] };
  }
  if (path === '/api/recipe/read') {
    await wait(2000);
    if (/borroso/i.test(body.text)) throw new Error('No pude leer la receta. Probá con una foto más nítida o pegá el texto.');
    if (/hola/i.test(body.text)) throw new Error('Eso no parece una receta. Probá con otra foto o pegá el texto.');
    return structuredClone(US_PASTE.test(body.text) ? R_US : R_EMPANADAS);
  }
  if (path === '/api/history') { // their own recipe: saved with a plan
    await wait(2600);
    if (/error/i.test(body.dish)) throw new Error('No pude guardar la receta. Probá de nuevo.');
    const row = { id: demo.next++, dish: body.dish, quantity: body.servings, plan: demoPlan(body.dish), favorite: 1, note: '', created_at: new Date().toISOString(),
      recipe: { servings: body.servings, ingredients: body.ingredients, steps: body.steps }, recipe_src: 'mine' };
    demo.rows = [row, ...demo.rows];
    return structuredClone(row);
  }
  if (path === '/api/memory') { // ?demo&memoria=vacia starts with nothing learned yet
    if (!demo.mem && new URLSearchParams(location.search).get('memoria') === 'vacia') demo.mem = { lines: [], updated_at: null };
    if (DEMO_ANY && !demo.mem) demo.mem = { updated_at: new Date(Date.now() - 864e5).toISOString(), lines: [{ text: 'Cocino para 2, con sobras.', mine: true }, { text: 'Mi horno es a gas y dora más del fondo.', mine: true }] }; // an account only has what it writes
    demo.mem = demo.mem || { updated_at: new Date(Date.now() - 864e5).toISOString(), lines: [
      { text: 'Les gusta bien dorado.', mine: false },
      { text: 'La lasaña a 180 °C salió seca arriba: mejor 170 °C y tapada.', mine: false },
      { text: 'Al pollo entero lo atan con hilo.', mine: false },
      { text: 'Empanadas: bandeja lisa, nivel C.', mine: false },
      { text: 'La pizza va en la pizzera perforada, bien abajo.', mine: false },
      { text: 'Las galletitas, siempre en la bandeja lisa.', mine: true },
      { text: 'Suelen cocinar para 2, con sobras.', mine: false } ] };
    if (method === 'POST') { // a line they did not load as it is now is theirs
      const base = new Set(body.base), old = new Map(demo.mem.lines.map((l) => [l.text, l.mine]));
      demo.mem.lines = body.lines.map((text) => ({ text, mine: base.has(text) ? !!old.get(text) : true }));
    }
    return structuredClone(demo.mem);
  }
  const row = demo.rows.find((r) => path.startsWith('/api/history/' + r.id) && /^(\/recipe)?$/.test(path.slice(('/api/history/' + r.id).length)));
  if (!row) throw new Error('Ese plato ya no está en el cuaderno.');
  if (path.endsWith('/recipe')) {
    if (row.recipe) return { recipe: structuredClone(row.recipe), recipe_src: row.recipe_src };
    const plan = JSON.stringify(row.plan);
    await wait(2500);
    if (/error/i.test(row.dish) || JSON.stringify(row.plan) !== plan) throw new Error('No pude armar la receta. Probá de nuevo.');
    Object.assign(row, { recipe: demoRecipe(row), recipe_src: 'sonnet' });
    return { recipe: structuredClone(row.recipe), recipe_src: 'sonnet' };
  }
  if (method === 'DELETE') { demo.rows = demo.rows.filter((r) => r !== row); return { id: row.id }; }
  if ('dish' in body) { // editing their own recipe
    if (row.recipe_src !== 'mine') throw new Error('Solo se pueden editar tus recetas.');
    if (/error/i.test(body.dish)) throw new Error('No pude guardar la receta. Probá de nuevo.');
    Object.assign(row, { dish: body.dish, quantity: body.servings, recipe: { servings: body.servings, ingredients: body.ingredients, steps: body.steps } });
    return structuredClone(row);
  }
  const adjusting = !!body.note && body.note !== row.note_applied && row.plan.steps.length > 0;
  if (adjusting) { // a note the plan does not reflect yet: a canned adjust, a bit later, like the server's
    const note = body.note;
    row.note_applied = note;
    setTimeout(() => {
      if (!demo.rows.includes(row) || row.note !== note) return; // deleted or noted again meanwhile: dropped
      row.plan_base = row.plan_base || structuredClone(row.plan); // always from the plan the note was about
      row.plan = structuredClone(row.plan_base);
      row.plan.steps[0].note = 'Por tu nota: revolvé a mitad de cocción y miralo unos minutos antes de terminar.';
      if (row.recipe_src !== 'mine') Object.assign(row, { recipe: null, recipe_src: null });
    }, 2500);
  }
  Object.assign(row, body);
  return { ok: true, adjusting };
}

/* Memoria de la cocina: GET /api/memory -> {lines: [{text, mine}], updated_at}; POST {lines: string[], base: string[]} -> the same shape.
   base is what the editor opened with: the server reads deletions and edits against it, not against what is stored by then. */
let mem = null, memErr = ''; // null until the first load
let memBase = null; // the lines the editor opened with; null while reading
let memLost = null; // { lines, base }: what a failed save left after they moved on; the editor opens with it
const MEM_MAX = 10;
const memFit = (t) => { t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px'; };
const memBoxes = () => [...$('mem-list').querySelectorAll('textarea')];
const memRows = () => [...new Set(memBoxes().map((t) => t.value.replace(/\s+/g, ' ').trim()).filter(Boolean))];
function memRow(l, first) { // one line of the editor; with no line, the empty one for something new
  const li = h('li'), t = h('textarea', l && !l.mine ? '' : 'hand');
  t.rows = 1;
  t.maxLength = 140;
  t.value = l ? l.text : '';
  t.setAttribute('aria-label', l ? 'Renglón' : 'Renglón nuevo');
  if (!l) t.placeholder = first ? 'Ej.: el pan, con vapor' : 'Anotá algo más';
  li.append(t);
  return li;
}
function paintMem(editing) {
  const stored = mem ? mem.lines : [], lost = editing ? memLost : null;
  if (lost) memLost = null;
  const lines = lost ? lost.lines.map((text) => stored.find((l) => l.text === text) || { text, mine: true }) : stored, full = lines.length >= MEM_MAX;
  memBase = lost ? lost.base : editing ? lines.map((l) => l.text) : null;
  $('mem-list').replaceChildren(...(editing ? [...lines.map(memRow), ...(full ? [] : [memRow(null, !lines.length)])] : lines.map((l) => h('li', l.mine ? 'hand' : '', l.text))));
  $('mem-list').hidden = !editing && !lines.length;
  if (who) $('mem-sub').textContent = 'Lo que anotás de cómo cocinás. Lo tengo en cuenta en cada plan nuevo.'; // only the household's memory learns by itself
  $('mem-empty').textContent = mem ? who ? 'Todavía no hay nada anotado. Anotá tus gustos o cómo es tu horno.' : 'Todavía no hay nada anotado. A medida que cocinen y dejen notas, acá aparece lo que voy aprendiendo. También podés anotar lo que ya sabés.' : memErr || 'Abriendo la memoria…';
  $('mem-empty').hidden = editing || !!lines.length;
  $('mem-help').textContent = (full ? 'Entran ' + MEM_MAX + ' renglones. Para anotar otra cosa, cambiá alguno. ' : '') + 'Para borrar un renglón, dejalo vacío. Lo que corrijas o borres no vuelve.';
  $('mem-help').hidden = !editing;
  $('mem-acts-edit').hidden = !editing;
  $('mem-acts').hidden = editing || (!mem && !memErr);
  $('mem-edit').textContent = !mem ? 'Reintentar' : lines.length ? 'Editar' : 'Anotar algo';
  $('mem-when').hidden = !mem || !!who;
  $('mem-when').textContent = 'Se actualiza sola una vez por día.' + (mem && mem.updated_at ? ' Última vez: ' + when(mem.updated_at) + '.' : '');
  if (editing) { memBoxes().forEach(memFit); if (!lines.length) memBoxes()[0].focus(); } // sized once visible; with lines, they tap the one to fix
}
async function loadMem() {
  memErr = '';
  if (!memBase) paintMem(false);
  try {
    const data = await api('/api/memory');
    if (!data || !Array.isArray(data.lines)) throw new Error('La memoria llegó en un formato que no entiendo.');
    mem = data;
  } catch (e) {
    if (e instanceof AuthError) return;
    if (mem) toast(e.message); else memErr = e.message;
  }
  if (!memBase) paintMem(false); // never repaint over an open editor: it keeps the lines and the base it opened with
}
const memOpen = () => memBase && (!$('v-mem').hidden || (!$('v-cook').hidden && cookBack === 'mem'));
const memDirty = () => memOpen() && !$('mem-save').disabled && memRows().join('\n') !== memBase.join('\n'); // Back, and whatever else leaves (canLeave), ask the same; not about lines already on their way to the server (memLost)
const memSure = () => sure('¿Salir sin guardar los cambios?', 'Sí, salir');
async function leaveMem() {
  if (memDirty() && !(await memSure())) return;
  memBase = null;
  show('book', true);
}
$('mem-open').addEventListener('click', () => { from = 'book'; memBase = null; show('mem'); loadMem(); });
$('mem-edit').addEventListener('click', () => (mem ? paintMem(true) : loadMem()));
$('mem-cancel').addEventListener('click', async () => { if (!memDirty() || (await memSure())) paintMem(false); });
$('mem-list').addEventListener('input', (e) => {
  const t = e.target, all = memBoxes();
  if (/[\r\n]/.test(t.value)) t.value = t.value.replace(/\s*[\r\n]+\s*/g, ' '); // a pasted line break stays inside its line
  memFit(t);
  if (t === all[all.length - 1] && t.value.trim() && all.length < MEM_MAX) $('mem-list').append(memRow()); // always one empty line to add to, up to the cap
});
$('mem-list').addEventListener('keydown', (e) => { // Enter moves on instead of breaking the line
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const next = e.target.parentNode.nextElementSibling;
  if (next) next.firstChild.focus(); else e.target.blur();
});
$('mem-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!memBase) return;
  const base = memBase, lines = memRows();
  const busy = (on) => { // one save at a time: what is typed now would not be in it, and no other editor opens meanwhile
    $('mem-save').disabled = $('mem-edit').disabled = on;
    for (const t of memBoxes()) t.readOnly = on;
  };
  busy(true);
  try {
    mem = await api('/api/memory', { lines, base });
    paintMem(false); // also under a timer
    toast('Memoria guardada');
  } catch (err) {
    if (err instanceof AuthError) return;
    if (memOpen()) { toast(err.message); return; } // the editor stays open so what they wrote is not lost
    memLost = { lines, base };
    if (!$('v-mem').hidden) { paintMem(true); toast(err.message); }
    else toast('No pude guardar la memoria. Quedó escrita en "Memoria de la cocina".');
  } finally {
    busy(false);
  }
});

/* Install: how to put Hornero on the home screen. Offered once before sign-in on a phone, because on the iPhone
   the installed app does not share storage with Safari and would ask to sign in again. Always there in Cuaderno. */
const INS_SEEN = 'hornero_install_seen';
// Which browser this is, as far as the steps differ. An iPad's Safari calls itself a Mac, but has a touch screen.
function platform(ua, touch) {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1);
  const inApp = /Instagram|FBAN|FBAV|FB_IAB|WhatsApp|Line\/|TikTok|musical_ly|Twitter|LinkedInApp|Snapchat|Pinterest|; wv\)/.test(ua);
  if (ios) return inApp || /FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\//.test(ua) ? 'ios-other' : /CriOS/.test(ua) ? 'ios-chrome' : 'ios';
  if (/Android/.test(ua)) return inApp ? 'android-other' : 'android';
  return 'desktop';
}
const DEMO_PLAT = DEMO && new URLSearchParams(location.search).get('install'); // ?demo&install=ios|ios-chrome|ios-other|android|android-other|desktop shows that browser's steps
const PLAT = DEMO_PLAT || platform(navigator.userAgent, navigator.maxTouchPoints);
const IOS = PLAT.startsWith('ios');
const ICON = (d, dots) => `<svg${dots ? ' class="dots" role="img" aria-label="los tres puntos"' : ' aria-hidden="true"'} viewBox="0 0 24 24"><path d="${d}"/></svg>`; // the dots have no word beside them
const I_SHARE = ICON('M12 15V3M8 7l4-4 4 4M7 11H5v10h14V11h-2');
const I_ADD = ICON('M5 5h14v14H5zM12 9v6M9 12h6');
const I_MORE = ICON('M5 12h.01M12 12h.01M19 12h.01', true);
const I_MORE_V = ICON('M12 5v.01M12 12v.01M12 19v.01', true);
const I_PC = ICON('M4 5h16v11H4zM9 20h6M12 8v5M10 11l2 2 2-2');
const ICON_NEW = 'Abrí Hornero desde el ícono nuevo y entrá ahí.';
// Menu names as Apple and Google print them in their help pages in Spanish (iPhone User Guide; Chrome Help, "Usa apps web").
// Chrome on Android is changing the name of its menu item, so both are given.
const INSTALL = {
  ios: [`Tocá Compartir ${I_SHARE}. Si no lo ves, tocá ${I_MORE} primero.`, `Elegí ${I_ADD} <b>Agregar a Inicio</b>.`, ICON_NEW],
  'ios-chrome': [`Tocá Compartir ${I_SHARE}, al lado de la dirección.`, `Elegí ${I_ADD} <b>Agregar a la pantalla principal</b>.`, ICON_NEW],
  'ios-other': `Para instalarla, abrí <b>${location.host}</b> en Safari.`,
  android: [`Abrí el menú ${I_MORE_V} del navegador.`, 'Elegí <b>Instalar y crear acceso directo</b> o <b>Agregar a la pantalla principal</b>.', 'Tocá <b>Instalar</b>.'],
  'android-other': `Para instalarla, abrí <b>${location.host}</b> en Chrome.`,
  desktop: `En Chrome o Edge, tocá ${I_PC} <b>Instalar</b> en la barra de direcciones. En Safari, <b>Archivo</b> y <b>Agregar al Dock</b>.`,
};
let insPrompt = null; // Chrome's own install dialog, when it offers one

function paintInstall() {
  const how = INSTALL[PLAT] || INSTALL.desktop;
  const html = Array.isArray(how) ? `<ol class="steps">${how.map((t, i) => `<li><span class="n">${i + 1}</span><span>${t}</span></li>`).join('')}</ol>` : `<p>${how}</p>`;
  for (const el of document.querySelectorAll('[data-install]')) el.innerHTML = html;
  $('install').querySelector('[data-install]').hidden = !!insPrompt; // one tap does it: no steps to read
  $('ins-go').textContent = insPrompt ? 'Instalar Hornero' : 'Entendido';
  $('ins-no').hidden = !insPrompt;
  $('ins-open').hidden = standalone();
}
function openInstall() {
  markSeen(INS_SEEN);
  const d = $('install');
  if (!d.open) { if (typeof d.showModal === 'function') d.showModal(); else d.open = true; }
  $('ins-title').focus();
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); if (DEMO_PLAT) return; insPrompt = e; paintInstall(); });
addEventListener('appinstalled', () => { insPrompt = null; paintInstall(); $('install').close(); });
$('ins-open').addEventListener('click', openInstall);
$('ins-go').addEventListener('click', () => {
  const e = insPrompt;
  if (!e) return $('install').close();
  insPrompt = null; // it can be shown only once
  e.prompt();
  Promise.resolve(e.userChoice).catch(() => null).then(() => { paintInstall(); $('install').close(); });
});
$('av-blocked-how').textContent = IOS
  ? 'Este teléfono no deja que Hornero mande avisos. Para cambiarlo: Ajustes del iPhone, Notificaciones, Hornero, Permitir notificaciones.'
  : 'Los avisos de Hornero están bloqueados. Para cambiarlo, permití las notificaciones de Hornero en los ajustes del navegador o del teléfono.';
$('av-unsup-how').textContent = (IOS ? 'Hace falta una versión más nueva de iOS. Actualizá el iPhone y volvé a probar.' : 'Este navegador no puede recibir avisos.') + ' Mientras tanto, el reloj funciona con la app abierta.';
paintInstall();

/* Start */
// A phone's first visit: install first, sign in once. Not over the landing: there, it waits for Empezar.
const firstInstall = () => { if (PLAT !== 'desktop' && !standalone() && !seen(INS_SEEN)) openInstall(); };
$('land-go').addEventListener('click', () => {
  if (ABOUT && (localStorage.getItem(KEY) || who)) return location.assign('/'); // already in: the app
  if (ABOUT) history.replaceState(history.state, '', '/'); // from here on it is the app: a reload must not bring the landing back
  gate('mail');
  firstInstall();
});
$('demo').hidden = !DEMO;
let flash = ''; // why the last page reloaded to the gate
try { flash = sessionStorage.getItem(FLASH) || ''; sessionStorage.removeItem(FLASH); } catch {}
// Back from a legal page opened in Más.
const mas = location.hash === '#mas';
if (mas) history.replaceState(history.state, '', location.pathname + location.search);
if (pago) showPago();
else if (ABOUT) show('land');
else if (localStorage.getItem(KEY) || who) {
  if (!DEMO) try { rows = JSON.parse(localStorage.getItem(CACHE)).map(toRow).filter(Boolean); } catch { rows = null; }
  if (!DEMO) try { today = JSON.parse(localStorage.getItem(TODAY)); } catch { today = null; }
  comeIn();
  if (mas) openMore();
  // The session is a cookie this page cannot read: if it is now another account's, what is on screen is not theirs.
  // Phones with the house code never ask: they open as always, whatever /api/me does.
  if (!localStorage.getItem(KEY)) whoAmI().then((me) => {
    if (me === 401) forget('mail'); else if (me && me.email !== who) forget('', me.email); else if (me) setLeft(me.recipes_left);
  });
} else {
  if (LAND) show('land');
  else gate(flash === 'house' ? 'house' : 'mail', flash === 'house' ? 'Ese código no es. Probá de nuevo.' : flash === 'mail' ? 'Se cerró la sesión. Entrá de nuevo.' : '');
  if (flash === 'gone') toast('Tu cuenta se borró.');
  // The session ended by itself: the avisos of that account stop on this phone too. Never for a house code, whose phones keep theirs.
  if (flash === 'mail' || flash === 'gone') swReg.then((reg) => reg && reg.pushManager.getSubscription()).then((sub) => sub && sub.unsubscribe()).catch(() => {});
  // A plain visit in a browser gets the landing. A push, an ended session and the installed app go to the gate.
  if (!LAND && !flash) firstInstall();
  // Still signed in (the cookie outlived what this phone kept): straight in, unless they already started typing.
  whoAmI().then((me) => {
    if (!me || !me.email || !signedOut() || $('email').value || ($('v-land').hidden && document.querySelector('#v-gate [data-step="mail"]').hidden)) return;
    $('install').close(); // already in: the steps stay in Más
    arrive(me.email);
    setLeft(me.recipes_left);
    comeIn();
    if (mas) openMore();
  });
}
// Back from the background (or the back/forward cache): the slot and the day may have turned while the app slept.
function resume() {
  wake();
  if (document.hidden) { recipeReq.forEach((r) => (r.slept = true)); return; }
  if (!$('v-home').hidden) { paintIdeas(); freshToday(); }
  if (!signedOut()) { loadCook(); checkPush().catch(() => {}); packBack(); } // the other phone may have moved the cooking on; a payment may have come in
  // The open row's recipe request was dropped while the app slept (iOS drops it): ask again, no tap needed.
  const req = current && recipeReq.get(current.id);
  if (req && req.err && req.net && !$('v-plan').hidden) getRecipe(current);
}
document.addEventListener('visibilitychange', resume);
addEventListener('pageshow', (e) => { if (e.persisted) { moving = false; guard(); resume(); } });
