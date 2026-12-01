# datepicker

A simple datepicker. Just add two users, connect them and pick your dates. Input your schedule and see the best day you're both available. Input your date ideas and swipe on them.

The app is in Czech and called **Kebábkův date picker**.

## What works now

- **Create a couple** and send the link (or the 8-character code) to the other person.
- **Accounts**: everyone signs up once with a name, a login and a password (signing up needs the invite code).
  Your pairs and groups follow your account to every device.
- **Your pairs and groups**: there is no home page. The app opens the space you had open last (or your first
  one). The avatar menu in the corner switches between your couples, groups and double dates, and *Přidat pár
  nebo skupinu* creates a new one or joins one with a code. A new account with no space starts on that screen.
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

Needs Node.js 22.13 or newer (for the built-in `node:sqlite`). There are no dependencies to install.

```sh
cp .env.example .env   # set INVITE_CODE
npm start              # http://localhost:3000
npm run dev            # restarts on file changes, dev menu on
npm test
```

Settings, via environment variables (or `.env`; `.env.local` wins over it, for your own computer):

| Variable            | Default                 | Meaning                                              |
| ------------------- | ----------------------- | ---------------------------------------------------- |
| `PORT`              | `3000`                  | Port to listen on                                    |
| `DATA_DIR`          | `data`                  | Folder for the database                              |
| `DATABASE_FILE`     | `$DATA_DIR/datepicker.db` | The SQLite file                                    |
| `DATA_FILE`         | `$DATA_DIR/db.json`     | The old JSON file, imported once into an empty database |
| `INVITE_CODE`       | (none)                  | What signing up asks for (`APP_PASSWORD` still works) |
| `ALLOW_OPEN_SIGNUP` | (none)                  | `1` lets the app start without an invite code        |
| `TRUST_PROXY`       | (none)                  | `1` behind a reverse proxy or tunnel you control     |

`data/` is git-ignored because it holds people's names and schedules.

### Docker

```sh
cp .env.example .env              # set INVITE_CODE, and TRUST_PROXY=1 behind a proxy
docker compose up -d --build      # http://127.0.0.1:3000 on the server
```

The image is `node:26-alpine` with the app copied in, running as the unprivileged `node` user. The database
lives in the `data` volume, so rebuilding or updating the container keeps it. The port is bound to `127.0.0.1`
only: put a reverse proxy with https (Caddy, nginx) or a tunnel in front, and set `TRUST_PROXY=1`.

Moving the old data in: copy `data/db.json` into the volume before the first start (or into an empty database),
and it is imported once; the JSON file stays there as a backup.

```sh
docker compose create
docker compose cp data/db.json app:/data/db.json
docker compose up -d
```

Backup (a consistent copy while the app runs):

```sh
docker compose exec app node src/backup.js      # writes /data/backup.db
docker compose cp app:/data/backup.db ./backup.db
```

### Accounts

Every address shows a login page until you log in, and the API answers 401. The login page is one
self-contained response (its style and script inline, allowed by their exact hashes; nothing else is loaded),
kept in `src/login-page.html` so it is never served as a file.

- **Signing up** asks for a name (what the others see), a login (3 to 32 characters: lowercase letters, digits,
  `.`, `_`, `-`), a password (8 characters or more) and the invite code. Passwords are stored as salted scrypt
  hashes only.
- **Sessions**: each login gets its own random cookie for 180 days (`HttpOnly`, `SameSite=Lax`, `Secure` over
  https). The server keeps only a hash of it, so logging out ends that session for good.
- **Login limit**: ten wrong logins or invite codes per address lock it out for 15 minutes.
- **Who you are** in each couple or group is kept on the server (the `memberships` table), so every device you
  log in on is you. A double date knows you through your couple.
- **From before accounts**: the browser used to keep a secret key per person. The first time you log in on a
  browser that has them, those people move into your account and the browser forgets the keys. An old personal
  link (`#/p/CODE/klic/…`) does the same on any device.

Behind a reverse proxy or tunnel, set `TRUST_PROXY=1`: the visitor's address (for the login limit) and `https`
(for the `Secure` cookie and HSTS) then come from `X-Forwarded-For` and `X-Forwarded-Proto`. Leave it off
otherwise, because anyone can send those headers.

## How it's built

- `server.js` starts the server; `src/app.js` is the JSON API, static file serving, input validation and the
  Content Security Policy. Only the fonts (Instrument Sans, DM Mono) come from Google Fonts.
- `src/auth.js` is signing up, logging in and sessions; `src/store.js` is the SQLite database (`node:sqlite`).
  Each couple, group and double date is one row of JSON (kept in memory, written on every change); accounts,
  sessions and memberships are tables.
- Because the spaces live in memory, **run exactly one server process per database file**. A second copy (two
  containers, `replicas: 2`, a cluster) would keep its own stale copy and overwrite the other's changes. One
  process comfortably holds a few hundred spaces; past that, spaces would need to be read from SQLite per request.
- `public/index.html`, `public/app.js` and `public/styles.css` are the app, written in plain JavaScript with no
  build step. `app.js` only starts it; each part of the page is a module in `public/ui/`: `core.js` (state,
  elements, the API, toasts), `pages.js` (moving between pages, the landing page), `who.js`, `shell.js` (top bar,
  tabs, invites), `schedule.js` (your week and saving it), `calendar.js`, `ideas.js` (swipe deck, matches) and
  `plans.js`. A new file there also goes in the service worker's list (`public/sw.js`).
- `public/planner.js` (scheduling), `public/ideas.js` (ideas and plans) and `public/spaces.js` (couple, group,
  double date) hold no DOM code and are shared by the browser, the server and the tests.

## Security

This app is built for a few people who trust each other: only people with the invite code can sign up.
A security review of commit `234bf0f` found two medium and several low problems; all of them are fixed (see the
git log after `a544b1d`).

### What is protected

- **Login gate**: before logging in, the server sends only the self-contained login page; every other address
  returns that same page and every API call returns 401. A wrong login takes as long for an unknown name as for
  a wrong password.
- **Login limit**: ten wrong tries per address per 15 minutes, counted before the request is read, so guesses sent
  all at once are limited too. Behind a trusted proxy (`TRUST_PROXY=1`), each visitor is counted separately.
- **Who you are**: every change made as a person needs the session of the account that is that person.
- **Private couples**: reading a couple, group or double date needs to be one of its people. Anyone else signed
  in sees only what joining needs (names, and whether there is room). Calendar files open through a signed link
  that works for five minutes, because the phone's calendar opens it without the cookie.
- **Double dates**: they never send the couples' own codes, so one couple can't reach the other's page. Only
  someone of a couple can start or join a double date for it.
- **Content Security Policy**: strict, with no inline code in the app; the login page's inline style and script
  are allowed only by their exact hashes. HSTS is sent over `https`.
- **Static files**: dotfiles, dot-folders and path traversal are refused.
- **Input**: JSON endpoints take only JSON; names, notes, ideas and titles are length-limited and cleaned; couple
  lookups use own properties only, so names like `__proto__` find nothing.
- **Limits**: 30 new couples, groups or double dates per address per hour; one double date per couple at a time.
- **No XSS found**: the frontend builds pages from plain text (`textContent` and DOM nodes) and never inserts
  HTML. Text in the `.ics` calendar export is escaped.
- **Codes**: couple, group and double-date codes are random (8 characters from a 32-letter alphabet).
- **Secrets**: the invite code lives only in `.env`, which git ignores; the git history contains no secrets (the
  only codes and passwords in the repository are made-up ones in tests).

### What is still by design

- Anyone signed in with a couple's or group's link can join while there is room, and then sees everything in
  it. A full couple can't be joined. Share links only with the people they are for.
- There is no password reset yet: someone who forgets theirs needs a new account (and the server owner to move
  their membership in the database).
- Use `https` (a reverse proxy or a tunnel) whenever the app is reachable from outside your home network.
