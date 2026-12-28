<div align="center">
  <img src="cdn/icon.png" alt="wolmics icon" width="88" height="88">
  <h1>wolmics · free game shelf</h1>
  <p><strong>Free games, fresh off the shelf.</strong></p>
  <p>A small scanner checks Steam, Epic Games, GOG and other stores for free game drops.<br>
  Every free drop lands on <a href="https://wolmics.cc">wolmics.cc</a> with its old price still crossed out.</p>
  <p>
    <a href="https://wolmics.cc"><strong>Live site: wolmics.cc</strong></a>
    &nbsp;·&nbsp;
    <a href="https://github.com/wolmics/Project-FreeGames-Api">Project-FreeGames-Api</a>
    &nbsp;·&nbsp;
    <a href="https://github.com/wolmics/Project-FreeGames-Discord">Project-FreeGames-Discord</a>
  </p>
</div>

## Screenshots

<p align="center">
  <img src="docs/screenshot-light.webp" alt="wolmics free game shelf in light mode on a desktop" width="880">
</p>

## About

**wolmics · free game shelf** is a small, non-commercial hobby site with one job: show every free game drop in one place. It is a static page: plain HTML, CSS and JavaScript, with no framework and no build step. The deals come from the [FreeGames API](https://github.com/wolmics/Project-FreeGames-Api), and the page reloads them every 5 minutes.

## Features

- **Every free drop in one place.** Steam, Epic Games, GOG and other stores, with the old price crossed out, the saving and the time left.
- **Next to end.** The deal that ends first sits beside the headline, so short drops do not slip by.
- **Find it fast.** Filter by store, search by name, and sort by *Ending soonest*, *Biggest saving* or *A – Z*.
- **Claim or open in the app.** Each card links to the store page. Steam and Epic Games cards also have a button that opens the deal in the desktop app.
- **Light and dark.** Light by default, dark when your browser asks for it. The toggle overrides that and remembers your choice.
- **Live updates.** The shelf reloads every 5 minutes without a page reload. New drops get a short *New* tag, and each card shows a countdown to its end.
- **No cookies, no analytics, no trackers.** No third-party scripts, fonts or stylesheets. The only thing stored on your device is your light/dark choice (`wolmics-theme` in `localStorage`).
- **Self-hosted assets.** Fonts (Fraunces and Inter) and icons come from this repo. Game cover art is loaded from the stores' image servers.

## How it works

The whole site is three files: `index.html`, `style.css` and `script.js`.

1. `script.js` fetches two JSON files from the API:
   - `https://api.wolmics.cc/games.json`: the current free games (`name`, `description`, `image`, `link`, `normal_price`, `expiration`, `shop`)
   - `https://api.wolmics.cc/status.json`: the scanner status and message
2. The games are drawn as cards and sorted by end time. The *Next to end* panel takes the deal with the closest `expiration`. Countdowns use the visitor's own clock and locale.
3. Every 5 minutes the shelf reloads. Every 60 seconds the status is checked. If a refresh fails, the page keeps the last good shelf and shows a small note; if the first load fails, it shows a *Try again* button.

## Related projects

| Repo | Description |
| --- | --- |
| [Project-FreeGames-Api](https://github.com/wolmics/Project-FreeGames-Api) | The Python API and scanner that tracks free games. It powers `api.wolmics.cc`. |
| [Project-FreeGames-Discord](https://github.com/wolmics/Project-FreeGames-Discord) | A Discord webhook bot (Python) that posts new free games from the API. |

## Run locally

No build step is needed. Clone the repo and serve the folder:

```bash
git clone https://github.com/wolmics/Project-FreeGames-Website.git
cd Project-FreeGames-Website
python -m http.server 8000
```

Open <http://localhost:8000> in your browser. The page uses the live API at `api.wolmics.cc`, so real deals show up right away.

## Project layout

```
index.html    page markup: header, hero, "Next to end", filters, shelf, footer
style.css     all styles: light/dark colors, layout, motion
script.js     fetching, rendering, filters, sorting, theme, custom cursor
cdn/          site icon (icon.png) and store logos (steam.png, epicgames.png, gog.png)
fonts/        Fraunces and Inter (.woff2) with their SIL OFL license files
docs/         screenshots used in this README
favicon.ico   tab icon
```

## Credits

- **Fonts:** [Fraunces](https://github.com/undercasetype/Fraunces) and [Inter](https://github.com/rsms/inter), licensed under the SIL Open Font License 1.1. The license texts are in `fonts/`.
- **Game data and cover art:** belong to Steam, Epic Games, GOG and their respective owners.
- This is a non-commercial hobby project. It is not affiliated with Valve, Epic Games or GOG.

Made with ❤️ in Denmark.
