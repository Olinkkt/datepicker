// The dev menu: a small floating button with a panel, like the Next.js dev indicator.
// Loaded only when someone presses ` and the server runs with `npm run dev`; it does nothing otherwise.

const SHOWN = 'kdy-na-rande:dev:shown';
const PREFIX = 'kdy-na-rande:';

let root = null;
let ctx = null;
let armed = null; // the button waiting for its second click

const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

async function devApi(path, body) {
  const res = await fetch(`/api/dev${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'Chyba'), { status: res.status });
  return data;
}

/** Called with the app's current state on every ` press. */
export async function toggle(context) {
  ctx = context;
  if (root) {
    close();
    return;
  }
  try {
    const info = await devApi('');
    store.set(SHOWN, '1');
    draw(info, true);
  } catch (err) {
    ctx.toast(err.status === 404 ? 'Dev menu je vypnuté. Spusť server přes npm run dev.' : 'Dev menu se nepodařilo načíst.', 'error', 3200);
  }
}

/** After a reload: bring the button back (closed) if it was on and the server still allows it. */
export async function restore(context) {
  ctx = context;
  if (!store.get(SHOWN) || root) return;
  try {
    draw(await devApi(''), false);
  } catch {
    store.set(SHOWN, null);
  }
}

/** The app calls this when the open space changes, so the panel shows the right one. */
export function update(context) {
  ctx = context;
  if (root?.classList.contains('is-open')) devApi('').then((info) => draw(info, true)).catch(() => {});
}

function close() {
  store.set(SHOWN, null);
  root?.remove();
  root = null;
  document.removeEventListener('pointerdown', outside);
}

function outside(e) {
  if (root && !root.contains(e.target)) setOpen(false);
}

function setOpen(open) {
  if (!root) return;
  root.classList.toggle('is-open', open);
  root.querySelector('.dev-fab').setAttribute('aria-expanded', String(open));
  disarm();
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v != null) node.setAttribute(k, v);
  }
  node.append(...children.flat().filter((c) => c != null && c !== false));
  return node;
}

function row(label, value) {
  return el('div', { class: 'dev-row' }, el('span', {}, label), el('span', { class: 'dev-value' }, value));
}

function disarm() {
  if (!armed) return;
  armed.classList.remove('is-armed');
  armed.querySelector('.dev-value').textContent = armed.dataset.hint;
  armed = null;
}

/** A row that runs `run` on the second click; the first one asks "Opravdu?". */
function action(label, hint, run, { danger = false } = {}) {
  const btn = el('button', { type: 'button', class: `dev-row dev-action${danger ? ' is-danger' : ''}`, 'data-hint': hint }, el('span', {}, label), el('span', { class: 'dev-value' }, hint));
  btn.addEventListener('click', async () => {
    if (armed !== btn) {
      disarm();
      armed = btn;
      btn.classList.add('is-armed');
      btn.querySelector('.dev-value').textContent = 'Opravdu? Klikni znovu';
      return;
    }
    armed = null;
    btn.disabled = true;
    btn.querySelector('.dev-value').textContent = '…';
    try {
      await run();
    } catch (err) {
      ctx.toast(err.message, 'error', 3000);
      btn.disabled = false;
      btn.classList.remove('is-armed');
      btn.querySelector('.dev-value').textContent = hint;
    }
  });
  return btn;
}

function reloadTo(path) {
  if (path !== undefined) location.href = path;
  else location.reload();
}

function resetSpace(what) {
  return async () => {
    await devApi(`/couples/${ctx.code}/reset`, { what, memberId: ctx.meId });
    reloadTo();
  };
}

function clearLocal() {
  const keys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(PREFIX) && k !== SHOWN) keys.push(k);
  }
  keys.forEach((k) => localStorage.removeItem(k));
}

function draw(info, open) {
  root?.remove();
  const inSpace = Boolean(ctx.code);
  const panel = el(
    'div',
    { class: 'dev-panel', role: 'dialog', 'aria-label': 'Dev menu' },
    el('div', { class: 'dev-section' },
      row('Prostor', inSpace ? ctx.code : '—'),
      row('Jsi', ctx.name ?? '—'),
      row('Členové', inSpace ? String(ctx.members) : '—'),
      row('Prostorů na serveru', String(info.couples)),
    ),
    inSpace
      ? el('div', { class: 'dev-section' },
          el('p', { class: 'dev-label' }, 'Testování'),
          ctx.meId
            ? el('button', { type: 'button', class: 'dev-row dev-action', onclick: () => { setOpen(false); ctx.switchMe(); } },
                el('span', {}, 'Přepnout osobu'), el('span', { class: 'dev-value' }, 'vybrat, kdo jsi'))
            : null,
          ctx.canAddMember
            ? action('Přidat testovacího partnera', 'člen „Test“', async () => {
                const { name } = await devApi(`/couples/${ctx.code}/test-member`, {});
                ctx.toast(`Přidán člen ${name}.`, 'saved', 2000);
                reloadTo();
              })
            : null,
          ctx.meId && ctx.members > 1
            ? action('Partner přijme návrhy', 'tvoje navržená rande', async () => {
                const { accepted } = await devApi(`/couples/${ctx.code}/others-accept`, { memberId: ctx.meId });
                if (!accepted) throw new Error('Žádný návrh nečeká. Nejdřív nějaký navrhni.');
                reloadTo();
              })
            : null,
          ctx.meId && ctx.members > 1
            ? action('Partner chce všechno', 'další swipe = shoda', async () => {
                await devApi(`/couples/${ctx.code}/others-yes`, { memberId: ctx.meId });
                reloadTo();
              })
            : null,
        )
      : null,
    inSpace
      ? el('div', { class: 'dev-section' },
          el('p', { class: 'dev-label' }, 'Reset tohoto prostoru'),
          ctx.meId ? action('Moje swipy', 'jen ty', resetSpace('mine')) : null,
          action('Všechny swipy', 'všichni', resetSpace('votes')),
          action('Nápady', '+ swipy a plány', resetSpace('ideas')),
          action('Plány', 'navržená rande', resetSpace('plans')),
          action('Rozvrhy', 'týdny a dny', resetSpace('schedules')),
          action('Všechno v prostoru', 'členové zůstanou', resetSpace('all'), { danger: true }),
        )
      : null,
    el('div', { class: 'dev-section' },
      el('p', { class: 'dev-label' }, 'Všechno'),
      action('Místní data', 'localStorage', async () => {
        clearLocal();
        reloadTo('/');
      }),
      action('Smazat všechna data', 'celý server', async () => {
        await devApi('/wipe', {});
        clearLocal();
        reloadTo('/');
      }, { danger: true }),
    ),
    el('div', { class: 'dev-section dev-foot' },
      row('Otevřít / zavřít', el('kbd', {}, '`')),
      el('button', { type: 'button', class: 'dev-row dev-action', onclick: close }, el('span', {}, 'Skrýt dev menu'), el('span', { class: 'dev-value' }, 'do další zkratky')),
    ),
  );
  const fab = el(
    'button',
    { type: 'button', class: 'dev-fab', 'aria-label': 'Dev menu', 'aria-expanded': 'false', onclick: () => setOpen(!root.classList.contains('is-open')) },
    el('span', { class: 'dev-fab__dot' }),
    'dev',
  );
  root = el('div', { class: 'dev-menu' }, panel, fab);
  document.body.append(root);
  document.addEventListener('pointerdown', outside);
  setOpen(open);
}

export function onEscape() {
  if (!root) return false;
  if (armed) disarm();
  else if (root.classList.contains('is-open')) setOpen(false);
  else return false;
  return true;
}
