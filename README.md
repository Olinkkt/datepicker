# datepicker

A simple datepicker. Just add two users, connect them and pick your dates. Input your schedule and see the best day you're both available. Input your date ideas and swipe on them.

The app is in Czech and called **Kebábkův date picker**.

## What works now

- **Create a couple** and send the link (or the 8-character code) to the other person.
- **Mark when you can't**: drag over the hours in a week grid. Three brushes:
  - **Nemůžu** – I can't
  - **Záleží** – it depends, with an optional note saying on what ("záleží na směně")
  - **Můžu** – clears a slot
  Starting a drag on a slot that already has the chosen state clears it instead. Click a day or an hour label to fill the whole column or row.
- **Každý týden** (every week): a repeating schedule for school, work or training. Any concrete week can override it.
- **Společně** (together): the best days in the next 4 weeks, with days you're both surely free first, and a week view showing where you overlap.

Date ideas and swiping are not built yet.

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

## How it's built

- `server.js` starts the server; `src/app.js` is the JSON API, static file serving, input validation and the
  Content Security Policy.
- `public/index.html` and `public/landing.css` are the landing page. `public/app.html` is the app itself;
  old invite links to `/#/p/CODE` are forwarded there by `public/redirect.js`.
- `public/planner.js` is the scheduling logic (shared by the browser and the tests).
- `public/app.js` and `public/styles.css` are the app's UI, written in plain JavaScript with no build step.

There are no accounts: anyone with a couple's link can see and edit it, so treat the link like a password.

## Landing page design

The landing page was built with the [taste-skill](https://github.com/Leonxlnx/taste-skill) design kit
(MIT licence, in `public/assets/LICENSE-taste-skill.txt`):

- `public/assets/` holds the kit's files, copied unchanged. Don't edit them; the kit's checks compare them
  with the original. Page-specific styles go in `public/landing.css`.
- The page loads Google Fonts and runs two tiny inline scripts. The CSP in `src/app.js` allows those scripts
  by hash, and `npm test` fails if an inline script in `public/*.html` changes without its hash being updated.
- The kit's tooling writes to `.taste-skill/` (screenshots, check state, Chrome profiles), which is
  git-ignored. The server never serves dotfiles or dot-folders.
