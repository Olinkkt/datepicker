# datepicker

A simple datepicker. Just add two users, connect them and pick your dates. Input your schedule and see the best day you're both available. Input your date ideas and swipe on them.

The app is in Czech and called **Kebábkův date picker**.

## What works now

- **Create a couple** and send the link (or the 8-character code) to the other person.
- **Your usual week**: the first time you open the couple page, a card asks when you usually can't. Type times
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
- **Společná hudba** (shared music taste): each of you connects Spotify and/or Apple Music, and the app shows the
  songs and artists you both have, with a rough taste score. Songs match across services (by ISRC, or by title
  and artist). Neither of you sees the other's whole library, only what you share. Needs setting up first, see
  [Music](#music-spotify-and-apple-music).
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

### Music: Spotify and Apple Music

Both are off until configured. Copy `.env.example` to `.env` (git-ignored) and fill in what you use; the server
reads it on start.

- **Spotify** (free): create an app in the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard),
  put its Client ID in `SPOTIFY_CLIENT_ID`, and add the redirect URI to the app exactly as the server uses it
  (default `http://127.0.0.1:3000/api/music/spotify/callback`). Spotify accepts only `https` addresses or a
  loopback IP, so the default works on the computer running the server; for your partner's phone the app has to
  run on an `https` address and `SPOTIFY_REDIRECT_URI` must point there. In development mode, add both of your
  Spotify accounts under *User Management*, otherwise Spotify refuses the sign-in. No client secret is needed
  (PKCE), and no Spotify token is stored: the songs are read once per connect.
- **Apple Music** (needs a paid Apple Developer Program membership): create a Media ID and a key with MusicKit,
  download the `.p8` key into `secrets/` (git-ignored) and set `APPLE_MUSIC_TEAM_ID`, `APPLE_MUSIC_KEY_ID` and
  `APPLE_MUSIC_PRIVATE_KEY_FILE`. The browser loads Apple's MusicKit script only when someone connects.

What is read: Spotify top songs and artists plus up to 1000 liked songs; Apple Music up to 1000 library songs,
recently played songs and heavy-rotation artists. Only title, artist, ISRC and a link are kept.

## How it's built

- `server.js` starts the server; `src/app.js` is the JSON API, static file serving, input validation and the
  Content Security Policy. Only the fonts (Instrument Sans, DM Mono) come from Google Fonts.
- `public/index.html`, `public/app.js` and `public/styles.css` are the app, written in plain JavaScript with no
  build step. Its first screen is where you create a couple or join one with a code.
- `public/planner.js` is the scheduling logic (shared by the browser and the tests).

There are no accounts: anyone with a couple's link can see and edit it, so treat the link like a password.
