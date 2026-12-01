// "Who are you?" on a space you are new to, and double dates as a couple sees them.
import { COUPLE, DOUBLE, GROUP, MAX_MEMBERS, kindOf } from '../spaces.js';
import { account, api, enterOnce, h, loadAccount, mount, spaceTitle, submitting, toast, view } from './core.js';
import { applyCouple, chooseMe, go, render } from './pages.js';
import { topbar } from './shell.js';
import { reducedMotion } from './ideas.js';

export function renderWho() {
  const { members } = view.couple;
  if (kindOf(view.couple) === DOUBLE) {
    renderDoubleWho();
    return;
  }

  // people nobody's account has yet (from before accounts, or test people) can be taken; the dev menu can take anyone
  const free = view.switching ? members : members.filter((m) => !m.claimed);
  if (members.length >= MAX_MEMBERS[kindOf(view.couple)]) {
    mount(
      topbar(),
      h(
        'section',
        { class: 'card stack center' },
        h('h1', null, free.length ? 'Kdo jsi?' : 'Tady už jsou všichni'),
        h('p', { class: 'muted' }, free.length ? 'Vyber se, ať víme, čí rozvrh upravuješ.' : 'Tenhle pár je plný a každý v něm má svůj účet.'),
        free.length ? h('div', { class: 'who-buttons' }, free.map((m) => h('button', { class: 'btn big', type: 'button', onclick: () => chooseMe(m.id) }, m.name))) : null,
        h('a', { class: 'btn', href: '/' }, 'Zpět na začátek'),
      ),
    );
    return;
  }

  const error = h('p', { class: 'error', role: 'alert' });
  const form = h(
    'form',
    {
      class: 'card stack',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(form, error, async () => {
          const { couple } = await api(`/couples/${view.code}/members`, { method: 'POST', body: { name: form.name.value } });
          await loadAccount();
          applyCouple(couple);
          render();
          enterOnce();
        });
      },
    },
    h('h1', null, joinHeading(members)),
    h('p', { class: 'muted' }, 'Napiš své jméno a pak, kdy obvykle nemůžeš.'),
    h('label', { for: 'name' }, 'Jak ti říkají?'),
    h('input', { id: 'name', name: 'name', maxlength: 40, autocomplete: 'given-name', required: true, value: account.user?.name ?? '' }),
    h('button', { type: 'submit', class: 'btn primary go' }, 'Připojit se'),
    error,
  );

  mount(
    topbar(),
    form,
    free.length
      ? h(
          'p',
          { class: 'muted center who-already' },
          'Už jsi tu? ',
          free.map((m) => h('button', { class: 'link', type: 'button', onclick: () => chooseMe(m.id) }, `Jsem ${m.name}`)),
        )
      : null,
  );
}

function joinHeading(members) {
  if (kindOf(view.couple) === GROUP) return view.couple.title ? `Připoj se do skupiny ${view.couple.title}` : 'Připoj se do skupiny';
  return members.length ? `${members[0].name} tě zve na plánování rande` : 'Připoj se';
}

/** A double date: the second couple joins with their couple's code; then everyone picks who they are. */
function renderDoubleWho() {
  const c = view.couple;
  const parts = [topbar()];
  if ((c.pairs ?? 0) < 2) {
    const error = h('p', { class: 'error', role: 'alert' });
    const own = account.spaces.filter((s) => s.kind === COUPLE);
    const suggested = own.length === 1 ? own[0].code : '';
    const form = h(
      'form',
      {
        class: 'card stack',
        onsubmit: (e) => {
          e.preventDefault();
          submitting(form, error, async () => {
            // the couple joins as you, one of its people
            const code = form.code.value.trim().toUpperCase();
            const { couple } = await api(`/couples/${view.code}/couples`, { method: 'POST', body: { code } });
            await loadAccount();
            applyCouple(couple);
            render();
          });
        },
      },
      h('h1', null, `${spaceTitle(c)} vás zvou na dvojité rande`),
      h('p', { class: 'muted' }, 'Připojte se jako pár: napiš kód vašeho páru (najdeš ho na stránce páru). Vaše týdny se vezmou odtamtud.'),
      h('label', { for: 'code' }, 'Kód vašeho páru'),
      h('input', {
        id: 'code', name: 'code', autocomplete: 'off', autocapitalize: 'characters', placeholder: 'Např. K7QX2MPA', required: true,
        // your couple, when you have just one
        value: suggested,
      }),
      h('button', { type: 'submit', class: 'btn primary go' }, 'Připojit náš pár'),
      error,
    );
    parts.push(form);
  }
  if ((c.pairs ?? 0) >= 2) {
    parts.push(
      h(
        'section',
        { class: 'card stack center' },
        h('h1', null, 'Tady už jsou oba páry'),
        h('p', { class: 'muted' }, 'Tohle dvojité rande je jen pro ně.'),
        h('a', { class: 'btn', href: '/' }, 'Zpět na začátek'),
      ),
    );
  }
  mount(...parts);
}

// ---------------------------------------------------------------- double dates (on a couple's page)

/** A couple's double dates, and starting or joining one. */
export function doubleCard() {
  const codes = view.couple.doubles ?? [];
  const error = h('p', { class: 'error', role: 'alert' });
  const joinForm = h(
    'form',
    {
      class: 'double-join',
      onsubmit: (e) => {
        e.preventDefault();
        submitting(joinForm, error, async () => {
          const raw = joinForm.code.value.trim();
          const target = (raw.match(/\/p\/([A-Za-z0-9]+)/)?.[1] ?? raw).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
          await api(`/couples/${target}/couples`, { method: 'POST', body: { code: view.code, memberId: view.meId } });
          await loadAccount();
          go(`/p/${target}`);
        });
      },
    },
    h('label', { for: 'double-code' }, 'Máte odkaz nebo kód od jiného páru?'),
    h('div', { class: 'idea-form__row' },
      h('input', { id: 'double-code', name: 'code', autocomplete: 'off', placeholder: 'Kód nebo odkaz dvojitého rande', required: true }),
      h('button', { type: 'submit', class: 'btn' }, 'Připojit')),
    error,
  );
  const list = codes.length
    ? h('ul', { class: 'double-list' }, codes.map((code) => {
        const label = h('span', null, `Dvojité rande · ${code}`);
        api(`/couples/${code}`).then(({ couple }) => { label.textContent = spaceTitle(couple) || label.textContent; }).catch(() => {});
        return h('li', null, h('a', { class: 'best__item double-link', href: `/p/${code}` }, label, h('span', { 'aria-hidden': 'true' }, '→')));
      }))
    : null;
  return h(
    'section',
    { class: 'card double stack', 'aria-labelledby': 'double-h' },
    h('h2', { id: 'double-h' }, 'Dvojité rande'),
    h('p', { class: 'muted' }, 'Naplánujte něco s jiným párem: kalendář ukáže dny, kdy můžete všichni čtyři, a nápady i rande si odhlasujete společně.'),
    list,
    // one double date at a time: while there is one, it can only be ended
    codes.length
      ? h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onclick: (e) => leaveDouble(e, codes[0]) }, 'Ukončit dvojité rande'))
      : [h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary', onclick: startDouble }, 'Vytvořit dvojité rande')), joinForm],
  );
}

/** Ending takes two taps: the first asks, the second leaves. */
async function leaveDouble(e, code) {
  const button = e.currentTarget;
  if (!button.dataset.sure) {
    button.dataset.sure = '1';
    button.textContent = 'Opravdu ukončit? Klepni znovu';
    setTimeout(() => {
      if (!button.isConnected) return;
      delete button.dataset.sure;
      button.textContent = 'Ukončit dvojité rande';
    }, 4000);
    return;
  }
  button.disabled = true;
  try {
    await api(`/couples/${code}/couples`, { method: 'DELETE', body: { memberId: view.meId } });
    view.couple.doubles = (view.couple.doubles ?? []).filter((c) => c !== code);
    if (view.doubleInvite === code) view.doubleInvite = null;
    render();
    toast('Dvojité rande je ukončené', 'saved', 2000);
  } catch (err) {
    toast(err.message, 'error', 3500);
    button.disabled = false;
  }
}

async function startDouble(e) {
  const button = e.currentTarget;
  button.disabled = true;
  try {
    const { couple } = await api('/couples', { method: 'POST', body: { kind: DOUBLE, from: view.code, memberId: view.meId } });
    loadAccount().catch(() => {});
    view.couple.doubles = [...new Set([...(view.couple.doubles ?? []), couple.code])];
    view.doubleInvite = couple.code;
    render();
    window.scrollTo({ top: 0, behavior: reducedMotion() ? 'auto' : 'smooth' });
  } catch (err) {
    toast(err.message, 'error', 3500);
    button.disabled = false;
  }
}
