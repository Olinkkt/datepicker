// The app: everything is in ui/; this file starts it, and holds the dev menu (` key, only with `npm run dev`).
import { DOUBLE, kindOf } from './spaces.js';
import { toast, view } from './ui/core.js';
import { me, start } from './ui/pages.js';
import { inviteOpen, switchMe } from './ui/shell.js';

start();

let devModule = null;
const loadDev = async () => (devModule ??= await import('./dev.js'));

function devContext() {
  return {
    code: view?.code ?? null,
    meId: view?.meId ?? null,
    name: view?.couple && view.meId ? me()?.name ?? null : null,
    members: view?.couple?.members.length ?? 0,
    canAddMember: Boolean(view?.couple && inviteOpen() && kindOf(view.couple) !== DOUBLE),
    switchMe,
    toast,
  };
}

document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
  if (e.code === 'Backquote' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    e.preventDefault();
    loadDev().then((m) => m.toggle(devContext()));
  } else if (e.key === 'Escape' && devModule?.onEscape()) {
    e.preventDefault();
  }
});

window.addEventListener('popstate', () => devModule?.update(devContext()));
try {
  if (localStorage.getItem('kdy-na-rande:dev:shown')) loadDev().then((m) => setTimeout(() => m.restore(devContext()), 600));
} catch {}

// the installed app (home screen) opens from the cached shell when there is no connection; see sw.js
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
