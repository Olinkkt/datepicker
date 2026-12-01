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
| `APP_PASSWORD` | (none)       | The shared password (see below)  |
| `ALLOW_NO_PASSWORD` | (none)  | `1` lets the app start without a password |
| `TRUST_PROXY` | (none)        | `1` behind a reverse proxy or tunnel you control |

`data/` is git-ignored because it holds people's names and schedules.

### Password

The whole app sits behind one shared password. Copy `.env.example` to `.env` (git-ignored, never commit it) and
set `APP_PASSWORD` (for a test password on your own computer, `.env.local` works too and wins over `.env`); the server reads them on start and refuses to start without a password unless
`ALLOW_NO_PASSWORD=1` is set. Without the password every address shows a login page instead, and the API answers
401. Nothing else goes out before the password: the login page is one self-contained response (its style and
script inline, allowed by their exact hashes; no stylesheet, script file, icon or web font is loaded), kept in
`src/login-page.html` so it is never served as a file.

Each login gets its own random session cookie for 180 days. The server keeps only a hash of it, so logging out
ends that session for good, and changing the password ends all of them (the data file keeps a salted scrypt
check of the password for that, never the password itself). Ten wrong tries from one address lock it out for
15 minutes. Use it over `https` when the app is reachable from the internet.

Behind a reverse proxy or tunnel, set `TRUST_PROXY=1`: the visitor's address (for the login limit) and `https`
(for the `Secure` cookie and HSTS) then come from `X-Forwarded-For` and `X-Forwarded-Proto`. Leave it off
otherwise, because anyone can send those headers.

### Your personal key

Everyone who joins a couple or group gets a secret key, kept in their browser. Every change made as you (your
week, swipes, ideas, proposals and answers) has to carry it, so knowing the couple's code is not enough to act as
you. To use another phone or computer, tap **Další zařízení** next to your name: it copies a personal link with
your key. Open it on the other device and don't send it to anyone. People who joined before keys existed get theirs
the first time they open their page.

If you lose every device that had your key, nobody can act as you any more, and there is no recovery. A new member
under a slightly different name is the way back.

## How it's built

- `server.js` starts the server; `src/app.js` is the JSON API, static file serving, input validation and the
  Content Security Policy. Only the fonts (Instrument Sans, DM Mono) come from Google Fonts.
- `public/index.html`, `public/app.js` and `public/styles.css` are the app, written in plain JavaScript with no
  build step. Its first screen is where you create a couple or join one with a code.
- `public/planner.js` is the scheduling logic (shared by the browser and the tests).

There are no accounts: a couple's link (with the password) lets someone join while there is room. Reading the
couple and changing anything as a person needs that person's key. See [Security](#security).

## Security

This app is built for a few people who trust each other, behind one shared password. It has no user accounts.
A security review of commit `234bf0f` found two medium and several low problems; all of them are fixed (see the
git log after `a544b1d`).

### What is protected

- **Password gate**: before the password, the server sends only the self-contained login page; every other
  address returns that same page and every API call returns 401. Password and session checks take the same time
  whether they match or not. Each login is its own server-side session.
- **Login limit**: ten wrong tries per address per 15 minutes, counted before the request is read, so guesses sent
  all at once are limited too. Behind a trusted proxy (`TRUST_PROXY=1`), each visitor is counted separately.
- **Who you are**: every change made as a person needs their secret key (`X-Member-Key`). Only its hash is
  stored, and it is never sent to anyone else.
- **Private couples**: reading a couple, group or double date needs one of its people's keys. Without one, the
  link shows only what joining needs (names, and whether there is room). Calendar files open through a signed link
  that works for five minutes, because a plain link can't carry the key.
- **Double dates**: they never send the couples' own codes, so one couple can't reach the other's page. Only
  someone of a couple, with their key, can start or join a double date for it.
- **Content Security Policy**: strict, with no inline code in the app; the login page's inline style and script
  are allowed only by their exact hashes. HSTS is sent over `https`.
- **Static files**: dotfiles, dot-folders and path traversal are refused.
- **Input**: JSON endpoints take only JSON; names, notes, ideas and titles are length-limited and cleaned; couple
  lookups use own properties only, so names like `__proto__` find nothing.
- **Limits**: 30 new couples, groups or double dates per address per hour; 20 double dates per couple.
- **No XSS found**: the frontend builds pages from plain text (`textContent` and DOM nodes) and never inserts
  HTML. Text in the `.ics` calendar export is escaped.
- **Codes**: couple, group and double-date codes are random (8 characters from a 32-letter alphabet).
- **Secrets**: the password lives only in `.env`, which git ignores; the git history contains no secrets (the
  only password in the repository is a made-up one in a test).

### What is still by design

- Anyone with a couple's or group's link (and the password) can join while there is room, and then sees
  everything in it. A full couple can't be joined. Share links only with the people they are for.
- Set `APP_PASSWORD`, and use `https` (for example a tunnel) whenever the app is reachable from outside your home
  network.
