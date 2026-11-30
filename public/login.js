// The password form. On success the page reloads at the same address, so an invite link
// (and its #/p/CODE) opens straight away.
const form = document.getElementById('login');
const error = document.getElementById('login-error');
const button = form.querySelector('button[type=submit]');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  button.disabled = true;
  error.textContent = '';
  try {
    const res = await fetch('/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ password: form.password.value }),
    });
    if (res.ok) {
      location.reload();
      return;
    }
    const data = await res.json().catch(() => ({}));
    error.textContent = data.error || 'Něco se pokazilo. Zkus to prosím znovu.';
    form.password.select();
    // a short shake says "no" (WAAPI, so a second wrong try restarts it cleanly)
    if (!reduceMotion.matches) {
      form.animate(
        [{ transform: 'translateX(0)' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(5px)' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(0)' }],
        { duration: 280, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' },
      );
    }
  } catch {
    error.textContent = 'Server neodpovídá. Zkus to prosím znovu.';
  } finally {
    button.disabled = false;
  }
});
