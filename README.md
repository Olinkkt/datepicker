# datepicker

A simple datepicker. Just add two users, connect them and pick your dates. Input your schedule and see the best day you're both available. Input your date ideas and swipe on them.

The app is in Czech and called **Kebábkův date picker**.

## What works now

- **Create a couple** and send the link (or the 8-character code) to the other person.
- **Your pair and groups**: the home page lists the couple(s), friend groups and double dates you've joined in this
  browser, with the next agreed date and how many proposals wait for your answer.
- **Friend groups**: on the home page pick *Skupina přátel* instead of *Pár* (optional name, up to 8 people).
  Everything works as for a couple, but decisions go by majority: an idea is a match when more than half want it,
  and a proposed date is set once more than half say yes (a couple still needs both, since that is the majority
  of two). The calendar shows days when everyone can.
- **Double dates**: on your couple's page, *Vytvořit dvojité rande* makes a shared page for two couples; send its
  link to the other couple, who join with their couple's code. Each person's week comes from their own couple
  (editing it there or here is the same thing); ideas, matches and dates belong to the double date, by majority
  (3 of 4).
- **Onboarding**: the first time you open your couple, a pop-up asks for your usual week and curfew ("Teď ne"
  or Esc skips it, and it doesn't come back).
- **Your usual week**: a card on the couple page holds when you usually can't. Type times
  per weekday ("8:00 – 15:00", "8", "1430" and "16.30" all work), choose **Nemůžu** (can't) or **Záleží**
  (depends) and add a note if you like. It repeats every week. Afterwards the card folds into one line
  ("Po, Út, St · večerka 22:00"); tap it to change the week.
- **Večerka** (curfew): when you have to be home, one time for Sunday to Thursday nights and optionally another
  for Friday and Saturday. Nothing after it counts as free time.
- **One calendar** for the next six weeks: green when you can both make it (2 hours or more between 8:00 and
  midnight), amber when it depends, grey when it doesn't work. Hearts mark the three best days, which are also
  listed under the calendar.
- **Tap a day** to see who can when, and to change just that date: as usual, **Můžu**, **Nemůžu**, **Záleží**
  (with a note), or your own typed times. A typed time can also be **Můžu**: then that date counts only
  those times (even under 2 hours), and dates someone picked like that are listed first among the best days.
- **Date ideas** (Nápady na rande): add your own ideas and swipe through the deck like on Tinder: drag a card
  right (or ♥, or the right arrow key) for **Chci**, left for **Nechci**. Your partner's ideas come first, then
  16 starter ideas. An idea you add counts as your yes. When you both want the same idea it moves to **Shody**
  and the app says so. The last swipe can be undone, and ideas you turned down can be gone through again.
- **Put a match on the calendar**: "Do kalendáře" on a match (or "Naplánovat sem nápad ze shod" on a day)
  proposes it for a date, with an optional time; the best days are offered. The partner gets a prompt at the top
  of the page saying whether the calendar shows you both free then, and answers **Jdu do toho**, **Jiný den**
  (a counter-proposal) or **Ne**. The one waiting is told the answer. Agreed dates get a filled dot in the
  calendar, proposals a ring, and both are listed under **Naplánovaná rande**.
- **Agreed dates into your phone's calendar**: each agreed ("Domluveno") date has **Do kalendáře** (a calendar
  file for Apple Calendar, Outlook and others, with a reminder an hour before) and **Google** (a pre-filled Google
  Calendar event). The **Do kalendáře** button under the calendar imports all agreed dates at once.
  Proposals never go into a calendar.
  A date with a time goes in for two hours, a date without one as an all-day event.
- Saving happens on its own; a small message at the bottom says when changes are saved or a save failed.

Schedules saved by the first version (hour slots) are converted automatically when the server starts; the
original file is kept as `data/db.before-calendar.json`.

## Run it

Needs Node.js 22 or newer. There are no dependencies to install.

```sh
npm start        # http://localhost:3000
npm run dev      # restarts on file changes
npm test
```

Settings, via environment variables:

| Variable    | Default         | Meaning                          |
| ----------- | --------------- | -------------------------------- |
| `PORT`      | `3000`          | Port to listen on                |
| `DATA_FILE` | `data/db.json`  | Where couples and schedules live |

`data/` is git-ignored because it holds people's names and schedules.

### Password

The whole app sits behind one shared password. Copy `.env.example` to `.env` (git-ignored, never commit it) and
set `APP_PASSWORD`; the server reads `.env` on start and warns when no password is set. Without the password
every address shows a login page instead, and the API answers 401. Nothing else goes out before the password:
the login page is one self-contained response (its style and script inline, allowed by their exact hashes; no
stylesheet, script file, icon or web font is loaded), kept in `src/login-page.html` so it is never served as a file. After logging in, the browser keeps a cookie
for 180 days (it holds a signature derived from the password, not the password); changing the password logs
everyone out. Ten wrong tries from one address lock it out for 15 minutes. Use it over `https` when the app is
reachable from the internet, so the password and cookie are not sent in the clear.

## How it's built

- `server.js` starts the server; `src/app.js` is the JSON API, static file serving, input validation and the
  Content Security Policy. Only the fonts (Instrument Sans, DM Mono) come from Google Fonts.
- `public/index.html`, `public/app.js` and `public/styles.css` are the app, written in plain JavaScript with no
  build step. Its first screen is where you create a couple or join one with a code.
- `public/planner.js` is the scheduling logic (shared by the browser and the tests).

There are no accounts: anyone with a couple's link (and the password) can see and edit it, so treat the link
like a password. See [Security](#security) for what that means in practice.

## Security

This app is built for a few people who trust each other, behind one shared password. It has no user accounts.
A security review of commit `234bf0f` (code reading only; the issues were not reproduced by running an attack)
found no critical problems, two medium ones and a few smaller ones. They are listed below so they can be fixed
or knowingly accepted. None of them can be used without the shared password.

### What is protected

- **Password gate**: before the password, the server sends only the self-contained login page; every other
  address returns that same page and every API call returns 401. Password and session checks take the same time
  whether they match or not.
- **Content Security Policy**: strict, with no inline code in the app; the login page's inline style and script
  are allowed only by their exact hashes.
- **Static files**: dotfiles, dot-folders and path traversal are refused.
- **Input**: names, notes, ideas and titles are length-limited and cleaned; couple lookups use own properties
  only, so names like `__proto__` find nothing.
- **No XSS found**: the frontend builds pages from plain text (`textContent` and DOM nodes) and never inserts
  HTML. Text in the `.ics` calendar export is escaped.
- **Codes**: couple, group and double-date codes are random (8 characters from a 32-letter alphabet).
- **Secrets**: the password lives only in `.env`, which git ignores; the git history contains no secrets (the
  only password in the repository is a made-up one in a test).

### Known risks

**Medium: joining a double date reveals the other couple's private code.** A double date's data includes
`links` (both couples' codes) and a `from` code on every member (`syncDouble` and `out()` in `src/app.js`). So
once couples A and B share a double date, A can read B's code, open B's own page with B's private ideas, votes
and plans, act there as B's members (see the next risk), and keep that access for good.
*Fix:* never send `links` or `from` to the browser. Give the double date its own member ids, or an opaque
identifier per linked couple, and resolve them to the real couples on the server only.

**Medium: nothing proves which member you are.** Editing a schedule, voting, proposing, accepting or deleting
plans and deleting ideas only check the `memberId` sent with the request (`memberOf`). Every member's id is in
the couple data that anyone with the couple's code gets. So anyone with the code (and the shared password) can
act as any member: accept a date for the partner, or rewrite the partner's week.
*Fix:* when someone joins, give them a secret token, keep it in their browser, and check it on every action.
The public member id can stay as it is.

**Low: the login attempt limit can be bypassed.** In `createGate`, the "10 wrong tries" check runs before the
request body is read, and a failure is counted only afterwards, so many guesses sent at once all pass the check
before any is counted. Behind a reverse proxy or tunnel every visitor has the proxy's IP address, so ten wrong
guesses would lock everyone out for 15 minutes.
*Fix:* count the attempt before reading the body; behind a proxy, take the client IP from the proxy's header
(and only from a proxy you trust).

**Low: everyone shares one login cookie that never changes.** The session cookie is derived from the password
alone, so every user has the same one. Logging out only deletes it from that browser; a stolen cookie keeps
working until the password changes.
*Fix:* issue a random session id per login, keep it on the server, and delete it on logout.

**Low: no password by default.** With `APP_PASSWORD` empty or missing, the whole app is open; the server only
prints a warning. Always set it when the app is reachable from outside your computer.
*Fix:* refuse to start without a password unless a setting explicitly allows it.

**Low: no limits on creating data.** A signed-in user can create any number of couples, groups and double dates,
and each double date adds an entry to an unbounded list on the couple (`linkCouple`). The data file is kept in
memory and rewritten in full, so this can grow it without bound.
*Fix:* cap creations per client and time window, and cap the number of double dates per couple.

**Minor:**
- The `Secure` cookie flag trusts the client's `X-Forwarded-Proto` header. *Fix:* trust it only from a known
  proxy, or set `Secure` from configuration.
- No `Strict-Transport-Security` (HSTS) header. *Fix:* send it when the app runs behind `https`.
- JSON endpoints don't check `Content-Type`; this is safe today only because the cookie is `SameSite=Lax`.
  *Fix:* reject non-JSON bodies on JSON endpoints.

### Until these are fixed

- Share a couple's, group's or double date's link only with people you would trust with everything in it.
- Use double dates only with a couple you trust: they can reach your couple's own page.
- Set `APP_PASSWORD`, and use `https` (for example a tunnel) whenever the app is reachable from outside your home
  network.
