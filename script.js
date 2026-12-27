const GAMES_URL = "https://api.wolmics.cc/games.json";
const STATUS_URL = "https://api.wolmics.cc/status.json";

const boardEl = document.getElementById("board");
const toolbarEl = document.getElementById("toolbar");
const boardMetaEl = document.getElementById("boardMeta");
const refreshNoteEl = document.getElementById("refreshNote");
const bannerEl = document.getElementById("banner");
const statDealsEl = document.getElementById("statDeals");
const statShopsEl = document.getElementById("statShops");
const statWorthEl = document.getElementById("statWorth");
const statWorthBoxEl = document.getElementById("statWorthBox");
const endingBodyEl = document.getElementById("endingBody");
const chipsEl = document.getElementById("shopChips");
const searchInput = document.getElementById("searchInput");
const sortSelect = document.getElementById("sortSelect");
const refreshEveryEl = document.getElementById("refreshEvery");
const themeToggleEl = document.getElementById("themeToggle");
const themeColorMeta = document.querySelector('meta[name="theme-color"]');
const loadingHTML = boardEl.innerHTML; // the one loading state, written in index.html

const REFRESH_MINUTES = 5;
const STATUS_POLL_MS = 60_000;
const FRESH_MS = 10 * 60_000; // how long a new drop keeps its "New" tag

const SHOP_LABELS = { steam: "Steam", epicgames: "Epic Games", gog: "GOG" };
const SHOP_ORDER = ["steam", "epicgames", "gog"];
const CONFETTI_COLORS = ["#0d7a4e", "#16a366", "#1c6ea4", "#6b3fa0", "#d79a2b", "#e8c468", "#b0342c"];

let games = [];
let dismissedMessage = null; // remembers a dismissed banner so it doesn't pop back on the next poll

// The shelf data lives in memory only. The one thing kept on the device is the
// light/dark choice (see the theme section); nothing is sent to the server.
let hasLoadedGames = false; // true after the first good games.json response
let boardState = "pending"; // "pending" | "ok" | "failed" — what the board fetch gave us
let knownKeys = new Set();  // deals from the last good load
let freshKeys = new Map();  // deal key → time when its "New" tag expires
let boardSig = "";          // last rendered card markup
let endingSig = "";         // last rendered "next to end" markup
let bannerSig = "";         // last rendered banner, so a poll does not rebuild it
let retryFocus = false;     // put focus back on "Try again" if a retry fails
let lastLoadAt = null;      // Date of the last good games.json load

let activeShop = "all";
let query = "";
let sortBy = "ending";
let firstCardsPaint = true; // cards stagger in only on the first paint after load
let vtGeneration = 0;        // guards View Transition cleanup on rapid clicks
let fadeTimer = 0;
let nextCheckAt = Date.now() + REFRESH_MINUTES * 60_000; // when this page reloads the deals

/* ---------- helpers ---------- */

function prefersReducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function shopOf(game) {
  return (game.shop || "other").toLowerCase();
}

function shopLabel(shop) {
  return SHOP_LABELS[shop] || (shop ? shop.charAt(0).toUpperCase() + shop.slice(1) : "Store");
}

function shopRank(shop) {
  const i = SHOP_ORDER.indexOf(shop);
  return i === -1 ? SHOP_ORDER.length : i;
}

function shopsIn(list) {
  const set = new Set(list.map(shopOf));
  return [...set].sort((a, b) => shopRank(a) - shopRank(b) || a.localeCompare(b));
}

function dealKey(game) {
  return `${game.link || ""}|${game.name || ""}`;
}

// The API sends a full ISO 8601 timestamp, e.g. "2026-08-31T15:00:00+00:00".
function parseExpiration(str) {
  if (!str) return null;
  const date = new Date(str);
  return isNaN(date.getTime()) ? null : date;
}

// Reads "59.99€", "59,99 €" or "1,299.00€" and returns the number,
// so deals can be sorted by saving.
function parsePrice(str) {
  const match = String(str ?? "").match(/\d[\d.,]*/);
  if (!match) return null;
  let num = match[0].replace(/[.,]$/, "");
  const lastComma = num.lastIndexOf(",");
  const lastDot = num.lastIndexOf(".");

  if (lastComma !== -1 && lastDot !== -1) {
    // Both separators present: the last one is the decimal mark.
    if (lastComma > lastDot) num = num.replace(/\./g, "").replace(",", ".");
    else num = num.replace(/,/g, "");
  } else if (lastComma !== -1) {
    num = /^\d{1,3}(,\d{3})+$/.test(num) ? num.replace(/,/g, "") : num.replace(",", ".");
  }

  const value = parseFloat(num);
  return isNaN(value) ? null : value;
}

// Adds up the normal prices, e.g. "66.16€". Returns "" when a price is missing
// or the currencies differ, because the sum would be wrong.
function totalWorth(list) {
  let total = 0;
  let sign = null;
  let signFirst = false;
  for (const game of list) {
    const text = String(game.normal_price ?? "").trim();
    const value = parsePrice(text);
    const currency = text.replace(/[\d.,\s]/g, "");
    if (value === null || (sign !== null && currency !== sign)) return "";
    sign = currency;
    signFirst = !/^\d/.test(text);
    total += value;
  }
  if (sign === null) return "";
  return signFirst ? `${sign}${total.toFixed(2)}` : `${total.toFixed(2)}${sign}`;
}

// Absolute expiration, rendered in the visitor's own browser locale & timezone.
function formatAbsolute(date) {
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  });
}

// Countdown with day/hour/minute precision.
function formatCountdown(target) {
  const diff = target.getTime() - Date.now();
  if (diff <= 0) return { label: "expired", soon: true };

  const totalMinutes = Math.floor(diff / 60000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;

  if (days >= 1) return { label: `in ${days}d ${hours}h`, soon: days < 2 };
  if (hours >= 1) return { label: `in ${hours}h ${minutes}m`, soon: true };
  return { label: `in ${minutes}m`, soon: true };
}

// Builds a protocol link that opens the game's store page directly in the
// Steam or Epic Games desktop client, if that client is installed.
function getAppLink(game) {
  const shop = shopOf(game);
  const link = game.link || "";

  if (shop === "steam") {
    const match = link.match(/\/app\/(\d+)/);
    if (match) return `steam://store/${match[1]}`;
  }

  if (shop === "epicgames") {
    const match = link.match(/\/p\/([A-Za-z0-9_-]+)/);
    if (match) return `com.epicgames.launcher://store/p/${match[1]}`;
  }

  return null;
}

// Escapes text for both HTML text and quoted attribute values.
function escapeHTML(str) {
  const div = document.createElement("div");
  div.textContent = str ?? "";
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

// Returns the URL only when it is a plain http(s) link, otherwise "".
function safeHttpUrl(value) {
  if (!value) return "";
  try {
    const url = new URL(String(value), window.location.href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : "";
  } catch (err) {
    return "";
  }
}

// Minimal, dependency-free renderer for the small subset of markdown a short
// status message realistically uses: bold, italic, inline code, links, and
// line breaks. Input is HTML-escaped first, so this is safe either way.
function renderInlineMarkdown(md) {
  let html = escapeHTML(md);

  html = html.replace(/\[([^\]\n]+?)\]\((https?:\/\/[^\s)]+)\)/g, (_, text, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${text}</a>`;
  });
  html = html.replace(/`([^`]+?)`/g, "<code>$1</code>");
  html = html.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/__([^_]+?)__/g, "<strong>$1</strong>");
  html = html.replace(/\*([^*]+?)\*/g, "<em>$1</em>");
  html = html.replace(/\n/g, "<br>");

  return html;
}

/* ---------- scanner message banner ---------- */

async function loadStatus() {
  try {
    const res = await fetch(STATUS_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    // status.json is only read for its message. Scanner reachability is not shown.
    renderBanner(data);
  } catch (err) {
    hideBanner();
  }
}

function hideBanner() {
  bannerSig = "";
  bannerEl.hidden = true;
  bannerEl.innerHTML = "";
}

function renderBanner(data) {
  const message = (data.message || "").trim();

  if (!message) {
    hideBanner();
    return;
  }

  // Already dismissed this exact message during this visit — leave it hidden.
  if (message === dismissedMessage) return;

  // Leave the banner alone when nothing changed, so the close button keeps focus.
  const sig = `${data.error ? "e" : "i"}:${message}`;
  if (bannerSig === sig && !bannerEl.hidden) return;

  bannerEl.hidden = false;
  bannerEl.classList.toggle("banner--error", !!data.error);
  bannerEl.classList.toggle("banner--info", !data.error);
  bannerEl.innerHTML = `
    <span class="banner__icon" aria-hidden="true">${data.error ? "⚠" : "ℹ"}</span>
    <div class="banner__body">${renderInlineMarkdown(message)}</div>
    <button class="banner__close" type="button" aria-label="Dismiss notification">×</button>
  `;
  bannerSig = sig;

  bannerEl.querySelector(".banner__close").addEventListener("click", () => {
    dismissedMessage = message;
    hideBanner();
    // The close button is gone now — move focus to the page heading.
    document.querySelector(".hero__title")?.focus({ preventScroll: true });
  });
}

/* ---------- next to end ---------- */

function renderEnding() {
  let html = "";

  if (!Array.isArray(games) || games.length === 0) {
    html =
      boardState === "failed"
        ? `<p class="ending__empty">Could not reach the scanner. Trying again…</p>`
        : `<p class="ending__empty">No live deals right now.</p>`;
  } else {
    // The deal that ends first and has not ended yet.
    const now = Date.now();
    let upcoming = null;
    let soonest = Infinity;
    for (const game of games) {
      const ends = parseExpiration(game.expiration);
      if (!ends) continue;
      const time = ends.getTime();
      if (time > now && time < soonest) {
        soonest = time;
        upcoming = game;
      }
    }

    if (!upcoming) {
      html = `<p class="ending__empty">No upcoming end dates right now.</p>`;
    } else {
      const shop = shopOf(upcoming);
      const label = shopLabel(shop);
      const image = safeHttpUrl(upcoming.image);
      const link = safeHttpUrl(upcoming.link);
      const name = escapeHTML(upcoming.name || "Untitled game");
      const price = upcoming.normal_price ? String(upcoming.normal_price) : "";
      const inner = `
        <span class="ending__media">
          ${image ? `<img src="${escapeHTML(image)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ""}
          <span class="ending__shop" data-shop="${escapeHTML(shop)}">${escapeHTML(label)}</span>
        </span>
        <span class="ending__info">
          <span class="ending__titleRow">
            <strong class="ending__name">${name}</strong>
            ${link ? `<span class="ending__go" aria-hidden="true">↗</span>` : ""}
          </span>
          <span class="ending__meta">
            <span class="ending__timer">Ends <span class="js-countdown" data-expiration="${escapeHTML(upcoming.expiration || "")}"></span></span>
            <span class="ending__price">${price ? `<s><span class="sr-only">Normal price </span>${escapeHTML(price)}</s> ` : ""}<b>Free</b></span>
          </span>
        </span>`;
      // Two other covers, fanned out behind the card.
      const peeks = games
        .filter((game) => game !== upcoming && safeHttpUrl(game.image))
        .slice(0, 2)
        .map((game, i) => `<span class="ending__peek ending__peek--${i + 1}" aria-hidden="true"><img src="${escapeHTML(safeHttpUrl(game.image))}" alt="" onerror="this.parentNode.remove()"></span>`)
        .join("");
      html = peeks + (link
        ? `<a class="ending__card" href="${escapeHTML(link)}" target="_blank" rel="noopener noreferrer">${inner}</a>`
        : `<div class="ending__card">${inner}</div>`);
    }
  }

  // Rebuild only when something changed, so keyboard focus on the card link stays put.
  if (html !== endingSig) {
    const focusHref = endingBodyEl.contains(document.activeElement)
      ? document.activeElement.getAttribute("href")
      : null;

    endingBodyEl.innerHTML = html;
    endingSig = html;

    if (focusHref) {
      const again = [...endingBodyEl.querySelectorAll("a[href]")].find(
        (a) => a.getAttribute("href") === focusHref
      );
      if (again) again.focus();
    }
  }
  updateCountdowns();
}

/* ---------- store filter chips ---------- */

function renderChips() {
  const shops = shopsIn(games);
  const html = [chipHTML("all", "All stores", games.length)];

  shops.forEach((shop) => {
    const count = games.filter((g) => shopOf(g) === shop).length;
    html.push(chipHTML(shop, shopLabel(shop), count));
  });

  // Rebuilding the chips drops keyboard focus; put it back on the same store.
  const focusedShop = document.activeElement?.classList?.contains("chip")
    ? document.activeElement.dataset.filter
    : null;

  chipsEl.innerHTML = html.join("");

  if (focusedShop) {
    const again = [...chipsEl.querySelectorAll(".chip")].find((c) => c.dataset.filter === focusedShop);
    if (again) again.focus();
  }
}

function chipHTML(shop, label, count) {
  const pressed = activeShop === shop;
  const shopAttr = shop === "all" ? "" : ` data-shop="${escapeHTML(shop)}"`;
  const dot = shop === "all" ? "" : `<span class="chip__dot" aria-hidden="true"></span>`;

  return `<button class="chip" type="button" data-filter="${escapeHTML(shop)}"${shopAttr} aria-pressed="${pressed}">${dot}${escapeHTML(label)} <b>${count}</b></button>`;
}

chipsEl.addEventListener("click", (event) => {
  const btn = event.target.closest(".chip");
  if (!btn) return;
  activeShop = btn.dataset.filter;
  chipsEl.querySelectorAll(".chip").forEach((chip) => {
    chip.setAttribute("aria-pressed", String(chip.dataset.filter === activeShop));
  });
  renderGames();
});

/* ---------- search and sort ---------- */

searchInput.addEventListener("input", () => {
  query = searchInput.value.trim().toLowerCase();
  renderGames();
});

sortSelect.addEventListener("change", () => {
  sortBy = sortSelect.value;
  renderGames();
});

/* ---------- games board ---------- */

function showLoading() {
  boardSig = "";
  boardEl.classList.remove("board--enter");
  boardEl.innerHTML = loadingHTML;
}

function showLoadError() {
  boardSig = "";
  boardEl.classList.remove("board--enter");
  boardEl.innerHTML = `
    <div class="board__error">
      <span>Could not load the board. Check your connection.</span>
      <button class="board__retry" type="button">Try again</button>
    </div>
  `;
  if (retryFocus) {
    retryFocus = false;
    boardEl.querySelector(".board__retry")?.focus();
  }
}

async function loadGames() {
  const fromRetry = retryFocus;
  try {
    const res = await fetch(GAMES_URL, { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    games = Array.isArray(data) ? data : [];
    retryFocus = false;

    refreshNoteEl.hidden = true;
    lastLoadAt = new Date();

    // If the active store has no deals any more, fall back to all stores.
    if (activeShop !== "all" && !shopsIn(games).includes(activeShop)) activeShop = "all";

    // Compare with the last good load to find new drops (memory only).
    const now = Date.now();
    const keySet = new Set(games.map(dealKey));
    if (hasLoadedGames) {
      const newGames = games.filter((g) => !knownKeys.has(dealKey(g)));
      const kept = [...freshKeys].filter(([key, until]) => keySet.has(key) && until > now);
      newGames.forEach((g) => kept.push([dealKey(g), now + FRESH_MS]));
      freshKeys = new Map(kept);
    } else {
      freshKeys = new Map();
    }
    knownKeys = keySet;
    hasLoadedGames = true;
    boardState = "ok";

    statDealsEl.textContent = games.length;
    statShopsEl.textContent = shopsIn(games).length;
    const worth = totalWorth(games);
    statWorthEl.textContent = worth;
    statWorthBoxEl.hidden = !worth;
    toolbarEl.hidden = games.length === 0;

    renderChips();
    renderEnding();
    renderGames();

    // The retry button is gone now — move focus to the shelf heading.
    if (fromRetry) document.getElementById("shelfTitle")?.focus({ preventScroll: true });
  } catch (err) {
    if (hasLoadedGames) {
      // Keep the last good cards on screen; only say that this refresh failed.
      refreshNoteEl.hidden = false;
      return;
    }
    statDealsEl.textContent = "–";
    statShopsEl.textContent = "–";
    boardState = "failed";
    toolbarEl.hidden = true;
    boardMetaEl.textContent = "board not loaded";
    renderEnding();
    showLoadError();
  }
}

function visibleGames() {
  const list = games.filter((game) => {
    if (activeShop !== "all" && shopOf(game) !== activeShop) return false;
    if (!query) return true;
    return (
      (game.name || "").toLowerCase().includes(query) ||
      (game.description || "").toLowerCase().includes(query)
    );
  });

  const endsAt = (game) => {
    const date = parseExpiration(game.expiration);
    return date ? date.getTime() : Infinity;
  };
  const savingOf = (game) => parsePrice(game.normal_price) ?? 0;

  if (sortBy === "ending") list.sort((a, b) => endsAt(a) - endsAt(b));
  else if (sortBy === "saving") list.sort((a, b) => savingOf(b) - savingOf(a));
  else if (sortBy === "az") list.sort((a, b) => (a.name || "").localeCompare(b.name || ""));

  return list;
}

function updateBoardMeta(shown) {
  if (!lastLoadAt) return;
  const total = games.length;
  const time = lastLoadAt.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
  boardMetaEl.textContent =
    shown === total
      ? `${total} ${total === 1 ? "deal" : "deals"} · loaded ${time}`
      : `${shown} of ${total} shown · loaded ${time}`;
}

function renderGames() {
  if (games.length === 0) {
    boardSig = "";
    boardEl.classList.remove("board--enter");
    boardEl.innerHTML = `
      <div class="board__empty">
        <span class="board__emptyDot" aria-hidden="true"></span>
        Nothing free on the shelf right now. The scanner checks again in ${REFRESH_MINUTES} minutes.
      </div>
    `;
    updateBoardMeta(0);
    return;
  }

  const list = visibleGames();

  if (list.length === 0) {
    boardSig = "";
    boardEl.classList.remove("board--enter");
    boardEl.innerHTML = `
      <div class="board__empty">
        <span>No deals match that.</span>
        <button class="board__reset" type="button">Show all deals</button>
      </div>
    `;
    updateBoardMeta(0);
    return;
  }

  // Remember which card link had keyboard focus so a rebuild can restore it.
  const focused = boardEl.contains(document.activeElement) ? document.activeElement : null;
  const focusHref = focused?.getAttribute("href") || null;

  const markup = list.map((game, index) => cardHTML(game, index)).join("");
  if (markup !== boardSig) {
    if (firstCardsPaint) {
      firstCardsPaint = false;
      boardEl.classList.add("board--enter");
      setTimeout(() => boardEl.classList.remove("board--enter"), 1800);
    } else {
      boardEl.classList.remove("board--enter");
    }
    boardEl.innerHTML = markup;
    boardSig = markup;
    if (focusHref) {
      const again = [...boardEl.querySelectorAll("a[href]")].find(
        (a) => a.getAttribute("href") === focusHref
      );
      if (again) again.focus();
    }
  }
  updateSlot(list.length);
  updateBoardMeta(list.length);
  updateCountdowns();
}

/* ---------- open slot: fills the rest of the last row ---------- */

function updateSlot(count = boardEl.querySelectorAll(".deal").length) {
  let slot = boardEl.querySelector(".slot");
  if (!count) {
    slot?.remove();
    return;
  }

  // Measure without the slot, because a wide slot can add columns of its own.
  if (slot) slot.style.display = "none";
  const columns = getComputedStyle(boardEl).gridTemplateColumns.split(" ").length;
  const used = count % columns;
  if (used === 0) {
    slot?.remove();
    return;
  }

  if (!slot) {
    slot = document.createElement("div");
    slot.className = "slot";
    slot.innerHTML = `
      <div class="slot__stores" aria-hidden="true">
        ${SHOP_ORDER.map((shop) => `<span class="slot__store" data-shop="${shop}"><img src="cdn/${shop}.png" alt=""></span>`).join("")}
      </div>
      <p class="slot__title">Room for the next drop</p>
      <p class="slot__text">Looking for new games again in <b class="slot__time"></b></p>
      <div class="slot__bar" aria-hidden="true"><i></i></div>
    `;
    boardEl.appendChild(slot);
  }
  slot.style.display = "";
  slot.style.gridColumn = `span ${columns - used}`;
  tickSlot();
}

function tickSlot() {
  const time = boardEl.querySelector(".slot__time");
  if (!time) return;
  const left = Math.max(0, Math.ceil((nextCheckAt - Date.now()) / 1000));
  time.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  boardEl.querySelector(".slot__bar i").style.transform = `scaleX(${1 - left / (REFRESH_MINUTES * 60)})`;
}

window.addEventListener("resize", () => updateSlot());

boardEl.addEventListener("click", (event) => {
  if (event.target.closest(".board__retry")) {
    retryFocus = true;
    showLoading();
    loadGames();
    return;
  }

  if (event.target.closest(".board__reset")) {
    activeShop = "all";
    query = "";
    searchInput.value = "";
    renderChips();
    renderGames();
    // The reset button is gone now — move focus to the store filter.
    chipsEl.querySelector('.chip[data-filter="all"]')?.focus();
    return;
  }

  // Skip the burst for keyboard activation (no pointer position) and new-tab clicks.
  const claim = event.target.closest(".btn--claim");
  if (
    claim &&
    event.detail > 0 &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.shiftKey &&
    !prefersReducedMotion()
  ) {
    burst(event.clientX, event.clientY);
  }
});

function cardHTML(game, index = 0) {
  const shop = shopOf(game);
  const label = shopLabel(shop);
  const appLink = getAppLink(game);
  const claimLink = safeHttpUrl(game.link);
  const image = safeHttpUrl(game.image);
  const price = game.normal_price ? String(game.normal_price) : "";
  const saving = parsePrice(price);
  const isFresh = (freshKeys.get(dealKey(game)) || 0) > Date.now();
  const name = escapeHTML(game.name || "Untitled game");
  const description = game.description
    ? `<p class="deal__desc">${escapeHTML(game.description)}</p>`
    : "";

  const imageHTML = image
    ? `<img src="${escapeHTML(image)}" alt="${name} cover art" loading="lazy" onerror="this.style.display='none'">`
    : "";

  const newTag = isFresh ? ` <span class="deal__new">New</span>` : "";

  const claimButton = claimLink
    ? `<a class="btn btn--claim" href="${escapeHTML(claimLink)}" target="_blank" rel="noopener noreferrer">Claim on ${escapeHTML(label)} <svg class="btn__icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17 17 7M9 7h8v8"></path></svg></a>`
    : "";

  const appButton = appLink
    ? `<a class="btn btn--app" href="${escapeHTML(appLink)}" aria-label="Open in the ${escapeHTML(label)} app" data-tip="Open in app"><svg class="btn__icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4.5" width="18" height="15" rx="3.5"></rect><path d="M12 15.2V8.6M8.8 11.4 12 8.2l3.2 3.2"></path></svg></a>`
    : "";

  const actions = claimButton || appButton
    ? `<div class="deal__actions">${claimButton}${appButton}</div>`
    : "";

  const wasPrice = price
    ? `<s class="deal__was"><span class="sr-only">Normal price </span>${escapeHTML(price)}</s>`
    : "";

  const saveTag = saving ? `<span class="deal__save">save ${escapeHTML(price)}</span>` : "";

  return `
    <article class="deal" data-shop="${escapeHTML(shop)}" style="--i: ${Math.min(index, 9)}">
      <div class="deal__media">
        ${imageHTML}
        <span class="deal__shop" data-shop="${escapeHTML(shop)}">${escapeHTML(label)}</span>
        <span class="deal__sticker" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 2c.9 5.4 3.7 8.2 9.1 9.1-5.4.9-8.2 3.7-9.1 9.1-.9-5.4-3.7-8.2-9.1-9.1C8.3 10.2 11.1 7.4 12 2Z"></path></svg>Free</span>
      </div>
      <div class="deal__body">
        <h2 class="deal__name"><span class="deal__title">${name}</span>${newTag}</h2>
        ${description}
        <div class="deal__label">
          <div class="deal__labelTop">
            <span class="deal__free">Free</span>
            ${wasPrice}
          </div>
          <div class="deal__labelBottom">
            ${saveTag}
            <span class="deal__countdown js-countdown" data-expiration="${escapeHTML(game.expiration || "")}"></span>
          </div>
        </div>
        ${actions}
      </div>
    </article>
  `;
}

function updateCountdowns() {
  document.querySelectorAll(".js-countdown").forEach((el) => {
    const target = parseExpiration(el.dataset.expiration);
    if (!target) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    const { label, soon } = formatCountdown(target);
    el.textContent = label;
    el.title = formatAbsolute(target);
    el.classList.toggle("is-soon", soon);
  });
}

// Drops the "New" tag as soon as its 10 minutes are up, even if no refresh happens.
function pruneFresh() {
  const now = Date.now();
  let expired = false;
  for (const [key, until] of freshKeys) {
    if (until <= now) {
      freshKeys.delete(key);
      expired = true;
    }
  }
  if (expired) renderGames();
}

/* ---------- small joy: confetti on claim click ---------- */

function burst(x, y) {
  const box = document.createElement("div");
  box.className = "confetti";
  box.setAttribute("aria-hidden", "true");

  const count = 16;
  for (let i = 0; i < count; i++) {
    const bit = document.createElement("i");
    const angle = (Math.PI * 2 * i) / count + Math.random() * 0.4;
    const dist = 50 + Math.random() * 70;

    bit.style.left = `${x}px`;
    bit.style.top = `${y}px`;
    bit.style.width = `${5 + Math.random() * 5}px`;
    bit.style.height = `${5 + Math.random() * 7}px`;
    bit.style.background = CONFETTI_COLORS[i % CONFETTI_COLORS.length];
    box.appendChild(bit);
    bit.style.setProperty("--dx", `${Math.cos(angle) * dist}px`);
    bit.style.setProperty("--dy", `${Math.sin(angle) * dist + 34}px`);
    bit.style.setProperty("--rot", `${Math.random() * 540 - 270}deg`);
  }

  document.body.appendChild(box);
  setTimeout(() => box.remove(), 950);
}

/* ---------- theme (light / dark) ---------- */

// The choice is saved in the browser's localStorage under this key. It is not
// a cookie, it never leaves the device, and it is only written when the visitor
// clicks the toggle. With no saved choice, the page follows the system theme.
const THEME_KEY = "wolmics-theme";
const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

function storedTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch (err) {
    return null; // storage blocked: the choice still works for this visit
  }
}

function storeTheme(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch (err) {
    // Storage can be blocked (private mode); the toggle still works for this visit.
  }
}

let chosenTheme = storedTheme();

function currentTheme() {
  return chosenTheme || (darkQuery.matches ? "dark" : "light");
}

// Turns "rgb(27, 30, 32)" into "#1b1e20" for the browser's theme-color bar.
function rgbToHex(color) {
  const parts = String(color).match(/\d+/g);
  if (!parts || parts.length < 3) return color;
  return "#" + parts.slice(0, 3).map((n) => (+n).toString(16).padStart(2, "0")).join("");
}

let themeProbe = null;

function applyTheme() {
  const theme = currentTheme();
  document.documentElement.dataset.theme = theme;
  // Read --bg through a tiny probe with transitions off, so a running colour
  // fade cannot skew the value. The browser bar always matches the page.
  if (themeColorMeta) {
    if (!themeProbe) {
      themeProbe = document.createElement("span");
      themeProbe.setAttribute("aria-hidden", "true");
      themeProbe.style.cssText =
        "position:absolute;left:-9999px;width:1px;height:1px;visibility:hidden;" +
        "transition:none !important;background-color:var(--bg);";
      document.body.appendChild(themeProbe);
    }
    themeColorMeta.setAttribute("content", rgbToHex(getComputedStyle(themeProbe).backgroundColor));
  }
}

// Switches theme with a water-ripple reveal from the toggle (View Transitions),
// or one soft colour fade in browsers that lack them. Reduced motion: instant.
// Every click counts, even while a ripple is still running.
function switchTheme(next, event) {
  const root = document.documentElement;
  const reduce = prefersReducedMotion();
  // Remember the choice now, so a click during the ripple counts from the new theme.
  chosenTheme = next;
  storeTheme(next);
  const clearRipple = () => {
    root.classList.remove("theme-vt", "theme-ripple");
    root.style.removeProperty("--theme-x");
    root.style.removeProperty("--theme-y");
    root.style.removeProperty("--theme-r");
  };

  if (typeof document.startViewTransition === "function" && !reduce) {
    const rect = themeToggleEl.getBoundingClientRect();
    const fromPointer = event && event.detail > 0;
    const x = fromPointer ? event.clientX : rect.left + rect.width / 2;
    const y = fromPointer ? event.clientY : rect.top + rect.height / 2;
    const radius = Math.ceil(Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)));
    const gen = ++vtGeneration;
    root.style.setProperty("--theme-x", `${x}px`);
    root.style.setProperty("--theme-y", `${y}px`);
    root.style.setProperty("--theme-r", `${radius}px`);
    root.classList.remove("theme-fade");
    root.classList.add("theme-vt", "theme-ripple");

    // Clear only if no newer switch has started in the meantime.
    const clear = () => {
      if (gen !== vtGeneration) return;
      clearRipple();
    };

    let transition = null;
    try {
      transition = document.startViewTransition(() => {
        applyTheme();
      });
    } catch (error) {
      transition = null;
    }
    if (transition) {
      transition.finished.then(clear, () => {
        // Aborted (for example in a hidden tab): still show the chosen theme.
        applyTheme();
        clear();
      });
      setTimeout(clear, 1400); // safety net if the browser skips the transition
      return;
    }
    // View transitions could not start: fall through to the soft colour fade.
  }

  if (!reduce) {
    ++vtGeneration;
    clearRipple();
    root.classList.add("theme-fade");
    void root.offsetWidth; // commit the fade rules before the colours change
    applyTheme();
    clearTimeout(fadeTimer);
    fadeTimer = setTimeout(() => root.classList.remove("theme-fade"), 420);
    return;
  }

  ++vtGeneration;
  clearRipple();
  root.classList.remove("theme-fade");
  applyTheme();
}

themeToggleEl.addEventListener("click", (event) => {
  switchTheme(currentTheme() === "dark" ? "light" : "dark", event);
});

// While a ripple runs, the browser's View Transition overlay covers the page
// and takes pointer clicks. Catch clicks that land on the toggle and send them
// through, so the button never feels locked while the animation plays.
document.addEventListener("click", (event) => {
  if (!document.documentElement.classList.contains("theme-vt")) return;
  if (event.detail === 0 || themeToggleEl.contains(event.target)) return;
  const rect = themeToggleEl.getBoundingClientRect();
  if (
    event.clientX < rect.left || event.clientX > rect.right ||
    event.clientY < rect.top || event.clientY > rect.bottom
  ) return;
  event.preventDefault();
  event.stopPropagation();
  themeToggleEl.focus({ preventScroll: true });
  switchTheme(currentTheme() === "dark" ? "light" : "dark", event);
}, true);

darkQuery.addEventListener?.("change", () => {
  if (!chosenTheme) applyTheme();
});

// Keep other open tabs in step when the choice changes there.
window.addEventListener("storage", (event) => {
  if (event.key !== THEME_KEY && event.key !== null) return;
  chosenTheme = storedTheme();
  applyTheme();
});

applyTheme();

/* ---------- cursor: a small arrow that leaves a trace, and sparkles on click ---------- */

// The arrow itself is a CSS cursor image (see style.css), so it never lags.
// This draws what follows it: the trace, the click sparkles and the lit dots.
// Mouse events only take notes; all drawing happens once per screen frame.
function initCursor() {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return;
  // High-contrast modes keep the system pointer.
  if (window.matchMedia("(forced-colors: active)").matches) return;
  if (window.matchMedia("(prefers-contrast: more)").matches) return;
  if (prefersReducedMotion() || document.querySelector(".cursorLayer")) return;

  const layer = document.createElement("div");
  layer.className = "cursorLayer";
  layer.setAttribute("aria-hidden", "true");
  layer.innerHTML = '<canvas class="cursorCanvas"></canvas>';
  document.body.appendChild(layer);
  document.documentElement.classList.add("has-cursor");

  // A popover sits in the browser's top layer, above the theme ripple
  // snapshot, so the trace stays visible during the switch.
  if (typeof layer.showPopover === "function") {
    try {
      layer.setAttribute("popover", "manual");
      layer.showPopover();
    } catch (err) {
      layer.removeAttribute("popover");
    }
  }

  const canvas = layer.querySelector(".cursorCanvas");
  const ctx = canvas.getContext("2d");
  const lit = document.getElementById("backdropLit");
  const litDots = lit.firstElementChild;

  let tx = 0, ty = 0;     // pointer: the arrow tip
  let moved = false;      // the pointer moved since the last frame
  let overText = false;   // no trace over text fields
  let dirty = false;      // the canvas has something on it
  let rafId = 0;
  let lastFrame = 0;
  let sparks = [];
  // Where the arrow has been: { x, y, at }, oldest first. Each point lives for
  // TRACE_MS, so the trace follows the real path and then fades away.
  const TRACE_MS = 420;
  // A fast mouse reports up to 8000 positions a second. One every 6 ms is
  // plenty for a smooth curve and keeps the drawing cheap.
  const TRACE_STEP_MS = 6;
  let trace = [];

  function sizeCanvas() {
    const scale = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(innerWidth * scale);
    canvas.height = Math.round(innerHeight * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }
  sizeCanvas();
  window.addEventListener("resize", sizeCanvas);

  // Lights up the dots around the pointer. The dots shift the other way, so
  // the bright ones stay exactly on top of the normal ones.
  function placeLight() {
    const x = Math.round(tx - 216);
    const y = Math.round(ty - 216);
    lit.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    litDots.style.transform = `translate3d(${-x % 24}px, ${-y % 24}px, 0)`;
  }

  // The trace leaves from the middle of the arrow, not from its tip, so it
  // comes out from behind the arrow whichever way it moves.
  function addTrace(x, y, at) {
    const last = trace[trace.length - 1];
    if (last && (at - last.at < TRACE_STEP_MS || Math.hypot(x + 6 - last.x, y + 6 - last.y) < 1.5)) return;
    trace.push({ x: x + 6, y: y + 6, at });
  }

  // One smooth curve through the recorded points, thinner and fainter the
  // older it gets, in the colour of the arrow.
  function drawTrace(now) {
    if (!trace.length) return;
    // End at the arrow itself, not at the last recorded point.
    const points = [...trace, { x: tx + 6, y: ty + 6, at: Math.max(trace[trace.length - 1].at, now - 8) }];
    if (now - trace[trace.length - 1].at > 40) points.pop(); // the arrow has stopped

    ctx.lineCap = "round";
    ctx.strokeStyle = document.documentElement.dataset.theme === "dark" ? "#f1f4f2" : "#0d7a4e";
    let fromX = points[0].x, fromY = points[0].y;
    for (let i = 1; i < points.length; i++) {
      const bend = points[i];
      const next = points[i + 1];
      const toX = next ? (bend.x + next.x) / 2 : bend.x;
      const toY = next ? (bend.y + next.y) / 2 : bend.y;
      const left = Math.min(1, Math.max(0, 1 - (now - bend.at) / TRACE_MS)); // 1 = new, 0 = gone
      ctx.beginPath();
      ctx.moveTo(fromX, fromY);
      ctx.quadraticCurveTo(bend.x, bend.y, toX, toY);
      ctx.lineWidth = 0.6 + 4.4 * left;
      // Clear the spot first, so overlapping pieces do not add up to dark beads.
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "destination-out";
      ctx.stroke();
      ctx.globalAlpha = 0.7 * Math.pow(left, 1.4);
      ctx.globalCompositeOperation = "source-over";
      ctx.stroke();
      fromX = toX;
      fromY = toY;
    }
    ctx.globalAlpha = 1;
    dirty = true;
  }

  // Four-pointed stars, like the one on the "Free" sticker.
  function drawSparks(dt) {
    sparks = sparks.filter((spark) => (spark.life -= dt / 620) > 0);
    for (const spark of sparks) {
      const drag = Math.pow(0.93, dt / 16.7);
      spark.vx *= drag;
      spark.vy *= drag;
      spark.x += (spark.vx * dt) / 16.7;
      spark.y += (spark.vy * dt) / 16.7;
      spark.turn += dt * 0.004;

      const r = spark.size * Math.sin(Math.PI * Math.min(1, spark.life * 0.9 + 0.1));
      ctx.save();
      ctx.translate(spark.x, spark.y);
      ctx.rotate(spark.turn);
      ctx.globalAlpha = Math.min(1, spark.life * 1.8);
      ctx.fillStyle = spark.color;
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.quadraticCurveTo(0, 0, r, 0);
      ctx.quadraticCurveTo(0, 0, 0, r);
      ctx.quadraticCurveTo(0, 0, -r, 0);
      ctx.quadraticCurveTo(0, 0, 0, -r);
      ctx.fill();
      ctx.restore();
    }
  }

  function burstSparks() {
    const colors = document.documentElement.dataset.theme === "dark"
      ? ["#8fd0ae", "#f1f4f2", "#f0d68c", "#b9c6c8"]
      : ["#22c383", "#2fa8e0", "#9b7bff", "#f0b45c"];
    for (let i = 0; i < 9; i++) {
      const angle = (Math.PI * 2 * i) / 9 + Math.random() * 0.5;
      const speed = 2.4 + Math.random() * 3;
      sparks.push({
        x: tx,
        y: ty,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: 6 + Math.random() * 7,
        turn: Math.random() * 0.8,
        life: 1,
        color: colors[i % colors.length],
      });
    }
  }

  function frame(now) {
    rafId = 0;
    const dt = Math.min(34, Math.max(1, now - lastFrame));
    lastFrame = now;
    if (moved) {
      moved = false;
      placeLight();
    }
    if (dirty) {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      dirty = false;
    }
    while (trace.length && now - trace[0].at > TRACE_MS) trace.shift();
    if (!overText) drawTrace(now);
    if (sparks.length) {
      drawSparks(dt);
      dirty = true;
    }
    if (trace.length || sparks.length || dirty) wake();
  }

  function wake() {
    if (rafId) return;
    rafId = requestAnimationFrame(frame);
  }

  const isMouse = (event) => !event.pointerType || event.pointerType === "mouse";

  window.addEventListener("pointermove", (event) => {
    if (!isMouse(event)) return;
    tx = event.clientX;
    ty = event.clientY;
    moved = true;
    overText = !!event.target.closest?.("input, .search");
    const now = performance.now();
    // Fast moves pack several positions into one event; use them, so the trace
    // is a true curve.
    for (const step of event.getCoalescedEvents?.() || []) {
      addTrace(step.clientX, step.clientY, Math.min(now, step.timeStamp));
    }
    addTrace(tx, ty, now);
    lit.classList.add("is-on");
    wake();
  }, { passive: true });

  window.addEventListener("pointerdown", (event) => {
    if (!isMouse(event) || event.button !== 0) return;
    tx = event.clientX;
    ty = event.clientY;
    burstSparks();
    wake();
  }, { passive: true });

  // The light goes out while the mouse is outside the window.
  document.addEventListener("pointerout", (event) => {
    if (!isMouse(event) || event.relatedTarget) return;
    trace = [];
    lit.classList.remove("is-on");
    wake();
  });
}

/* ---------- backdrop: twinkling pegs ---------- */

// A few small stars twinkle on the pegboard, each exactly on a dot (24px grid).
// Whenever one has faded out it hops to another dot, so a handful of elements
// looks like many and costs little to animate.
function initStars() {
  const box = document.getElementById("backdropStars");
  const place = (star) => {
    star.style.left = `${Math.floor(Math.random() * (innerWidth / 24)) * 24 + 12}px`;
    star.style.top = `${Math.floor(Math.random() * (innerHeight / 24)) * 24 + 12}px`;
  };
  for (let i = 0; i < 12; i++) {
    const star = document.createElement("i");
    place(star);
    star.style.animationDuration = `${(3 + Math.random() * 3).toFixed(1)}s`;
    star.style.animationDelay = `${(-Math.random() * 6).toFixed(1)}s`;
    star.addEventListener("animationiteration", () => place(star));
    box.appendChild(star);
  }
}

/* ---------- init ---------- */

document.querySelectorAll("[data-refresh]").forEach((el) => {
  el.textContent = `${REFRESH_MINUTES} minutes`;
});
refreshEveryEl.textContent = `games refresh automatically every ${REFRESH_MINUTES} minutes`;

initStars();
initCursor();
loadStatus();
loadGames();

setInterval(loadStatus, STATUS_POLL_MS);
setInterval(() => {
  nextCheckAt = Date.now() + REFRESH_MINUTES * 60_000;
  loadGames();
}, REFRESH_MINUTES * 60_000);
setInterval(tickSlot, 1000);
setInterval(() => {
  updateCountdowns();
  pruneFresh();
}, 60_000);
