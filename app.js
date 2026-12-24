/* Stock Scanner window logic. Plain JavaScript, no libraries, nothing loaded from the internet. */
"use strict";
(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const S = {
    state: null, run: null, runs: null, tab: "results", viewing: null, open: new Set(),
    fdraft: null, sdraft: null, lastSeq: null, scanning: false, autoTried: false, gone: false,
    msgs: {}, live: null, liveFor: null, liveNext: 0,
    // 2.52: prices of opened stocks (liveTick), and the simulator / portfolio kept fresh while shown
    quotes: {}, qMarkets: {}, qBusy: false, simAt: 0, simNext: 0, simBusy: false, simOpen: new Set(), missOpen: new Set(), mineOpen: new Set(), listQ: {},
    portNext: 0, portBusy: false, portMonth: null,
  };

  // 2.66: in the Android app the program's server answers only the app: the app opens the page with its key in the
  // address once (#k=...). The page keeps it as a cookie (sent with every request of its own) and takes it out of
  // the address at once, before any request; #stock= (a notification that was tapped) stays for later.
  function takeKey() {
    const hash = (location.hash || "").replace(/^#/, "");
    const m = /(?:^|&)k=([A-Za-z0-9_-]{16,128})(?:&|$)/.exec(hash);
    if (!m) return;
    document.cookie = "ytk=" + m[1] + "; path=/; SameSite=Strict";
    const rest = hash.split("&").filter((part) => part && !part.startsWith("k=")).join("&");
    try { history.replaceState(history.state, "", location.pathname + location.search + (rest ? "#" + rest : "")); } catch (e) { /* ignore */ }
  }
  takeKey();
  let keyLostShown = false;
  function keyLost() {                 // the server got a request without the app's key (should not happen in the app)
    if (keyLostShown) return;
    keyLostShown = true;
    const el = document.createElement("div");
    el.className = "banner error key-lost";
    el.textContent = "האפליקציה צריכה להיפתח מחדש: סגור אותה מרשימת האפליקציות האחרונות ופתח שוב.";
    document.body.prepend(el);
  }

  // ------------------------------------------------------------------ helpers
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = !!v;
      else if (v === true) el.setAttribute(k, "");
      else el.setAttribute(k, v);
    }
    add(el, kids);
    return el;
  }
  function add(el, kids) {
    for (const kid of kids) {
      if (kid === null || kid === undefined || kid === false) continue;
      if (Array.isArray(kid)) add(el, kid);
      else el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
  }
  const num = (text, cls) => h("span", { class: "num" + (cls ? " " + cls : ""), text });
  // 2.110 (the audit): an address from outside (a news source) becomes a link only when it is an ordinary web address
  const webUrl = (u) => (/^https?:\/\/\S+$/i.test(String(u || "").trim()) ? String(u).trim() : "");
  const clone = (x) => JSON.parse(JSON.stringify(x));

  async function api(path, body) {
    const opt = body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Requested-With": "StockScanner", "X-Yair-Trade": "StockScanner" },
      body: JSON.stringify(body),
    };
    const res = await fetch(path, opt);
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (res.status === 401 && data && data.error === "key") { keyLost(); throw new Error(data.message || "פתח את האפליקציה מחדש."); }
    if (!res.ok && !(data && ("message" in data || "errors" in data))) {
      throw new Error((data && data.error) || "HTTP " + res.status);
    }
    return data;
  }

  let toastTimer = null;
  function toast(text, isError) {
    const el = $("#toast");
    el.textContent = text;
    el.className = "toast" + (isError ? " err" : "");
    el.hidden = false;
    clearTimeout(toastTimer);
    el.onclick = () => { clearTimeout(toastTimer); el.hidden = true; };      // 2.123: it stands over the big chart too: a touch puts it away
    toastTimer = setTimeout(() => { el.hidden = true; }, isError || String(text).length > 110 ? 9000 : 4500);      // a long one takes longer to read
  }

  const NUM_FMT = {};                                            // 2.124: kept; making one is most of the work, and a moving chart writes hundreds
  function fmtNum(v, d) {
    if (v === null || v === undefined || Number.isNaN(Number(v))) return "–";
    const k = d || 0, F = NUM_FMT[k] = NUM_FMT[k] || new Intl.NumberFormat("en-US", { minimumFractionDigits: k, maximumFractionDigits: k });
    return F.format(Number(v));
  }
  function fmtPrice(v, market) {
    if (v === null || v === undefined) return "–";
    if (market === "TA") return fmtNum(v, v >= 100 ? 0 : 1) + " אג׳";
    return "$" + fmtNum(v, 2);
  }
  function fmtSigned(v, d) {
    if (v === null || v === undefined) return "–";
    return (v > 0 ? "+" : v < 0 ? "−" : "") + fmtNum(Math.abs(v), d === undefined ? 1 : d) + "%";
  }
  function sgn(v, d) {            // signed number without a percent sign
    if (v === null || v === undefined) return "–";
    return (v > 0 ? "+" : v < 0 ? "−" : "") + fmtNum(Math.abs(v), d === undefined ? 1 : d);
  }
  function fmtBig(v) {
    if (v === null || v === undefined) return "–";
    const a = Math.abs(v);
    if (a >= 1e9) return fmtNum(v / 1e9, 1) + " מיליארד";
    if (a >= 1e6) return fmtNum(v / 1e6, 1) + " מיליון";
    return fmtNum(v, 0);
  }
  // A score is shown rounded down, so 89.6 reads 89 and never "90" inside the tier that ends below 90.
  function shownScore(v) { return String(Math.floor(Number(v) + 1e-9)); }
  function fmtDate(iso, short) {
    if (!iso) return "–";
    const p = String(iso).slice(0, 10).split("-");
    return short ? p[2] + "/" + p[1] : p[2] + "/" + p[1] + "/" + p[0];
  }
  const DAYS = ["יום א׳", "יום ב׳", "יום ג׳", "יום ד׳", "יום ה׳", "יום ו׳", "שבת"];
  function weekday(iso) {
    const p = String(iso).slice(0, 10).split("-").map(Number);
    return DAYS[new Date(Date.UTC(p[0], p[1] - 1, p[2])).getUTCDay()];
  }
  function fmtStamp(iso) {
    if (!iso) return "–";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    const two = (n) => String(n).padStart(2, "0");
    return two(d.getDate()) + "/" + two(d.getMonth() + 1) + " " + two(d.getHours()) + ":" + two(d.getMinutes());
  }
  function marketLabel(m) { return ((S.state.markets || {})[m] || {}).label || m; }
  const INDEX_LABELS = { sp500: "S&P 500", sp400: "S&P 400", sp600: "S&P 600", ta35: "ת״א-35", ta90: "ת״א-90", ta125: "ת״א-125" };
  function shownSymbol(r) { return r.market === "TA" ? r.symbol.replace(/\.TA$/, "") : r.symbol; }
  function tvLink(r) {
    const s = r.market === "TA" ? "TASE:" + r.symbol.replace(/\.TA$/, "").replace("-", ".") : r.symbol;
    return "https://www.tradingview.com/chart/?symbol=" + encodeURIComponent(s) + (opensWeek(r) ? "&interval=W" : "");      // 2.128: there too, on the weeks
  }
  // 2.26: TipRanks (the analysts' forecast) and Finviz for US stocks; for Tel Aviv, TipRanks (il:) and Bizportal.
  // Bizportal's pages go by the exchange's security number, which the program does not have, so its button is a
  // search that finds the stock's page.
  function stockRef(symbol, name) {
    const sym = String(symbol || "").toUpperCase();
    return { symbol: sym, market: /\.TA$/.test(sym) ? "TA" : "US", name: name || "" };
  }
  function tipranksLink(r) {
    const b = r.symbol.replace(/\.TA$/, "").toLowerCase();
    return "https://www.tipranks.com/stocks/" + (r.market === "TA" ? "il:" : "") + encodeURIComponent(b).replace("%3A", ":") + "/forecast";
  }
  function finvizLink(r) { return "https://finviz.com/quote.ashx?t=" + encodeURIComponent(r.symbol.replace(/\./g, "-")); }
  function bizportalLink(r) { return "https://www.google.com/search?q=" + encodeURIComponent("site:bizportal.co.il מניית " + (r.name || shownSymbol(r)) + " " + shownSymbol(r)); }
  function researchButtons(r) {
    const a = (href, text, title) => h("a", { class: "btn", href, target: "_blank", rel: "noopener", text, title });
    return [a(tipranksLink(r), "TipRanks: אנליסטים", "תחזית האנליסטים ומחיר היעד של " + shownSymbol(r) + " ב-TipRanks"),
      r.market === "TA" ? a(bizportalLink(r), "ביזפורטל", "חיפוש דף המניה בביזפורטל") : a(finvizLink(r), "Finviz", "דף המניה ב-Finviz")];
  }
  // TradingView and Yahoo open in the computer's default browser, where the user is signed in (the program's
  // window is a browser of its own, usually Edge, which would ask to sign in again). On the phone the app hands
  // the link to Android: the TradingView app if it is installed, otherwise the phone's browser.
  document.addEventListener("click", async (ev) => {
    const a = ev.target && ev.target.closest && ev.target.closest('a[target="_blank"]');
    if (!a || (S.state && S.state.phone) || !/^https:\/\/([\w-]+\.)*(tradingview\.com|finance\.yahoo\.com|tipranks\.com|finviz\.com|bizportal\.co\.il|google\.com|benzinga\.com)\//.test(a.href)) return;
    ev.preventDefault();
    try {
      const r = await api("/api/open", { url: a.href });
      if (!r || !r.ok) window.open(a.href, "_blank", "noopener");
    } catch (e) { window.open(a.href, "_blank", "noopener"); }
  }, true);
  // On a phone every table is shown as cards (style.css, max-width 640px): each cell carries its column's name.
  // Done here for every table the screen draws, whenever it draws one.
  let labelQueued = false;
  function labelTables() {
    labelQueued = false;
    for (const tr of document.querySelectorAll("table.rows > tbody > tr:not([data-l]), table.plain > tbody > tr:not([data-l])")) {
      tr.setAttribute("data-l", "1");
      if (tr.classList.contains("detail")) continue;
      const heads = [...(tr.closest("table").querySelectorAll(":scope > thead th"))].map((th) => th.textContent.trim());
      let col = 0;
      for (const td of tr.children) {
        if (col > 0 && heads[col] && !td.hasAttribute("colspan")) td.setAttribute("data-label", heads[col]);
        col += +(td.getAttribute("colspan") || 1);
      }
    }
  }
  new MutationObserver(() => { if (!labelQueued) { labelQueued = true; requestAnimationFrame(labelTables); } })
    .observe(document.documentElement, { childList: true, subtree: true });
  function yahooLink(r) {
    const s = r.market === "TA" ? r.symbol : r.symbol.replace(".", "-");
    return "https://finance.yahoo.com/quote/" + encodeURIComponent(s);
  }

  // -------------------------------------------------------------- live prices
  function liveQuote(r) {
    if (!S.live || !S.run || S.liveFor !== S.run.id) return null;
    return (S.live.quotes || {})[r.symbol] || null;
  }
  function liveWanted() {
    return S.run && !S.scanning && !S.gone && (S.state.settings.ui || {}).live_prices !== false;
  }
  const LIVE_LIST_MS = 30000;
  async function refreshLive() {
    if (!liveWanted()) return;
    const id = S.run.id;
    try {
      const res = await api("/api/live?id=" + id);
      if (res && res.ok && S.run && S.run.id === id) {
        S.live = res;
        S.liveFor = id;
        Object.assign(S.qMarkets, res.markets || {});
        const anyOpen = Object.values(res.markets || {}).some((m) => m.open);
        // 2.93: every half minute while a market trades (was a minute), so the warning lines keep up
        S.liveNext = Date.now() + (anyOpen ? LIVE_LIST_MS : 600000);
        if (S.tab === "results") renderResults();
        fillWarns();
      }
    } catch (e) { S.liveNext = Date.now() + 120000; }
  }

  // 2.52, user: "in every stock I open, where its price is shown, the price should update live, as much as
  // possible - of course only while the app is open". liveLine() is that price; liveTick() keeps every one on
  // the screen fresh: every 10 seconds while its market trades, every 5 minutes while it does not (to notice the
  // opening), and never while the app is hidden. The user's switch "לעדכן מחירים חיים" covers it too.
  const LIVE_OPEN_MS = 10000, LIVE_CLOSED_MS = 300000, LIVE_FAST_MS = 5000;
  const marketOf = (symbol) => (/\.TA$/i.test(symbol || "") ? "TA" : "US");
  const LIVE_CHARTS = new Set();            // 2.121: the open charts, told when a newer price arrived
  // the date and time now where the market is, "2026-12-22T14:05" (built from its parts: how a locale writes a date can change)
  const EX_CLOCK = {};
  function exNow(market, now) {
    const tz = market === "TA" ? "Asia/Jerusalem" : "America/New_York", p = {};
    const fmt = EX_CLOCK[tz] = EX_CLOCK[tz] || new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    for (const x of fmt.formatToParts(now || new Date())) p[x.type] = x.value;
    return p.year + "-" + p.month + "-" + p.day + "T" + p.hour + ":" + p.minute;
  }
  const exToday = (market, now) => exNow(market, now).slice(0, 10);
  // 2.121: the market trades now, and this price is of today. A stock with no trade yet today still carries yesterday's
  // price and change: they were called "now" and "today"
  const isToday = (q, market) => !q || !q.date || String(q.date).slice(0, 10) === exToday(market);
  const openNow = (q, market) => !!(S.qMarkets[market] || {}).open && isToday(q, market);
  function liveAllowed() { return !S.gone && !document.hidden && ((S.state && S.state.settings.ui) || {}).live_prices !== false; }
  function liveSeed(symbol) {
    if (S.quotes[symbol] && S.quotes[symbol].price !== undefined) return S.quotes[symbol];
    const q = S.live && S.run && S.liveFor === S.run.id ? (S.live.quotes || {})[symbol] : null;
    return q || null;
  }
  function liveLine(symbol, market, fallback, side) {
    const el = h("div", { class: "liveline", "data-live": symbol, "data-market": market || marketOf(symbol) });
    if (side === "short") el.dataset.side = "short";     // 2.97: a rise is against a short - its change reads red
    el._fallback = fallback || null;
    fillLive(el);
    setTimeout(liveTick, 60);
    return el;
  }
  function clockOf(epoch) {
    try { return new Date(epoch * 1000).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit", second: "2-digit" }); }
    catch (e) { return ""; }
  }
  function fillLive(el) {
    const sym = el.dataset.live, market = el.dataset.market || marketOf(sym);
    const q = liveSeed(sym), fb = el._fallback;
    const mk = S.qMarkets[market] || {};
    if (el.classList.contains("simlive")) {            // 2.112: the simulator's compact arrow and price
      if (!q || q.price === undefined || q.price === null) { el.replaceChildren(h("span", { class: "sl-arrow flat", text: "…" })); return; }
      const ch = q.prev_close ? (q.price / q.prev_close - 1) * 100 : null;
      const day = isToday(q, market) ? "היום" : "ב-" + fmtDate(q.date, true);
      const fav = ch === null || Math.abs(ch) < 0.005 ? 0 : ((ch > 0) !== (el.dataset.side === "short") ? 1 : -1);
      const was = el._price;
      el.replaceChildren(
        h("span", { class: "sl-arrow " + (fav > 0 ? "good" : fav < 0 ? "bad" : "flat"), "aria-hidden": "true", text: fav > 0 ? "▲" : fav < 0 ? "▼" : "•" }),
        h("span", { class: "num sl-price", dir: "ltr", text: fmtPrice(q.price, market) }),
        ch !== null ? h("span", { class: "sl-ch " + (fav > 0 ? "up" : fav < 0 ? "neg" : "muted") }, h("span", { class: "num", dir: "ltr", text: fmtSigned(ch) }), h("span", { class: "sl-today", text: " " + day })) : null);
      el.setAttribute("aria-label", "מחיר " + fmtPrice(q.price, market) + (ch === null ? "" : ", " + day + " " + fmtSigned(ch) + (fav > 0 ? ", לטובת העסקה" : fav < 0 ? ", נגד העסקה" : "")));
      el.title = (openNow(q, market) ? "מחיר עכשיו" : "מחיר אחרון") + (fav > 0 ? " · " + day + " המחיר זז לטובת העסקה" : fav < 0 ? " · " + day + " המחיר זז נגד העסקה" : "")
        + (mk.open && market === "TA" ? " · במניות ת״א המחיר מגיע באיחור של כ-20 דקות" : "");
      el._price = q.price;
      if (was !== undefined && was !== q.price) {
        el.classList.remove("flash-up", "flash-down");
        void el.offsetWidth;
        el.classList.add(q.price > was ? "flash-up" : "flash-down");
      }
      return;
    }
    if (!q || q.price === undefined || q.price === null) {
      el.replaceChildren(...(fb && fb.price ? [h("span", { class: "muted", text: "סגירה אחרונה" + (fb.date ? " (" + fmtDate(fb.date, true) + ")" : "") + " " }), num(fmtPrice(fb.price, market))]
        : [h("span", { class: "muted", text: !liveAllowed() && ((S.state && S.state.settings.ui) || {}).live_prices === false ? "" : "טוען מחיר עדכני..." })]));       // 2.124: the list spread out; it was written as "[object HTMLSpanElement]" until the price came
      return;
    }
    const before = el._price;
    const change = q.prev_close ? (q.price / q.prev_close - 1) * 100 : null;
    const open = openNow(q, market);
    const label = open ? "מחיר עכשיו" : "מחיר אחרון" + (q.date ? " (" + fmtDate(q.date, true) + ")" : "");
    const when = q.time ? clockOf(q.time) : "";
    el.replaceChildren(
      h("span", { class: "muted", text: label + " " }),
      h("b", { class: "lv-price num", dir: "ltr", text: fmtPrice(q.price, market) }),
      change !== null ? h("span", { class: (change < 0) !== (el.dataset.side === "short") ? "neg" : "up" }, " ", num(fmtSigned(change)),       // the words wrap, the number does not
        (open ? " היום" : " ביום המסחר האחרון") + (el.dataset.side === "short" && change ? (change > 0 ? " (נגד השורט)" : " (לטובת השורט)") : "")) : "",
      h("span", { class: "muted small" }, open && when ? " · נכון ל-" + when : "",
        open && market === "US" && mk.delay ? " · המחיר מ-" + (mk.source || "") + " באיחור של כ-" + mk.delay + " דקות" : "",
        open && market === "TA" ? " · במניות ת״א המחיר מ-Yahoo מגיע באיחור של כ-20 דקות" : "",
        !mk.open && mk.label ? " · המסחר ב" + mk.label + " סגור כרגע: המחיר יתחיל להתעדכן כשהמסחר ייפתח" : "",
        mk.open && !open ? " · היום עוד לא היה בה מסחר" : ""));
    el._price = q.price;
    if (before !== undefined && before !== q.price) {
      el.classList.remove("flash-up", "flash-down");
      void el.offsetWidth;
      el.classList.add(q.price > before ? "flash-up" : "flash-down");
    }
  }
  // 2.93, user 2026-12-17 (voice): a stock from this morning's scan, listed as a long after a fall and a big green
  // candle - "today trading began and on its chart, after the big green candle, there is already a red candle. I want
  // the price to update in the app as fast as possible, a minute or less, in sync for every stock in the results, and
  // the result kept, only with a red signal, a warning, that trading is live and the price is going against the
  // trade". Every place that shows a trade from a scan (the results' cards and table, an opened card, the alerts'
  // cards, check-a-stock, the simulator's live trades) carries a line that is drawn from the newest price: red when
  // the session after the signal goes against the trade (a red candle under yesterday's close; a short: the mirror),
  // stronger when the price is past the plan's stop, amber when only one of the two is against, a quiet green line
  // when it goes the trade's way. The result itself is never removed: the day can still turn.
  // 2.97, user 2026-12-17 (GOOGL, an early short up 5.1% with no warning): "I should see a red warning that really
  // warns me the trade is not going the right way - check all the short". A short still bouncing up (only an early
  // proposal, plan_early) gets the line again (2.96 took it off), in its own words: its stop is the bounce's top so
  // far, so a rise past it says the early proposal is off and the person waits for the red candle.
  // 2.126: the chart a row was found on (a row of a scan from before has no mark: daily), and a sale that waits over the close
  const isWeek = (r) => (r || {}).frame === "week";
  const runWeek = () => (((S.run || {}).summary || {}).frame) === "week";                    // the scan on the screen
  const scanWeek = () => (((S.state || {}).scan_frame) || "week") === "week";                // the next scan
  // 2.128, user 2026-12-24: "the chart that opens by default, when I open a stock's chart in the results, is the daily one ... to
  // catch stocks by a daily chart is not what I wanted, only by the weekly one". While the scan reads the weekly chart every chart
  // opens on weeks, also of a stock that comes from an alert, a trade or an older list. Only what is itself read on days opens
  // on them: the sale of a jump, a formula of the discovery engine, the crosses of the averages
  const weeklyScan = () => pbMode() && scanWeek();
  const opensWeek = (r) => isWeek(r) || (weeklyScan() && !((r || {}).crossView || (r || {}).formula || (r || {}).engine === "spike"));
  const unitsOf = (week, one) => (week ? (one ? "שבוע" : "שבועות") : (one ? "יום" : "ימים"));
  const sellsHigher = (p) => !!p && p.over_pct !== undefined && p.over_pct !== null;
  function tradeOf(r) {
    if (!r || r.group === "base" || !(r.plan || r.plan_early)) return null;     // a stock still correcting is watched, not traded
    const p = r.plan || r.plan_early || {};
    const side = r.group === "short" || p.side === "short" || (r.formula || {}).side === "short" || r.side === "short" ? "short" : "long";
    return { symbol: r.symbol, market: r.market || marketOf(r.symbol), side: side, stop: p.stop || r.stop || null, signal_date: r.signal_date,
      early: !r.plan, week: isWeek(r), ref: Number(p.entry || r.last_close || r.close || 0) || null, sell: sellsHigher(p) ? p.limit : null };
  }
  function freshQuote(sym) {
    const a = S.quotes[sym] && S.quotes[sym].price !== undefined && S.quotes[sym].price !== null ? S.quotes[sym] : null;
    const b = S.live && S.live.quotes ? S.live.quotes[sym] || null : null;
    if (!a) return b;
    if (!b) return a;
    if (a.date !== b.date) return a.date > b.date ? a : b;
    return (a.time || 0) >= (b.time || 0) ? a : b;
  }
  function againstOf(t, q, marketOpen) {
    if (!t || !q || q.price === undefined || q.price === null || !q.date || !t.signal_date) return null;
    if (String(q.date).slice(0, 10) <= String(t.signal_date).slice(0, 10)) return null;   // still the signal's own candle
    const sh = t.side === "short", px = Number(q.price);
    const bad = (x) => (sh ? x > 0 : x < 0);
    const candle = q.open ? bad(px - q.open) : false, day = q.prev_close ? bad(px - q.prev_close) : false;
    const stop = t.stop ? (sh ? px >= t.stop : px <= t.stop) : false;
    const pct = q.prev_close ? (px / q.prev_close - 1) * 100 : null;
    if (t.sell) return sellNow(t, q, px, pct, !!marketOpen);
    // 2.126: a trade of the weekly chart runs for weeks: one day against it is amber, and red only when the price is also past
    // the price it was found at
    const past = !t.week || !t.ref || bad(px - t.ref);
    const level = stop ? "stop" : candle && day && past ? "against" : candle || day ? "soft" : "ok";
    return { level: level, pct: pct, candle: candle, day: day, open: !!marketOpen, sh: sh };
  }
  // 2.126: a short that is sold only higher (engines "spike"): how far the price is from the sale, in the one session it is good for
  function sellNow(t, q, px, pct, open) {
    const n = sessionsAfter(t.signal_date, q.date, t.market);
    const hit = Math.max(px, Number(q.high) || 0) >= t.sell;
    const over = t.stop && px >= t.stop;
    const level = n > 1 || (n === 1 && !open) ? "done" : over ? "stop" : hit ? "ok" : "wait";
    return { level: level, pct: pct, open: open, sh: true, sell: true, hit: hit, away: (t.sell / px - 1) * 100 };
  }
  function warnText(t, w, q) {
    const P = (v) => fmtPrice(v, t.market);
    const red = w.sh ? "ירוק" : "אדום";
    const when = w.open ? "המסחר פעיל" : "המסחר האחרון (" + fmtDate(q.date, true) + ")";
    const pct = w.pct === null ? "" : " " + fmtSigned(w.pct) + (w.open ? " היום" : "");
    if (w.sell) {
      if (w.level === "done") return w.hit && w.open === false && sessionsAfter(t.signal_date, q.date, t.market) === 1
        ? "המחיר הגיע במסחר האחרון למחיר המכירה (" + P(t.sell) + "). הפקודה הייתה ליום הזה בלבד."
        : "הפקודה הייתה ליום המסחר הבא בלבד, והוא עבר. אין מה לשים עכשיו.";
      if (w.level === "stop") return "⛔ " + when + ": המחיר " + P(q.price) + " כבר מעל הסטופ (" + P(t.stop) + "). מי שלא מכר עדיין, לא מוכר עכשיו.";
      if (w.level === "ok") return "✓ " + when + ": המחיר הגיע היום למחיר המכירה (" + P(t.sell) + ").";
      return when + ": עוד " + fmtNum(w.away, 1) + "% עד מחיר המכירה (" + P(t.sell) + "). אם המחיר לא יגיע לשם היום, אין עסקה.";
    }
    if (t.early && w.level === "stop") return "⛔ " + when + ": העלייה נמשכת. המחיר " + P(q.price) + (w.open ? " כבר מעל" : " נסגר מעל") + " הסטופ של הצעת השורט המוקדמת (" + P(t.stop) + ")," + pct + ". ההצעה כבר לא בתוקף: מחכים לנר ירידה לפני כניסה לשורט.";
    if (t.early && w.level === "against") return "⚠ " + when + ": המחיר עולה נגד הצעת השורט" + pct + ". העלייה עוד לא נגמרה, והסטופ של ההצעה ב-" + P(t.stop) + ".";
    if (w.level === "stop") return "⛔ " + when + ": המחיר " + P(q.price) + (w.open ? " עבר את ה" : " נסגר מעבר ל") + "סטופ (" + P(t.stop) + "). לפי התוכנית העסקה כבר לא בתוקף.";
    if (w.level === "against") return "⚠ " + (w.open ? "המסחר פעיל והמחיר הולך נגד העסקה" : "יום המסחר שאחרי האיתות נסגר נגד העסקה") + ": נר " + red + "," + pct + " מהסגירה הקודמת.";
    if (t.week && w.level === "soft" && w.candle && w.day) return "⚠ " + when + ": היום המחיר הולך נגד העסקה," + pct + ", אבל הוא עוד " + (w.sh ? "מתחת ל" : "מעל ה") + "מחיר של יום האיתות. זו עסקה של שבועות: יום אחד לא מכריע.";
    if (w.level === "soft") return "⚠ " + when + ": " + (w.candle
      ? "נר " + red + " (המחיר " + (w.sh ? "מעל" : "מתחת ל") + "פתיחה), אבל עוד " + (w.sh ? "מתחת ל" : "מעל ה") + "סגירה הקודמת"
      : "המחיר " + (w.sh ? "מעל" : "מתחת ל") + "סגירה הקודמת" + pct + ", אבל " + (w.sh ? "יורד מ" : "עולה מ") + "הפתיחה") + ".";
    return "✓ " + when + ": המחיר הולך בכיוון העסקה" + pct + ".";
  }
  function fillWarn(el) {
    const t = el._t;
    const q = t ? freshQuote(t.symbol) : null;
    const mk = S.qMarkets[t ? t.market : ""] || {};
    const w = liveAllowed() || (q && !mk.open) ? againstOf(t, q, t && openNow(q, t.market)) : null;
    el.className = "livewarn" + (w ? " lw-" + w.level : "");
    if (!w) { el.replaceChildren(); return; }
    const at = w.open && q.time ? " · נכון ל-" + clockOf(q.time) : "";
    const ta = w.open && t.market === "TA" ? " · במניות ת״א המחיר מגיע באיחור של כ-20 דקות" : "";
    el.replaceChildren(...[h("span", { text: warnText(t, w, q) }), at || ta ? h("span", { class: "lw-at", text: at + ta }) : null].filter(Boolean));   // a null part would show as the word "null"
    el.setAttribute("data-say", warnText(t, w, q) + " השורה מתעדכנת לבד לפי המחיר: כל חצי דקה ברשימה, וכל 10 שניות בכרטיס פתוח, כל עוד האפליקציה פתוחה. התוצאה לא נמחקת, כי המצב יכול להתהפך במהלך היום.");
  }
  function warnEl(r, trade) {
    const t = trade || tradeOf(r);
    if (!t || !t.signal_date) return null;
    const el = h("div", { class: "livewarn", "data-warn": t.symbol, "data-help": "live-warn" });
    el._t = t;
    fillWarn(el);
    return el;
  }
  function fillWarns() { for (const el of document.querySelectorAll("[data-warn]")) fillWarn(el); }
  // 2.94, user 2026-12-17: "if two days went by and the trend really changed, and the stock is plainly the opposite of
  // what the scanner showed - a long, and two days on it is going the other way - the app should take it off the
  // results". The first day after the signal only warns (the line above): the day can still turn. From the second
  // session on, a trade is taken off the list when the session after the signal closed against it (under the signal
  // day's close for a long) and the price keeps going against it now, or when the price is past the stop. The
  // list says how many left it, with a button that shows them again. The scan itself drops such signals of days
  // ago too (engines.turned_against), so this covers the days between scans.
  // 2.121: New York's holidays (Christmas, New Year) are not trading days: counted as one, a trade of the day before a
  // holiday looked a day older, and an order's last day fell on a closed day
  const closedOn = (d, market) => ((((S.state || {}).markets || {})[market] || {}).closed || []).includes(d.toISOString().slice(0, 10));
  function sessionsAfter(a, b, market) {
    const d = new Date(String(a).slice(0, 10) + "T12:00:00Z"), end = new Date(String(b).slice(0, 10) + "T12:00:00Z");
    let n = 0;
    for (let k = 0; k < 40 && d < end; k++) {
      d.setUTCDate(d.getUTCDate() + 1);
      const wd = d.getUTCDay();
      if (wd !== 0 && wd !== 6 && !closedOn(d, market)) n++;
    }
    return n;
  }
  function goneOf(r) {
    const t = tradeOf(r);
    if (!t || !t.signal_date) return false;
    const q = freshQuote(t.symbol);
    if (!q || q.price === undefined || q.price === null || !q.date || !q.prev_close) return false;
    const sessions = sessionsAfter(t.signal_date, q.date, t.market);
    if (t.sell) return sessions >= 2;                        // 2.126: its order was good for one session
    if (sessions < 2) return false;
    if (t.week && sessions < 5) return !!t.stop && (t.side === "short" ? Number(q.price) >= t.stop : Number(q.price) <= t.stop);   // a weekly trade is given a week
    const ref = Number(r.last_close || (r.plan || {}).entry || r.close || 0);
    if (!ref) return false;
    const sh = t.side === "short", px = Number(q.price), prev = Number(q.prev_close);
    const bad = (a, b) => (sh ? a > b : a < b);
    if (t.stop && (sh ? px >= t.stop : px <= t.stop)) return true;
    return bad(prev, ref) && bad(px, prev);
  }
  function goneLine(n) {
    if (!n) return null;
    const btn = h("button", { type: "button", class: "btn link", text: S.showGone ? "להסתיר אותן שוב" : (n === 1 ? "להציג אותה" : "להציג אותן"),
      onclick: () => { S.showGone = !S.showGone; renderResults(); } });
    return h("p", { class: "muted small gone-line", "data-help": "gone-trades",
      "data-say": "עסקה שהמניה הולכת נגדה כבר יומיים יורדת מהרשימה: יום המסחר שאחרי האיתות נסגר נגד העסקה, והמחיר ממשיך נגדה גם עכשיו, או שהוא כבר עבר את הסטופ. ביום הראשון שאחרי האיתות העסקה רק מקבלת אזהרה אדומה, כי היום עוד יכול להתהפך." +
        (runWeek() ? " עסקה מהגרף השבועי מקבלת שבוע מסחר ולא יומיים, אלא אם המחיר עבר את הסטופ. שורט של זינוק במניה חלשה יורד אחרי יום המסחר היחיד שלו." : "") + " הכפתור מציג אותן שוב." },
      (S.showGone ? "מוצגות גם " : "הוסרו מהרשימה ") + (runWeek()
        ? (n === 1 ? "עסקה אחת שהמניה הולכת נגדה, או שהזמן שלה עבר. " : n + " עסקאות שהמניה הולכת נגדן, או שהזמן שלהן עבר. ")
        : (n === 1 ? "עסקה אחת שהמניה הולכת נגדה" : n + " עסקאות שהמניה הולכת נגדן") + " כבר יומיים. "), btn);
  }
  // 2.99: the order of a long or short list by quality and by the live price (see the results' sort)
  const LIVE_TIER = { ok: 0, none: 1, wait: 1, soft: 2, against: 3, stop: 4, done: 5 };
  function liveOrder(g) {
    const cache = new Map();
    const of = (r) => {
      if (cache.has(r)) return cache.get(r);
      const t = tradeOf(r), q = freshQuote(r.symbol);
      const mk = S.qMarkets[(t || {}).market || r.market || marketOf(r.symbol)] || {};
      const w = t ? againstOf(t, q, mk.open) : null;
      let tier = LIVE_TIER[w ? w.level : "none"];
      if (S.showGone && goneOf(r)) tier = 5;
      let move = 0;
      if (q && q.price !== undefined && q.price !== null && q.prev_close && (!r.signal_date || String(q.date || "").slice(0, 10) > String(r.signal_date).slice(0, 10))) {
        move = (q.price / q.prev_close - 1) * 100 * (g === "short" && !(t && t.sell) ? -1 : 1);      // a sale that waits higher: up is toward it
      }
      const v = { tier: tier, move: move };
      cache.set(r, v);
      return v;
    };
    return { tier: (r) => of(r).tier, move: (r) => of(r).move };
  }
  async function liveTick() {
    if (S.qBusy || !liveAllowed() || idleNow()) return;
    const els = [...document.querySelectorAll("[data-live]")].filter((e) => e.getClientRects().length);
    // 2.93: a warning line of a trade the results' prices do not cover (an alert, the simulator) asks for its own
    const runQ = (S.live && S.run && S.liveFor === S.run.id && S.live.quotes) || {};
    const warns = [...document.querySelectorAll("[data-warn]")].filter((e) => !runQ[e.dataset.warn] && e.parentElement && e.parentElement.getClientRects().length);
    const charts = [...LIVE_CHARTS].filter((c) => c.on()).map((c) => c.symbol);          // 2.121
    if (!els.length && !warns.length && !charts.length) return;
    // 2.96: the ones waiting longest first, so a long list is covered in turns (it always asked for the same first 10)
    const now = Date.now();
    const all = [...new Set(charts.concat(els.map((e) => e.dataset.live), warns.map((e) => e.dataset.warn)))];
    // 2.112: the simulator's live trades every 5 seconds while their market trades, when they fit in one request
    const fast = S.tab === "sim" && all.length <= 10 ? LIVE_FAST_MS : LIVE_OPEN_MS;
    const isDue = (sym) => {
      const q = S.quotes[sym];
      if (!q) return true;
      const m = S.qMarkets[marketOf(sym)] || {};
      return now - q.at >= (m.open ? fast : LIVE_CLOSED_MS);
    };
    const top = new Set([...LIVE_CHARTS].filter((c) => c.big && c.on()).map((c) => c.symbol));        // the chart on the whole screen first
    const due = all.filter(isDue).sort((a, b) => top.has(b) - top.has(a) || ((S.quotes[a] || {}).at || 0) - ((S.quotes[b] || {}).at || 0));
    if (!due.length) return;
    const syms = due.slice(0, 10);
    S.qBusy = true;
    try {
      const res = await api("/api/quotes?s=" + encodeURIComponent(syms.join(",")));
      Object.assign(S.qMarkets, (res && res.markets) || {});
      // "at": when it was asked for; "got": when a price came (an answer without this stock keeps the old price, and its hour)
      for (const sym of syms) {
        const q = ((res && res.quotes) || {})[sym];
        S.quotes[sym] = Object.assign({}, q || S.quotes[sym] || {}, { at: Date.now(), got: q ? Date.now() : (S.quotes[sym] || {}).got });
      }
    } catch (e) {
      for (const sym of syms) S.quotes[sym] = Object.assign({}, S.quotes[sym] || {}, { at: Date.now() });
    } finally { S.qBusy = false; }
    for (const el of document.querySelectorAll("[data-live]")) fillLive(el);
    fillWarns();
    for (const fn of [...LIVE_CHARTS]) fn();
  }
  // a field the user is in, or has changed, keeps its screen from being drawn again under him
  function markFields(root) { for (const i of root.querySelectorAll("input, textarea, select")) i.dataset.v0 = i.type === "checkbox" ? String(i.checked) : i.value; }
  function fieldsBusy(root) {
    if (!root) return false;
    const a = document.activeElement;
    if (a && root.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return true;
    return [...root.querySelectorAll("input, textarea, select")].some((i) => i.dataset.v0 === undefined
      ? i.getClientRects().length > 0                            // opened after the screen was drawn: a form in use
      : (i.type === "checkbox" ? String(i.checked) : i.value) !== i.dataset.v0);
  }
  // 2.52, user: "always when I open the app, a price update of the simulator, as part of its opening".
  // Also on coming back to the app after two minutes, and every minute while the simulator is shown and a
  // market of an active trade there is open (every half hour while none is, to notice the opening).
  async function simFetch() {
    S.simBusy = true;
    try {
      const data = await api("/api/sim/refresh", {});
      S.simAt = Date.now();
      S.simWhen = data.at || null;
      const mo = data.markets_open || {};
      const active = (data.items || []).some((it) => (it.status === "waiting" || it.status === "open") && mo[it.market]);
      S.simNext = Date.now() + (active ? 60000 : 1800000);
      return data;
    } finally { S.simBusy = false; }
  }
  async function simAuto() {
    if (S.simBusy || S.gone) return;
    const root = $("#tab-sim");
    if (S.tab === "sim" && (S.simManual || fieldsBusy(root))) { S.simNext = Date.now() + 10000; return; }
    let data;
    try { data = await simFetch(); } catch (e) { S.simNext = Date.now() + 120000; return; }
    if ((data.wins || []).length) toast(data.wins.join("\n\n"));
    if (S.tab === "sim" && !S.simManual && !fieldsBusy(root)) renderSim(false, data);
  }
  // Final check 2026-12-10: whether Android's WebView reports the app as hidden in the background is not certain
  // (the shell gets web.onPause from 2.56 on, with the next app update). Until then, and as a safety net, the phone
  // fetches nothing after IDLE_MS without a touch; the next touch brings it back at once.
  const IDLE_MS = 600000;
  S.lastTouch = Date.now();
  for (const ev of ["pointerdown", "keydown", "touchstart", "wheel"]) document.addEventListener(ev, () => {
    const idle = Date.now() - S.lastTouch > IDLE_MS;
    S.lastTouch = Date.now();
    if (idle) setTimeout(autoTick, 0);
  }, { passive: true, capture: true });
  const idleNow = () => !!(S.state && S.state.android) && Date.now() - S.lastTouch > IDLE_MS;
  function autoTick() {
    if (document.hidden || S.gone || idleNow()) return;
    liveTick();
    const now = Date.now();
    if (S.tab === "sim" && !S.simBusy && S.simNext && now >= S.simNext) simAuto();
    if (S.tab === "portfolio" && !S.portBusy && S.portNext && now >= S.portNext) {
      if (fieldsBusy($("#tab-portfolio"))) S.portNext = now + 10000;
      else { S.portBusy = true; renderPortfolio(S.portMonth).finally(() => { S.portBusy = false; }); }
    }
  }

  // ------------------------------------------------------------------- charts
  const SVG = "http://www.w3.org/2000/svg";
  function s(tag, attrs) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
    return el;
  }
  function scale(chart, from, w, hgt, pad) {
    const closes = chart.closes.slice(from);
    const lo = Math.min(...closes, chart.resistance), hi = Math.max(...closes, chart.resistance);
    const span = hi - lo || 1;
    const x = (i) => pad.l + (closes.length > 1 ? (i / (closes.length - 1)) * (w - pad.l - pad.r) : 0);
    const y = (v) => pad.t + (1 - (v - lo) / span) * (hgt - pad.t - pad.b);
    return { closes, lo, hi, x, y };
  }
  function linePath(sc) {
    return sc.closes.map((v, i) => (i ? "L" : "M") + sc.x(i).toFixed(1) + " " + sc.y(v).toFixed(1)).join("");
  }
  function niceTicks(lo, hi, want) {
    const span = hi - lo || 1, raw = span / want, pow = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / pow, step = (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * pow, out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
    return out;
  }
  // 2.124: a number on its way to another one: it starts softly, arrives softly and never passes it. c: { v: where it is, d: its
  // speed }; dt: the time since the last frame; sec: about how long the way takes
  function glideTo(c, to, dt, sec) {
    const w = 2 / sec, k = w * dt, e = 1 / (1 + k + 0.48 * k * k + 0.235 * k * k * k), off = c.v - to, q = (c.d + w * off) * dt;
    c.d = (c.d - w * q) * e; c.v = to + (off + q) * e;
    if (off && (off > 0) !== (c.v - to > 0)) { c.v = to; c.d = 0; }
  }
  // a measure that grows or shrinks many times over (a candle ten times higher came in) goes at a steady pace: at most 9% in a
  // sixtieth of a second
  const PACE = 5.2;
  function glideRange(lo, hi, toLo, toHi, dt) {
    const lo0 = lo.v, s0 = hi.v - lo0, s1 = toHi - toLo, most = Math.exp(PACE * dt);
    glideTo(lo, toLo, dt, GLIDE); glideTo(hi, toHi, dt, GLIDE);
    const s2 = hi.v - lo.v;
    if ((s2 <= s0 * most && s2 >= s0 / most) || Math.abs(s0 - s1) < 1e-9 * Math.abs(s1)) return;
    // the price that stands still between the two ranges stays where it is, and the rest opens from it
    const span = s2 > s0 ? s0 * most : s0 / most, v = toLo + (lo0 - toLo) * Math.min(1, Math.max(0, (span - s1) / (s0 - s1)));
    lo.d = (v - lo0) / dt; hi.d = (v + span - lo0 - s0) / dt; lo.v = v; hi.v = v + span;
  }
  function glideScale(c, to, dt) {
    const was = c.v, most = Math.exp(PACE * dt);
    glideTo(c, to, dt, GLIDE);
    const v = Math.min(was * most, Math.max(was / most, c.v));
    if (v !== c.v) { c.v = v; c.d = (v - was) / dt; }
  }
  // 2.124: the range of a chart that is moved sideways. H: the range that is shown; T: what the candles on the screen need (lo0, hi0:
  // with no room around them), its volume and the width of its numbers. On the move the range only opens, and only for a
  // candle that does not fit; when it rests it stays as it is, unless the candles fill less than 60% of it
  const HOLD_FILL = 0.6, GLIDE = 0.15;
  function holdRange(H, T, moving) {
    if (!H) return T;
    const edge = (H.hi - H.lo) * 0.01, out = { lo: H.lo, hi: H.hi, vol: H.vol, r: H.r };
    if (moving || (T.lo0 >= H.lo && T.hi0 <= H.hi && T.hi - T.lo >= HOLD_FILL * (H.hi - H.lo))) {
      if (T.lo0 < H.lo + edge) out.lo = Math.min(H.lo, T.lo);
      if (T.hi0 > H.hi - edge) out.hi = Math.max(H.hi, T.hi);
    } else { out.lo = T.lo; out.hi = T.hi; }
    if (T.vol > H.vol || (!moving && T.vol < HOLD_FILL * H.vol)) out.vol = T.vol;
    if (T.r > H.r || (!moving && T.r < H.r - 12)) out.r = T.r;                            // a letter less in its numbers is not a reason to move everything
    return out;
  }
  function priceFmt(market) {
    return (v) => fmtNum(v, market === "TA" ? (Math.abs(v) >= 100 ? 0 : 1) : 2);
  }
  // one tick per month start (first trading day), spaced at least `gap` apart, with the year shown when it changes
  function dateTicks(dates, x, gap) {
    const out = [];
    let lastX = -1e9, prevYear = null;
    for (let i = 0; i < dates.length; i++) {
      const p = dates[i].split("-"), newMonth = i === 0 || p[1] !== dates[i - 1].split("-")[1];
      if (!newMonth) continue;
      const px = x(i);
      if (px - lastX < gap) continue;
      out.push({ i, x: px, label: p[2] + "/" + p[1], year: p[0] !== prevYear ? p[0] : null });
      prevYear = p[0]; lastX = px;
    }
    return out;
  }
  // Candles or a line, for every chart. The choice is remembered in this browser and is the starting mode of every
  // chart; each big chart also has its own switch.
  function chartMode() {
    if (!S.chartMode) { try { S.chartMode = localStorage.getItem("chartMode") || "candles"; } catch (e) { S.chartMode = "candles"; } }
    return S.chartMode;
  }
  function setChartMode(m) {
    S.chartMode = m;
    try { localStorage.setItem("chartMode", m); } catch (e) { /* the choice lasts until the window closes */ }
  }
  // 2.44, the Fibonacci ruler of a correction (pullback.ruler), and whether its lines are on the chart.
  // 2.121, user 2026-12-22: "in Fibonacci there is no need to mark less than 0.382 (150.45) and more than 0.618 (122.05);
  // if it is inside the range it is a proper correction". Only the range is marked, and the words are his.
  const FIB_RANGE = [[38.2, "0.382"], [50, "0.5"], [61.8, "0.618"]];
  const fibName = (lv) => (FIB_RANGE.find((x) => x[0] === lv) || [])[1];
  const fibIn = (levels) => (levels || []).filter(([lv]) => fibName(lv));                       // of a ruler's levels, those of the range
  // what the ruler says of a correction that gave back ``pct`` of the move (as it is shown, to one digit). The same day:
  // "show 'does not pass Fibonacci' when it is not in the range". It marks; it takes no stock off the recommendations
  function fibSays(pct) {
    const v = Math.round(pct * 10) / 10, shown = fmtNum(v, 1) + "%";
    return v >= 38.2 && v <= 61.8
      ? { ok: true, cls: "up", tag: "פיבונאצ'י " + shown + " · ✓\u00a0תיקון תקין", more: "✓\u00a0תיקון תקין: בתוך הטווח (0.382 עד 0.618)" }
      : { ok: false, cls: "warn", tag: "לא עובר פיבונאצ'י · " + shown,
          more: "לא עובר פיבונאצ'י: התיקון " + (v < 38.2 ? "רדוד ולא הגיע לטווח" : "עמוק ועבר את הטווח") + " (0.382 עד 0.618)" };
  }
  // 2.122: a ruler in words. ``fb``: what the scan or the chart measured - pct: how far back the correction went (null: there
  // is none yet), up: the move is a rise, gone: the correction erased it, nothing is left to measure. A short whose
  // chart already rises (his WDC) has its ruler on that rise, and that is said: it stands against the trade.
  const fibOf = (r) => { const fb = (r.pb || {}).fib; return fb && fb.v === 2 ? fb : null; };        // a scan from before 2.122 measured something else
  const fibAgainst = (fb, side) => side === "short" && !!fb.up && !fb.gone;
  function fibRead(fb, side) {
    if (fb.gone) {
      const what = fb.up ? "התיקון מחק את כל העלייה" : "העלייה מחקה את כל הירידה";
      return { ok: false, cls: "warn", tag: "לא עובר פיבונאצ'י", cell: "לא עובר: " + what,
        more: "לא עובר פיבונאצ'י: " + what + (fb.up ? " (המחיר מתחת לכל השפלים של השנה האחרונה)" : " (המחיר מעל כל השיאים של השנה האחרונה)") };
    }
    if (fb.pct === null || fb.pct === undefined) return { ok: false, cls: "wait", tag: "", cell: "עוד אין תיקון", more: "עוד אין תיקון: המחיר " + (fb.up ? "בשיא" : "בשפל") + " האחרון" };
    const z = fibSays(fb.pct), shown = fmtNum(Math.round(fb.pct * 10) / 10, 1) + "%";
    const out = Object.assign({}, z, { cell: z.ok ? "✓\u00a0תיקון תקין · " + shown : "לא עובר: " + (fb.pct < 38.2 ? "רדוד" : "עמוק") + " · " + shown });
    return fibAgainst(fb, side) ? Object.assign(out, { ok: false, cls: "warn", tag: "הגרף בעלייה, נגד השורט", fits: z.ok }) : out;
  }
  function fibLines() {
    if (S.fibLines === undefined) { try { S.fibLines = localStorage.getItem("fibLines") === "1"; } catch (e) { S.fibLines = false; } }
    return S.fibLines;
  }
  function setFibLines(on) {
    S.fibLines = !!on;
    try { localStorage.setItem("fibLines", on ? "1" : "0"); } catch (e) { /* lasts until the window closes */ }
  }
  // 2.123, user 2026-12-23: "make an option for a full editing of the Fibonacci". What is drawn is his to choose: which levels,
  // in which color, how thick and how far, with which words - one choice for every stock. The two points belong to each
  // stock (loadFibPts). What the ruler says - a proper correction or not - stays on his range, 0.382 to 0.618, on the chart,
  // on the cards and in the scan, whatever is drawn. A level is a share of the move, back from its end: 0 the end, 1 the
  // start, under 0 past the end.
  const FIB_ALL = [-0.618, -0.272, 0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618];
  const FIB_HUES = [["violet", "סגול"], ["blue", "כחול"], ["teal", "טורקיז"], ["green", "ירוק"], ["gold", "זהב"], ["orange", "כתום"], ["red", "אדום"], ["pink", "ורוד"], ["gray", "אפור"]];
  const inFibRange = (x) => x >= 0.382 && x <= 0.618;
  const fibFresh = () => ({ lv: FIB_ALL.map((x) => ({ r: x, on: inFibRange(x), c: "violet" })), w: 2, line: "dash", wide: false, fill: "range", word: "ratio", price: true, diag: true });
  function fibClean(x) {                               // what was kept, checked: anything that can not be read is as usual
    const d = fibFresh();
    if (!x || typeof x !== "object") return d;
    const one = (v, list, or) => (list.includes(v) ? v : or), seen = new Map();
    for (const q of Array.isArray(x.lv) ? x.lv : d.lv) {
      const v = q && typeof q.r === "number" ? Math.round(q.r * 10000) / 10000 + 0 : NaN;
      if (Number.isFinite(v) && v >= -5 && v <= 10 && !seen.has(v) && seen.size < 30) seen.set(v, { r: v, on: q.on === true, c: one(q.c, FIB_HUES.map((h) => h[0]), "violet") });
    }
    for (const v of FIB_ALL) if (!seen.has(v)) seen.set(v, { r: v, on: false, c: "violet" });
    return { lv: [...seen.values()].sort((a, b) => a.r - b.r), w: one(x.w, [1, 2, 3], 2), line: one(x.line, ["dash", "solid", "dot"], "dash"), wide: x.wide === true,
      fill: one(x.fill, ["none", "range", "all"], "range"), word: one(x.word, ["ratio", "pct"], "ratio"), price: x.price !== false, diag: x.diag !== false };
  }
  function fibLook() {
    if (!S.fibLook) { let kept = null; try { kept = JSON.parse(localStorage.getItem("fibLook") || "null"); } catch (e) { kept = null; } S.fibLook = fibClean(kept); }
    return S.fibLook;
  }
  function setFibLook(next) {
    S.fibLook = fibClean(next);
    try { localStorage.setItem("fibLook", JSON.stringify(S.fibLook)); } catch (e) { /* lasts until the window closes */ }
  }
  const fibRatio = (x) => String(Math.round(x * 10000) / 10000).replace("-", "\u2212");
  const fibWord = (x, look) => (look.word === "pct" ? fibRatio(x * 100) + "%" : fibRatio(x));
  // the levels that are drawn, on these two points: {r, v: its price, c: its color}. A price is never under zero
  function fibLevelsOf(P, look) { return look.lv.filter((q) => q.on).map((q) => ({ r: q.r, v: P.b.p - (P.b.p - P.a.p) * q.r, c: q.c })).filter((q) => q.v > 0); }
  function fibShort(fb, side) {
    const z = fibRead(fb, side);
    return z.tag ? h("span", { class: z.ok ? "up" : "warnc", text: z.tag }) : null;
  }
  function fibMineSay(el) {
    const sym = el.getAttribute("data-sym"), P = loadFibPts(sym, null), at = (q) => [num(fmtPrice(q.p, /\.TA$/.test(sym) ? "TA" : "US")), " (" + fmtDate(q.t, true) + ")"];
    el.hidden = !P;
    el.replaceChildren(...(P ? ["בגרף יש מדידה שסימנת ביד: מ-", ...at(P.a), " עד ", ...at(P.b), ". כאן ובסריקה המדידה היא של התוכנה."] : []));
  }
  // the ruler in a stock's details: the range's prices, where the correction stopped, and what was measured
  function fibBox(r) {
    const g = r.group || "long", fb = fibOf(r);
    if (g === "base" || !(r.pb || {}).fib) return null;
    const lines = h("input", { type: "checkbox", checked: fibLines() });
    lines.addEventListener("change", () => { setFibLines(lines.checked); renderResults(); });
    const head = h("h3", { text: "סרגל פיבונאצ'י" }), mine = h("p", { class: "small fib-mine", "data-sym": r.symbol });
    fibMineSay(mine);
    const tick = h("div", {}, h("div", { class: "fibbox-row" }, h("label", { class: "chk small" }, lines, " הצג את הטווח על הגרף"), h("button", { type: "button", class: "btn sm", "data-help": "fib-edit", text: "✎ עריכה על הגרף", onclick: (ev) => { ev.stopPropagation(); openExplorer(r, "fib"); } })), mine);
    if (!fb) return h("div", { class: "card fibbox" }, head,
      h("p", { class: "small", text: "הסריקה הזאת מלפני העדכון. מהסריקה הבאה יופיע כאן הסימון החדש: נמדד מהשפל האחרון עד השיא האחרון. בגרף זה כבר עובד." }), tick);
    const z = fibRead(fb, g), up = fb.up, against = fibAgainst(fb, g), day = (d) => " (" + fmtDate(d, true) + ")";
    if (fb.gone || fb.pct === null) return h("div", { class: "card fibbox" }, head, h("p", { class: "small" }, h("b", { class: fb.gone ? "warnc" : "", text: z.more }), "."), tick);
    const line = (name, price, word, cls) => h("tr", { class: cls || "" }, h("td", {}, num(name)), h("td", {}, num(fmtPrice(price, r.market))), h("td", { class: "small", text: word }));
    const rows = fibIn(fb.levels), body = rows.map(([lv, p]) => line(fibName(lv), p, ""));
    let at = rows.findIndex(([lv]) => lv > fb.pct);                  // where the correction's own line goes
    if (at < 0) at = rows.length;
    body.splice(at, 0, line(fmtNum(fb.pct / 100, 3), fb.back, (up ? "תחתית התיקון" : "שיא התיקון") + " ◀ כאן נעצר", "fibhere"));
    const pct = h("b", { class: "num", text: fmtNum(fb.pct, 1) + "%" });
    return h("div", { class: "card fibbox" }, head,
      against ? h("p", { class: "small" }, h("b", { class: "warnc", text: "הגרף כבר בעלייה, נגד השורט" }), ": השפל האחרון והשיא האחרון גבוהים מהקודמים. לכן נמדדה העלייה האחרונה. הירידה מאז החזירה ", pct, " ממנה",
          z.fits ? ", תיקון תקין של עלייה." : fb.pct < 38.2 ? ", תיקון רדוד." : ", יותר מתיקון תקין.")
        : h("p", { class: "small" }, up ? "התיקון החזיר " : "העלייה בתיקון החזירה ", pct, up ? " מהעלייה האחרונה. " : " מהירידה האחרונה. ", h("b", { class: z.ok ? "up" : "warnc", text: z.more }), "."),
      h("table", { class: "plain fibtable" }, h("thead", {}, h("tr", {}, ["רמה", "מחיר", ""].map((t) => h("th", { scope: "col", text: t })))), h("tbody", {}, ...body)),
      tick,
      h("p", { class: "muted small" }, "ביום הסריקה נמדד " + (up ? "מהשפל האחרון, " : "מהשיא האחרון, "), num(fmtPrice(fb.from, r.market)), day(fb.from_date), up ? ", עד השיא האחרון, " : ", עד השפל האחרון, ", num(fmtPrice(fb.to, r.market)), day(fb.to_date),
        ". בגרף המדידה מתעדכנת עם המחיר. זה סימון בלבד: הסריקה לא מסננת לפיו, אלא אם תפעיל את זה במסך \"מסננים\"."));
  }
  function modeSwitch(mode, onChange) {
    const seg = h("div", { class: "modeseg", role: "group", "aria-label": "סוג הגרף" },
      h("button", { type: "button", class: mode === "candles" ? "on" : "", "data-m": "candles", text: "נרות" }),
      h("button", { type: "button", class: mode === "line" ? "on" : "", "data-m": "line", text: "קו" }));
    seg.addEventListener("click", (ev) => {
      const m = ev.target.getAttribute && ev.target.getAttribute("data-m");
      if (!m) return;
      seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.getAttribute("data-m") === m));
      onChange(m);
    });
    return seg;
  }
  // Draws o/h/l/c as candles (or the closes as a line) into group g. x(i) and y(price) place them.
  const r3 = (v) => Math.round(v * 1000) / 1000, r1 = (v) => Math.round(v * 10) / 10;
  function drawOHLC(g, mode, d, x, y, bw, lineClass) {
    while (g.firstChild) g.removeChild(g.firstChild);
    const n = d.close.length, ok = Array.isArray(d.open) && Array.isArray(d.high) && Array.isArray(d.low) && d.low.length === n && d.open.length === n;
    if (mode === "candles" && ok) {
      // 2.124: one shape of all the wicks and one of all the bodies, for each color, instead of two elements a candle: a
      // chart under a moving finger is drawn again with every frame
      const wick = { up: "", down: "" }, body = { up: "", down: "" }, wide = r3(bw);
      for (let i = 0; i < n; i++) {
        const cls = d.close[i] >= d.open[i] ? "up" : "down", cx = x(i), y1 = y(d.high[i]), y2 = y(d.low[i]);
        const top = y(Math.max(d.open[i], d.close[i])), bh = Math.max(1, y(Math.min(d.open[i], d.close[i])) - top);
        if (!Number.isFinite(cx + y1 + y2 + top + bh)) continue;                      // a day without a price: only it is missing
        wick[cls] += "M" + r3(cx) + " " + r3(y1) + "V" + r3(y2);
        body[cls] += "M" + r3(cx - bw / 2) + " " + r3(top) + "h" + wide + "v" + r3(bh) + "h-" + wide + "z";
      }
      for (const cls of ["up", "down"]) if (wick[cls]) g.append(s("path", { class: "pc-wick " + cls, d: wick[cls], fill: "none" }), s("path", { class: "pc-body " + cls, d: body[cls] }));
    } else {
      g.append(s("path", { class: lineClass || "pc-line", d: d.close.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(""), fill: "none" }));
    }
  }
  // 2.116: the scan's list arrives without each stock's 90 days of candles (they were about 60% of it, and the list
  // holds every stock the scan checked). The small charts on the screen ask for theirs together (one request for
  // all that are drawn), and an opened stock for its own; each arrives once and stays with its row.
  const FULL = { wait: new Map(), timer: null, busy: false };
  function hasChart(r) { return !!(r && r.chart && Array.isArray(r.chart.closes)); }
  function needFull(r) { return !!(r && r.chart && r.chart.lite && r._rid && !hasChart(r)); }
  function ensureFull(r) {
    if (!needFull(r)) return Promise.resolve(r);
    let w = FULL.wait.get(r._rid);
    if (!w) { w = { rows: new Set(), done: [] }; FULL.wait.set(r._rid, w); }
    w.rows.add(r);
    const p = new Promise((ok, no) => w.done.push([ok, no]));
    if (!FULL.timer) FULL.timer = setTimeout(loadFull, 15);
    return p;
  }
  async function loadFull() {
    FULL.timer = null;
    if (FULL.busy) { FULL.timer = setTimeout(loadFull, 60); return; }
    const items = [...FULL.wait.entries()].slice(0, 300);
    if (!items.length) return;
    for (const [rid] of items) FULL.wait.delete(rid);
    FULL.busy = true;
    try {
      const got = (await api("/api/run_rows", { rids: items.map(([rid]) => rid) })).rows || {};
      for (const [rid, w] of items) {
        const full = got[String(rid)];
        if (full && full.chart) {
          for (const r of w.rows) r.chart = full.chart;
          document.querySelectorAll('.spark-wait[data-rid="' + rid + '"]').forEach((el) => el.replaceWith(sparkline(full.chart)));
        }
        w.done.forEach(([ok]) => ok());
      }
    } catch (e) {
      for (const [, w] of items) w.done.forEach(([, no]) => no(e));
    } finally {
      FULL.busy = false;
      if (FULL.wait.size && !FULL.timer) FULL.timer = setTimeout(loadFull, 15);
    }
  }
  // the small chart of a row: drawn now, or a place of the same size that the chart fills when it arrives
  function sparkOf(r) {
    if (!r || !r.chart) return null;
    if (hasChart(r)) return sparkline(r.chart);
    if (!needFull(r)) return null;
    ensureFull(r).catch(() => {});
    return h("span", { class: "spark-wait", "data-rid": String(r._rid), "aria-hidden": "true" });
  }
  // a chart of an opened stock: drawn now, or "loading" until its candles arrive
  function chartOrLoad(r, draw) {
    if (!r || !r.chart) return null;
    if (hasChart(r)) return draw();
    const box = h("div", { class: "chart-wait muted small", text: "טוען את הגרף..." });
    ensureFull(r).then(() => { if (box.isConnected && hasChart(r)) box.replaceWith(draw()); })
      .catch(() => { box.textContent = "הגרף לא נטען. אפשר לפתוח את המניה שוב."; });
    return box;
  }
  function sparkline(chart) {
    const w = 120, hgt = 34, from = Math.max(0, chart.closes.length - 60);
    const sc = scale(chart, from, w, hgt, { l: 2, r: 5, t: 4, b: 4 });
    const svg = s("svg", { class: "spark", width: w, height: hgt, viewBox: "0 0 " + w + " " + hgt, role: "img" });
    const d0 = (chart.dates || [])[from], d1 = (chart.dates || [])[chart.dates ? chart.dates.length - 1 : 0];
    const first = sc.closes[0], last = sc.closes[sc.closes.length - 1], net = first ? (last / first - 1) * 100 : 0;
    const tt = s("title"); tt.textContent = sc.closes.length + (chart.frame === "week" ? " השבועות האחרונים" : " ימי המסחר האחרונים") + (d0 ? " (" + fmtDate(d0) + " עד " + fmtDate(d1) + ")" : "") + ": " + (net >= 0 ? "+" : "") + net.toFixed(1) + "%";
    svg.append(tt);
    svg.setAttribute("aria-label", tt.textContent);
    const b0 = Math.max(0, chart.base_start - from), bi = chart.breakout - from;
    if (bi > 0) svg.append(s("rect", { class: "pc-base", x: sc.x(b0), y: 1, width: Math.max(1, sc.x(bi) - sc.x(b0)), height: hgt - 2 }));
    svg.append(s("line", { class: "pc-res", x1: 2, x2: w - 2, y1: sc.y(chart.resistance), y2: sc.y(chart.resistance) }));
    // Array checks: scans stored by 2.16.0-2.16.2 hold one number in chart.low; they draw as a line, not crash
    const ohlc = Array.isArray(chart.open) && Array.isArray(chart.high) && Array.isArray(chart.low) && chart.open.length === chart.closes.length;
    if (chartMode() === "candles" && ohlc) {
      const d = { open: chart.open.slice(from), high: chart.high.slice(from), low: chart.low.slice(from), close: sc.closes };
      const lo = Math.min(...d.low, chart.resistance), hi = Math.max(...d.high, chart.resistance), span = hi - lo || 1;
      const y = (v) => 4 + (1 - (v - lo) / span) * (hgt - 8);
      const res = svg.querySelector(".pc-res"); if (res) { res.setAttribute("y1", y(chart.resistance)); res.setAttribute("y2", y(chart.resistance)); }
      const g = s("g"); svg.append(g);
      drawOHLC(g, "candles", d, sc.x, y, Math.max(1, (w - 7) / d.close.length * 0.6));
    } else {
      svg.append(s("path", { class: "sp-line " + (net >= 0 ? "up" : "down"), d: linePath(sc), fill: "none" }));
      if (bi >= 0 && bi < sc.closes.length) svg.append(s("circle", { class: "sp-dot", cx: sc.x(bi), cy: sc.y(sc.closes[bi]), r: 3.5 }));
    }
    return svg;
  }

  // A long-term chart on a logarithmic scale, so the straight "main trend" line the filter measures is drawn straight.
  function trendChart(r) {
    const tr = r.trend, ch = tr && tr.chart;
    if (!ch || !ch.closes || ch.closes.length < 2) return null;
    const W = 760, H = 190, pad = { l: 10, r: 74, t: 12, b: 36 }, n = ch.closes.length, dates = ch.dates || [];
    const f = priceFmt(r.market), up = tr.pct >= 0;
    const ohlc = ch.open && ch.high && ch.low && ch.open.length === n;
    const lo = Math.min(...(ohlc ? ch.low : ch.closes)) * 0.97, hi = Math.max(...(ohlc ? ch.high : ch.closes)) * 1.03;
    const ly = (v) => pad.t + (1 - (Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo))) * (H - pad.t - pad.b);
    const x = (i) => pad.l + (n > 1 ? (i / (n - 1)) * (W - pad.l - pad.r) : 0);
    const box = h("div", { class: "chartbox trendbox" },
      h("div", { class: "cap", text: "המגמה הראשית ב-" + tr.years + " השנים שלפני הפריצה: קו המגמה " + (up ? "עלה" : "ירד") + " ב-" + Math.abs(tr.pct).toFixed(0) + "%" + (tr.move_pct != null ? " (מתחילת התקופה עד יום הפריצה: " + (tr.move_pct >= 0 ? "+" : "") + tr.move_pct.toFixed(0) + "%)" : "") + ". הסקאלה לוגריתמית, והקו המקווקו הוא קו המגמה שהמסנן מודד." }));
    const svg = s("svg", { width: "100%", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "גרף מגמה ראשית של " + shownSymbol(r) });
    const ticks = niceTicks(lo, hi, 3);
    for (const v of ticks) {
      svg.append(s("line", { class: "pc-grid", x1: pad.l, x2: W - pad.r, y1: ly(v), y2: ly(v) }));
      const t = s("text", { class: "pc-ylab", x: W - pad.r + 8, y: ly(v) + 4 }); t.textContent = f(v); svg.append(t);
    }
    for (const t of dateTicks(dates, x, 56)) {
      svg.append(s("line", { class: "pc-grid v", x1: t.x, x2: t.x, y1: pad.t, y2: H - pad.b }));
      const edge = t.x < pad.l + 24 ? "start" : "middle";
      const a = s("text", { class: "pc-xlab", x: t.x, y: H - 20, "text-anchor": edge }); a.textContent = t.label; svg.append(a);
      if (t.year) { const yv = s("text", { class: "pc-xyear", x: t.x, y: H - 6, "text-anchor": edge }); yv.textContent = t.year; svg.append(yv); }
    }
    const g = s("g"); svg.append(g);
    const d = { open: ch.open, high: ch.high, low: ch.low, close: ch.closes };
    const bw = Math.max(1.2, Math.min(7, (W - pad.l - pad.r) / n * 0.6));
    drawOHLC(g, ohlc ? chartMode() : "line", d, x, ly, bw);
    if (ohlc) box.append(modeSwitch(chartMode(), (m) => drawOHLC(g, m, d, x, ly, bw)));
    if (ch.fit && ch.fit.length === 2) svg.append(s("line", { class: "pc-fit " + (up ? "up" : "down"), x1: x(0), y1: ly(ch.fit[0]), x2: x(n - 1), y2: ly(ch.fit[1]) }));
    box.append(svg);
    box.append(h("div", { class: "srcline", text: "המחירים אמיתיים מהמקור, בלי החלקה" + (dates.length ? ", מ-" + fmtDate(dates[0]) + " עד " + fmtDate(dates[dates.length - 1]) : "") + (ch.step > 1 ? ". כל נר מכסה " + ch.step + " ימי מסחר" : "") + "." }));
    return box;
  }

  // The main price chart: candles (or a line), price grid, date axis, volume, base, resistance, trade plan, hover details,
  // and a table of the exact numbers so they can be compared with the data source.
  function detailChart(r) {
    const c = r.chart, n = c.closes.length, dates = c.dates || [];
    const hasOHLC = !!(c.open && c.high && c.low && c.open.length === n && c.high.length === n && c.low.length === n);
    const hasVol = !!(c.volume && c.volume.length === n);
    const W = 760, pad = { l: 10, r: 74, t: 24 }, priceBottom = 262, volTop = 274, volBottom = hasVol ? 322 : 262, H = (hasVol ? volBottom : priceBottom) + 44;
    const f = priceFmt(r.market), plan = r.plan || null;
    const highs = hasOHLC ? c.high : c.closes, lows = hasOHLC ? c.low : c.closes;
    let lo = Math.min(...lows, c.resistance), hi = Math.max(...highs, c.resistance);
    if (plan) for (const v of [plan.stop, plan.target]) if (v > 0) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    const margin = (hi - lo) * 0.04 || hi * 0.02; lo -= margin; hi += margin;
    const y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (priceBottom - pad.t);
    const slot = (W - pad.l - pad.r) / n, x = (i) => pad.l + (i + 0.5) * slot;
    const maxVol = hasVol ? Math.max(...c.volume, 1) : 1, vy = (v) => volBottom - (v / maxVol) * (volBottom - volTop);

    let mode = hasOHLC ? chartMode() : "line";
    const box = h("div", { class: "chartbox pricebox" });
    const modeBtns = hasOHLC ? h("div", { class: "modeseg", role: "group", "aria-label": "סוג הגרף" },
      h("button", { type: "button", class: mode === "candles" ? "on" : "", "data-m": "candles", text: "נרות" }), h("button", { type: "button", class: mode === "line" ? "on" : "", "data-m": "line", text: "קו סגירה" })) : null;
    box.append(h("div", { class: "charthead" },
      h("div", { class: "cap", text: "מחיר ב-" + n + " ימי המסחר האחרונים (" + (dates.length ? fmtDate(dates[0]) + " עד " + fmtDate(dates[n - 1]) : "") + "). כל נר הוא יום מסחר." }), modeBtns));
    const svg = s("svg", { width: "100%", viewBox: "0 0 " + W + " " + H, role: "img", "aria-label": "גרף מחיר של " + shownSymbol(r) });

    // grid + price axis
    const special = [];       // [price, kind, word]
    special.push([c.resistance, "res", c.kind === "base" ? "שיא הדשדוש" : c.kind === "pullback" ? (c.side === "short" ? "שפל לפני התיקון" : "שיא לפני התיקון") : "התנגדות"]);
    if (plan) { if (plan.target > 0) special.push([plan.target, "target", "יעד"]); special.push([plan.entry, "entry", "כניסה"]); if (plan.stop > 0) special.push([plan.stop, "stop", "סטופ"]); }
    for (const v of niceTicks(lo, hi, 5)) {
      svg.append(s("line", { class: "pc-grid", x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
      if (special.some((sp) => Math.abs(y(sp[0]) - y(v)) < 12)) continue;
      const t = s("text", { class: "pc-ylab", x: W - pad.r + 8, y: y(v) + 4 }); t.textContent = f(v); svg.append(t);
    }
    for (const t of dateTicks(dates, x, 52)) {
      svg.append(s("line", { class: "pc-grid v", x1: t.x, x2: t.x, y1: pad.t, y2: hasVol ? volBottom : priceBottom }));
      const edge = t.x < pad.l + 24 ? "start" : "middle";
      const a = s("text", { class: "pc-xlab", x: t.x, y: (hasVol ? volBottom : priceBottom) + 16, "text-anchor": edge }); a.textContent = t.label; svg.append(a);
      if (t.year) { const yv = s("text", { class: "pc-xyear", x: t.x, y: (hasVol ? volBottom : priceBottom) + 31, "text-anchor": edge }); yv.textContent = t.year; svg.append(yv); }
    }
    svg.append(s("line", { class: "pc-axis", x1: pad.l, x2: W - pad.r, y1: priceBottom, y2: priceBottom }));

    // base area
    const bi = c.breakout, b0 = Math.max(0, c.base_start);
    if (bi >= 0 && bi < n) {
      svg.append(s("rect", { class: "pc-base", x: x(b0) - slot / 2, y: pad.t, width: Math.max(2, x(bi) - x(b0)), height: priceBottom - pad.t }));
      const bt = s("text", { class: "pc-tag base", x: x(b0) - slot / 2 + 4, y: priceBottom - 6 }); bt.textContent = c.kind === "pullback" ? "תיקון" : "דשדוש"; svg.append(bt);
      if (c.kind === "base") bt.textContent = "דשדוש";
    }
    const series = s("g"); svg.append(series);
    function drawSeries() {
      while (series.firstChild) series.removeChild(series.firstChild);
      if (mode === "candles") {
        const bw = Math.max(1.6, Math.min(9, slot * 0.64));
        for (let i = 0; i < n; i++) {
          const up = c.closes[i] >= c.open[i], cls = up ? "up" : "down";
          series.append(s("line", { class: "pc-wick " + cls, x1: x(i), x2: x(i), y1: y(c.high[i]), y2: y(c.low[i]) }));
          const top = y(Math.max(c.open[i], c.closes[i])), bh = Math.max(1, y(Math.min(c.open[i], c.closes[i])) - top);
          series.append(s("rect", { class: "pc-body " + cls, x: x(i) - bw / 2, y: top, width: bw, height: bh }));
        }
      } else {
        series.append(s("path", { class: "pc-line", d: c.closes.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(""), fill: "none" }));
      }
    }
    drawSeries();
    // 2.70: the exit by the 5-day average - its average, so the evening it closes past it shows on the chart
    if (plan && plan.exit_ma) {
      const nn = plan.exit_ma; let d = "";
      for (let i = nn - 1; i < n; i++) { let sum = 0; for (let j = i - nn + 1; j <= i; j++) sum += c.closes[j]; d += (d ? "L" : "M") + x(i).toFixed(1) + " " + y(sum / nn).toFixed(1); }
      if (d) { svg.append(s("path", { class: "pc-ma5", d: d, fill: "none" }));
        const mt = s("text", { class: "pc-tag ma5", x: pad.l + 4, y: pad.t - 8 }); mt.textContent = "קו מקווקו: ממוצע " + nn + " ימים (היציאה)"; svg.append(mt); }
    }

    // volume
    if (hasVol) {
      const vt = s("text", { class: "pc-tag vol", x: pad.l + 2, y: volTop + 10 }); vt.textContent = "נפח"; svg.append(vt);
      for (let i = 0; i < n; i++) {
        const up = !hasOHLC || c.closes[i] >= c.open[i];
        svg.append(s("rect", { class: "pc-vol " + (up ? "up" : "down") + (i === bi ? " hot" : ""), x: x(i) - Math.max(1, slot * 0.32), y: vy(c.volume[i]), width: Math.max(1.6, slot * 0.64), height: Math.max(0.5, volBottom - vy(c.volume[i])) }));
      }
      svg.append(s("line", { class: "pc-axis", x1: pad.l, x2: W - pad.r, y1: volBottom, y2: volBottom }));
    }

    // resistance, plan lines (words on the left of the line, numbers on the price axis, nudged apart so they never overlap)
    const labels = special.map((sp) => ({ v: sp[0], kind: sp[1], word: sp[2], y: y(sp[0]) })).sort((a, b) => a.y - b.y);
    for (let k = 1; k < labels.length; k++) if (labels[k].y - labels[k - 1].y < 14) labels[k].y = labels[k - 1].y + 14;
    for (const L of labels) {
      svg.append(s("line", { class: "pc-" + L.kind, x1: pad.l, x2: W - pad.r, y1: y(L.v), y2: y(L.v) }));
      const val = s("text", { class: "pc-val " + L.kind, x: W - pad.r + 8, y: L.y + 4 }); val.textContent = f(L.v); svg.append(val);
      const word = s("text", { class: "pc-tag " + L.kind, x: pad.l + 4, y: y(L.v) - 4 }); word.textContent = L.word; svg.append(word);
    }
    if (bi >= 0 && bi < n) {
      svg.append(s("line", { class: "pc-brk", x1: x(bi), x2: x(bi), y1: pad.t - 6, y2: hasVol ? volBottom : priceBottom }));
      const anchor = x(bi) > W * 0.7 ? "end" : "start";
      const bl = s("text", { class: "pc-tag brk", x: x(bi) + (anchor === "end" ? -4 : 4), y: pad.t - 10, "text-anchor": anchor }); bl.textContent = (c.kind === "pullback" || c.kind === "base" ? "היום " : "פריצה ") + fmtDate(dates[bi], true); svg.append(bl);
    }
    // the last close, marked on the axis
    const lastClose = c.closes[n - 1];
    svg.append(s("line", { class: "pc-last", x1: x(n - 1), x2: W - pad.r, y1: y(lastClose), y2: y(lastClose) }));
    const lc = s("text", { class: "pc-lastval", x: W - pad.r + 8, y: y(lastClose) + 4 }); lc.textContent = f(lastClose);
    if (!labels.some((L) => Math.abs(y(L.v) - y(lastClose)) < 10)) svg.append(lc);

    // hover
    const cross = s("line", { class: "pc-cross", y1: pad.t, y2: hasVol ? volBottom : priceBottom, visibility: "hidden" });
    const dot = s("circle", { class: "sp-dot", r: 3.5, visibility: "hidden" });
    svg.append(cross, dot);
    const tip = h("div", { class: "tip rich", hidden: true });
    const hit = s("rect", { x: pad.l, y: 0, width: W - pad.l - pad.r, height: H, fill: "transparent" });
    svg.append(hit);
    function show(i) {
      const px = x(i);
      cross.setAttribute("x1", px); cross.setAttribute("x2", px); cross.setAttribute("visibility", "visible");
      dot.setAttribute("cx", px); dot.setAttribute("cy", y(c.closes[i])); dot.setAttribute("visibility", "visible");
      const prev = i > 0 ? c.closes[i - 1] : null, chg = prev ? (c.closes[i] / prev - 1) * 100 : null;
      const rows = [[(dates[i] ? weekday(dates[i]) + " " + fmtDate(dates[i]) : ""), ""]];
      if (hasOHLC) rows.push(["פתיחה", f(c.open[i])], ["גבוה", f(c.high[i])], ["נמוך", f(c.low[i])]);
      rows.push(["סגירה", f(c.closes[i]) + (chg === null ? "" : "  (" + (chg >= 0 ? "+" : "") + chg.toFixed(1) + "%)")]);
      if (hasVol) rows.push(["נפח", fmtNum(c.volume[i])]);
      tip.replaceChildren(...rows.map((rw, k) => h("div", { class: k ? "trow" : "thead" }, h("span", { text: rw[0] }), rw[1] ? h("b", { text: rw[1] }) : null)));
      const rect = svg.getBoundingClientRect(), outer = box.getBoundingClientRect();
      const left = rect.left - outer.left + (px / W) * rect.width;
      tip.hidden = false;
      const half = tip.offsetWidth / 2;
      tip.style.left = Math.max(half + 4, Math.min(outer.width - half - 4, left)) + "px";
      tip.style.top = (rect.top - outer.top + 8) + "px";
    }
    function move(ev) {
      const rect = svg.getBoundingClientRect(), px = ((ev.clientX - rect.left) / rect.width) * W;
      show(Math.max(0, Math.min(n - 1, Math.floor((px - pad.l) / slot))));
    }
    svg.addEventListener("mousemove", move);
    svg.addEventListener("mouseleave", () => { cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); tip.hidden = true; });
    box.append(svg, tip);

    // legend
    const sw = (cls, text) => h("span", { class: "lg" }, h("i", { class: "sw " + cls }), text);
    box.append(h("div", { class: "legend" },
      hasOHLC ? sw("up", "נר עולה (סגירה מעל הפתיחה)") : null, hasOHLC ? sw("down", "נר יורד") : null,
      sw("base", "אזור הדשדוש"), sw("res", "התנגדות"), sw("brk", "יום הפריצה"),
      plan ? sw("entry", "כניסה") : null, plan ? sw("stop", "סטופ") : null, plan ? sw("target", "יעד") : null));

    // the source and the exact numbers
    const src = c.source ? "מקור הנתונים: " + c.source + ". " : "";
    box.append(h("div", { class: "srcline", text: src + "כל הערכים בגרף הם הנתונים כפי שהתקבלו מהמקור, בלי החלקה וללא ממוצעים (מחירי עבר מותאמים לפיצולי מניה, כמו בגרף רגיל). ביום שבו המקור לא מסר פתיחה, גבוה או נמוך, הם מוצגים לפי מחיר הסגירה. סגירה אחרונה: " + (dates[n - 1] ? fmtDate(dates[n - 1]) : "–") + " ב-" + f(lastClose) + "." }));
    const csv = () => ["date,open,high,low,close,volume"].concat(dates.map((d, i) => [d, hasOHLC ? c.open[i] : "", hasOHLC ? c.high[i] : "", hasOHLC ? c.low[i] : "", c.closes[i], hasVol ? c.volume[i] : ""].join(","))).join("\n");
    const copy = h("button", { type: "button", class: "btn sm", text: "העתק כ-CSV" });
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(csv()); toast("הנתונים הועתקו. אפשר להדביק באקסל."); } catch (e) { toast("ההעתקה נחסמה בדפדפן", true); }
    });
    const head = ["תאריך"].concat(hasOHLC ? ["פתיחה", "גבוה", "נמוך"] : []).concat(["סגירה"]).concat(hasVol ? ["נפח"] : []);
    const tbody = h("tbody", {});
    for (let i = n - 1; i >= 0; i--) {
      tbody.append(h("tr", {}, h("td", { text: fmtDate(dates[i]) }),
        ...(hasOHLC ? [h("td", { text: f(c.open[i]) }), h("td", { text: f(c.high[i]) }), h("td", { text: f(c.low[i]) })] : []),
        h("td", { text: f(c.closes[i]) }), ...(hasVol ? [h("td", { text: fmtNum(c.volume[i]) })] : [])));
    }
    box.append(h("details", { class: "datatable" }, h("summary", { text: "טבלת הנתונים המדויקים להשוואה למקור (" + n + " ימים)" }),
      h("div", { class: "actions", style: "margin:8px 0" }, copy, h("a", { href: tvLink(r), target: "_blank", rel: "noopener", text: "פתח את אותו גרף ב-TradingView להשוואה" })),
      h("div", { class: "tablewrap" }, h("table", { class: "plain" }, h("thead", {}, h("tr", {}, head.map((t) => h("th", { scope: "col", text: t })))), tbody))));

    if (modeBtns) modeBtns.addEventListener("click", (ev) => {
      const m = ev.target.getAttribute && ev.target.getAttribute("data-m");
      if (!m || m === mode) return;
      mode = m; setChartMode(m); drawSeries();
      modeBtns.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.getAttribute("data-m") === m));
    });
    return box;
  }

  // ------------------------------------------------------------------ results
  function tierRule(tiers, tier) {
    const sorted = tiers.slice().sort((a, b) => b.min_score - a.min_score);
    const k = sorted.findIndex((t) => t.id === tier.id);
    if (k === 0) return "ציון " + tier.min_score + " ומעלה";
    return "ציון " + tier.min_score + " עד " + sorted[k - 1].min_score;
  }
  function segs(r) {
    const box = h("div", { class: "segs", role: "img", "aria-label": "פירוט הציון לפי מסננים" });
    for (const f of r.filters) {
      if (!f.weight) continue;
      const seg = h("div", { class: "seg " + f.status, title: f.name + ": " + f.text });
      seg.style.flex = f.weight + " 1 0";
      box.append(seg);
    }
    return box;
  }
  function breakoutCell(r) {
    const ago = r.days_since_breakout;
    const label = ago === 0 ? "ביום המסחר האחרון" : ago === 1 ? "יום מסחר אחד קודם" : "לפני " + ago + " ימי מסחר";
    return [num(fmtDate(r.breakout_date, true)), h("div", { class: "muted small", text: label })];
  }
  // ------------------------------------------------------------ good news and the coming report (2.26)
  async function loadNews() {
    try { S.news = await api("/api/news"); } catch (e) { S.news = { stocks: [] }; }
    S.newsMap = Object.fromEntries(((S.news || {}).stocks || []).map((x) => [x.symbol, x]));
  }
  function daysUntil(iso) {
    if (!iso) return null;
    const t = Date.parse(iso + "T12:00:00"), now = new Date();
    return Math.round((t - new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime()) / 864e5);
  }
  function earningsWarnDays() { return Number(((S.state.settings || {}).safety || {}).earnings_warn_days) || 7; }
  // 2.75 (user: "every stock shown: clearly, nicely and exactly, its sector and its stock group")
  function stockMeta(r, cls) {
    if (!r || (!r.sector_label && !r.group_label)) return null;
    const unknown = r.sector_label === "לא ידוע";
    return h("span", { class: "stockmeta" + (cls ? " " + cls : "") },
      r.sector_label ? h("span", { class: "smeta sec" + (unknown ? " unknown" : ""), title: unknown ? "הענף של המניה עוד לא ידוע: הוא נקרא מהמקורות בסריקות הבאות" : "ענף", text: (unknown ? "ענף לא ידוע" : r.sector_label) }) : null,
      r.group_label ? h("span", { class: "smeta grp", title: "קבוצת מניות", text: r.group_label }) : null);
  }
  function newsTags(r) {
    const out = [], n = (S.newsMap || {})[r.symbol];
    // 2.106: the trade's own news, which moved its score (good or bad, with the points)
    if (r.news && r.news.kind !== "info") out.push(h("span", { class: "tag " + (r.news.kind === "bad" ? "badnews" : "goodnews"), "data-help": "news-score",
      "data-say": r.news.label + ": " + (r.news.points > 0 ? "+" : "") + r.news.points + " בציון. הכותרות בכרטיס הפתוח, למטה.",
      title: ((r.news.items || [])[0] || {}).headline || "", text: (r.news.kind === "bad" ? "📰 " : "📰 ") + r.news.label.replace(/^חדשות (רעות|טובות)( לאחרונה| נגד השורט| תומכות בשורט)?: /, r.news.kind === "bad" ? "רע: " : "טוב: ") + " (" + (r.news.points > 0 ? "+" : "") + r.news.points + ")" }));
    else if (n) out.push(h("span", { class: "tag goodnews", title: n.good[0].headline, text: n.earnings_recent ? "📈 דוח טוב" : "📰 חדשות טובות" }));
    const d = daysUntil(r.next_earnings_date);
    if (d !== null && d >= 0 && d <= earningsWarnDays()) out.push(h("span", { class: "tag earnsoon", title: "הדוח הבא: " + fmtDate(r.next_earnings_date) + ". ביום הדוח המחיר יכול לקפוץ או לרדת בפער, והסטופ לא מגן מפני פער.", text: "📅 דוח " + (d === 0 ? "היום" : d === 1 ? "מחר" : "בעוד " + d + " ימים") }));
    return out;
  }
  const NEWS_CATS = { earnings: "דוח טוב", analysts: "אנליסטים", deals: "עסקה / הסכם" };
  const BAD_CATS = { earnings: "דוח חלש", analysts: "הורדת המלצה", offering: "הנפקה / דילול", legal: "תביעה / חקירה / רגולציה", other: "ידיעה שלילית" };   // 2.106
  function headlineItem(it, good) {
    const cat = good ? NEWS_CATS[it.cat] : BAD_CATS[it.cat];
    // 2.107: who classified it, and whether the price answered it
    const by = it.by === "av" ? " · ציון סנטימנט " + (it.sent > 0 ? "+" : "") + it.sent : "";
    const mv = it.move ? "המחיר הגיב: " + (it.move.pct > 0 ? "+" : "") + it.move.pct + "% ב-" + fmtDate(it.move.date, true) + ", מחזור פי " + it.move.vol_x
      : it.move === null ? "המחיר לא הגיב בחדות, לא נספרה בציון" : "";
    return h("li", { class: good ? "pass" : "fail" }, h("span", { class: "ic", text: good ? "✓" : "✕" }),
      h("div", {}, h("div", { class: "fname" }, webUrl(it.url) ? h("a", { href: webUrl(it.url), target: "_blank", rel: "noopener noreferrer", class: "ltr", text: it.headline }) : h("span", { class: "ltr", text: it.headline })),
        h("div", { class: "ftext", text: (cat ? cat + " · " : "") + fmtStamp(it.at) + (it.source ? " · " + it.source : "") + by }),
        mv ? h("div", { class: "ftext " + (it.move ? "" : "muted"), text: mv }) : null), h("span", {}));
  }
  function newsBox(r) {
    const n = (S.newsMap || {})[r.symbol];
    const d = daysUntil(r.next_earnings_date);
    const parts = [];
    if (r.next_earnings_date) parts.push(h("p", { class: d !== null && d >= 0 && d <= earningsWarnDays() ? "banner warn" : "muted small" },
      h("span", { text: "📅 הדוח הבא: " + fmtDate(r.next_earnings_date) + (d !== null && d >= 0 ? " (" + (d === 0 ? "היום" : d === 1 ? "מחר" : "בעוד " + d + " ימים") + ")" : "") + "." })));
    if (r.news && (r.news.items || []).length) {         // 2.106: the headlines that moved the score
      parts.push(helpOn(h("h3", { text: "📰 חדשות בתקופת העסקה: " + (r.news.points > 0 ? "+" : "") + r.news.points + " בציון" }), "news-score"),
        h("p", { class: "muted small", text: r.news.label + ". " + (r.news.by === "av" ? "הסיווג של Alpha Vantage, שקורא את הכתבה." : "הסיווג לפי מילים בכותרת (באנגלית), ולכן כדאי לקרוא את הכותרת עצמה.") + " נספרת רק כותרת שהמחיר הגיב אליה." }),
        h("ul", { class: "flist" }, r.news.items.map((it) => headlineItem(it, it.kind === "good"))));
    }
    if (n && !r.news) {
      parts.push(h("h3", { text: "חדשות טובות ב-" + ((S.news || {}).days || 7) + " הימים האחרונים" }), h("ul", { class: "flist" }, n.good.map((it) => headlineItem(it, true))));
      if ((n.bad || []).length) parts.push(h("h3", { text: "וגם חדשות פחות טובות" }), h("ul", { class: "flist" }, n.bad.map((it) => headlineItem(it, false))));
    }
    return parts.length ? h("div", { class: "card newsbox" }, ...parts) : null;
  }
  function row(r, cols) {
    const key = r.symbol;
    const q = liveQuote(r);
    const nowPct = q && r.resistance ? (q.price / r.resistance - 1) * 100 : r.now_pct;
    const tr = h("tr", { class: "row" + (S.open.has(key) ? " open" : ""), tabindex: "0", "aria-expanded": S.open.has(key) ? "true" : "false" },
      h("td", { class: "sym" }, selBox("res", r.symbol, r.symbol),
        h("span", { class: "tick ltr", text: shownSymbol(r) }),
        r.market === "TA" ? h("span", { class: "tag", text: "ת״א" }) : null,
        r.verified && r.verified.status !== "unverified" ? h("span", { class: "tag ver ver-" + r.verified.status, title: r.verified.text, text: r.verified.status === "ok" ? "✓ אומת" : "⚠ מחיר לא תואם" }) : null,
        ...(r.indices || []).map((id) => h("span", { class: "tag idx idx-" + id, title: "חלק ממדד " + (INDEX_LABELS[id] || id), text: INDEX_LABELS[id] || id })),
        r.is_new ? h("span", { class: "tag new", text: "חדש" }) : null,
        r.earnings ? h("span", { class: "tag earn", title: "דוח כספי פורסם סמוך לפריצה, ולכן הווליום עשוי לנבוע ממנו", text: "דוחות" }) : null,
        ...newsTags(r),
        r.name ? h("span", { class: "name", text: r.name }) : null, stockMeta(r, "block"), S.open.has(key) ? null : warnEl(r)),
      h("td", {}, h("div", { class: "score" }, h("span", { class: "val num", text: shownScore(r.score) }), segs(r))),
      h("td", {}, breakoutCell(r)),
      h("td", { class: "c-close" }, num(fmtPrice(r.close, r.market))),
      h("td", { class: "c-res" }, num(fmtPrice(r.resistance, r.market))),
      h("td", {}, num(fmtSigned(nowPct), nowPct < 0 ? "neg" : ""),
        q ? h("div", { class: "muted small" }, num(fmtPrice(q.price, r.market))) : null),
      h("td", {}, r.vol_ratio === null || r.vol_ratio === undefined ? "–" : ["פי ", num(fmtNum(r.vol_ratio, 1))]),
      h("td", { class: "c-drop" }, r.drop === null || r.drop === undefined ? "–" : num(fmtNum(r.drop, 0) + "%")),
      h("td", { class: "c-base" }, num(String(r.base_days)), " ימים", h("div", { class: "muted small" }, "גובה ", num(fmtNum(r.base_height, 1) + "%"))),
      h("td", { class: "c-spark" }, sparkOf(r)));
    const toggle = () => { if (S.open.has(key)) S.open.delete(key); else S.open.add(key); renderResults(); };
    tr.addEventListener("click", toggle);
    tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); } });
    const out = [tr];
    if (S.open.has(key)) out.push(h("tr", { class: "detail" }, h("td", { colspan: String(cols) }, detail(r))));
    return out;
  }
  function detail(r, opt) {
    const credit = ((S.run || {}).summary || {}).near_credit;
    const nearCredit = credit === undefined ? S.state.filters.near_credit : credit;
    const icons = { pass: "✓", near: "", fail: "✕", na: "–" };
    const list = h("ul", { class: "flist" });
    for (const f of r.filters) {
      let pts;
      if (f.status === "na") pts = "לא נכלל בציון";
      else if (!f.weight) pts = f.required ? "תנאי חובה" : "בלי משקל";
      else {
        const got = f.status === "pass" ? f.weight : f.status === "near" ? f.weight * nearCredit : 0;
        pts = fmtNum(got, got % 1 ? 1 : 0) + " מתוך " + fmtNum(f.weight, f.weight % 1 ? 1 : 0) + " נק׳" + (f.required ? ", חובה" : "");
      }
      const state = { pass: "עבר", near: "כמעט", fail: "לא עבר", na: "אין נתון" }[f.status];
      list.append(h("li", { class: f.status },
        h("span", { class: "ic", title: state, text: icons[f.status] }),
        h("div", {}, h("div", { class: "fname", text: f.name + (f.status === "near" ? " (כמעט)" : "") }), h("div", { class: "ftext", text: f.text })),
        h("span", { class: "pts", text: pts })));
    }
    const fact = (label, value) => h("div", {}, h("span", { class: "muted", text: label }), h("b", {}, value));
    const fu = r.fundamentals || {};
    const facts = h("div", { class: "facts-grid" },
      fact("השיא לפני הירידה", num(fmtPrice(r.peak, r.market))),
      fact("נגיעות נפרדות בהתנגדות", num(String(r.tests))),
      fact("ווליום בדשדוש מול הרגיל", r.base_vol_ratio === null || r.base_vol_ratio === undefined ? "–" : ["פי ", num(fmtNum(r.base_vol_ratio, 2))]),
      fact("מחזור יומי ממוצע", [num(fmtBig(r.turnover)), " ", r.market === "TA" ? "₪" : "$"]),
      r.sector_label || r.sector ? fact("ענף", r.sector_label && r.sector_label !== "לא ידוע" ? r.sector_label : r.sector || "לא ידוע") : null,
      r.group_label ? fact("קבוצת מניות", r.group_label) : null,
      ...backingFacts(r, fact),
      fu.market_cap !== undefined ? fact("שווי שוק", num(fmtBig(fu.market_cap))) : null,
      fu.pe !== undefined ? fact("מכפיל רווח", num(fmtNum(fu.pe, 1))) : null,
      fu.revenue_growth !== undefined ? fact("צמיחה בהכנסות", num(fmtSigned(fu.revenue_growth))) : null,
      fu.profit_margin !== undefined ? fact("שולי רווח נקי", num(fmtSigned(fu.profit_margin))) : null,
      fu.debt_to_equity !== undefined ? fact("חוב חלקי הון", ["פי ", num(fmtNum(fu.debt_to_equity, 2))]) : null,
      r.last_earnings_date ? fact("דוח אחרון", num(fmtDate(r.last_earnings_date))) : null,
      r.next_earnings_date ? fact("הדוח הבא", num(fmtDate(r.next_earnings_date))) : null);
    const links = h("div", { class: "links" },
      h("a", { href: tvLink(r), target: "_blank", rel: "noopener", text: "פתח גרף ב-TradingView" }),
      h("a", { href: yahooLink(r), target: "_blank", rel: "noopener", text: "פתח ב-Yahoo Finance" }),
      h("a", { href: "#", text: "הוסף לרשימת המעקב", onclick: async (ev) => { ev.preventDefault(); const res = await api("/api/watch/add", { symbols: r.symbol }); S.watch = res.items; toast(res.added.length ? r.symbol + " נוספה לרשימת המעקב." : "המניה כבר ברשימת המעקב."); } }),
      h("a", { href: "#", text: "הוסף לתיק שלי", onclick: (ev) => { ev.preventDefault(); S.prefill = r; showTab("portfolio"); } }));
    // The chart is where the trading happens, so the link to it is the first thing in the panel, not the last.
    const tvTop = h("div", { class: "tvbar" },
      h("a", { class: "btn primary tvbtn", href: tvLink(r), target: "_blank", rel: "noopener" },
        h("span", { text: "פתח את " + shownSymbol(r) + " ב-TradingView" })),
      ...researchButtons(r), explorerButton(r));
    return h("div", {}, (opt || {}).noLive ? null : liveLine(r.symbol, r.market, { price: r.last_close, date: r.date || r.signal_date }),
      tvTop, newsBox(r), cautionBox(r), planBox(r), whyBox(r),
      h("div", { class: "detail-grid" },
        h("div", {}, h("h3", { text: "איך המניה עומדת בכל מסנן" }), list),
        h("div", {}, chartOrLoad(r, () => detailChart(r)), trendChart(r), facts, links)));
  }
  // Did the breakout have company in its index and its sector. Information only: it does not move the score.
  function backingFacts(r, fact) {
    const b = r.backing;
    if (!b) return [];
    const line = (g, what) => (!g || g.up === null || g.up === undefined) ? null
      : fact("גיבוי מ" + what + " (" + g.name + ", " + g.n + " מניות)", [num(fmtNum(g.up, 0) + "%"), " עלו ביום הפריצה, ", num(fmtNum(g.trend, 0) + "%"), " מעל ממוצע 20 יום"]);
    return [line(b.index, "המדד"), line(b.sector, "הסקטור")].filter(Boolean);
  }
  function cautionBox(r) {
    const items = r.caution || [];
    if (!items.length && !r.demoted_from) return null;
    const box = h("ul", { class: "cautions" });
    if (r.demoted_from) {
      const names = Object.fromEntries((S.state.filters.tiers || []).map((t) => [t.id, t.name]));
      box.append(h("li", { text: "הורדה דרגה: מ\"" + (names[r.demoted_from] || r.demoted_from) + "\" כי השוק כולו חלש כרגע." }));
    }
    for (const c of items) box.append(h("li", { text: c.text }));
    return h("div", { class: "caution-box" }, h("b", { text: "שים לב" }), box);
  }
  const VALIDATION_NOTE = "מה נבדק: על 15 שנה (2011 עד 2025) מניות שנכנסו לתוצאות הצליחו יותר מאלה שלא. במבחן נפרד על התקופה האחרונה (מאי 2025 עד נובמבר 2026) היתרון היה באותו כיוון אבל לא הוכח סטטיסטית. שמות הרמות מתארים התאמה למסננים, לא הבטחה לתוצאה.";
  function planBox(r) {
    const p = r.plan;
    if (!p) return null;
    if (p.formula_id) return fmPlanBox(r);
    const cell = (label, value, cls) => h("div", { class: "pcell " + (cls || "") }, h("span", { class: "muted", text: label }), h("b", {}, value));
    const higher = sellsHigher(p);                 // 2.126: sold only over the close, in the next session alone
    const nextDay = higher ? addTradingDays(r.signal_date, 1, r.market) : null;
    return h("div", { class: "plan" },
      h("h3", { text: p.early ? "הצעת עסקה מוקדמת לשורט (1:1)" : p.engine ? "תוכנית עסקה: " + ((ENGINE_NAME[p.side === "short" ? "short" : "long"] || {})[p.engine] || p.engine) : "תוכנית עסקה מוצעת" }),
      h("div", { class: "plan-grid" },
        higher ? cell("מכירה בחסר, רק במחיר הזה או גבוה יותר", [num(fmtPrice(p.limit, r.market)), " ", h("span", { class: "muted small" }, "(", num("+" + fmtNum(p.over_pct, 1) + "%"), " מהסגירה)")])
          : cell(p.side === "short" ? "מכירה בחסר (סגירה אחרונה)" : "כניסה (סגירה אחרונה)", num(fmtPrice(p.entry, r.market))),
        higher ? cell("תוקף הפקודה", nextDay ? ["רק ביום המסחר הבא, ", num(fmtDate(nextDay, true))] : "רק ביום המסחר הבא") : null,
        cell(p.side === "short" ? "סטופ: יציאה אם עולה ל-" : "סטופ: יציאה אם יורד ל-", [num(fmtPrice(p.stop, r.market)), " ", h("span", { class: "muted num", text: "(" + (p.side === "short" ? "+" : "−") + fmtNum(p.risk_pct, 1) + "%)" })], "stop"),
        p.exit_ma ? cell("יציאה", maExitWords(p), "goal")
          : cell("יעד", [num(fmtPrice(p.target, r.market)), " ", h("span", { class: "muted num", text: "(" + (p.side === "short" ? "−" : "+") + fmtNum(p.reward_pct, 1) + "%)" })], "goal"),
        p.exit_ma ? cell("סיכון מול רווח", "אין יעד: הרווח לא מוגבל מראש") : cell("סיכון מול רווח", "1 : " + fmtNum(p.reward_r, 1)),
        cell("גודל פוזיציה לסיכון של " + fmtNum(p.risk_per_trade_pct || 1, (p.risk_per_trade_pct || 1) % 1 ? 1 : 0) + "% מההון", "עד " + fmtNum(p.size_pct, 0) + "% מההון")),
      h("details", { class: "more" }, h("summary", { text: higher ? "למה המחיר הזה, הסטופ הזה, ואיך יוצאים?" : p.exit_ma ? "למה הסטופ כאן, ואיך יוצאים?" : "למה הסטופ והיעד כאן?" }), p.engine === "spike" ? h("p", { class: "hint" }, ...richText(spikeWhy(r))) : h("p", { class: "hint", text: p.exit_ma ? maExitWhy(p)
        : p.engine ? engineWhy(p, isWeek(r))
        : p.side === "short"
        ? "עסקת שורט: מוכרים בחסר עכשיו וקונים בחזרה מאוחר יותר. הסטופ בדיוק בשיא התיקון כלפי מעלה; היעד רחוק מהלימיט בדיוק כמו הסטופ, 1:1. בשורט ההפסד בפער פתיחה מעל הסטופ יכול להיות גדול, והברוקר גובה עמלת השאלה על המניות. זו הצעת חישוב ולא ייעוץ השקעות. התנאים האלה עוד לא נבדקו על נתוני עבר."
        : p.stop_basis === "correction_low"
        ? (p.stop_pad ? "הסטופ חצי ATR מתחת לתחתית התיקון האחרון (לפי המסננים שלך)." : "הסטופ בדיוק בתחתית התיקון האחרון (הנקודה הנמוכה ביותר בזנב).")
          + (p.reward_r && p.reward_r !== 1 ? " היעד רחוק מהלימיט פי " + fmtNum(p.reward_r, 1) + " מהסטופ (לפי המסננים שלך)." : " היעד רחוק מהלימיט בדיוק כמו הסטופ, 1:1, כך שבכל מחיר ביצוע עד הלימיט הרווח ביעד לפחות שווה להפסד בסטופ.")
          + " זו הצעת חישוב ולא ייעוץ השקעות."
        : (p.stop_above_level
        ? "הפריצה הייתה חדה, ולכן הסטופ נקבע לפי ההפסד המרבי שהוגדר (" + fmtNum(p.risk_pct, 1) + "%) והוא נמצא מעל רמת ההתנגדות שנפרצה. המחיר יכול לפגוע בסטופ עוד לפני שהוא חוזר להתנגדות."
        : p.stop_basis === "max_risk" ? "הסטופ נקבע לפי ההפסד המרבי שהוגדר (" + fmtNum(p.risk_pct, 1) + "%), מתחת לרמת ההתנגדות שנפרצה."
        : p.stop_basis === "min_risk" ? "המחיר קרוב מאוד להתנגדות שנפרצה, ולכן הסטופ הורחק למרחק המינימלי שהוגדר (" + fmtNum(p.risk_pct, 1) + "%) מתחתיה."
        : "הסטופ מתחת לרמת ההתנגדות שנפרצה: אם המחיר חוזר אליה, הפריצה נכשלה.") + " זו הצעת חישוב ולא ייעוץ השקעות." }),
      p.stop_basis === "correction_low" || p.side === "short" || p.engine ? null : h("p", { class: "hint", text: VALIDATION_NOTE })),
      simOpenButton(r), tvTradeButton({ symbol: r.symbol, market: r.market, side: p.side || "long", limit: p.limit || p.entry * (p.side === "short" ? 0.99 : 1.01),
        stop: p.stop, target: p.target, exit_ma: p.exit_ma || null, valid_days: p.valid_days || 2, max_days: p.max_days || 30, shares: sizing(r).shares || null, early: !!p.early,
        over_pct: higher ? p.over_pct : null,
        signal_date: r.signal_date || (((r.chart || {}).dates || []).slice(-1)[0]), sector: r.sector || null, earnings: r.next_earnings_date || null }),
      sizeBox(r), h("details", { class: "more bg-wrap" }, h("summary", { text: "איך לבצע את זה בברוקר שלך, צעד אחר צעד" }),
        brokerGuide({ market: r.market, side: p.side || "long", limit: p.limit || p.entry * (p.side === "short" ? 0.99 : 1.01), stop: p.stop, target: p.target,
          over_pct: higher ? p.over_pct : null, exit_ma: p.exit_ma || null, valid_days: p.valid_days || 2, max_days: p.max_days || 30, shares: sizing(r).shares || null,
          signal_date: r.signal_date || (((r.chart || {}).dates || []).slice(-1)[0]) })));
  }
  // 2.79: why the stop and the target of a plan of one of the new engines are where they are
  function engineWhy(p, week) {
    const sh = p.side === "short", side = sh ? "short" : "long";
    const pad = engineNum(p.engine, side, "stop_atr", week), most = engineNum(p.engine, side, "max_risk_pct", week);
    const line = { breakout: sh ? "קו התמיכה שנשבר" : "קו ההתנגדות שנפרץ", bounce: sh ? "קו ההתנגדות שהמחיר נדחה ממנו" : "קו התמיכה שהמחיר קפץ ממנו",
      retest: sh ? "התמיכה שנשברה וחזרה להיבדק מלמטה" : "ההתנגדות שנפרצה וחזרה להיבדק כתמיכה" }[p.engine] || "הקו";
    return "הסטופ " + (pad ? (pad === 0.5 ? "חצי" : fmtNum(pad, 1)) + " ATR (התנודה ה" + (week ? "שבועית" : "יומית") + " הרגילה) " : "") + (sh ? "מעל " : "מתחת ל") + line +
      ": אם המחיר חוזר מעבר לקו, הרעיון נכשל. היעד רחוק מהכניסה פי " + fmtNum(p.reward_r || 2, 1) + " מהסטופ. " +
      (most ? "עסקה שהסטופ שלה רחוק יותר מ-" + fmtNum(most, 0) + "% לא מוצעת. " : "") +
      (week && !sh ? "עסקה מהגרף השבועי יכולה להישאר פתוחה עד " + (p.max_days || 120) + " ימי מסחר. " : "") +
      (sh ? "בשורט ההפסד בפער פתיחה מעל הסטופ יכול להיות גדול, והברוקר גובה עמלת השאלה. " : "") +
      "התוצאות של כל מנוע נרשמות בנפרד בלוח התוצאות. זו הצעת חישוב ולא ייעוץ השקעות.";
  }
  // 2.126: one number of an engine as the person set it (or its default), of one chart
  function engineNum(engine, side, key, week) {
    const all = (S.state.engine_params_by || {})[week ? "week" : "day"] || S.state.engine_params || {};
    const row = (all[engine] || []).find((x) => x.key === key);
    const e = ((S.state || {}).settings || {}).engines || {};
    const [long, short] = week ? ["params_week", "params_short_week"] : ["params", "params_short"];
    const from = side === "short" && e[short] && typeof e[short] === "object" ? e[short] : e[long] || {};
    const v = (from[engine] || {})[key];
    return v !== undefined && v !== null && v !== "" ? Number(v) : row ? Number(row.default) : null;
  }
  // 2.126: the short that is sold only higher: why this price, this stop and this way out, and how it did in the past
  function spikeTested() {
    const t = (S.state || {}).spike_tested;
    return t ? "בבדיקה על השנתיים האחרונות, עם ההגדרות הרגילות: " + t.n + " עסקאות ב-" + t.days + " ימים כאלה, " + t.won + "% ברווח, בממוצע " + rSigned(t.avg_r) + " לעסקה אחרי עלויות (בלי עמלת השאלה). תוצאות העבר לא מבטיחות את העתיד. " : "";
  }
  function spikeWhy(r) {
    const p = r.plan, lim = engineNum("spike", "short", "limit_atr"), st = engineNum("spike", "short", "stop_atr");
    return "המניה חלשה וזינקה כמה ימים ברצף, ביום שבו הרבה מניות כאלה זינקו יחד. לא מוכרים במחיר של עכשיו: הפקודה מחכה " + (lim ? fmtNum(lim, 2) + " ATR (התנודה היומית הרגילה) " : "") +
      "מעל הסגירה, ליום המסחר הבא בלבד. אם המחיר לא מגיע לשם, אין עסקה ולא רודפים אחריו. הסטופ " + fmtNum(st, 2) + " ATR מעל מחיר המכירה. אין יעד: בערב הראשון שבו המניה נסגרת מתחת לממוצע של " + (p.exit_ma || 5) +
      " ימים קונים בחזרה בפתיחה של מחר, ולכל היותר אחרי " + (p.max_days || 10) + " ימי מסחר. " + spikeTested() +
      "בשורט ההפסד בפער פתיחה מעל הסטופ יכול להיות גדול, הברוקר גובה עמלת השאלה, ולא תמיד יש לו את המניה להשאיל. זו הצעת חישוב ולא ייעוץ השקעות.";
  }
  // 2.71: the plan of a formula of the discovery engine - exactly the orders the engine measured
  function fmHoldWords(p, short) {
    const sh = short === undefined ? p.side === "short" : short;
    return (sh ? "קנייה בחזרה" : "מכירה") + " בסגירה של היום ה-" + p.exit_hold + " בעסקה";
  }
  function fmPlanBox(r) {
    const p = r.plan, fm = r.formula || {}, short = p.side === "short";
    const cell = (label, value, cls) => h("div", { class: "pcell " + (cls || "") }, h("span", { class: "muted", text: label }), h("b", {}, value));
    const hold = !!p.exit_hold;
    const why = hold
      ? "כך הנוסחה נמדדה במנוע הגילוי: " + (short ? "מכירה בחסר בלימיט 1% מתחת לסגירה" : "קנייה בלימיט 1% מעל הסגירה") + ", בתוקף " + (p.valid_days || 2) + " ימי מסחר, ו" + fmHoldWords(p) +
        " (יום הכניסה הוא היום הראשון). בלי סטופ ובלי יעד. גודל הפוזיציה מחושב כאילו הסיכון הוא תנועה של 1.5 ATR (" + fmtPrice(1.5 * p.atr, r.market) + "), כי אין סטופ. " +
        (short ? "בשורט בלי סטופ ההפסד לא מוגבל. " : "") + "זו הצעת חישוב ולא ייעוץ השקעות."
      : "כך הנוסחה נמדדה במנוע הגילוי: הסטופ במרחק 1.5 ATR (התנודה היומית הממוצעת) מהסגירה, והיעד במרחק " + fmtNum(p.reward_r, 0) + " פעמים זה מהצד השני, עד " + (p.max_days || 20) +
        " ימי מסחר. " + (short ? "מכירה בחסר בלימיט 1% מתחת לסגירה" : "קנייה בלימיט 1% מעל הסגירה") + ", בתוקף " + (p.valid_days || 2) + " ימי מסחר. זו הצעת חישוב ולא ייעוץ השקעות.";
    const nw = fm.newer || {};
    return h("div", { class: "plan", "data-help": "fm-plan" },
      h("h3", { text: "תוכנית עסקה של הנוסחה" }),
      h("p", { class: "small" }, h("b", { text: (short ? "שורט: " : "לונג: ") + (fm.label || "") }), h("span", { class: "muted", text: " · " + (fm.exit_label || "") }),
        nw.n ? h("span", { class: "muted" }, " · בבדיקה בשנים החדשות: ", num(String(nw.n)), " עסקאות, ", num(dsPct(nw.avg)), " לעסקה אחרי עלויות") : null),
      h("div", { class: "plan-grid" },
        cell(short ? "מכירה בחסר: לימיט" : "כניסה: לימיט עד", [num(fmtPrice(p.limit, r.market)), " ", h("span", { class: "muted small", text: "(סגירה " + fmtPrice(p.entry, r.market) + ")" })]),
        hold ? cell("סטופ", "בלי סטופ, כמו שנבדקה", "stop")
          : cell(short ? "סטופ: יציאה אם עולה ל-" : "סטופ: יציאה אם יורד ל-", [num(fmtPrice(p.stop, r.market)), " ", h("span", { class: "muted num", text: "(" + (short ? "+" : "−") + fmtNum(p.risk_pct, 1) + "%)" })], "stop"),
        hold ? cell("יציאה", fmHoldWords(p), "goal")
          : cell("יעד", [num(fmtPrice(p.target, r.market)), " ", h("span", { class: "muted num", text: "(" + (short ? "−" : "+") + fmtNum(p.reward_pct, 1) + "%)" })], "goal"),
        cell("גודל פוזיציה" + (hold ? " (לפי 1.5 ATR)" : "") + " לסיכון של " + fmtNum(p.risk_per_trade_pct || 1, (p.risk_per_trade_pct || 1) % 1 ? 1 : 0) + "% מההון", "עד " + fmtNum(p.size_pct, 0) + "% מההון")),
      h("details", { class: "more" }, h("summary", { text: "למה כאן, ואיך יוצאים?" }), h("p", { class: "hint", text: why })),
      simOpenButton(r),
      hold ? null : tvTradeButton({ symbol: r.symbol, market: r.market, side: p.side || "long", limit: p.limit, stop: p.stop, target: p.target,
        valid_days: p.valid_days || 2, max_days: p.max_days || 20, shares: sizing(r).shares || null, signal_date: r.signal_date, sector: r.sector || null }),
      sizeBox(r),
      h("details", { class: "more bg-wrap" }, h("summary", { text: "איך לבצע את זה בברוקר שלך, צעד אחר צעד" }),
        hold ? fmHoldGuide(r) : brokerGuide({ market: r.market, side: p.side || "long", limit: p.limit, stop: p.stop, target: p.target, valid_days: p.valid_days || 2,
          max_days: p.max_days || 20, shares: sizing(r).shares || null, signal_date: r.signal_date })));
  }
  function fmHoldGuide(r) {
    const p = r.plan, short = p.side === "short";
    const shares = r.shares !== undefined ? r.shares : (p.atr ? sizing(r).shares : null);
    return h("ol", { class: "bg-steps" },
      h("li", {}, h("b", { text: "כניסה: " }), (short ? "Sell Limit (Short)" : "Buy Limit") + " ב-", num(fmtPrice(p.limit, r.market)), shares ? [", ", num(String(shares)), " מניות"] : "",
        ", תוקף GTD " + (p.valid_days || 2) + " ימי מסחר. אם המחיר לא מגיע ללימיט, אין עסקה."),
      h("li", {}, h("b", { text: "בלי סטופ ובלי יעד: " }), "כך הנוסחה נמדדה. מי שמוסיף סטופ משנה את התוצאה שנבדקה."),
      h("li", {}, h("b", { text: "יציאה: " }), (short ? "קנייה בחזרה" : "מכירה") + " בפקודת MOC (Market on Close) ביום ה-" + p.exit_hold + " של העסקה, כשיום הכניסה הוא היום הראשון."),
      h("li", { class: "muted small", text: "זו הצעת חישוב ולא ייעוץ השקעות." }));
  }
  // 2.70: the exit by the 5-day average, in words (a plan, a simulated trade, a row of the board)
  function maExitWords(p, short) {
    const sh = short === undefined ? p.side === "short" : short;
    return "אחרי סגירה " + (sh ? "מתחת לממוצע" : "מעל הממוצע") + " של " + (p.exit_ma || 5) + " ימים, " + (sh ? "קנייה בחזרה" : "מכירה") + " בפתיחה למחרת";
  }
  function maExitWhy(p) {
    const sh = p.side === "short";
    return (p.stop_mult > 1 ? "הסטופ במרחק כפול מהלימיט לעומת " + (sh ? "שיא העלייה" : "תחתית התיקון") + ", כסטופ הגנה בלבד. "
                            : "הסטופ בדיוק ב" + (sh ? "שיא העלייה" : "תחתית התיקון") + ". ") +
      "אין יעד: בכל ערב בודקים את הסגירה מול הממוצע של " + (p.exit_ma || 5) + " ימי המסחר האחרונים. בערב הראשון שבו המניה נסגרת " + (sh ? "מתחתיו" : "מעליו") +
      ", " + (sh ? "קונים בחזרה" : "מוכרים") + " בשוק בפתיחה של מחר. התוכנה תתריע באותו ערב (\"" + (sh ? "לקנות בחזרה" : "למכור") + " מחר בפתיחה\"), בעסקאות בסימולטור ובעסקאות בתיק שלי שבחרת להן את היציאה הזו. " +
      "אם אחרי " + (p.max_days || 30) + " ימי מסחר העסקה עוד פתוחה, סוגרים בסגירה. הגודל מחושב על המרחק מהלימיט לסטופ, כמו בכל תוכנית. זו הצעת חישוב ולא ייעוץ השקעות.";
  }
  // How many shares, from the user's own account and risk per trade. Sized on the limit price (the highest fill
  // the order allows), so a fill anywhere under it loses no more than the chosen risk when the stop is hit.
  function sizing(r) {
    const p = r.plan, st = S.state.settings || {}, rk = st.risk || {};
    const ta = r.market === "TA";
    const acct = Number(ta ? rk.account_ils : rk.account_usd) || 0;
    const riskPct = Number((st.track || {}).risk_per_trade_pct) || p.risk_per_trade_pct || 1;
    const maxPos = Number(rk.max_position_pct) || 100;
    const unit = ta ? 0.01 : 1;                      // Tel Aviv prices are in agorot, the account in shekels
    const short = p.side === "short";
    // 2.71: a formula held N days has no stop: the size is worked out on a move of 1.5 ATR (said beside it)
    const stopAt = p.stop > 0 ? p.stop : p.atr ? (short ? p.entry + 1.5 * p.atr : p.entry - 1.5 * p.atr) : 0;
    const limit = (p.limit || p.entry * (short ? 0.99 : 1.01)) * unit, stop = stopAt * unit, target = p.target > 0 ? p.target * unit : null;
    const perShare = short ? stop - limit : limit - stop;
    if (!acct || !(perShare > 0)) return { acct: 0, riskPct: riskPct, cur: ta ? "₪" : "$" };
    const byRisk = Math.floor(acct * riskPct / 100 / perShare);
    const byCap = Math.floor(acct * maxPos / 100 / limit);
    const shares = Math.max(0, Math.min(byRisk, byCap));
    return { acct: acct, riskPct: riskPct, maxPos: maxPos, cur: ta ? "₪" : "$", shares: shares, capped: byCap < byRisk,
             cost: shares * limit, loss: shares * perShare, gain: target === null ? null : shares * Math.abs(target - limit) };
  }
  function money(v, cur) { return cur + fmtNum(Math.round(v), 0); }
  // 2.57, user: the broker's own US commission. In and out: twice max(minimum, per share x shares). null when not
  // set, or for Tel Aviv (a flat % there) - then the flat % of the settings stands.
  function commissionOf(market, shares, price) {
    const tr = (S.state.settings || {}).track || {};
    const per = Number(tr.commission_per_share) || 0, low = Number(tr.commission_min) || 0;
    if (market === "TA" || !(shares > 0) || !(price > 0) || (per <= 0 && low <= 0)) return null;
    const usd = 2 * Math.max(low, per * shares);
    return { usd: usd, pct: 100 * usd / (price * shares) };
  }
  function sizeBox(r) {
    const z = sizing(r);
    if (!z.acct) {
      return h("div", { class: "sizebox muted" },
        h("span", { text: "כדי לראות כמה מניות לקנות, הזן את גודל החשבון שלך בהגדרות. " }),
        h("a", { href: "#", text: "להגדרות", onclick: (ev) => { ev.preventDefault(); showTab("settings"); } }));
    }
    if (!z.shares) {
      return h("div", { class: "sizebox" }, h("b", { text: "כמות: 0 מניות. " }),
        h("span", { text: "במחיר הזה אפילו מניה אחת מסכנת יותר מ-" + fmtNum(z.riskPct, 1) + "% מהחשבון." }));
    }
    const cell = (label, value, cls) => h("div", { class: "pcell " + (cls || "") }, h("span", { class: "muted", text: label }), h("b", {}, value));
    return h("div", { class: "sizebox" },
      h("h4", { text: "הפוזיציה שלך, לפי חשבון של " + money(z.acct, z.cur) + " וסיכון של " + fmtNum(z.riskPct, z.riskPct % 1 ? 1 : 0) + "% לעסקה" }),
      h("div", { class: "plan-grid" },
        cell("כמות לקנות", num(fmtNum(z.shares, 0) + " מניות")),
        cell(r.plan.side === "short" ? "שווי המכירה, במחיר הלימיט" : "עלות, במחיר הלימיט", num(money(z.cost, z.cur)), ""),
        cell("אם הסטופ נפגע: הפסד של עד", [num(money(z.loss, z.cur)), " ", h("span", { class: "muted num", text: "(" + fmtNum(100 * z.loss / z.acct, 1) + "% מהחשבון)" })], "stop"),
        z.gain === null ? null : cell("ביעד: רווח של לפחות", num(money(z.gain, z.cur)), "goal"),
        (() => { const c = commissionOf(r.market, z.shares, z.shares ? z.cost / z.shares : 0);
          return c ? cell("עמלה, קנייה ומכירה", [num("$" + fmtNum(c.usd, 2)), " ", h("span", { class: "muted num", text: "(" + fmtNum(c.pct, 2) + "%)" })]) : null; })()),
      h("p", { class: "hint", text: (z.capped ? "הכמות הוגבלה כי הפוזיציה לא תעבור " + fmtNum(z.maxPos, 0) + "% מהחשבון. " : "") +
        "בפתיחה בפער מתחת לסטופ ההפסד יכול להיות גדול יותר. העלות היא " + fmtNum(100 * z.cost / z.acct, 0) + "% מהחשבון: החשבון מספיק ל-" + Math.max(1, Math.floor(z.acct / z.cost)) + " פוזיציות בגודל כזה במקביל, והתוכנה מציגה כמה מניות חדשות ביום. ודא שהסכום פנוי לפני שאתה שולח פקודה." }));
  }
  // One tap: the plan above opens in the simulator as it is (2.33.1: shown under the plan, not inside the orders)
  function simRow(r) {
    const dates = (r.chart || {}).dates || [];
    // 2.50: a short still bouncing up goes in with its early 1:1 proposal
    const rr = !r.plan && r.plan_early && r.group === "short" ? Object.assign({}, r, { plan: r.plan_early }) : r;
    // 2.75: where it came from, and the correction screen's filters it came through (kept with the trade)
    const fromResults = S.tab === "results" && r.pb && r.group !== "formula";
    const minMonths = (((S.run || {}).summary || {}).pullback || {}).months || 3;
    return { symbol: r.symbol, market: r.market, name: r.name, tier: r.tier, score: r.score, plan: rr.plan, group: r.group,
             filters: r.filters, signal_date: r.signal_date || dates[dates.length - 1], shares: rr.plan ? sizing(rr).shares || null : null,
             pb: r.pb || null, market_cap: r.market_cap, sector: r.sector, turnover: r.turnover, formula: r.formula || null,
             frame: r.frame || "day", engine: r.engine || null,
             origin: S.tab === "check" ? "check" : "results",
             screen: fromResults ? Object.assign(JSON.parse(JSON.stringify(pbState())), { group: r.group || "long", minMonths }) : null };
  }
  function simOpenButton(r) {
    const p = r.plan;
    const btn = h("button", { class: "btn primary", text: "פתח את העסקה הזו בסימולטור" });
    btn.addEventListener("click", async () => {
      const row = simRow(r);
      btn.disabled = true;
      try {
        const res = await api("/api/sim/open", { row: row });
        if (!res.ok) { toast(res.message, true); return; }
        toast(r.symbol + " נפתחה בסימולטור. " + (res.warn || "אפשר לעקוב אחריה בלשונית סימולטור."));
      } catch (e) { toast("הפתיחה בסימולטור נכשלה: " + e.message, true); }
      finally { btn.disabled = false; }
    });
    return h("div", { class: "simopen" },
      h("div", { class: "actions", style: "margin:10px 0 4px" }, btn,
        h("span", { class: "muted small", text: p.side === "short"
          ? "עסקה מדומה בלבד: אין כאן מכירה בחסר אמיתית. הסימולטור יבצע את אותן פקודות שורט על המחירים האמיתיים מיום האיתות והלאה (בלי עמלת השאלה)."
          : "עסקה מדומה בלבד: אין כאן קנייה אמיתית. הסימולטור יבצע את אותן פקודות על המחירים האמיתיים מיום האיתות והלאה." })));
  }
  // ------------------------------------------------ step-by-step broker instructions (2.34)
  // The orders the simulator carries out, written as what to type in a broker, with this trade's own numbers.
  function addTradingDays(iso, n, market) {
    if (!iso) return null;
    const p = String(iso).slice(0, 10).split("-").map(Number);
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    let k = 0;
    while (k < n) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6 && !closedOn(d, market)) k++; }
    return d.toISOString().slice(0, 10);
  }
  function brokerNumber(v, market, how) {
    if (v === null || v === undefined) return "";
    const dec = market === "TA" ? 2 : v >= 1 ? 2 : 4, f = Math.pow(10, dec);
    const x = how === "down" ? Math.floor(v * f + 1e-9) / f : how === "up" ? Math.ceil(v * f - 1e-9) / f : Math.round(v * f) / f;
    return market === "TA" ? x.toFixed(dec).replace(/\.?0+$/, "") : x.toFixed(dec);
  }
  function brokerPrice(v, market, how) {
    if (v === null || v === undefined) return "–";
    const n = brokerNumber(v, market, how);
    return market === "TA" ? n + " אג׳" : "$" + n;
  }

  // 2.55, user: "an option, in the simulator and in the results, when I open a trade after you recommended it:
  // 'open a trade in TradingView'. The button should not only open TradingView, but have your recommendation -
  // how much to invest, the stop loss, the take profit - ready there for my approval". TradingView takes no
  // order from a link (its chart link carries the symbol only), so the button opens the chart and, in the app,
  // an order ticket in the order of TradingView's own form, every number ready to copy. The user's broker is
  // Interactive Israel, connected to TradingView: what he approves there is a real order, so nothing is sent from
  // here. The numbers are the broker guide's (brokerGuide): the same rounding, validity and share count.
  async function toClipboard(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* not allowed here: the old way */ }
    let ok = false;
    const ta = h("textarea", { readonly: true, style: "position:fixed;top:-1000px;opacity:0" });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
    ta.remove();
    return ok;
  }
  async function copyPlain(text, button) {
    const ok = await toClipboard(text);
    if (button) {
      const old = button.textContent;
      button.textContent = ok ? "הועתק ✓" : "לא הועתק";
      button.classList.toggle("copied", ok);
      setTimeout(() => { button.textContent = old; button.classList.remove("copied"); }, 1600);
    }
    if (!ok) toast("ההעתקה נחסמה. אפשר ללחוץ לחיצה ארוכה על המספר ולהעתיק אותו.", true);
    return ok;
  }
  function tvTradeButton(t) {
    if (!t || !t.symbol || !(t.limit > 0) || !(t.stop > 0) || !(t.target > 0 || t.exit_ma)) return null;
    const a = h("a", { class: "btn tv-trade", href: tvLink({ symbol: t.symbol, market: t.market }), target: "_blank", rel: "noopener",
      text: "פתח עסקה ב-TradingView", title: "פותח את הגרף ב-TradingView, ובאפליקציה כרטיס פקודה מוכן להעתקה" });
    a.addEventListener("click", () => { setTimeout(() => tvTicket(t), 0); });
    return a;
  }
  async function preTradeCheck(t, box) {
    const lines = [];
    const line = (ok, text) => lines.push(h("li", { class: ok === null ? "muted" : ok ? "ck-ok" : "ck-warn" }, h("span", { text: ok === null ? "• " : ok ? "✓ " : "⚠ " }), text));
    const st = S.state.settings || {}, rk = st.risk || {};
    // a report: soon, or before the trade's time limit
    if (t.earnings) {
      const d = daysUntil(t.earnings), lastDay = addTradingDays(t.signal_date, t.max_days || 30, t.market);
      if (d !== null && d >= 0 && d <= earningsWarnDays()) line(false, "דוח בעוד " + d + " ימים (" + fmtDate(t.earnings) + "). דוח יכול להזיז את המניה הרבה מעבר לסטופ.");
      else if (d !== null && d >= 0 && lastDay && t.earnings <= lastDay) line(false, "דוח ב-" + fmtDate(t.earnings) + ", לפני סוף זמן העסקה.");
      else line(true, "אין דוח קרוב בזמן העסקה.");
    } else line(null, "תאריך הדוח הבא לא ידוע.");
    let data = null;
    try { data = await api("/api/portfolio"); } catch (e) { data = null; }
    if (!data) { line(null, "לא הצלחתי לקרוא את התיק שלך, ולכן לא בדקתי פוזיציות וסיכון."); }
    else {
      const open = data.open || [], lim = (data.exposure || {}).limits || {};
      const maxOpen = Number(lim.max_open || rk.max_open) || 8, maxSec = Number(lim.max_per_sector || rk.max_per_sector) || 3;
      line(open.length < maxOpen, "פוזיציות פתוחות בתיק: " + open.length + " מתוך מקסימום " + maxOpen + " שהגדרת.");
      if (t.sector) {
        const same = open.filter((it) => it.sector === t.sector).length;
        line(same < maxSec, same ? "כבר יש לך " + same + " בענף " + t.sector + " (המגבלה: " + maxSec + ")." : "אין לך פוזיציה בענף " + t.sector + ".");
      } else line(null, "הענף של המניה לא ידוע.");
      // the money at risk now, in the market of this trade, with this one: as % of that account
      const ta = t.market === "TA", acct = Number(ta ? rk.account_ils : rk.account_usd) || 0;
      if (!acct) line(null, "הזן גודל חשבון בהגדרות כדי לבדוק את סך הסיכון.");
      else {
        const unit = ta ? 0.01 : 1;
        const mine = open.filter((it) => /\.TA$/i.test(it.symbol || "") === ta);
        const known = mine.filter((it) => it.stop && it.qty && it.entry > it.stop);
        const now = known.reduce((a, it) => a + (it.entry - it.stop) * it.qty * unit, 0);
        const add = t.shares ? Math.abs(t.limit - t.stop) * t.shares * unit : 0;
        const riskPct = Number((st.track || {}).risk_per_trade_pct) || 1;
        const cap = maxOpen * riskPct, tot = 100 * (now + add) / acct;
        line(tot <= cap, "סך הסיכון הפתוח עם העסקה הזו: " + fmtNum(tot, 1) + "% מהחשבון (" + (ta ? "₪" : "$") + fmtNum(Math.round(now + add), 0) +
          "). לפי ההגדרות שלך, עד " + fmtNum(cap, 1) + "% (" + maxOpen + " פוזיציות × " + fmtNum(riskPct, 1) + "%)." +
          (known.length < mine.length ? " לפוזיציות בלי סטופ או כמות לא חושב סיכון." : "") + (t.shares ? "" : " העסקה הזו לא נספרה, כי הכמות שלה לא חושבה."));
      }
    }
    box.replaceChildren(h("b", { text: "בדיקה לפני אישור" }), h("ul", { class: "ck-list" }, lines),
      h("p", { class: "muted small", text: "הבדיקה רק מזהירה. ההחלטה שלך." }));
  }
  function tvTicket(t) {
    const old = document.getElementById("tv-ticket");
    if (old) old.remove();
    const ta = t.market === "TA", short = t.side === "short";
    const shown = ta ? t.symbol.replace(/\.TA$/, "") : t.symbol;
    const lastEntry = addTradingDays(t.signal_date, t.valid_days || 2, t.market);
    const perShare = Math.abs(t.stop - t.limit) / (ta ? 100 : 1);
    const unit = ta ? " אג׳" : "";
    const close = () => { box.remove(); document.removeEventListener("keydown", onKey); };
    // 2.57, user: before copying, a short check against the limits already in the settings: a report soon, open
    // positions against the most, a position in the same sector, and the total open risk with this trade. It
    // warns only; nothing is blocked.
    const checkBox = h("div", { class: "tvt-check" }, h("b", { text: "בדיקה לפני אישור" }), h("p", { class: "muted small", text: "בודק..." }));
    preTradeCheck(t, checkBox);
    const onKey = (ev) => { if (ev.key === "Escape") close(); };
    const row = (label, en, value, copyValue, note) => h("div", { class: "tvt-row" },
      h("div", { class: "tvt-label" }, h("b", { text: label }), en ? [" ", h("span", { class: "muted small num", text: "(" + en + ")" })] : null),
      h("div", { class: "tvt-value" },
        h("span", { class: "tvt-num num", dir: "ltr", text: value }),
        copyValue ? h("button", { class: "btn small tvt-copy", type: "button", text: "העתק", onclick: (ev) => copyPlain(copyValue, ev.currentTarget) }) : null),
      note ? h("p", { class: "muted small tvt-note", text: note }) : null);
    const price = brokerNumber(t.limit, t.market, short ? "up" : "down");
    const target = t.target > 0 ? brokerNumber(t.target, t.market) : null, stop = brokerNumber(t.stop, t.market);
    const todayIso = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
    const stale = t.status !== "open" && lastEntry && lastEntry < todayIso;
    const status = stale
      ? h("p", { class: "banner warn tvt-warn", text: "התוכנית הזו מ-" + fmtDate(t.signal_date) + ", ותוקף הכניסה שלה נגמר ב-" + fmtDate(lastEntry) + ". אל תשים אותה כמו שהיא: המחיר כבר זז, ולכן גם הסיכון והיעד. חפש את המניה בסריקה של היום." })
      : t.status === "open"
      ? h("p", { class: "banner warn tvt-warn", text: "הסימולטור כבר נכנס לעסקה הזו ב-" + fmtDate(t.fill_date) + ". אם לא נכנסת אז, אל תיכנס עכשיו: המחיר כבר שונה, ולכן גם הסיכון והיעד." })
      : t.early ? h("p", { class: "banner warn tvt-warn", text: "זו הצעה מוקדמת לשורט: המניה עדיין בתיקון למעלה, והכלל הרגיל של התוכנה עוד לא אישר אותה." }) : null;
    const box = h("div", { id: "tv-ticket", class: "tvt-back", role: "dialog", "aria-modal": "true", "aria-label": "פקודה ל-TradingView" },
      h("div", { class: "tvt-card card" },
        h("div", { class: "tvt-head" },
          h("h2", {}, "פקודה ל-", h("span", { class: "num", text: "TradingView" }), ": ", h("span", { class: "num tvt-sym", text: shown })),
          h("button", { class: "btn small", type: "button", text: "סגור", onclick: close })),
        status,
        h("p", { class: "tvt-intro" }, "ב-TradingView לוחצים ", h("b", { dir: "ltr", text: short ? "Sell" : "Buy" }),
          short ? " (מכירה בחסר)" : " (קנייה)", ", ובטופס שנפתח ממלאים לפי הסדר:"),
        row("סוג הפקודה", "Order type", "Limit", null),
        row("מחיר", "Price", price + unit, price, short ? "מעוגל כלפי מעלה, כדי לא למכור בפחות מהתוכנית. אם הטופס לא מקבל את המספר המדויק, מעגלים עוד למעלה, למדרגת המחיר הקרובה."
          : "מעוגל כלפי מטה, כדי לא לשלם יותר מהתוכנית. אם הטופס לא מקבל את המספר המדויק, מעגלים עוד למטה, למדרגת המחיר הקרובה."),
        t.shares
          ? row("כמות", "Quantity", fmtNum(t.shares, 0) + " מניות", String(t.shares),
              "לפי החשבון והסיכון שהגדרת. אם הסטופ נפגע, ההפסד בערך " + (ta ? "₪" : "$") + fmtNum(t.shares * perShare, 0) + ".")
          : row("כמות", "Quantity", "לא חושבה", null,
              "כדי שהכמות תחושב לבד, הזן את גודל החשבון בהגדרות, בכרטיס \"החשבון שלי\". אפשר גם לבחור בטופס של TradingView סיכון בכסף (Risk), והוא יחשב את הכמות לפי הסטופ."),
        target === null ? row("יעד", "Take profit", "בלי", null, "לא מסמנים Take profit: היציאה " + maExitWords(t, short) + ". התוכנה תתריע באותו ערב.")
          : row("יעד", "Take profit", target + unit, target, "מסמנים Take profit ומזינים את המחיר."),
        row("סטופ", "Stop loss", stop + unit, stop, "מסמנים Stop loss ומזינים את המחיר."),
        (() => { const c = commissionOf(t.market, t.shares, t.limit);
          return c ? row("עמלה משוערת", "Commission", "$" + fmtNum(c.usd, 2) + " (" + fmtNum(c.pct, 2) + "%)", null, "קנייה ומכירה, לפי העמלה שהגדרת. לא נכנסת לטופס: רק לידיעה.") : null; })(),
        (t.valid_days || 2) === 1 ? row("תוקף", "Time in force", lastEntry ? "DAY, רק " + fmtDate(lastEntry) : "DAY", null,
          "בוחרים DAY. אם הפקודה לא בוצעה ביום הזה, היא מתבטלת ואין עסקה. לא מורידים את המחיר.")
          : row("תוקף", "Time in force", lastEntry ? "עד " + fmtDate(lastEntry) : (t.valid_days || 2) + " ימי מסחר", null,
          "אם בטופס יש GTD (עד תאריך), בוחרים את התאריך הזה. אם לא: DAY, ושמים את אותה פקודה שוב בבוקר שאחרי, עד התאריך. אם היא לא בוצעה עד אז, מוותרים. לא רודפים אחרי המחיר."),
        checkBox,
        h("p", { class: "tvt-final" }, h("b", { text: "לפני האישור: " }),
          "בדוק שהטופס מראה בדיוק את המספרים האלה. מה שתאשר ב-TradingView הוא פקודה אמיתית בחשבון שלך." +
          (ta ? " במניות ת״א המחירים באגורות, כמו כאן. לא כל ברוקר שמחובר ל-TradingView סוחר בבורסת ת״א: בדוק שהברוקר שלך מאפשר אותה." : "") +
          (target === null ? " אם העסקה עוד פתוחה אחרי " : " אם המניה לא הגיעה ליעד או לסטופ אחרי ") + (t.max_days || 30) + " ימי מסחר, סוגרים אותה ידנית. זו הצעת חישוב ולא ייעוץ השקעות."),
        h("div", { class: "actions" },
          h("a", { class: "btn", href: tvLink({ symbol: t.symbol, market: t.market }), target: "_blank", rel: "noopener", text: "פתח שוב את TradingView" }),
          h("button", { class: "btn", type: "button", text: "סגור", onclick: close }))));
    box.addEventListener("click", (ev) => { if (ev.target === box) close(); });
    document.addEventListener("keydown", onKey);
    document.body.append(box);
  }
  function brokerGuide(t) {
    // t: market, side, limit, stop, target, valid_days, max_days, shares, signal_date, status, fill_date, fill_price,
    //    exit_date, note, manual_orders (texts, for a trade written by hand)
    const ta = t.market === "TA", short = t.side === "short";
    const P = (v, how) => num(brokerPrice(v, t.market, how));
    const D = (iso) => num(fmtDate(iso)) ;
    const day1 = addTradingDays(t.signal_date, 1, t.market), lastEntry = addTradingDays(t.signal_date, t.valid_days || 2, t.market);
    const exitDay = t.fill_date ? addTradingDays(t.fill_date, (t.max_days || 30) - 1, t.market) : null;
    const done = ["target", "stop", "expired", "closed", "ma"].includes(t.status);
    const head = t.status === "unfilled"
      ? "בסימולטור פקודת הכניסה לא בוצעה" + (t.note ? " (" + t.note + ")" : "") + ". גם בברוקר היא לא הייתה מתבצעת, ולכן אין כאן עסקה לשכפל. הצעדים למטה הם רק דוגמה לעסקה הבאה."
      : done ? "העסקה הזו הסתיימה ב-" + fmtDate(t.exit_date) + ". אי אפשר להיכנס אליה עכשיו: המחיר כבר זז, אז אותן פקודות היום לא ייתנו אותה תוצאה. מה שמשכפלים הוא השיטה: בכל מניה חדשה עם תוכנית עסקה, פותחים אותה בסימולטור ומבצעים בברוקר את אותן פקודות, באותו יום. כך נראו הפקודות בעסקה הזו:"
      : t.status === "open" ? "הסימולטור כבר " + (short ? "מכר בחסר" : "קנה") + " ב-" + fmtDate(t.fill_date) + " ב-" + brokerPrice(t.fill_price, t.market) + ". אם לא נכנסת אז, אל תיכנס עכשיו: המחיר כבר שונה, ולכן גם הסיכון והיעד. אם נכנסת באותו יום, דלג לצעד 4."
      : t.status === "waiting" ? "פקודת הכניסה עדיין בתוקף עד " + fmtDate(lastEntry) + ". אם תבצע עכשיו את הצעדים האלה, תהיה בדיוק באותה עסקה כמו הסימולטור."
      : "כדי שהתוצאה תהיה כמו בסימולטור, מבצעים בברוקר בדיוק את הפקודות האלו, ביום המסחר שאחרי האיתות.";
    const kv = (rows) => h("table", { class: "bg-kv" }, h("tbody", {}, ...rows.filter(Boolean).map(([k, v]) => h("tr", {}, h("th", { text: k }), h("td", {}, v)))));
    const step = (n, title, ...body) => h("li", { class: "bg-step" }, h("b", { class: "bg-title", text: title }), ...body);
    const steps = [];
    if (t.manual_orders) {
      t.manual_orders.forEach((txt, k) => steps.push(step(k + 1, ["פקודה ראשונה", "פקודה שנייה", "פקודה שלישית", "פקודה רביעית"][k] || "פקודה נוספת", h("p", { text: txt }))));
      steps.push(step(steps.length + 1, "מתי", h("p", {}, "ביום המסחר שאחרי האיתות (", D(day1), "), לפני פתיחת המסחר.")));
      return h("div", { class: "bguide" }, h("p", { class: "bg-head", text: head }), h("ol", { class: "bg-steps" }, ...steps));
    }
    const buy = short ? "מכירה בחסר (Sell Short)" : "קנייה (Buy)", out = short ? "קנייה בחזרה (Buy to Cover)" : "מכירה (Sell)";
    const qty = () => t.shares ? h("span", {}, num(fmtNum(t.shares, 0)), " מניות") : null;     // a new node each time: one node shows once
    const past = done || t.status === "unfilled";
    const was = (iso) => past ? [" (בעסקה הזו: ", D(iso), ")"] : [": ", D(iso)];
    const perShare = Math.abs(t.stop - t.limit) / (ta ? 100 : 1);
    steps.push(step(1, "מתי",
      h("p", {}, "ביום המסחר הראשון אחרי יום האיתות", ...was(day1), ". לשים את הפקודה לפני פתיחת המסחר" + (ta ? " בבורסה בת״א." : " בארה״ב (בדרך כלל 16:30 שעון ישראל)."))));
    steps.push(step(2, "כמה מניות",
      t.shares ? h("p", {}, "בדיוק כמו בסימולטור: ", qty(), ". אם הסטופ נפגע, ההפסד בערך ", num((ta ? "₪" : "$") + fmtNum(t.shares * perShare, 0)), ".")
        : h("p", {}, "כמות = הסכום שאתה מוכן להפסיד בעסקה ÷ ", num((ta ? "₪" : "$") + fmtNum(perShare, ta ? 2 : 2)), " (ההפרש בין מחיר הכניסה לסטופ, למניה). למשל, סיכון של ", num(ta ? "₪500" : "$100"), " = ",
            num(fmtNum(Math.floor((ta ? 500 : 100) / (perShare || 1)), 0)), " מניות. כדי שהכמות תחושב לבד, הזן את גודל החשבון בהגדרות, בכרטיס \"החשבון שלי\".")));
    steps.push(step(3, "פקודת הכניסה",
      kv([["פעולה", buy], ["סוג פקודה", "Limit (לימיט)"], ["מחיר", P(t.limit, short ? "up" : "down")], t.shares ? ["כמות", qty()] : null,
          ["תוקף", (t.valid_days || 2) === 1 ? h("span", {}, "DAY, ליום אחד בלבד", ...was(lastEntry))
            : past ? h("span", {}, "GTD ל-" + (t.valid_days || 2) + " ימי מסחר", ...was(lastEntry)) : h("span", {}, "GTD עד ", D(lastEntry), " (כולל)")]]),
      (t.valid_days || 2) === 1 ? h("p", { class: "muted small", text: (t.over_pct ? "המחיר גבוה ב-" + fmtNum(t.over_pct, 1) + "% מהסגירה בכוונה: מוכרים רק אם המניה עולה עוד. " : "") + "אם המחיר לא מגיע לשם ביום הזה, הפקודה מתבטלת ואין עסקה. לא מורידים את המחיר, ולא שמים אותה שוב למחרת." })
      : h("p", { class: "muted small", text: "אם אין בברוקר GTD: תוקף DAY, ולשים את אותה פקודה שוב כל בוקר" + (past ? ", " + (t.valid_days || 2) + " ימי מסחר" : " עד " + fmtDate(lastEntry)) + ". אם עד אז היא לא בוצעה, מוותרים. לא רודפים אחרי המחיר." })));
    if (t.exit_ma) {                // 2.70: the exit by the 5-day average: a stop alone, and a market order the evening it closes past the average
      steps.push(step(4, "סטופ, בלי יעד",
        kv([["סטופ (Stop Loss)", h("span", {}, out + ", Stop, ", P(t.stop), ", תוקף GTC")]]),
        h("p", { text: "מיד אחרי שהכניסה בוצעה (או מחוברת אליה, אם הברוקר מאפשר). סטופ מסוג Stop רגיל, לא Stop Limit: בפתיחה בפער מעבר לסטופ, הוא מתבצע במחיר הפתיחה, כמו בסימולטור. לא שמים פקודת יעד." })));
      steps.push(step(5, "כל ערב: הסגירה מול ממוצע " + t.exit_ma + " ימים",
        h("p", {}, "בערב הראשון שבו המניה נסגרת " + (short ? "מתחת לממוצע" : "מעל הממוצע") + " של " + t.exit_ma + " ימי המסחר האחרונים (התוכנה תתריע: \"" + (short ? "לקנות בחזרה" : "למכור") + " מחר בפתיחה\"): מבטלים את הסטופ, ושמים " + out + " בפקודת Market לפתיחה (MOO, Market on Open). אם אין MOO: Market מיד עם פתיחת המסחר."),
        h("p", { class: "muted small", text: "הממוצע הוא של מחירי הסגירה בלבד. בגרף של המניה בתוכנה הוא מסומן בקו מקווקו." })));
      steps.push(step(6, "יציאה בזמן",
        h("p", {}, "אם ביום ה-", num(String(t.max_days || 30)), exitDay ? [" (", D(exitDay), " בערך)"] : "", " העסקה עוד פתוחה: מבטלים את הסטופ ו" + (short ? "קונים בחזרה" : "מוכרים") + " בפקודת MOC (Market on Close).")));
      steps.push(step(7, "מה עלול לצאת שונה מהסימולטור",
        h("p", { class: "small", text: "מחיר הפתיחה של מחר לא ידוע מראש: הוא יכול להיות טוב או רע מהסגירה של הערב. הסימולטור מוכר בדיוק במחיר הפתיחה." + (short ? " בשורט הברוקר גובה גם עמלת השאלה." : "") })));
      return h("div", { class: "bguide" }, h("p", { class: "bg-head", text: head }), h("ol", { class: "bg-steps" }, ...steps));
    }
    steps.push(step(4, "סטופ ויעד, באותה פקודה (Bracket)",
      h("p", { text: "בטופס של פקודת הכניסה מסמנים את האפשרות להוסיף סטופ ויעד. השם משתנה לפי הברוקר: Bracket, Attach, OCO, או Take Profit / Stop Loss. ממלאים:" }),
      kv([["יעד (Take Profit)", h("span", {}, out + ", Limit, ", P(t.target), ", תוקף GTC")],
          ["סטופ (Stop Loss)", h("span", {}, out + ", Stop, ", P(t.stop), ", תוקף GTC")]]),
      h("p", { text: "חשוב: סטופ מסוג Stop רגיל, לא Stop Limit. כך, אם המניה נפתחת בפער מעבר לסטופ, היא נמכרת במחיר הפתיחה, בדיוק כמו בסימולטור. כשאחת משתי הפקודות מתבצעת, השנייה מתבטלת לבד." }),
      h("p", { class: "muted small", text: "אם הברוקר לא מאפשר לחבר סטופ ויעד: מיד אחרי שהכניסה בוצעה, שמים פקודת " + out + " מסוג Stop במחיר הסטופ, תוקף GTC. את היעד שמים רק אם יש OCO (\"אחת מבטלת את השנייה\"). בלי OCO, בודקים כל יום אם המחיר הגיע ליעד ואז סוגרים ידנית. לא לשים שתי פקודות סגירה נפרדות על אותן מניות בלי OCO: שתיהן עלולות להתבצע." })));
    steps.push(step(5, "כל בוקר, עד שהכניסה בוצעה",
      h("p", {}, "אם המניה נפתחת " + (short ? "מעל " : "מתחת ל-"), P(t.stop), " (הסטופ) לפני שהכניסה בוצעה, מבטלים מיד את פקודת הכניסה. הסימולטור לא נכנס במקרה כזה, כי התבנית כבר נכשלה.")));
    steps.push(step(6, "יציאה בזמן",
      h("p", {}, "סופרים ימי מסחר מיום הכניסה (יום הכניסה = יום 1). אם ביום ה-", num(String(t.max_days || 30)),
        exitDay ? [" (", D(exitDay), " בערך, לא כולל חגים)"] : "", " המניה עוד לא הגיעה לסטופ או ליעד: מבטלים את פקודות הסטופ והיעד, ו" + (short ? "קונים בחזרה" : "מוכרים") + " את כל המניות בפקודת MOC (Market on Close). אם אין MOC בברוקר: פקודת Market בדקות האחרונות של המסחר."),
      h("p", { class: "muted small", text: "כדאי לשים תזכורת ביומן ליום הזה כבר כשנכנסים לעסקה." })));
    steps.push(step(7, "מה עלול לצאת שונה מהסימולטור",
      h("p", { class: "small", text: "הסימולטור לא מוריד עמלות, אז בפועל התוצאה נמוכה בגובה העמלה." + (short ? " בשורט הברוקר גובה גם עמלת השאלה." : "") + " אם הברוקר לא מקבל מחיר מדויק (מדרגות מחיר), מעגלים: את מחיר הכניסה " + (short ? "כלפי מעלה" : "כלפי מטה") + ", כדי לא לשלם יותר מהסימולטור." + (ta ? " בת״א המחירים באגורות: 1,250 אג׳ = 12.50 ₪." : "") })));
    return h("div", { class: "bguide" }, h("p", { class: "bg-head", text: head }), h("ol", { class: "bg-steps" }, ...steps));
  }
  function whyBox(r) {
    const fl = r.filters || [];
    const ok = fl.filter((f) => f.status === "pass").map((f) => f.name);
    const near = fl.filter((f) => f.status === "near").map((f) => f.name);
    const miss = fl.filter((f) => f.status === "fail").map((f) => f.name);
    const names = Object.fromEntries((S.state.filters.tiers || []).map((t) => [t.id, t.name]));
    const parts = [h("b", { text: "למה ברמה הזו? " }),
      "ציון " + shownScore(r.score) + "%. עברה " + ok.length + " מסננים" + (near.length ? ", כמעט עברה: " + near.join(", ") : "") +
      (miss.length ? ", לא עברה: " + miss.join(", ") : "") + "."];
    if (r.plan) parts.push(" ביטול העסקה: סגירה מתחת ל-", num(fmtPrice(r.plan.stop, r.market)), ".");
    return h("p", { class: "why" }, parts);
  }


  // ------------------------------------------------------------- check one stock
  function renderCheck() {
    const root = $("#tab-check");
    if (S.checkBox) { root.replaceChildren(S.checkBox); return; }
    const input = h("input", { type: "text", placeholder: "AAPL  או  TEVA.TA", style: "direction:ltr;max-width:240px", autocomplete: "off" });
    const out = h("div", {});
    const go = async () => {
      const symbol = input.value.trim();
      if (!symbol) return;
      out.replaceChildren(h("p", { class: "muted", text: "בודק את " + symbol.toUpperCase() + "..." }));
      let res;
      try { res = await api("/api/explain", { symbol }); } catch (e) { res = { ok: false, message: e.message }; }
      if (res.message && !res.stages) { out.replaceChildren(h("div", { class: "banner error" }, h("span", { text: res.message }))); return; }
      const list = h("ul", { class: "flist" });
      for (const st of res.stages || []) {
        const cls = st.ok === true ? "pass" : st.ok === false ? "fail" : "na";
        list.append(h("li", { class: cls }, h("span", { class: "ic", text: st.ok === true ? "✓" : st.ok === false ? "✕" : "–" }),
          h("div", {}, h("div", { class: "fname", text: st.name }), h("div", { class: "ftext", text: st.text })), h("span", {})));
      }
      const parts = [h("div", { class: "card" }, h("h2", { text: res.symbol }), stockMeta(res.row || res, "block"), liveLine(String(res.symbol || "").toUpperCase(), marketOf(res.symbol)),
        h("p", { class: "why" }, h("b", { text: res.verdict || "" })),
        res.by_engines ? h("p", { class: "muted small", "data-help": "check-engines", text: "הבדיקה לפי המנועים שהסריקה מפעילה, שורה לכל מנוע ולכל צד. עסקה חמה נקבעת באותו מבחן כמו ההתראה." }) : null, list)];
      if (res.skipped_filters && res.skipped_filters.length) parts.push(h("p", { class: "muted small", text: "לא נבדקו כאן מסנני נתוני חברה: " + res.skipped_filters.join(", ") + "." }));
      if (res.pb_rows) {
        // 2.79: the same engines as the scan (correction and return, breakout, bounce, retest; long and short), each with its own plan,
        // so the button "open in the simulator" opens the trade the scan would have shown (before: the old breakout plan only)
        const order = (r) => (r.group === "long" ? 0 : r.group === "short" ? 1 : 2) * 10 + engineRank(engineOf(r), r.group);
        const rows = res.pb_rows.slice().sort((a, b) => order(a) - order(b));
        const box = h("div", { class: "card" }, h("h2", { text: "מה המנועים מצאו במניה היום" }));
        if (!rows.length) box.append(h("p", { class: "muted", text: "אף מנוע לא מצא היום עסקה או דשדוש במניה הזו." }));
        rows.forEach((r, i) => {
          const g = r.group, eng = engineOf(r);
          const title = g === "base" ? ((BASE_PARTS.find((x) => x[0] === basePart(r)) || [0, "דשדוש"])[1])
            : (g === "short" ? "שורט: " : "לונג: ") + ((ENGINE_NAME[g] || {})[eng] || eng);
          const fails = (r.pb || {}).rules_failed || [];
          const state = !r.plan ? "בלי תוכנית עסקה" : fails.length ? "נחסם: " + fails.join(", ") : "יש תוכנית עסקה";
          box.append(h("details", { class: "more", open: i === 0 && !!r.plan },
            h("summary", {}, h("b", { text: title }), " ", overallBadge(r) || "", " ", r.hot ? h("span", { class: "chip hotchip", text: "🔥 עסקה חמה" }) : "", " ", mktTag(r) || "", " ", h("span", { class: "muted small", text: state })),
            pbDetail(r)));
        });
        parts.push(box);
      }
      if (res.row && !res.pb_rows) parts.push(h("div", { class: "card" }, h("h2", { text: "הפירוט המלא של הקריאה הטובה ביותר" }), detail(res.row, { noLive: true })));
      out.replaceChildren(...parts);
    };
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") go(); });
    const box = h("div", {}, h("div", { class: "card" }, h("h2", { text: "בדוק מניה" }),
      h("p", { class: "hint", text: "הקלד סימול כדי לראות איך המניה עומדת בכל מסנן ומה עצר אותה, גם אם היא לא עלתה בתוצאות. מניות מת\"א נכתבות עם .TA בסוף. הבדיקה משתמשת במחירים העדכניים מהמקור שבחרת." }),
      h("div", { class: "actions" }, input, h("button", { class: "btn primary", text: "בדוק", onclick: go }))), out);
    S.checkBox = box;
    root.replaceChildren(box);
  }

  // --------------------------------------------------------------- filter lab
  function pctOf(o, part) {
    const p = o.split_pct && o.split_pct[part];
    return p ? p + "% מהתקופה, " : "";
  }

  function labCard(o) {
    const sg = (v, d) => (v === null || v === undefined ? "–" : (v > 0 ? "+" : "") + Number(v).toFixed(d === undefined ? 1 : d));
    const tbl = (heads, rows) => h("div", { class: "tablewrap" }, h("table", { class: "plain" },
      h("thead", {}, h("tr", {}, heads.map((t) => h("th", { scope: "col", text: t })))),
      h("tbody", {}, rows.map((cells) => h("tr", {}, cells.map((c) => h("td", {}, c)))))));
    const mark = (ok, yes, no) => h("b", { class: ok ? "up" : "muted", text: ok ? yes : no });
    const copy = h("button", { type: "button", class: "btn sm", text: "העתק את הדוח המלא" });
    copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(o.report || ""); toast("הדוח הועתק. אפשר להדביק אותו בצ'אט."); } catch (e) { toast("ההעתקה נחסמה בדפדפן", true); }
    });
    const held = (o.measures || []).filter((r) => r.holds);
    const box = h("div", { class: "card" }, h("h2", { text: "מעבדת המסננים" }),
      h("p", { class: "muted small", text: "נבדקו " + o.tested_symbols + " מניות, " + o.years + " שנים של פריצות (" + o.history_years + " שנות היסטוריה). " + o.events + " פריצות עברו את תנאי החובה. תאריך: " + fmtDate(o.finished) + "." }),
      (o.reserved && o.reserved.n) ? h("p", { class: o.reserved.opened ? "warn" : "muted small",
        text: o.reserved.opened
          ? "מבחן הסיום נפתח: " + pctOf(o, "final") + o.reserved.n + " פריצות מ-" + fmtDate(o.reserved.from) + " עד " + fmtDate(o.reserved.to) + ". מכאן והלאה כל שינוי נוסף נבחן על נתונים שכבר נראו."
          : "שמורות בצד ולא נגענו בהן: " + pctOf(o, "final") + o.reserved.n + " פריצות מ-" + fmtDate(o.reserved.from) + " עד " + fmtDate(o.reserved.to) + ". זה מבחן הסיום, ופותחים אותו רק כשמסיימים לשנות מסננים." }) : null,
      o.demo ? h("p", { class: "warn", text: "זו הרצה על נתוני הדגמה מומצאים. המספרים כאן לא אומרים דבר על השוק האמיתי." }) : null,
      h("div", { class: "actions", style: "margin:8px 0" }, copy));

    const ex = o.exam || {};
    if ((ex.rows || []).length) {
      const res = (r) => !ex.opened ? "סגור" : (r.net === null || r.net === undefined) ? "אין מספיק פריצות"
        : [num(sg(r.net, 1) + " נק׳ (z=" + r.z + ")"), " ", h("b", { class: r.passed ? "" : "neg", text: r.passed ? "עבר" : "נפל" })];
      box.append(h("h3", { text: ex.independent ? "המבחן העצמאי (מניות מחוץ ל-S&P 1500)" : ex.opened ? "מבחן הסיום" : "מבחן הסיום (סגור)" }),
        h("p", { class: "hint", text: "השאלות נקבעו מראש, לפני שהשנים הנעולות נפתחו. עובר: נטו חיובי ו-z של " + ex.bar + " ומעלה, בכיוון שכל התקופות הקודמות הראו. ה-z הצפוי הוא מה שאפקט אמיתי אמור להראות בגודל המדגם של המבחן." }),
        tbl(["שאלה", "z צפוי", "תוצאה", "תוכנית"], ex.rows.map((r) => [r.name, r.expect_z === null ? "–" : num(String(r.expect_z)), res(r),
          !ex.opened || r.r_gap === null || r.r_gap === undefined ? "–" : num(sg(r.r_gap, 2) + " R (z=" + r.r_z + ")")])));
    }
    box.append(h("h3", { text: "1. האם הציון כמכלול עובד" }),
      h("p", { class: "hint", text: "זו הבדיקה החשובה ביותר. אם פריצות עם ציון גבוה מצליחות יותר, המערכת עובדת גם כשמסנן בודד לא מראה יתרון בנפרד. \"נטו\" הוא אחוז העליות של " + o.target_pct + "% פחות אחוז הירידות של " + o.target_pct + "%. R הוא הרווח ביחידות של הסיכון שנלקח: 1R+ פירושו רווח בגודל ההפסד המתוכנן." }),
      tbl(["ציון", "פריצות", "עלו " + o.target_pct + "%", "ירדו " + o.target_pct + "%", "נטו", "תוכנית העסקה, ממוצע", "עסקאות ברווח"],
        (o.score_buckets || []).map((b) => [b.label, num(fmtNum(b.n)), b.up === null ? "–" : num(b.up + "%"), b.down === null ? "–" : num(b.down + "%"),
          b.net === null ? "–" : num(sg(b.net, 0)), b.avg_r === null ? "–" : num(sg(b.avg_r, 2) + " R"), b.win === null ? "–" : num(b.win + "%")])));
    const gap = (g, text) => h("p", { class: "small", text: text + ": " + (g ? "נטו " + sg(g.net) + " נק׳, תוכנית " + sg(g.r_gap, 2) + " R. " + (g.z >= 2 || (g.r_z || 0) >= 2 ? "ההפרש מובהק." : g.z <= -2 ? "ההפרש מובהק, אבל בכיוון ההפוך." : "ההפרש לא מובהק: הוא יכול להיות מקרי.") : "אין מספיק פריצות להשוואה.") });
    box.append(gap(o.score_gap, "מניות שנכנסות לתוצאות מול אלה שמתחת לסף"), gap(o.top_gap, "הרמה העליונה מול שאר הרמות"));

    box.append(h("h3", { text: "2. כל מסנן לפי תוכנית העסקה" }),
      h("p", { class: "hint", text: "מסנן שמעלה תנודתיות יכול להשתלם כשיש סטופ ויעד. כאן רואים מה תוכנית העסקה הניבה כשהמסנן עבר וכשנכשל. העמודה האחרונה אומרת כמה קטן ההפרש שהמדגם הזה בכלל מסוגל לזהות: אם כתוב 14 נק׳, יתרון אמיתי של 5 נק׳ פשוט לא ייראה, וצריך יותר מניות או יותר שנים." }),
      tbl(["מסנן", "נטו (עבר פחות נכשל)", "תוכנית: עבר", "תוכנית: נכשל", "מסקנה לפי התוכנית", "מדגם", "הפרש שאפשר לזהות"],
        (o.filters || []).map((r) => [r.name, num(sg(r.net) + " נק׳"), r.r1 === undefined ? "–" : num(sg(r.r1, 2) + " R"), r.r2 === undefined ? "–" : num(sg(r.r2, 2) + " R"),
          r.r_z === undefined ? "–" : r.r_z >= 2 ? mark(true, "משתלם") : r.r_z <= -2 ? h("b", { class: "down", text: "מפסיד" }) : h("span", { class: "muted", text: "לא מובהק" }),
          num(fmtNum(r.n1) + " / " + fmtNum(r.n2)), r.detectable ? num(r.detectable + " נק׳") : "–"])));

    box.append(h("h3", { text: "3. חיפוש סף טוב יותר, ומדידות חדשות" }),
      h("p", { class: "hint", text: "לכל מדידה נבחר הסף שהפריד הכי טוב בתקופת החיפוש" + (o.split_date ? " (עד " + fmtDate(o.split_date) + ")" : "") + ", ואז הוא נבדק פעם אחת על תקופת הבדיקה שאחריה, שלא השתתפה בבחירה. רק מה ש\"מחזיק\" גם שם שווה משהו. מה שעבד רק בתקופה שעליה חיפשנו הוא רעש. " + held.length + " מתוך " + (o.measures || []).length + " מחזיקות, ובמקרה בלבד צפויה בערך " + (0.023 * (o.measures || []).length).toFixed(1) + "." + (o.exam_power && held.length ? " מבחן הסיום קטן מתקופת הבדיקה, ולכן גם מדידה אמיתית תקבל בו z נמוך יותר — בערך " + o.exam_power + " מה-z שכאן. הרף שם הוא z=1.64, בכיוון שנקבע כאן מראש." : "") }),
      tbl(["מדידה", "סוג", "הסף שנבחר", "חיפוש: נטו", "בדיקה: נטו", "בדיקה: תוכנית", "מסקנה", "מבחן הסיום"],
        (o.measures || []).map((r) => [r.label, r.kind, h("span", {}, r.side + " ", num(String(r.cut))), num(sg(r.train_net) + " נק׳"), num(sg(r.test_net) + " נק׳"),
          r.test_r_gap === null || r.test_r_gap === undefined ? "–" : num(sg(r.test_r_gap, 2) + " R"), mark(r.holds, "מחזיק", "לא מחזיק"),
          r.final_net === undefined ? h("span", { class: "muted", text: "סגור" }) : h("span", {}, num(sg(r.final_net) + " נק׳ "), mark(r.final_holds, "עבר", "נפל"))])));

    box.append(h("h3", { text: "4. זוגות של מסננים" }),
      (o.pairs || []).length ? tbl(["זוג", "חיפוש: נטו", "בדיקה: נטו", "מסקנה"],
        o.pairs.map((p) => [p.names.join(" + "), num(sg(p.train_net) + " נק׳"), num(sg(p.test_net) + " נק׳"), mark(p.holds, "מחזיק", "לא מחזיק")]))
        : h("p", { class: "muted", text: "אין מספיק פריצות לבדיקת זוגות." }),
      h("p", { class: "muted small", text: "המעבדה רק מדווחת. כדי לאמץ סף או מסנן חדש, העתק את הדוח ושלח אותו, ונחליט יחד מה משנים." }));

    const w = o.wider || {}, hs = w.horizons || [];
    if (hs.length) {
      const hit = (r, h) => (r["hit" + h.days] === null || r["hit" + h.days] === undefined ? "–" : num(r["hit" + h.days] + "%"));
      box.append(h("h3", { text: "5. כמה מניות תקבל, ובאיזו איכות" }),
        h("p", { class: "hint", text: "\"זכייה\" היא החמישון העליון של כל הפריצות בתקופה, כלומר המהלך שרק אחת מכל חמש פריצות עברה: " + hs.map((x) => x.name + " " + sg(x.cut) + "% ומעלה").join(", ") + ". כך אפשר לראות מה עולה הורדת הרף: כמה מניות נוספות בשנה, ובכמה יורד אחוז ההצלחה." }),
        tbl(["סינון", "מניות בשנה", "ציון מ-"].concat(hs.map((x) => "זכו ב" + x.name)).concat(["תוכנית העסקה"]),
          (w.funnel || []).map((r) => [r.label, num(String(r.per_year)), num(String(r.bar))]
            .concat(hs.map((x) => hit(r, x)))
            .concat([r.avg_r === null ? "–" : num(sg(r.avg_r, 2) + " R")]))));
    }
    const prof = w.profile || {};
    if ((prof.rows || []).length) {
      box.append(h("h3", { text: "6. מה היה למנצחים" }),
        h("p", { class: "hint", text: prof.n_winners + " פריצות שזכו מול " + prof.n_rest + " שלא, מתוך אלה שהתוכנה מציגה. הפרש גדול וחיובי פירושו שהמסנן אכן מאפיין את המנצחים; הפרש קרוב לאפס פירושו שהוא לא הבדיל ביניהם." }),
        tbl(["מסנן", "עבר אצל המנצחים", "עבר אצל השאר", "הפרש"],
          prof.rows.map((r) => [r.name, num(r.winners_pass + "%"), num(r.others_pass + "%"), num(sg(r.lift, 0))])));
    }
    if ((w.gate_cost || []).length) {
      box.append(h("h3", { text: "7. מה תנאי החובה חסמו" }),
        h("p", { class: "hint", text: "פריצות שנפסלו רק בגלל התנאי הזה, וכמה מהן היו הופכות לזכייה. זה המחיר של ההחמרה: מספר ההזדמנויות שלא ראית. מולו צריך להשוות את אחוז הזכייה בקבוצה החסומה: אם הוא נמוך מהאחוז שאתה מקבל היום, ההחמרה משתלמת." }),
        tbl(["תנאי חובה", "חסם פריצות", "מתוכן זכו", "זכיות שהוחמצו בשנה", "אחוז זכייה בקבוצה החסומה"],
          w.gate_cost.map((r) => [r.name, num(fmtNum(r.blocked)), num(fmtNum(r.blocked_winners)), num(String(r.per_year)),
            r.hit === null ? "–" : num(r.hit + "%")])));
    }
    if ((w.liquidity_steps || []).length) {
      const now = w.liquidity_now || {};
      const pct = (x) => (x === null || x === undefined) ? "–" : num(x + "%");
      const rr = (x) => (x === null || x === undefined) ? "–" : num(sg(x, 2) + " R");
      box.append(h("h3", { text: "8. אם מקלים את תנאי הנזילות" }),
        h("p", { class: "hint", text: "כמה מניות נוספות בשנה היו נכנסות לתוצאות אם דרישת המחזור היומי הייתה נמוכה יותר, ואיך הן הצליחו. הסימולציה מניחה קנייה ומכירה במחיר המלא; במניה דלילה הפער בין הקנייה למכירה גדול יותר, ולכן השורות התחתונות אופטימיות מהמציאות. ההחלטה כמה דליל זה עדיין סחיר בשבילך היא שלך." }),
        tbl(["מחזור יומי מינימלי", "מניות בשנה", "זכו בשבוע", "תוכנית"],
          [["היום: $" + fmtNum(now.us) + " / ₪" + fmtNum(now.ta), num(String(now.per_year)), pct(now.hit), rr(now.avg_r)]].concat(
            w.liquidity_steps.map((r) => ["$" + fmtNum(r.us) + " / ₪" + fmtNum(r.ta), num("+" + r.added_per_year), pct(r.hit), rr(r.avg_r)]))));
    }
    const xs = o.execution;
    if (xs) {
      const rr3 = (x) => (x === null || x === undefined) ? "–" : sg(x, 2) + " R";
      box.append(h("h3", { text: "10. התוכנית כפי שמבצעים אותה" }),
        h("p", { class: "hint", text: "כל ה-R בדוח נמדד על הפקודות האמיתיות: קנייה בלימיט ביום שאחרי האיתות, סטופ, יעד ויציאה בזמן. \"המדד הישן\" הוא קנייה בסגירת יום הפריצה והחזקה של 10 ימים. אם המניות שהפקודה שלהן לא בוצעה טובות בהרבה מאלה שבוצעו, הלימיט מפספס את הפריצות החזקות." }),
        tbl(["מה נמדד", "תוצאה"], [
          ["פקודות כניסה שבוצעו", num(xs.fill_pct + "% (" + fmtNum(xs.filled) + " מתוך " + fmtNum(xs.n) + ")")],
          ["העסקאות שבוצעו", num(rr3(xs.r_real) + ", " + xs.win_real + "% ברווח")],
          ["אחרי עלות של " + xs.cost_pct + "% בארה״ב ו-" + (xs.cost_pct_ta ?? xs.cost_pct) + "% בת״א", num(rr3(xs.r_net))],
          ["המדד הישן: כל המניות", num(rr3(xs.r_ideal_all))],
          ["המדד הישן: אלה שבוצעו", num(rr3(xs.r_ideal_filled))],
          ["המדד הישן: אלה שלא בוצעו", num(rr3(xs.r_ideal_missed))]]));
      if ((xs.limits || []).length > 1) {
        box.append(h("p", { class: "hint", text: "לימיט רחב יותר על אותן מניות. \"לכל איתות\" סופר פקודה שלא בוצעה כ-0 R ומוריד עלויות: זה המספר שמשווים בו." }),
          tbl(["לימיט מעל הסגירה", "בוצעו", "בממוצע", "ברווח", "נטו", "לכל איתות"],
            xs.limits.map((x) => [x.pct + "%" + (Math.abs(x.pct - xs.limit_pct) < 1e-9 ? " (היום)" : ""), num(x.fill_pct + "%"),
              num(rr3(x.r)), num(x.win + "%"), num(rr3(x.r_net)), num(sg(x.per_signal, 3) + " R")])));
      }
    }
    const st = o.stretch;
    if (st && (st.rows || []).length) {
      const mark2 = (x) => x.z === undefined || x.z === null ? h("span", { class: "muted", text: "מדגם קטן" })
        : mark(x.passed, x.paid ? "עבר, גם בתוכנית" : "עבר", "נפל");
      box.append(h("h3", { text: "11. מבחן \"לא מתוח\"" }),
        h("p", { class: "hint", text: "ספים שנמצאו על המניות הקטנות (מחוץ ל-S&P 1500), נבדקים כאן על מניות שלא השתתפו במציאתם. הספים והכיוון נקבעו מראש: מתחת לסף צריך להצליח יותר. עובר: נטו חיובי ו-z של " + st.bar + " ומעלה." }),
        tbl(["מה נבדק", "נטו", "z", "תוכנית: מתחת מול מעל", "z תוכנית", "מדגם", "תוצאה"],
          st.rows.map((x) => [x.name, x.net === undefined ? "–" : num(sg(x.net, 1)), x.z === undefined ? "–" : num(String(x.z)),
            x.r1 === undefined || x.r1 === null ? "–" : num(sg(x.r1, 2) + " / " + sg(x.r2, 2)), x.r_z === undefined ? "–" : num(String(x.r_z)),
            num(fmtNum(x.n[0]) + "/" + fmtNum(x.n[1])), mark2(x)])));
    }
    if (o.sectors_known === 0) box.append(h("p", { class: "hint", text: "גיבוי מהסקטור: אין מפת סקטורים בריצה הזו, ולכן שתי מדידות הסקטור בחלק 3 לא נבדקו. גיבוי מהמדד נבדק כרגיל." }));
    const bs = o.bases || {};
    if ((bs.rows || []).length) {
      const rr2 = (x) => (x === null || x === undefined) ? "–" : num(sg(x, 2) + " R");
      const avgLine = (st, text) => st ? h("li", { text: text + ": " + st.mean + " ימים בממוצע (חציון " + st.median + ")" }) : null;
      const g = bs.long_vs_short;
      box.append(h("h3", { text: "9. דשדוש קצר מול דשדוש ארוך" }),
        h("p", { class: "hint", text: "אורך הדשדוש נמדד כאן בלי האורכים הקבועים של הסורק: כמה ימים המניה נעה הצידה מתחת לרמה שפרצה (עד עומק " + bs.depth + "%). הירידה נמדדת מהשיא בשלושת החודשים שלפני תחילת הדשדוש, כך שגם דשדוש ארוך נמדד נכון. העמודה האחרונה אומרת כמה מהפריצות האלה הסורק של היום בכלל מציג." }),
        tbl(["אורך הדשדוש", "פריצות בשנה", "עלו 5%", "ירדו 5%", "נטו", "תוכנית", "ברווח", "בדיקה: נטו", "בדיקה: תוכנית", "הסורק של היום תופס"],
          bs.rows.map((r) => [r.label, num(String(r.per_year)), num(r.up + "%"), num(r.down + "%"), num(sg(r.net, 0)), rr2(r.avg_r),
            r.win === null ? "–" : num(r.win + "%"), r.check_net === null ? "–" : num(sg(r.check_net, 0)), rr2(r.check_r), num(r.caught + "%")])),
        h("ul", { class: "small" }, avgLine(bs.all, "כל הפריצות"), avgLine(bs.rose, "פריצות שעלו 5% תוך שבוע"), avgLine(bs.fell, "פריצות שירדו 5% תוך שבוע"),
          avgLine(bs.paid, "עסקאות שהרוויחו"), avgLine(bs.lost, "עסקאות שהפסידו"),
          g ? h("li", { text: "דשדוש של 20 יום ומעלה מול קצר יותר: נטו " + sg(g.net, 1) + " נק׳ (z=" + g.z + "), תוכנית " + (g.r_gap === null || g.r_gap === undefined ? "–" : sg(g.r_gap, 2) + " R") + " (z=" + (g.r_z === undefined ? "–" : g.r_z) + ")" }) : null));
    }
    return box;
  }

  // --------------------------------------------------------------- backtest
  // ------------------------------------------------------------------ similar charts (2.24)
  // Stocks whose chart has the same shape as a chosen stock's: over the same dates, or anywhere in their past.
  // Only the shape counts: both charts are stretched to the same height, and the deviation is their average
  // distance in percent of that height. The deviation and the order are filtered here, without searching again.
  let simTimer = null;
  const SIM_FRAMES = [["day", "יומי"], ["week", "שבועי"], ["month", "חודשי"], ["year", "שנתי"]];
  const SIM_UNITS = [["week", "שבועות"], ["month", "חודשים"], ["year", "שנים"]];
  function shapeSvg(ref, other) {
    const W = 260, H = 70, pad = 4;
    const path = (vals) => vals.map((v, i) => (i ? "L" : "M") + (pad + i * (W - 2 * pad) / Math.max(1, vals.length - 1)).toFixed(1) + " " + (pad + (100 - v) * (H - 2 * pad) / 100).toFixed(1)).join(" ");
    const svg = s("svg", { viewBox: "0 0 " + W + " " + H, class: "sim-shape", role: "img", "aria-label": "הצורה של שני הגרפים" });
    svg.append(s("path", { d: path(ref), fill: "none", stroke: "#C9A24A", "stroke-width": 2, opacity: 0.9 }));
    svg.append(s("path", { d: path(other), fill: "none", stroke: "#7FB2FF", "stroke-width": 2 }));
    return svg;
  }
  async function renderSimilar() {
    const root = $("#tab-similar");
    clearTimeout(simTimer);
    let data;
    try { data = await api("/api/similar"); } catch (e) { data = { progress: {}, result: null, offline: true }; }
    const pr = data.progress || {}, res = data.result;
    const f = S.simForm = S.simForm || Object.assign({ symbol: "", frame: "day", length: 3, unit: "month", mode: "same", years_back: 10, end: "", market: "all" }, (res && res.params) || {});
    const fl = S.simFilter = S.simFilter || { maxdev: 15, sort: "dev", market: "all" };
    const sym = h("input", { type: "text", value: f.symbol, placeholder: "AMZN", style: "direction:ltr;width:120px", autocomplete: "off", oninput: (ev) => { f.symbol = ev.target.value; } });
    const sel = (items, cur, on) => h("select", { onchange: (ev) => on(ev.target.value) }, items.map(([v, t]) => h("option", { value: v, text: t, selected: String(v) === String(cur) })));
    const len = h("input", { type: "number", min: "1", step: "1", value: f.length, class: "w-s", oninput: (ev) => { f.length = +ev.target.value; } });
    const yb = h("input", { type: "number", min: "1", max: "25", value: f.years_back, class: "w-s", oninput: (ev) => { f.years_back = +ev.target.value; } });
    const end = h("input", { type: "date", value: f.end || "", oninput: (ev) => { f.end = ev.target.value; } });
    const msg = h("div", { class: "msg" });
    const go = h("button", { class: "btn primary", text: pr.running ? "מחפש..." : "חפש מניות דומות" });
    go.disabled = !!pr.running;
    go.addEventListener("click", async () => {
      if (!String(f.symbol || "").trim()) { msg.className = "msg err"; msg.textContent = "הקלד סימול של מניה"; return; }
      const r = await api("/api/similar/start", { params: f });
      if (!r.ok) { msg.className = "msg err"; msg.textContent = r.message; return; }
      renderSimilar();
    });
    const anyRow = f.mode === "any" ? h("label", { class: "small" }, "לחפש עד ", yb, " שנים אחורה") : null;
    const form = h("div", { class: "card" }, h("h2", { text: "מניות עם גרף דומה" }),
      h("p", { class: "hint", text: "בחר מניה, סוג נרות ואורך. התוכנה תמצא מניות שהגרף שלהן באותה צורה - באותה תקופה בדיוק, או בכל זמן בעבר (ואז תראה גם מה קרה להן אחרי זה). רק הצורה נמדדת: מניה שעלתה 60% באותו מסלול של מניה שעלתה 20% נחשבת זהה." }),
      h("div", { class: "actions" },
        h("label", { class: "small" }, "מניה ", sym),
        h("label", { class: "small" }, "נרות ", sel(SIM_FRAMES, f.frame, (v) => { f.frame = v; })),
        h("label", { class: "small" }, "אורך ", len, " ", sel(SIM_UNITS, f.unit, (v) => { f.unit = v; })),
        h("label", { class: "small" }, "עד תאריך ", end, h("span", { class: "muted", text: " (ריק = היום)" }))),
      h("div", { class: "actions" },
        h("label", { class: "small" }, "איפה לחפש ", sel([["same", "באותה תקופה בדיוק"], ["any", "בכל זמן בעבר"]], f.mode, (v) => { f.mode = v; renderSimilar(); })),
        anyRow,
        h("label", { class: "small" }, "שוק ", sel([["all", "כל השווקים"], ["US", "ארה״ב"], ["TA", "ת״א"]], f.market, (v) => { f.market = v; })),
        go, pr.running ? h("button", { class: "btn danger", text: "בטל חיפוש", onclick: async () => { await api("/api/similar/cancel", {}); setTimeout(renderSimilar, 800); } }) : null),
      msg);
    const parts = [form];
    if (pr.running) {
      const pct = pr.total ? Math.round(100 * pr.done / pr.total) : 0;
      parts.push(h("div", { class: "card" }, h("p", { text: pr.text || "מחפש..." }), h("div", { class: "progress" }, h("div", { class: "track" }, h("i", { class: "fill", style: "width:" + pct + "%" })))));
      simTimer = setTimeout(() => { if (S.tab === "similar") renderSimilar(); }, 1500);
    } else if (pr.error) parts.push(h("div", { class: "banner error" }, h("span", { text: "החיפוש לא הושלם: " + pr.error })));
    if (res && res.error) parts.push(h("div", { class: "banner error" }, h("span", { text: "החיפוש האחרון לא הושלם: " + res.error })));
    if (res && res.reference) {
      const ref = res.reference, P = res.params || {};
      const fr = (SIM_FRAMES.find((x) => x[0] === P.frame) || [0, ""])[1];
      parts.push(h("p", { class: "muted small", text: "הגרף של " + shownSymbol(ref) + " (" + fr + ", " + ref.from + " עד " + ref.to + ", " + ref.points + " נרות, " + (ref.change_pct >= 0 ? "+" : "") + ref.change_pct + "%) הושווה ל-" + res.compared + " מניות "
        + (P.mode === "any" ? "לאורך " + P.years_back + " שנים אחורה" : "באותה תקופה") + ". החיפוש נעשה ב-" + fmtDate(res.generated) + "." }));
      for (const n of res.notes || []) parts.push(h("div", { class: "banner" }, h("span", { text: n })));
      const maxdev = h("input", { type: "number", min: "0.5", max: "50", step: "0.5", value: fl.maxdev, class: "w-s" });
      const list = h("div", { class: "sim-list" });
      const draw = () => {
        let rows = (res.results || []).filter((r) => r.deviation <= fl.maxdev && (fl.market === "all" || r.market === fl.market));
        if (fl.sort === "after") rows = rows.slice().sort((a, b) => (b.after_pct ?? -1e9) - (a.after_pct ?? -1e9));
        else if (fl.sort === "corr") rows = rows.slice().sort((a, b) => b.corr - a.corr);
        list.replaceChildren(rows.length ? h("p", { class: "muted small", text: rows.length + " מניות בסטייה של עד " + fl.maxdev + "%" }) : h("p", { class: "muted", text: "אין מניות בסטייה כזו. הגדל את הסטייה המותרת." }),
          ...rows.slice(0, 150).map((r) => h("div", { class: "card sim-card", role: "button", tabindex: "0", onclick: () => openExplorer({ symbol: r.symbol, market: r.market, name: r.name }),
            onkeydown: (ev) => { if (ev.key === "Enter") openExplorer({ symbol: r.symbol, market: r.market, name: r.name }); } },
            h("div", { class: "sim-head" },
              h("b", { class: "ltr", text: shownSymbol(r) }), r.name ? h("span", { class: "muted small", text: "  " + r.name }) : null,
              h("span", { class: "sim-dev", text: "סטייה " + r.deviation + "%" })),
            shapeSvg(ref.shape, r.shape),
            h("div", { class: "small" },
              h("span", { text: r.from + " עד " + r.to + " · " + (r.change_pct >= 0 ? "+" : "") + r.change_pct + "% · התאמה " + Math.round(r.corr * 100) + "%" }),
              r.after_pct !== null && r.after_pct !== undefined ? h("span", { class: r.after_pct >= 0 ? "pos" : "neg", text: "  ·  אחרי זה: " + (r.after_pct >= 0 ? "+" : "") + r.after_pct + "% עד " + r.after_to }) : null))));
      };
      maxdev.addEventListener("input", () => { fl.maxdev = +maxdev.value || 15; draw(); });
      parts.push(h("div", { class: "card" }, h("div", { class: "actions" },
        h("label", { class: "small" }, "סטייה עד ", maxdev, "%"),
        h("label", { class: "small" }, "סדר ", sel([["dev", "הכי דומה"], ["corr", "התאמת כיוון"]].concat(P.mode === "any" ? [["after", "אחרי זה: הכי עלתה"]] : []), fl.sort, (v) => { fl.sort = v; draw(); })),
        h("label", { class: "small" }, "שוק ", sel([["all", "הכל"], ["US", "ארה״ב"], ["TA", "ת״א"]], fl.market, (v) => { fl.market = v; draw(); }))),
        h("p", { class: "muted small", text: "זהב: " + shownSymbol(ref) + ". כחול: המניה שנמצאה. סטייה = המרחק הממוצע בין שתי הצורות, באחוזים מגובה הגרף. לחיצה פותחת את הגרף המלא." }), list));
      draw();
    }
    root.replaceChildren(...parts);
  }

  let btTimer = null;
  async function renderBacktest() {
    const root = $("#tab-backtest");
    let data, offline = false;
    // While a long check runs, the program is busy and a single request can time out. That must not stop the
    // screen from refreshing: before, one failed request ended the polling and left "no check has run yet"
    // on screen until something else happened to redraw the tab.
    try { data = await api("/api/backtest"); } catch (e) { offline = true; data = { progress: {}, result: null }; }
    clearTimeout(btTimer);
    const pr = data.progress || {}, res = data.result;
    const years = h("select", {}, [1, 2, 3, 5, 10, 15].map((y) => h("option", { value: String(y), text: y + (y === 1 ? " שנה" : " שנים") + " של פריצות", selected: y === 2 })));
    const size = h("select", {}, [[100, "100 מניות (מהיר)"], [250, "250 מניות"], [600, "600 מניות"], [1500, "עד 1500 מניות (איטי)"]].map(([v, l]) => h("option", { value: String(v), text: l, selected: v === 250 })));
    const go = h("button", { class: "btn primary", text: pr.running ? "בודק..." : "הרץ בדיקה" });
    go.disabled = !!pr.running;
    go.addEventListener("click", async () => {
      const r = await api("/api/backtest/start", { years: +years.value, max_symbols: +size.value });
      if (!r.ok) toast(r.message, true);
      renderBacktest();
    });
    const finalBox = h("input", { type: "checkbox" });
    const wholeBox = h("input", { type: "checkbox", checked: true });
    const labGo = h("button", { class: "btn", text: pr.running && pr.lab ? "המעבדה רצה..." : "הרץ מעבדת מסננים" });
    labGo.disabled = !!pr.running;
    labGo.addEventListener("click", async () => {
      if (finalBox.checked && !confirm("מבחן הסיום נפתח פעם אחת.\n\nכל עוד הוא סגור, השנים האחרונות שמורות בצד ואף שינוי לא נבנה עליהן. מרגע שתפתח אותו, כל שינוי נוסף שתעשה ייבחן על נתונים שכבר ראית, והמבחן יאבד את הערך שלו.\n\nלפתוח עכשיו?")) return;
      const r = await api("/api/backtest/start", { years: +years.value, max_symbols: +size.value, lab: true, final: finalBox.checked, split: wholeBox.checked ? "all" : "three" });
      if (!r.ok) toast(r.message, true);
      renderBacktest();
    });
    const top = h("div", { class: "card" }, h("h2", { text: "מעבדת פריצות: בדיקה על נתוני עבר" }),
      h("p", { class: "muted small", text: "כאן נבדקת אסטרטגיית הפריצות. אסטרטגיית התיקון נבדקת בסימולטור, תחת \"בדיקת עבר\". הכל רץ בתוך האפליקציה, בלי מחשב. בטלפון אפשר לעבור לאפליקציה אחרת: הבדיקה ממשיכה ברקע, ובהתראה רואים כמה התקדמה. בדיקה ארוכה: עדיף מחובר לחשמל ול-Wi-Fi." }),
      h("p", { class: "hint", text: "הבדיקה מריצה את אותם מסננים על שנים אחורה, ומראה מה קרה אחרי כל איתות: כמה מהם עלו מעל היעד תוך 5 ו-10 ימים, ומה הייתה מניבה התוכנית עם הסטופ והיעד. כך אפשר לראות איזה רמה באמת עובדת ואיזה מסנן באמת עוזר. מסנני נתוני החברה (מכפיל רווח וכדומה) לא נבדקים כי אין להם נתוני עבר." }),
      h("div", { class: "actions" }, h("label", {}, "תקופה: ", years), h("label", {}, "מדגם: ", size), go, labGo,
        h("label", { class: "muted small" }, wholeBox, " כל השנים יחד, בלי חלוקה (המבחן: העתיד)"),
        h("label", { class: "muted small" }, finalBox, " פתח את מבחן הסיום")),
      h("p", { class: "muted small", text: "\"מעבדת המסננים\" היא בדיקה נפרדת ועמוקה יותר: האם הציון כמכלול עובד, מה כל מסנן שווה לפי תוכנית העסקה, ואילו ספים או מדידות חדשות באמת מפרידים בין פריצות טובות לגרועות. כדאי להריץ אותה על מדגם גדול (600 מניות ומעלה, 3 עד 5 שנים). היא לא משנה שום מסנן." }));
    const parts = [top];
    if (pr.running) {
      const pct = pr.total ? Math.round(100 * pr.done / pr.total) : 0;
      parts.push(h("div", { class: "card" }, h("p", { text: pr.text || "בודק..." }), h("div", { class: "progress" }, h("div", { class: "track" }, h("i", { class: "fill", style: "width:" + pct + "%" })))));
      btTimer = setTimeout(() => { if (S.tab === "backtest") renderBacktest(); }, 1500);
    } else if (offline) {
      parts.push(h("div", { class: "banner" }, h("span", { text: "התוכנה עסוקה כרגע ולא ענתה. המסך ינסה שוב בעוד רגע." })));
      btTimer = setTimeout(() => { if (S.tab === "backtest") renderBacktest(); }, 3000);
    } else if (pr.error) parts.push(h("div", { class: "banner error" }, h("span", { text: "הבדיקה נכשלה: " + pr.error })));
    else if (data.interrupted) parts.push(h("div", { class: "banner error" }, h("span", {
      text: "הבדיקה שהתחילה ב-" + fmtDate(data.interrupted.started) + " לא הסתיימה. כנראה התוכנה נסגרה או המחשב כובה באמצע. "
        + "תוצאות חלקיות לא נשמרות, אז צריך להריץ שוב. בזמן בדיקה ארוכה כדאי להשאיר את התוכנה פתוחה." })));
    if (res) {
      parts.push(h("p", { class: "muted small", text: "נבדקו " + res.tested_symbols + " מניות לאורך " + res.years + " שנים של פריצות"
      + (res.history_years ? ", עם " + res.history_years + " שנות היסטוריה שנטענו (הבדיקה בודקת פריצות מ-" + res.years + " השנים האחרונות, וכל פריצה צריכה גם את השנים שלפניה כדי שמסנן המגמה הראשית יראה בדיוק את אותו חלון כמו בסריקה רגילה)" : "")
      + ", נמצאו " + res.signals + " איתותים. תאריך הבדיקה: " + fmtDate(res.finished) + "." }));
      const boxes = h("div", { class: "board-tiers" });
      for (const t of res.tiers) {
        const w5 = t.window5, w10 = t.window10, o = t.outcomes || {};
        boxes.append(h("div", { class: "bt", "data-tier": String(t.id) },
          h("h3", { text: t.name }),
          h("div", { class: "big" }, w5.hit_rate === null ? "–" : num(w5.hit_rate + "%")),
          h("div", { class: "muted", text: t.count ? "מתוך " + w5.sample + " איתותים זזו " + res.target_pct + "% או יותר תוך 5 ימים" : "אין איתותים ברמה הזו" }),
          w10.hit_rate !== null ? h("div", { class: "muted", text: "תוך 10 ימים: " + w10.hit_rate + "%" }) : null,
          t.avg_r !== null ? h("div", { class: "muted", text: "ממוצע לפי התוכנית: " + sgn(t.avg_r, 2) + " R (" + t.win_rate + "% רווחיות)" }) : null,
          t.count ? h("div", { class: "muted small", text: "הגיעו ליעד: " + (o.target || 0) + " · נפלו לסטופ: " + (o.stop || 0) + " · לא הוכרע תוך 10 ימים: " + (o.time || 0) }) : null,
          null));
      }
      if (data.can_undo) {
        const undo = h("button", { class: "btn", text: "בטל את התיקון האחרון" });
        undo.addEventListener("click", async () => {
          if (!confirm("להחזיר את המסננים למצב שלפני התיקון האוטומטי האחרון?")) return;
          const r = await api("/api/backtest/undo", {});
          toast(r.message, !r.ok); renderBacktest();
        });
        parts.push(h("div", { class: "banner" }, h("span", { text: "בוצע תיקון אוטומטי של מסננים בעקבות בדיקה. אפשר לבטל אותו." }), undo));
      }
      const recs = res.recommendations || [];
      if (recs.length) {
        // a filter that was corrected recently waits out the cooling-off period, unless the user insists
        const cool = data.cool_days || 90, history = data.applied_at || {};
        const waitDays = (r) => {
          const last = history[r.id] && history[r.id].date;
          if (!last) return 0;
          const days = Math.floor((Date.now() - new Date(last + "T00:00:00").getTime()) / 86400000);
          return Math.max(0, cool - days);
        };
        const checks = recs.map((r) => h("input", { type: "checkbox", checked: r.strength === "strong" && !waitDays(r) }));
        const list = h("div", { class: "reclist" }, recs.map((r, k) => {
          const wait = waitDays(r);
          return h("label", { class: "rec" + (wait ? " waiting" : "") }, checks[k],
            h("span", {}, h("b", { text: r.name + ": " + r.change.title }), h("span", { class: "muted small", text: r.strength === "strong" ? "  ביטחון גבוה" : "  ביטחון בינוני (לא מסומן מראש)" }),
              h("span", { class: "muted small", style: "display:block", text: "למה: " + r.evidence + ". " + r.change.explain }),
              wait ? h("span", { class: "warn small", style: "display:block", text: "⚠ המסנן הזה כבר תוקן ב-" + fmtDate(history[r.id].date) + " (" + history[r.id].title + "). מומלץ להמתין עוד " + wait + " ימים ולאסוף נתונים חדשים לפני תיקון נוסף, כי תיקון שני על אותם נתונים רק מגדיל את השינוי הראשון. אפשר לתקן בכל זאת: סמן ואשר את האזהרה." }) : null));
        }));
        const apply = h("button", { class: "btn primary", text: "החל את התיקונים שסימנת" });
        apply.addEventListener("click", async () => {
          const picked = recs.filter((r, k) => checks[k].checked);
          if (!picked.length) { toast("לא סימנת שום תיקון", true); return; }
          const summary = picked.map((r) => "• " + r.name + ": " + r.change.title).join("\n");
          if (!confirm("התוכנה תשנה עכשיו את המסננים כך:\n\n" + summary + "\n\nהשינוי ייכנס לתוקף בסריקה הבאה, והציונים עשויים להשתנות. אפשר לבטל אותו בלחיצה אחת. להמשיך?")) return;
          const early = picked.filter((r) => waitDays(r));
          let force = false;
          if (early.length) {
            const lines = early.map((r) => "• " + r.name + ": תוקן ב-" + fmtDate(history[r.id].date) + ", מומלץ להמתין עוד " + waitDays(r) + " ימים").join("\n");
            if (!confirm("אזהרה: תיקון חוזר על אותם נתונים\n\n" + lines + "\n\nהבדיקה רצה על אותן שנים, ולכן תיקון נוסף לא מוסיף מידע חדש אלא מגדיל שוב את השינוי הקודם. כך משקל יכול לברוח (28 ← 43 ← 67) ומסנן אחד משתלט על הציון.\n\nלתקן בכל זאת?")) return;
            force = true;
          }
          const r = await api("/api/backtest/apply", { ids: picked.map((x) => x.id), force: force });
          toast(r.message, !r.ok); renderBacktest();
        });
        parts.push(h("div", { class: "card" }, h("h2", { text: "תיקונים מומלצים למסננים" }),
          h("p", { class: "hint", text: "כל מסנן מתוקן אוטומטית פעם ברבעון לכל היותר, כדי שתיקון לא ייבנה על גבי תיקון קודם מאותם נתונים. לפי הבדיקה, התיקונים האלה צריכים לשפר את הדיוק בבחירת מניות שיעלו תוך 5 ימים. כל שורה מסבירה מה ישתנה ולמה. מסנן שנועד לאיכות ארוכת טווח, כמו \"מגמה ראשית\", אפשר להשאיר גם אם יצא חלש לטווח של 5 ימים. אפשר להסיר סימון ממה שלא מתאים לך, ושום דבר לא ישתנה עד שתאשר. ההמלצות מבוססות על נתוני עבר ואינן הבטחה לעתיד, ולכן כדאי להריץ בדיקה חוזרת אחרי התיקון ולראות אם הדיוק עלה." }),
          list, h("div", { class: "actions" }, apply)));
      } else {
        parts.push(h("div", { class: "card" }, h("h2", { text: "תיקונים מומלצים למסננים" }),
          h("p", { class: "hint", text: "אין כרגע תיקון מומלץ: אף מסנן לא יצא עם הפרש ברור מספיק. אם הטבלה למטה ריקה בעמודת מסקנה, ייתכן שהבדיקה רצה בגרסה ישנה, ואז כדאי להריץ אותה שוב. אפשר גם להגדיל את המדגם או התקופה." })));
      }
      parts.push(boxes);
      if (res.filter_edges && res.filter_edges.length) {
        const VERD = { helps: ["עוזר", "up"], hurts: ["מזיק", "down"], neutral: ["ללא השפעה ברורה", "muted"], unstable: ["לא יציב לאורך זמן", "muted"], volatility: ["משנה תנודתיות, לא כיוון", "muted"] };
        const table = h("table", { class: "plain" }, h("thead", {}, h("tr", {}, ["מסנן", "אחוז שעלו כשהמסנן עבר", "אחוז שעלו כשהמסנן נכשל", "מסקנה", "מה מומלץ"].map((c) => h("th", { scope: "col", text: c })))));
        const body = h("tbody", {});
        for (const r of res.filter_edges) {
          const v = VERD[r.verdict] || null;
          const sure = r.strength === "strong" ? " (בביטחון גבוה)" : r.strength === "medium" ? " (בביטחון בינוני)" : "";
          body.append(h("tr", {}, h("td", { text: r.name }),
            h("td", {}, num(r.pass_hit + "%"), h("span", { class: "muted small", text: " מתוך " + r.pass_n })),
            h("td", {}, num(r.fail_hit + "%"), h("span", { class: "muted small", text: " מתוך " + r.fail_n })),
            h("td", {}, v ? h("b", { class: v[1], text: v[0] }) : "–", h("span", { class: "muted small", text: sure + " · הפרש " + sgn(r.edge, 0) + " נק׳" }), r.note ? h("div", { class: "muted small", text: r.note }) : null),
            h("td", { class: "small", text: r.change ? r.change.title : (r.applied ? "כבר מנוטרל בציון (משקל 0). המסנן עצמו עדיין מזיק, אבל כבר לא משפיע" : (r.verdict ? "להשאיר כמו שהוא" : "–")) })));
        }
        table.append(body);
        parts.push(h("div", { class: "card" }, h("h2", { text: "כמה כל מסנן עוזר" }),
          h("p", { class: "hint", text: "הטבלה בודקת את כל הפריצות מבסיס בתקופה שעברו את תנאי החובה" + (res.events ? " (" + res.events + " פריצות)" : "") + ", גם כאלה שקיבלו ציון נמוך ולא היו מופיעות בסריקה. כל פריצה נמדדת כפי שנראתה באותו יום, בלי מידע מאוחר יותר. לכל מסנן הפריצות מחולקות לאלה שעברו אותו ולאלה שנכשלו בו, ובכל עמודה מוצג כמה אחוז עלו " + res.target_pct + "% או יותר תוך 5 ימים. מסקנה \"עוזר\" או \"מזיק\" ניתנת רק כשמתקיימים כל אלה: ההפרש גדול והמדגם מספיק, גם כשסופרים כל מניה וכל שבוע כיחידה אחת. הכיוון חוזר במחצית הראשונה של התקופה וגם בשנייה. וההפרש הוא בכיוון ולא רק בתנודתיות: מסנן שבוחר מניות קופצניות מקבל יותר עליות של " + res.target_pct + "% אבל גם יותר ירידות של " + res.target_pct + "%, ואז נכתב \"משנה תנודתיות, לא כיוון\" ואין המלצה. המסקנה מתארת את המסנן עצמו ולא את המשקל שלו: אחרי הקטנת משקל, מסנן מזיק עדיין יופיע כמזיק." }),
          h("p", { class: "hint", text: "\"מסקנה\" נקבעת רק כשיש מספיק איתותים והפרש גדול מספיק כדי שלא יהיה מקרי, ובשאר המקרים נכתב \"ללא השפעה ברורה\". התיקונים המומלצים כאן חלים רק על מסנן שהמסקנה לגביו ברורה." }), table));
      }
    }
    if (data.research) parts.push(labCard(data.research));
    if (!res && !data.research && !pr.running && !offline && !data.interrupted) parts.push(h("div", { class: "emptystate" }, h("p", { text: "עוד לא רצה בדיקה. בחר תקופה ומדגם ולחץ \"הרץ בדיקה\"." })));
    root.replaceChildren(...parts);
  }

  // --------------------------------------------------------------- my portfolio
  // ------------------------------------------------------------------ simulator
  function rSigned(v) { return v === null || v === undefined ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + fmtNum(Math.abs(v), 2) + " R"; }
  // ------------------------------------------------ analysis of the strategy (2.28)
  // Two tools: what the person's own finished trades share (winners against losers, by what was known on the
  // signal day), and a past-data test of the correction scan with one change at a time.
  function filtersLine() {
    const act = myRules().filter((r) => r.active !== false);
    const EX = ["r15", "r20", "wide"];
    const f = act.filter((r) => !EX.includes(r.id)), ex = act.find((r) => EX.includes(r.id));
    return h("div", { class: "fline-now", "data-help": "sim-filters-line", "data-say": (sideNow() === "short" ? "מסנני השורט שלך עכשיו: " : "המסננים שלך עכשיו: ") + (f.length ? f.map((r) => r.label).join(", ") : "בלי מסננים נוספים") + ". יציאה: " + (ex ? ex.label : "יעד 1:1") + ". זה מה שהסריקה בודקת עכשיו בכל איתות" + (sideNow() === "short" ? " שורט." : ".") },
      h("span", { class: "small" }, h("b", { text: sideNow() === "short" ? "מסנני השורט שלך עכשיו: " : "המסננים שלך עכשיו: " }), f.length ? f.map((r) => r.label).join(", ") : "בלי מסננים נוספים",
        " · ", ex ? ex.label : "יעד 1:1"),
      h("button", { type: "button", class: "btn small", text: "למסננים", onclick: () => showTab("filters") }));
  }
  // 2.78 (user: "in the simulator everything is a mess - each subject, each test, each engine in its own place"):
  // the simulator's own navigation. "" = the trades; every other section is shown alone.
  const SIM_SECTIONS = [["", "📊", "העסקאות"], ["mine", "🔍", "מה עבד"], ["missed", "🎯", "מה קרה לפספוסים"], ["combos", "🧩", "צירופי מסננים"], ["past", "⏪", "בדיקת עבר"],
    ["finder", "⚙️", "מנוע אסטרטגיות"], ["discover", "🧭", "מנוע גילוי"]];
  const SIM_SECTION_HINT = {
    mine: "מה משותף לעסקאות שהצליחו ולעסקאות שנכשלו בסימולטור.",
    missed: "כל עסקה שנעצרה בסטופ או לא התמלאה: האם הרעיון היה נכון, והאם סטופ רחוק יותר היה עוזר.",
    combos: "כל צירוף מסננים שהשתמשת בו, ומה הוא נתן בפועל.",
    past: "אותה אסטרטגיה על שנים אחורה, עם שינוי אחד בכל פעם.",
    finder: "כל התנאים, לבד ובשילובים, עם כל סוגי היציאה, ובדיקה על שנים שהחיפוש לא ראה.",
    discover: "המנוע מחפש לבד נוסחה מכל הניתוח הטכני, ומתאים אותה לענף ולקבוצת מניות." };
  function simNav() {
    S.simTool = S.simTool === "rules" || S.simTool === "trades" ? "" : (S.simTool || "");
    return h("nav", { class: "simnav", "aria-label": "חלקי הסימולטור" }, ...SIM_SECTIONS.map(([k, icon, t]) =>
      h("button", { type: "button", class: "simnav-btn" + (S.simTool === k ? " on" : ""), "aria-current": S.simTool === k ? "page" : null,
        onclick: () => { S.simTool = k; renderSim(); window.scrollTo({ top: 0, behavior: "smooth" }); } },
        h("span", { class: "simnav-icon", "aria-hidden": "true", text: icon }), h("span", { text: t }))));
  }
  function simTools() {
    const box = h("div", { class: "simtools" });
    const tabs = SIM_SECTIONS.filter(([k]) => k).map(([k, _i, t]) => [k, t]);
    const seg = null;
    const body = h("div", {});
    const line = h("div", {}, filtersLine());
    const sw = h("div", {});
    const draw = () => {
      sw.replaceChildren(sideSwitch(draw, "כל בדיקה רצה פעם אחת על שני הצדדים; כאן בוחרים איזה צד לראות."));
      line.replaceChildren(filtersLine());
      body.replaceChildren();
      if (S.simTool === "mine") body.append(mineCard());
      if (S.simTool === "missed") body.append(missedCard());
      if (S.simTool === "past") body.append(pastCard());
      if (S.simTool === "finder") body.append(finderCard());
      if (S.simTool === "discover") body.append(discoverCard());
      if (S.simTool === "combos") body.append(combosCard());
    };
    S.simToolDraw = draw;
    const sec = SIM_SECTIONS.find(([k]) => k === S.simTool) || SIM_SECTIONS[1];
    const sideAware = ["mine", "past", "finder"].includes(S.simTool);
    box.append(h("div", { class: "card simsec-head" }, helpOn(h("h2", {}, h("span", { "aria-hidden": "true", text: sec[1] + " " }), sec[2]), "sim-analysis"),
      h("p", { class: "hint", text: SIM_SECTION_HINT[S.simTool] || "" }),
      sideAware ? sw : null, sideAware ? line : null,
      sideAware ? h("p", { class: "muted small", text: "מה שהבדיקות ממליצות עובר למסך \"מסננים\" רק בלחיצה שלך. כל צד (לונג ושורט) נבדק בנפרד." }) : null), body);
    draw();
    void tabs; void seg;
    return box;
  }
  const tbl = (heads, rows) => h("div", { class: "tablewrap" }, h("table", { class: "plain" },
    h("thead", {}, h("tr", {}, heads.map((t) => h("th", { scope: "col", text: t })))),
    h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, c)))))));
  // One line per group, easier to read on a phone than a table: the name, then trades - won - average.
  const statList = (items) => h("div", { class: "statlist" }, items.map((it) => h("div", { class: "statrow" },
    h("div", { class: "st-name", text: it.label }),
    h("div", { class: "st-nums" }, num(String(it.n || 0)), " עסקאות",
      it.n ? [" · ", num(it.win + "%"), " ברווח · ", h("b", { class: it.avg_r > 0 ? "up num" : "neg num", text: rSigned(it.avg_r) })] : null,
      it.extra ? [" · ", it.extra] : null))));
  // "clear" is a z of 3 from 2.40 (was 2.5): many rows are measured at once, so a few look good by luck
  const zWord = (z, n, clear) => n < 30 ? h("span", { class: "muted small", text: "מעט מדי" })
    : z === null || z === undefined ? "–" : Math.abs(z) >= (clear || 3) ? h("b", { class: z > 0 ? "up" : "neg", text: z > 0 ? "טוב יותר, ברור" : "גרוע יותר, ברור" })
    : Math.abs(z) >= 1.5 ? h("span", { class: z > 0 ? "up" : "neg", text: z > 0 ? "אולי טוב יותר" : "אולי גרוע יותר" }) : h("span", { class: "muted", text: "בלי הבדל ברור" });
  // 2.51: the careful count beside the word above (each week's trades as one event; shown only, decides nothing)
  const carefulZ = (cz, n, clear) => cz === null || cz === undefined || n < 30 ? null
    : [" · ", h("span", { class: "muted" }, "בספירה זהירה: "), zWord(cz, n, clear)];
  // the lab's double check on one row of the corrections test
  const twiceWord = (r) => r.twice === "holds" ? h("b", { class: "up small", text: "✓ חזר גם בשנים האחרונות" })
    : r.twice === "weak" ? h("span", { class: "muted small", text: "חזר בשנים האחרונות, אבל חלש" })
    : r.twice === "no" ? h("span", { class: "neg small", text: "✗ לא חזר בשנים האחרונות" }) : null;
  // 2.79, user 2026-12-15: "check in the simulator what happened to the ones that missed: was the idea right, and only
  // the build of the trade wrong - would a farther stop have helped?"
  // 2.80, user 2026-12-17: a failed trade keeps being followed a week to a week and a half, and then gets a score:
  // was the idea right and only the build (stop, target) wrong?
  const FOLLOW_OPTS = [[5, "שבוע (5 ימי מסחר)"], [7, "שבוע וחצי (7 ימי מסחר)"], [10, "שבועיים (10 ימי מסחר)"]];
  function followScore(f) {
    const cls = f.verdict === "build" ? "" : f.verdict === "partly" ? "mid" : "low";
    return h("span", { class: "overall " + cls, text: "ציון לרעיון " + f.score });
  }
  function followBlock(f) {
    if (!f) return null;
    if (!f.done) return h("p", { class: "small", "data-help": "sim-follow", "data-say": "העסקה נסגרה בהפסד, אבל הסימולטור ממשיך לעקוב אחרי המחיר " + f.days + " ימי מסחר. עברו " + f.seen + ", נשארו " + f.left + ". בסוף יופיע ציון לרעיון ובדיקה של 12 מבנים אחרים של סטופ ויעד." }, h("b", { text: "⏳ במעקב: " }),
      "עברו " + f.seen + " מתוך " + f.days + " ימי מסחר מאז שנסגרה. הציון יופיע בעוד " + f.left + " ימי מסחר.");
    const bb = f.best_build;
    return h("div", { class: "follow" },
      h("p", { class: "small", "data-help": "sim-follow-score", "data-say": "ציון לרעיון: " + f.score + " מתוך 100. " + f.text + " הציון בנוי מ: עד 40 נקודות על כמה המחיר התקרב ליעד אחרי היציאה (הכי רחוק: " + rSigned(f.best_r) + "), עד 30 על איפה הוא עמד בסוף המעקב (" + rSigned(f.end_r) + "), ועד 30 על כמה מבנים אחרים היו מרוויחים (" + f.wins + " מתוך " + f.tried + "). 70 ומעלה = הרעיון היה נכון והמבנה הכשיל. 40 עד 69 = נכון בחלקו. מתחת ל-40 = הרעיון לא עבד." }, followScore(f), " ", h("b", { text: f.text })),
      h("p", { class: "muted small" }, f.hit_target ? "אחרי היציאה המחיר הגיע ליעד המקורי. " : "אחרי היציאה המחיר לא הגיע ליעד המקורי. ",
        "בסוף המעקב (", fmtDate(f.end_date), ") הוא עמד על ", num(rSigned(f.end_r)), " מהכניסה. ",
        f.tried ? "מבנים אחרים שהיו מרוויחים: " + f.wins + " מתוך " + f.tried + "." : ""),
      bb && bb.result_r > 0 ? h("p", { class: "small" }, "המבנה הכי טוב: ", h("b", { text: bb.label }), " ", num(rSigned(bb.result_r))) : null,
      h("details", { "data-help": "sim-follow-builds", "data-say": "12 מבנים: אותה כניסה, עם סטופ פי 0.5, 1, 1.5 או 2 מהמרחק המקורי, ויעד פי 0.5, 1 או 1.5. כל מבנה רץ על המחירים האמיתיים עד סוף המעקב. ★ = המבנה המקורי. התוצאה ב-R, כשהכסף בסיכון שווה בכל המבנים (סטופ רחוק = פחות מניות)." + (bb ? " המבנה הכי טוב כאן: " + bb.label + ", " + rSigned(bb.result_r) + "." : "") }, h("summary", { class: "small", text: "כל המבנים שנבדקו" }),
        h("ul", { class: "small" }, ...f.builds.map((b) => h("li", {}, (b.original ? "★ " : "") + b.label + ": ",
          b.status === "target" ? h("b", { class: "up", text: "הגיע ליעד" }) : b.status === "stop" ? "נעצר בסטופ" : b.status === "unfilled" ? "לא התמלא" : "נסגר בסוף המעקב",
          b.result_r === null || b.result_r === undefined ? "" : [" (", num(rSigned(b.result_r)), ")"])))));
  }
  // 2.86, user 2026-12-17 (a voice call): "every 50 failed trades, an alert with what to change - e.g. the stop was too
  // close - by how much, a pointer to the filter, and an option for the app to apply the fix by itself" (improve.py).
  const MISSED_WORD = { wider_stop: "הסטופ היה קרוב מדי", late: "יעד רק אחרי תנועה נגדית עמוקה", wrong: "הרעיון לא עבד", went: "לא התמלאה, והגיעה ליעד", no_fill: "לא התמלאה" };
  const MISSED_ORDER = ["wider_stop", "late", "wrong", "went", "no_fill"];
  const IMPROVE_CAUSE = { stop_tight: "הסטופ היה קרוב מדי", target_far: "היעד היה רחוק מדי", near_line: "הכניסה הייתה צמודה לקו", idea: "הרעיון עצמו לא עבד" };
  function openEngineSetting(side, engine) {
    S.engSide = side === "short" ? "short" : "long";
    S.engTab = enginesOf(S.engSide).includes(engine) ? engine : "pullback";
    S.side = S.engSide;
    showTab("filters");
  }
  function improveBlock(imp, again) {
    imp = imp || {};
    const rep = imp.report, applied = imp.applied || {};
    const every = h("input", { type: "number", min: 10, max: 200, step: 10, value: imp.every || 50, style: "width:70px;direction:ltr",
      "aria-label": "כל כמה עסקאות שנכשלו לנתח" });
    every.addEventListener("change", async () => {
      try { const r = await api("/api/improve/options", { every: every.value }); every.value = r.improve.every; toast("הניתוח האוטומטי: כל " + r.improve.every + " עסקאות שנכשלו."); }
      catch (e) { toast(e.message, true); }
    });
    const done = imp.done;
    const out = [h("h3", { text: "💡 מה כדאי לשנות", "data-help": "improve" }),
      h("p", { class: "small", "data-help": "improve-every", "data-say": "כל כמה עסקאות שנכשלו וסיימו את המעקב של אחרי הסגירה, התוכנה מנתחת אותן ברקע ושולחת התראה עם מה כדאי לשנות. עכשיו: כל " + (imp.every || 50) + ". מספר קטן = התראות מוקדם יותר, על פחות עסקאות, ולכן פחות אמינות. 10 עד 200." },
        "ניתוח אוטומטי כל ", every, " עסקאות שנכשלו וסיימו מעקב.",
        done === null || done === undefined ? "" : [" עד עכשיו: ", num(String(done)), ". הניתוח הבא אחרי ", num(String(imp.next_at)), "."]),
      h("div", { class: "actions" }, h("button", { type: "button", class: "btn small", text: "🔍 נתח עכשיו", "data-help": "improve",
        "data-say": "מנתח עכשיו את העסקאות האחרונות שנכשלו וסיימו מעקב, בלי לחכות שיצטברו " + (imp.every || 50) + ". לא שולח התראה ולא משנה את הספירה של הניתוח האוטומטי.", onclick: () => again(true) }))];
    if (!rep) {
      out.push(h("p", { class: "muted small", text: "עוד אין ניתוח. הוא ייעשה ברקע אחרי הסריקה, כשיצטברו מספיק עסקאות שנכשלו וסיימו מעקב, או עכשיו בכפתור." }));
      return out;
    }
    const causes = Object.entries(rep.causes || {}).sort((a, b) => b[1] - a[1]);
    out.push(h("p", { class: "small" }, "הניתוח האחרון", rep.manual ? " (ידני)" : "", ": ", num(fmtDate(rep.at, true)), ", על ", num(String(rep.n)), " עסקאות שנכשלו",
      rep.first ? [" (איתותים מ-", num(fmtDate(rep.first)), " עד ", num(fmtDate(rep.last)), ")"] : "", "."),
      causes.length ? h("p", { class: "small", "data-help": "improve-causes" }, h("b", { text: "מה הכשיל אותן: " }),
        ...causes.map(([k, n], i) => [i ? " · " : "", IMPROVE_CAUSE[k] || k, " ", num(String(n))])) : null);
    if (!(rep.recs || []).length) {
      out.push(h("p", { class: "small", text: "אין שינוי שכדאי לעשות עכשיו: אף סיבה לא חזרה מספיק פעמים במנוע אחד, או ששינוי הסטופ או היעד לא היה משפר את הממוצע על כל העסקאות." }));
    }
    for (const rec of rep.recs || []) {
      const ch = rec.change || {}, on = applied[rec.id];
      const btns = [];
      if (on) btns.push(h("span", { class: "chip up", text: "✓ הוחל " + fmtDate(on.at, true) }),
        h("button", { type: "button", class: "btn small", text: "↩ בטל את התיקון", "data-help": "improve-apply", onclick: async () => {
          const r = await api("/api/improve/undo", { id: rec.id }); toast(r.message, !r.ok); await reloadState(); again(false); } }));
      else if (ch.apply) btns.push(h("button", { type: "button", class: "btn small primary", text: "✓ החל את התיקון", "data-help": "improve-apply",
        "data-say": "משנה את \"" + ch.label + "\" מ-" + ch.from + " ל-" + ch.to + " (" + (rec.side === "short" ? "שורט" : "לונג") + ", " + rec.engine_name + "). אחרי זה אפשר לבטל בכפתור, וההגדרה חוזרת למה שהייתה.",
        onclick: async () => { const r = await api("/api/improve/apply", { id: rec.id }); toast(r.message, !r.ok); await reloadState(); again(false); } }));
      btns.push(h("button", { type: "button", class: "btn small", text: "⚙ פתח את ההגדרה", onclick: () => openEngineSetting(rec.side, rec.engine) }));
      out.push(h("div", { class: "improve-rec " + rec.side, "data-help": "improve-rec" },
        h("div", {}, h("span", { class: "sidebadge " + rec.side, text: rec.side === "short" ? "שורט ↓" : "לונג ↑" }), " ", h("b", { text: rec.engine_name }),
          " ", h("span", { class: "chip", text: rec.cause_text })),
        h("p", { class: "small", text: rec.text }),
        ch.from !== null && ch.from !== undefined ? h("p", { class: "small" }, h("b", { text: ch.label + ": " }), String(ch.from), " ← ", h("b", { text: String(ch.to) })) : null,
        h("div", { class: "actions" }, ...btns)));
    }
    out.push(h("p", { class: "muted small", text: "ההמלצות מבוססות על עסקאות העבר בסימולטור, לפני עמלות, ואינן מבטיחות תוצאות. כמה עשרות עסקאות הן רמז, לא הוכחה. שום דבר לא משתנה בלי לחיצה שלך." }));
    return out;
  }
  function missedCard(analyze) {
    const card = h("div", { class: "card" }, h("p", { class: "muted", text: analyze ? "מנתח את העסקאות שנכשלו..." : "בודק את העסקאות שפספסו מול המחירים שאחריהן..." }));
    const fdays = Number(localStorage.getItem("yt_follow_days")) || 7;
    const again = (an) => card.replaceWith(missedCard(an));
    (async () => {
      let a;
      try { a = await api("/api/sim/missed?days=" + fdays + (analyze ? "&analyze=1" : "")); } catch (e) { a = { ok: false, message: e.message }; }
      if (!a.ok) { card.replaceChildren(h("p", { class: "neg", text: "הבדיקה נכשלה. " + (a.message || "") })); return; }
      if (!a.items.length) { card.replaceChildren(h("p", { text: "עוד אין עסקאות שנעצרו בסטופ או לא התמלאו. הבדיקה תופיע כשיהיו כאלה." }), ...improveBlock(a.improve, again)); return; }
      const c = a.count || {};
      const w15 = (a.wider || {})["1.5"] || {}, w2 = (a.wider || {})["2"] || {};
      const head = [...improveBlock(a.improve, again), h("h3", { text: "🎯 כל העסקאות שנכשלו" }),
        h("p", {}, "נבדקו ", num(String(a.losers)), " עסקאות שהפסידו ו-", num(String(a.unfilled)), " שלא התמלאו."),
        h("ul", { class: "small" },
          h("li", {}, h("b", { text: "הרעיון נכון, הסטופ קרוב מדי: " }), num(String(c.wider_stop || 0))),
          h("li", {}, h("b", { text: "הגיע ליעד רק אחרי תנועה נגדך עמוקה: " }), num(String(c.late || 0))),
          h("li", {}, h("b", { text: "הרעיון לא עבד: " }), num(String(c.wrong || 0))),
          a.unfilled ? h("li", {}, h("b", { text: "לא התמלאה, והמחיר הגיע ליעד בכל זאת: " }), num(String(c.went || 0))) : null),
        w2.n ? h("p", { class: "small" }, "אותן עסקאות עם סטופ רחוק פי 1.5: ממוצע ", num(rSigned(w15.avg_r)), ", פי 2: ", num(rSigned(w2.avg_r)),
          ", במקום ", num(rSigned(w2.orig_avg_r)), " בפועל. הכסף בסיכון נשאר אותו כסף, כי עם סטופ רחוק קונים פחות מניות.") : null,
        h("p", { class: "muted small", text: "לפני עמלות. זו בדיקה של העסקאות שהפסידו בלבד: סטופ רחוק יותר משנה גם את העסקאות שהרוויחו, ולכן ההחלטה אם לשנות אותו צריכה \"בדיקת עבר\" על כל העסקאות." })];
      // 2.83: how many of the lost trades stood right under a resistance (long) or right over a support (short)
      const nr = a.near || {};
      if (nr.lost) head.push(h("p", { class: "small", "data-help": "sim-near",
        "data-say": "בדיקה של כלל הקו (לונג קרוב להתנגדות, שורט קרוב לתמיכה), במנועים תיקון וחזרה והיתקלות בתמיכה: מתוך " + nr.lost + " עסקאות שהפסידו, " + nr.lost_near + " היו קרובות לקו ביום האיתות" + (nr.won ? ", ומתוך " + nr.won + " עסקאות שהרוויחו, " + nr.won_near + "." : ".") + " אם החלק בין המפסידות גבוה בהרבה מהחלק בין המרוויחות, הכלל באמת מסנן עסקאות רעות. הבדיקה לפי המרחק והימים שבלשונית מסננים, גם כשהכלל כבוי." },
        h("b", { text: "קרובות לקו ביום האיתות: " }), num(nr.lost_near + " מתוך " + nr.lost), " שהפסידו",
        nr.won ? [", מול ", num(nr.won_near + " מתוך " + nr.won), " שהרוויחו"] : "", ". ",
        h("span", { class: "muted", text: "(לונג קרוב להתנגדות, שורט קרוב לתמיכה)" })));
      const fo = a.follow || {};
      const pick = h("select", { "aria-label": "כמה ימי מסחר לעקוב אחרי עסקה שנכשלה", "data-help": "sim-follow", "data-say": "כמה ימי מסחר להמשיך לעקוב אחרי עסקה שנכשלה, אחרי שנסגרה. עכשיו: " + fdays + ". 5 = שבוע, 7 = שבוע וחצי, 10 = שבועיים. מעקב ארוך יותר נותן לרעיון יותר זמן להוכיח את עצמו, אבל הציון מגיע מאוחר יותר. הבחירה נשמרת במכשיר הזה.", onchange: (e) => { localStorage.setItem("yt_follow_days", e.target.value); api("/api/improve/options", { days: e.target.value }).catch(() => {}); card.replaceWith(missedCard()); } },
        ...FOLLOW_OPTS.map(([v, t]) => h("option", { value: String(v), text: t, selected: v === fdays })));
      head.push(h("h3", { text: "📅 מעקב אחרי עסקאות שנכשלו", "data-help": "sim-follow" }),
        h("p", { class: "small" }, "כל עסקה שנכשלה ממשיכה במעקב ", pick, " אחרי שנסגרה. בסוף המעקב היא מקבלת ציון לרעיון (0 עד 100), ונבדק מה היה קורה עם סטופ קרוב או רחוק ועם יעד קרוב או רחוק."),
        h("p", { class: "small", "data-help": "sim-follow", "data-say": "במעקב עכשיו: " + (fo.tracking || 0) + " עסקאות שנכשלו ועוד לא עברו " + fdays + " ימי מסחר מאז שנסגרו. סיימו מעקב: " + (fo.done || 0) + (fo.avg_score === null || fo.avg_score === undefined ? "." : ", והציון הממוצע שלהן לרעיון " + fo.avg_score + ".") + " ציון ממוצע גבוה (70 ומעלה) אומר שהרעיונות נכונים, ושכדאי לבדוק את הסטופ והיעד." }, "במעקב עכשיו: ", num(String(fo.tracking || 0)), ". סיימו מעקב: ", num(String(fo.done || 0)),
          fo.avg_score === null || fo.avg_score === undefined ? "." : [", ציון ממוצע ", num(String(fo.avg_score)), "."]),
        fo.done ? h("ul", { class: "small", "data-help": "sim-follow-score", "data-say": "חלוקת העסקאות שסיימו מעקב לפי הציון לרעיון: " + ((fo.verdicts || {}).build || 0) + " עם 70 ומעלה (הרעיון נכון, הסטופ או היעד הכשילו), " + ((fo.verdicts || {}).partly || 0) + " עם 40 עד 69 (נכון בחלקו), " + ((fo.verdicts || {}).idea || 0) + " מתחת ל-40 (הרעיון לא עבד)." },
          h("li", {}, h("b", { text: "הרעיון נכון, המבנה הכשיל: " }), num(String((fo.verdicts || {}).build || 0))),
          h("li", {}, h("b", { text: "נכון בחלקו: " }), num(String((fo.verdicts || {}).partly || 0))),
          h("li", {}, h("b", { text: "הרעיון לא עבד: " }), num(String((fo.verdicts || {}).idea || 0)))) : null,
        (fo.builds || []).length ? h("details", { "data-help": "sim-follow-builds", "data-say": "כל אחד מ-12 המבנים, בממוצע על כל העסקאות שסיימו מעקב, מהטוב לגרוע. ★ = המבנה שבו העסקאות נבנו בפועל. מבנה שמופיע מעל ★ עם הפרש ברור, על הרבה עסקאות, הוא רמז לשנות את הסטופ או את היעד בהגדרות המנוע. מעט עסקאות = רמז בלבד." + (fo.builds[0] ? " הראשון עכשיו: " + fo.builds[0].label + ", " + rSigned(fo.builds[0].avg_r) + " בממוצע, " + fo.builds[0].won + " מתוך " + fo.builds[0].n + " ברווח." : "") }, h("summary", { class: "small", text: "כל מבנה בממוצע, על העסקאות שסיימו מעקב" }),
          h("ul", { class: "small" }, ...fo.builds.map((b) => h("li", {}, (b.original ? "★ " : "") + b.label + ": ", num(rSigned(b.avg_r)),
            " · " + b.won + " מתוך " + b.n + " ברווח")))) : null,
        h("p", { class: "muted small", text: "בכל מבנה הכסף בסיכון נשאר אותו כסף: עם סטופ רחוק קונים פחות מניות. הציון: עד 40 על כמה המחיר התקרב ליעד, עד 30 על איפה הוא עמד בסוף המעקב, ועד 30 על כמה מבנים אחרים היו מרוויחים." }));
      // 2.92, user 2026-12-17 (a voice call): "it's a mess, you can't tell which text belongs to which stock - every
      // stock its own box, then a summary for all the longs and all the shorts, separated by strategy too".
      const box = (it) => {
        const sh = it.side === "short";
        const wid = (it.wider || []).filter((x) => x.status === "target").map((x) => "פי " + x.mult);
        const say = (sh ? "עסקת שורט" : "עסקת לונג") + " ב-" + shownSymbol(it) + " מהאיתות של " + fmtDate(it.signal_date) + ", ש" +
          (it.status === "unfilled" ? "לא התמלאה: המחיר לא הגיע למחיר הכניסה בזמן." : it.status === "stop" ? "נעצרה בסטופ." : "נסגרה בהפסד.") +
          (it.status === "unfilled" ? " השורה מתחת אומרת מה המחיר עשה אחרי זה, כאילו הייתם בפנים." :
            " השורה \"סטופ פי...\" בודקת אותה עסקה עם סטופ רחוק יותר (" + ((it.wider || []).map((x) => "פי " + x.mult).join(", ") || "רחוק יותר") + " מהמרחק המקורי) ובאותו כסף בסיכון: " +
            (wid.length ? "עם סטופ " + wid.join(" או ") + " היא הייתה מגיעה ליעד, כלומר הסטופ המקורי היה קרוב מדי." : "גם סטופ רחוק יותר לא היה מציל אותה, כלומר הבעיה ברעיון ולא בסטופ.")) +
          (it.near_line ? " ביום האיתות היא הייתה " + it.near_line.word + " (" + fmtNum(it.near_line.gap_pct, 1) + "% מהקו), בלי " + (sh ? "שבירה" : "פריצה") + "." : "") +
          (it.follow ? " למטה: המעקב שלה אחרי הסגירה והציון לרעיון." : "");
        const what = it.status === "unfilled" ? "לא התמלאה" : it.status === "stop" ? "נעצרה בסטופ" : "נסגרה בהפסד";
        const row = (label, ...body) => h("div", { class: "mb-row" }, h("div", { class: "mb-label", text: label }), h("div", { class: "mb-val" }, ...body));
        // 2.111, user 2026-12-21: folded by default - one line with what matters, a tap opens the rest
        const mkey = (it.id || it.symbol) + ":" + it.signal_date + ":" + (it.side || "long");
        const mopen = S.missOpen.has(mkey);
        const head = h("button", { type: "button", class: "mb-toggle", "aria-expanded": mopen ? "true" : "false" },
          h("div", { class: "mb-head" },
            h("b", { class: "num tick", dir: "ltr", text: shownSymbol(it) }),
            h("span", { class: "sidebadge " + (sh ? "short" : "long"), text: sh ? "שורט ↓" : "לונג ↑" }),
            h("span", { class: "mb-verdict " + (it.verdict || ""), text: MISSED_WORD[it.verdict] || what }),
            h("span", { class: "sim-chev", "aria-hidden": "true", text: "⌄" })),
          h("div", { class: "mb-sub muted small" }, "איתות ", num(fmtDate(it.signal_date)), " · " + what,
            it.result_r === null || it.result_r === undefined || it.status === "unfilled" ? "" : [" · ", num(rSigned(it.result_r))],
            it.follow && it.follow.done && typeof it.follow.score === "number" ? [" · ציון לרעיון ", num(it.follow.score + "/100")] : ""));
        const rest = h("div", { class: "mb-rest", hidden: !mopen },
          row("מה קרה", it.text || ""),
          it.near_line ? row("ביום האיתות", h("span", { class: "tag near-chip", text: it.near_line.word + " " + fmtNum(it.near_line.gap_pct, 1) + "%" }),
            " ", h("span", { class: "muted", text: "עם כלל הקו היא הייתה מסומנת בציון נמוך, או יורדת מהרשימה, לפי מה שבחרת." })) : null,
          it.cause ? row("מה הכשיל", h("span", { "data-help": "improve-cause", "data-say": "מה הכשיל את העסקה הזו, בכיוון שלה ובימים שלה: " + (IMPROVE_CAUSE[it.cause] || "") + ". " + (it.fix_text || "") },
            h("b", { text: "💡 " + (IMPROVE_CAUSE[it.cause] || it.cause) }), it.fix_text ? [" ", it.fix_text] : "")) : null,
          it.status === "unfilled" || !(it.wider || []).length ? null : row("עם סטופ רחוק יותר", h("div", { class: "mb-list" }, ...it.wider.map((x) => h("span", {}, "פי " + x.mult + ": ",
            x.status === "target" ? h("b", { class: "up", text: "הגיע ליעד" }) : x.status === "stop" ? "נעצר גם הוא" : x.status === "open" ? "עדיין פתוחה" : "נגמר הזמן",
            x.result_r === null || x.result_r === undefined ? "" : [" (", num(rSigned(x.result_r)), ")"])))),
          it.follow ? row("מעקב אחרי הסגירה", followBlock(it.follow)) : null);
        head.addEventListener("click", () => {
          rest.hidden = !rest.hidden;
          head.setAttribute("aria-expanded", String(!rest.hidden));
          box.classList.toggle("on", !rest.hidden);
          if (rest.hidden) S.missOpen.delete(mkey); else S.missOpen.add(mkey);
        });
        const box = h("div", { class: "missbox " + (sh ? "short " : "long ") + (it.verdict || "") + (mopen ? " on" : ""), "data-help": "sim-missed", "data-say": say,
          "data-stock": stockKey(it) }, head, rest);
        return box;
      };
      // one summary per group: how many, why they failed, the average result and the idea's average score
      const sumOf = (xs) => {
        const filled = xs.filter((x) => x.status !== "unfilled" && x.result_r !== null && x.result_r !== undefined);
        const avg = filled.length ? filled.reduce((t, x) => t + x.result_r, 0) / filled.length : null;
        const scored = xs.filter((x) => x.follow && x.follow.done && typeof x.follow.score === "number");
        const sc = scored.length ? Math.round(scored.reduce((t, x) => t + x.follow.score, 0) / scored.length) : null;
        const by = {};
        xs.forEach((x) => { by[x.verdict] = (by[x.verdict] || 0) + 1; });
        return h("div", { class: "mb-sum" },
          h("div", { class: "mb-stats" },
            h("div", {}, h("span", { class: "muted small", text: "עסקאות" }), h("b", {}, num(String(xs.length)))),
            h("div", {}, h("span", { class: "muted small", text: "תוצאה ממוצעת" }), h("b", {}, avg === null ? "–" : num(rSigned(avg)))),
            h("div", {}, h("span", { class: "muted small", text: "ציון לרעיון" }), h("b", {}, sc === null ? "–" : num(sc + "/100")))),
          h("div", { class: "mb-chips" }, ...MISSED_ORDER.filter((k) => by[k]).map((k) => h("span", { class: "mb-verdict " + k }, MISSED_WORD[k] + " ", num(String(by[k]))))));
      };
      const rows = [];
      for (const side of ["long", "short"]) {
        const xs = a.items.filter((x) => (x.side === "short" ? "short" : "long") === side);
        if (!xs.length) continue;
        const engs = [...new Set(xs.map((x) => x.engine || "pullback"))];
        const part = h("section", { class: "mb-side " + side, "data-stock-group": "1" },
          h("h3", { class: "mb-side-title" }, h("span", { class: "sidebadge " + side, text: side === "short" ? "שורט ↓" : "לונג ↑" }),
            " " + (side === "short" ? "עסקאות שורט שנכשלו" : "עסקאות לונג שנכשלו")),
          sumOf(xs));
        for (const e of engs) {
          const ys = xs.filter((x) => (x.engine || "pullback") === e);
          part.append(h("div", { class: "mb-eng", "data-stock-group": "1" },
            h("h4", { class: "mb-eng-title" }, "אסטרטגיה: " + (((ENGINE_NAME[side] || {})[e]) || e), h("span", { class: "muted small" }, " · ", num(String(ys.length)), ys.length === 1 ? " עסקה" : " עסקאות")),
            engs.length > 1 && ys.length > 1 ? sumOf(ys) : null,
            ...ys.map(box)));
        }
        rows.push(part);
      }
      const list = h("div", {}, ...rows);
      card.replaceChildren(h("div", { class: "mb-total" }, ...head.filter(Boolean)), a.items.length > 1 ? stockSearch("missed", list, "חיפוש מניה בפספוסים") : null, list);
    })();
    return card;
  }
  function mineCard() {
    const card = h("div", { class: "card" }, h("p", { class: "muted", text: "טוען..." }));
    (async () => {
      let a;
      const short = sideNow() === "short";
      try { a = await api("/api/sim/analysis?side=" + sideNow()); } catch (e) { card.replaceChildren(h("p", { class: "neg", text: "הניתוח נכשל: " + e.message })); return; }
      const exp = exportLink("/api/export.csv?sim=1", "yair-trade-simulator.csv", "ייצוא כל העסקאות לאקסל");
      if (!a.n) { card.replaceChildren(h("p", { text: short ? "עוד אין עסקאות שורט שהסתיימו. הניתוח יופיע כשעסקאות שורט ייסגרו בסטופ, ביעד או בתום הזמן." : "עוד אין עסקאות לונג שהסתיימו. הניתוח יופיע כשעסקאות ייסגרו בסטופ, ביעד או בתום הזמן." }), exp); return; }
      const parts = [h("p", {}, short ? "עסקאות שורט: " : "עסקאות לונג: ", "נסגרו ", num(String(a.n)), " עסקאות: ", num(a.win + "%"), " ברווח, ממוצע ", num(rSigned(a.avg_r)), " לעסקה. ",
        ...Object.entries(a.exits).filter(([, n]) => n).map(([k, n]) => h("span", { class: "muted", text: k + " " + n + ". " }))),
        a.n < 30 ? h("div", { class: "banner" }, h("span", { text: "עם " + a.n + " עסקאות ההבדלים כאן הם רמז בלבד: מספיק שבוע אחד רע בשוק כדי לשנות אותם. ההשוואה האמינה היא \"בדיקת עבר\", על מאות עסקאות." })) : null,
        a.known < a.n ? h("p", { class: "muted small", text: "ל-" + (a.n - a.known) + " עסקאות ישנות לא נמצאו נתוני יום האיתות (הסריקה שלהן כבר לא שמורה). מעסקאות חדשות הם נשמרים עם העסקה." }) : null];
      for (const d of a.dims) {
        // 2.111, user 2026-12-21: folded by default; the title line says what is inside and which did best
        const best = d.groups.filter((g) => g.n >= 3 && g.avg_r !== null && g.avg_r !== undefined).sort((x, y) => y.avg_r - x.avg_r)[0];
        const det = h("details", { class: "mine-dim", open: S.mineOpen.has(d.label) },
          helpOn(h("summary", {}, h("b", { text: d.label }), h("span", { class: "muted small" }, " · " + d.groups.length + " קבוצות",
            best ? [" · הכי טוב: " + best.value + " ", num(rSigned(best.avg_r))] : "")), "sim-dim"),
          ...d.groups.map((g) => helpOn(statList([{ label: g.value, n: g.n, win: g.win, avg_r: g.avg_r }]), "sim-dim",
            d.label + ": " + g.value + ". " + sayStats(g, "העסקאות שלך מהסוג הזה") + (g.n < 10 ? " עם כל כך מעט עסקאות זה רמז בלבד." : ""))));
        det.addEventListener("toggle", () => { if (det.open) S.mineOpen.add(d.label); else S.mineOpen.delete(d.label); });
        parts.push(det);
      }
      parts.push(h("div", { class: "actions" }, exp));
      card.replaceChildren(...parts.filter(Boolean));
    })();
    return card;
  }
  let pbTimer = null;
  // Stock groups with how many stocks each holds (the past-data test and the strategy finder); none chosen yet =
  // every group that has stocks. f holds .groups and .max_symbols.
  // 2.71, user 2026-12-14: "filter by sector - technology, medicine, real estate - every sector in the market",
  // in the past test, the strategy engine, the discovery engine and the scan. The same ids and names as sectors.py.
  const SECTORS = [["tech", "טכנולוגיה"], ["health", "בריאות ורפואה"], ["fin", "פיננסים, בנקים וביטוח"], ["realestate", "נדל\"ן"],
    ["energy", "אנרגיה"], ["materials", "חומרים וכימיה"], ["industrials", "תעשייה"], ["utilities", "תשתיות: חשמל, מים, גז"],
    ["cons_disc", "צריכה מחזורית"], ["cons_staples", "צריכה בסיסית"], ["comm", "תקשורת ומדיה"], ["other", "אחר / לא ידוע"]];
  const SECTOR_LABEL = Object.fromEntries(SECTORS);
  function sectorPicker(f, note) {
    f.sectors = f.sectors || [];
    const count = h("span", { class: "muted small" });
    const sum = h("summary", {});
    const say = () => {
      count.textContent = f.sectors.length ? "רק מניות מהענפים שסימנת ייבדקו." : "לא סומן ענף: כל הענפים.";
      sum.textContent = "ענפים (סקטורים): " + (f.sectors.length ? f.sectors.map((x) => SECTOR_LABEL[x]).join(", ") : "כולם");
    };
    const box = ([id, label]) => h("label", { class: "gpick" }, h("input", { type: "checkbox", checked: f.sectors.includes(id), onchange: (ev) => {
      f.sectors = ev.target.checked ? f.sectors.concat(id) : f.sectors.filter((x) => x !== id); say(); } }), " " + label);
    say();
    const d = h("details", { class: "more secpick", "data-help": "sectors" }, sum,
      h("div", { class: "groups" }, h("div", { class: "grow" }, ...SECTORS.map(box)), count),
      h("p", { class: "muted small", text: note || "הענף של כל מניה נקרא פעם אחת ונשמר: מדפי המדדים (S&P), מרשימת נאסד\"ק, או מפרופיל החברה (ת\"א). מניה שהענף שלה לא נמצא בשום מקור נחשבת \"אחר\"." }));
    d.open = f.sectors.length > 0;
    return d;
  }
  function groupPicker(f, gs) {
    const have = gs.filter((g) => g.n > 0 || g.pending);
    if (!have.length) return { el: null, recount: () => {} };
    if (!f.groups) f.groups = have.map((g) => g.id);
    f.groups = f.groups.filter((id) => have.some((g) => g.id === id));
    const count = h("span", { class: "muted small" });
    const ids = () => have.filter((g) => f.groups.includes(g.id));
    const total = () => { const n = ids().reduce((a, g) => a + g.n, 0);
      count.replaceChildren("נבחרו עד ", num(n.toLocaleString("en-US")), " מניות", ...(n > f.max_symbols ? [" (ייבדקו ", num(f.max_symbols.toLocaleString("en-US")), " מהן, באקראי)"] : []),
        ...(f.groups.includes("nasdaq") && ids().length > 1 ? [". מניה שנמצאת בכמה קבוצות נבדקת פעם אחת"] : []), "."); };
    const box = (g) => h("label", { class: "gpick" }, h("input", { type: "checkbox", checked: f.groups.includes(g.id), onchange: (ev) => {
      f.groups = ev.target.checked ? f.groups.concat(g.id) : f.groups.filter((x) => x !== g.id); total(); } }),
      " " + g.label + " ", g.pending ? h("span", { class: "muted small", text: "(הרשימה תורד כשתפעיל)" }) : h("span", { class: "muted" }, "(", num(g.n.toLocaleString("en-US")), ")"));
    const row = (m, title) => { const list = have.filter((g) => g.market === m); return list.length ? h("div", { class: "grow" }, h("b", { class: "small", text: title }), ...list.map(box)) : null; };
    total();
    return { recount: total, el: h("div", { class: "groups" }, row("US", "ארה״ב:"), row("TA", "ת״א:"),
      have.some((g) => g.id === "ta90") ? h("p", { class: "muted small", text: "ת״א-125 = ת״א-35 + ת״א-90: סמן את שתיהן." }) : null, count) };
  }
  function pastCard() {
    const card = h("div", { class: "card" });
    const f = S.pbForm = S.pbForm || { years: 2, max_symbols: 300, groups: null };
    const sel = (items, cur, on) => h("select", { onchange: (ev) => on(ev.target.value) }, items.map(([v, t]) => h("option", { value: v, text: t, selected: String(v) === String(cur) })));
    let recount = () => {};
    const groupPick = (gs) => { const g = groupPicker(f, gs); recount = g.recount; return g.el; };
    const draw = async () => {
      clearTimeout(pbTimer);
      if (!card.isConnected && card.dataset.drawn) return;
      card.dataset.drawn = "1";
      let st;
      try { st = await api("/api/pbtest"); } catch (e) { card.replaceChildren(h("p", { class: "neg", text: "הבדיקה לא נטענה: " + e.message })); return; }
      const go = h("button", { class: "btn primary", text: st.running ? "בודק..." : "הרץ בדיקה", disabled: !!st.running, onclick: async () => {
        const res = await api("/api/pbtest/start", { years: f.years, max_symbols: f.max_symbols, groups: f.groups || undefined, sectors: f.sectors || [] });
        if (!res.ok) toast(res.message, true);
        draw();
      } });
      const short = sideNow() === "short";
      // 2.69: with a report on screen, the run's settings fold away ("the page is a bit complicated")
      const R0 = st.report;
      const R = R0 && (short ? R0.short : R0);
      const runParts = [
        h("p", { class: "hint", text: (scanWeek() ? "הבדיקה קוראת את הגרף השבועי, כמו הסריקה: בכל יום מסחר השבוע נקרא כמו שעמד באותו ערב, וכל איתות נספר פעם אחת בשבוע שלו. " : "") + (short ? "כל יום מסחר בשנים שנבחרו נקרא בדיוק כמו בסריקה, בתמונה ההפוכה: מגמה " + (scanWeek() ? "שבועית" : "חודשית") + " יורדת, תיקון למעלה בכל גובה, נר אדום חזק, נזילות. מכירה בחסר בלימיט, סטופ מעל שיא העלייה ויעד מתחת. סיגנלי הלונג נבדקים באותה ריצה, והתוצאות של כל צד נפרדות. "
          : "כל יום מסחר בשנים שנבחרו נקרא בדיוק כמו בסריקה: מגמה " + (scanWeek() ? "שבועית" : "חודשית") + " עולה, תיקון בכל עומק, נר חזרה, נזילות. באותה ריצה נבדקים גם כל סיגנלי השורט, והתוצאות של כל צד נפרדות. ") + "כל סיגנל מבוצע עם אותן פקודות של הסימולטור (לימיט, סטופ, יעד, זמן) ואחרי עמלות. אחר כך אותם סיגנלים נמדדים שוב עם שינוי אחד בכל פעם. זה לוקח כמה דקות ומוריד מחירים של שנים: עדיף על Wi-Fi. בטלפון אפשר לעבור לאפליקציה אחרת בזמן הבדיקה: היא ממשיכה ברקע, ובסוף מגיעה התראה. יותר שנים ויותר מניות = תוצאה אמינה יותר, אבל בדיקה ארוכה יותר (10 שנים על 1,000 מניות יכול לקחת חצי שעה ויותר)." }),
        groupPick(st.groups || []), sectorPicker(f),
        h("div", { class: "actions" }, h("label", { class: "small" }, "שנים ", sel([[1, "1"], [2, "2"], [3, "3"], [5, "5"], [7, "7"], [10, "10"]], f.years, (v) => { f.years = +v; })),
          h("label", { class: "small" }, "מניות ", sel([[100, "100"], [300, "300"], [600, "600"], [1000, "1,000"], [3000, "כולן"]], f.max_symbols, (v) => { f.max_symbols = +v; recount(); })), go,
          st.running ? h("button", { class: "btn danger", text: "בטל", onclick: async () => { await api("/api/pbtest/cancel", {}); setTimeout(draw, 800); } }) : null),
        h("p", { class: "muted small", text: st.other_running
          ? "מנוע האסטרטגיות רץ עכשיו במקביל. אפשר להריץ את שניהם ביחד; כל אחד ירוץ קצת לאט יותר, כי הם חולקים את אותו מעבד ואת אותו אינטרנט."
          : "אפשר להריץ את הבדיקה ואת מנוע האסטרטגיות באותו זמן." })];
      const runBox = R && !st.running ? (() => {
        const d = h("details", { class: "pbrun" }, h("summary", { class: "btn", text: "⟳ הרצה חדשה (שנים, מניות, קבוצות)" }), ...runParts);
        d.open = !!S.pbRunOpen;
        d.addEventListener("toggle", () => { S.pbRunOpen = d.open; });
        return helpOn(d, "pb-run");
      })() : helpOn(h("div", {}, ...runParts), "pb-run");
      const parts = [helpOn(h("h3", { text: "בדיקת עבר לאסטרטגיית התיקון: " + (short ? "שורט" : "לונג") }), "pbtest"),
        tabShown("backtest") ? h("p", { class: "muted small", text: "הבדיקה של אסטרטגיית הפריצות נמצאת בלשונית \"מעבדת פריצות\"." }) : null,
        R && !st.running ? h("p", { class: "muted small", text: "התוצאות של הבדיקה האחרונה. למטה, בכל חלק, הסבר איך לקרוא אותו. ובכפתור העוזר 🙋 אפשר לגעת בכל שורה ולקבל הסבר על המספרים שלה." }) : null,
        runBox];
      if (st.running) {
        const pct = st.total ? Math.round(100 * st.done / st.total) : 0;
        parts.push(h("p", { class: "small", text: (st.text || "") + " (" + st.done + " מתוך " + (st.total || "?") + " מניות)" }),
          h("div", { class: "progress" }, h("div", { class: "track" }, h("i", { class: "fill", style: "width:" + pct + "%" }))));
        pbTimer = setTimeout(draw, 2000);
      }
      if (st.error) parts.push(h("div", { class: "banner error" }, h("span", { text: st.error })));
      if (R0 && !st.running && short && !R) parts.push(h("div", { class: "banner info" }, h("span", { text: "הבדיקה האחרונה רצה לפני שנוסף השורט (גרסה 2.67). הרץ אותה שוב: באותה ריצה יהיו גם תוצאות לונג וגם תוצאות שורט." })));
      if (R && !st.running) parts.push(...pbReport(R));
      card.replaceChildren(...parts.filter(Boolean));          // a null part would show as the word "null"
    };
    draw();
    return card;
  }
  // ------------------------------------------------ forward tracking (2.37): one line on top, details on tap
  const LIGHT = { green: "🟢", yellow: "🟡", red: "🔴", none: "⚪" };
  // numbers like +0.62R or 83 kept left-to-right inside a Hebrew sentence
  // a date (07/12/2026) stays one piece, or its parts would be laid out right to left
  // 2.126: "+0.31 R" is one piece, and the hyphen of a Hebrew word ("ב-44") is not a minus
  // 2.128: and "S&P 500" is one piece (cut in two it read "500 S&P")
  const richText = (t) => String(t || "").split(/(S&P \d+|\d{1,2}\/\d{1,2}\/\d{2,4}|(?:[+\u2212]|(?<![\u05d0-\u05ea\d])-)?\d[\d,]*(?:\.\d+)?(?: ?R(?![A-Za-z]))?%?)/).map((p, i) => i % 2 ? num(p) : p);
  function forwardStrip() {
    const box = h("div", { class: "card fwdstrip" }, h("span", { class: "muted small", text: "מעקב קדימה..." }));
    api("/api/forward").then((b) => {
      const open = h("button", { type: "button", class: "btn small", text: "פרטים", onclick: () => {
        S.simTool = "finder"; renderSim();
        setTimeout(() => { const el = document.querySelector("#tab-sim .fwdboard"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); }, 600);
      } });
      box.className = "card fwdstrip " + (b.light || "none");
      helpOn(box, "fwd-strip", "מה עובד עכשיו: " + (b.text || "") + ((b.short || {}).records ? " שורט: " + (b.short.text || "") : ""));
      const sb = b.short || {};
      box.replaceChildren(h("div", { class: "fwd-row" }, h("span", { class: "fwd-dot", "aria-hidden": "true", text: LIGHT[b.light] || "⚪" }),
        h("div", { class: "fwd-text" }, h("b", { text: "מה עובד עכשיו: " }), ...richText(b.text),
          sb.records ? h("div", { class: "small" }, (LIGHT[sb.light] || "⚪") + " ", h("b", { text: "שורט: " }), ...richText(sb.text)) : null,
          b.auto_off ? h("div", { class: "muted small", text: "הסריקה היומית האוטומטית כבויה: המעקב מתעדכן רק כשאתה סורק." }) : null), open));
    }).catch(() => box.remove());
    return box;
  }
  function forwardBoard(b) {
    const short = b.side === "short";
    const out = [h("h3", { text: "מעקב קדימה: מה עובד בימים החדשים" + (short ? " (שורט)" : "") }),
      h("p", { class: "hint", text: "כל ערב, אחרי הסריקה הלילית, כל סיגנל חדש נרשם ונבדק עם אותן פקודות של הסימולטור, לבד. כל נוסחה נבדקת רק על ימים שאחרי שנבחרה, כלומר ימים שאף חיפוש לא ראה. נוסחה נחשבת \"עובדת\" רק אחרי " + 50 + " עסקאות לפחות, ברווח ברור." }),
      h("div", { class: "verdict " + (b.light === "green" ? "good" : b.light === "red" ? "bad" : "neutral"), "data-help": "fwd-light", "data-say": (b.text || "") + (b.best_text ? " " + b.best_text : "") }, h("p", {}, (LIGHT[b.light] || "") + " ", ...richText(b.text)),
        b.best_text ? h("p", {}, ...richText(b.best_text)) : null, b.hint ? h("p", { class: "muted" }, ...richText(b.hint)) : null,
        b.auto_off ? h("p", { class: "muted" }, ...richText(b.auto_off)) : null),
      h("p", { class: "muted small" }, "נרשמו ", num(String(b.records || 0)), " סיגנלים", b.since ? [" מאז ", num(fmtDate(b.since))] : "", ", ", num(String(b.closed || 0)), " כבר נסגרו.")];
    out.push(exportButton("board", "המעקב קדימה וכל האיתותים שלו"));
    const kind = { mine: short ? "מסנני השורט שלך" : "המסננים שלך", plain: "להשוואה", finder: "ממנוע האסטרטגיות" };
    for (const f of b.formulas || []) {
      const st = f.stats || {};
      const cls = f.red ? "no" : f.state === "working" ? "holds" : f.state === "not" ? "no" : "";
      out.push(helpOn(h("div", { class: "fcard " + cls },
        h("div", { class: "muted small", text: kind[f.kind] || "" }),
        h("div", { class: "fd-title", text: f.label }), h("div", { class: "muted small", text: f.exit_label }),
        h("div", { class: "fd-line" }, h("span", { class: "muted", text: f.since ? "מאז " + fmtDate(f.since) + ":" : "מתחילת המעקב:" }), " ",
          st.n ? [h("b", { class: (st.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(st.avg_r) }), " · "] : "",
          num(String(st.n || 0)), " עסקאות נסגרו", st.n ? [" · ", num(st.win + "%"), " ברווח"] : ""),
        f.expect && f.expect.avg_r !== null && f.expect.avg_r !== undefined ? h("div", { class: "muted small" }, "בבדיקת העבר: ", num(rSigned(f.expect.avg_r)), " לעסקה",
          f.expect.losing_streak ? [", רצף הפסדים גרוע ביותר ", num(String(f.expect.losing_streak))] : "", ".") : null,
        h("div", { class: "fd-twice " + (f.red || f.state === "not" ? "neg" : f.state === "working" ? "up" : "muted"), }, ...richText(f.red ? "🔴 " + f.red : f.state_text))),
        "fwd-formula", (kind[f.kind] || "") + ": " + f.label + ", " + f.exit_label + ". " + (f.since ? "נבדקת מאז " + fmtDate(f.since) + ". " : "") + (st.n ? sayStats(st, "בימים החדשים") : "עוד לא נסגרו עסקאות חדשות שעומדות בה.") + " " + (f.red ? f.red : f.state_text || "")));
    }
    return h("div", { class: "fwdboard" }, ...out);
  }
  // ------------------------------------------------ the strategy finder (2.35)
  let fdTimer = null;
  // ------------------------------------------------------------------ the discovery engine (2.71)
  // User 2026-12-14: "all the technical analysis in the market, every variation, run on all the stocks with no
  // filter - every filter an option - divided by market, index and sector; bring me a formula I did not enter, one
  // it created, that proved itself". His choices: several ways of measuring a trade; a formula that holds can be
  // applied to the scan by his tap.
  let dsTimer = null;
  const DS_STATUS = { holds: ["✓ החזיקה גם בשנים החדשות", "up"], beats: ["טובה מהממוצע, אבל לא הרוויחה אחרי עלויות", "warn"],
    weak: ["לא בבירור בשנים החדשות", "muted"], no: ["✗ לא החזיקה בשנים החדשות", "neg"], few: ["מעט מדי עסקאות בשנים החדשות כדי לדעת", "muted"] };
  function discoverCard() {
    const card = h("div", { class: "card dscard" });
    const f = S.dsForm = S.dsForm || { years: 5, max_symbols: 500, markets: ["US", "TA"], groups: null, sectors: [], cgroups: null, off: [] };
    const sel = (items, cur, on) => h("select", { onchange: (ev) => on(ev.target.value) }, items.map(([v, t]) => h("option", { value: v, text: t, selected: String(v) === String(cur) })));
    const draw = async () => {
      clearTimeout(dsTimer);
      if (!card.isConnected && card.dataset.drawn) return;
      card.dataset.drawn = "1";
      let st, cat;
      try { [st, cat] = await Promise.all([api("/api/discover"), S.dsCat ? Promise.resolve(S.dsCat) : api("/api/discover/catalog")]); }
      catch (e) { card.replaceChildren(h("p", { class: "neg", text: "מנוע הגילוי לא נטען: " + e.message })); return; }
      S.dsCat = cat;
      if (!f.cgroups) f.cgroups = cat.groups.map((g) => g.id);
      const nConds = () => cat.conditions.filter((c) => f.cgroups.includes(c.group) && !f.off.includes(c.id)).length;
      const est = h("p", { class: "muted small" });
      const estimate = () => {
        const rows = Math.min(cat.max_rows, f.max_symbols * f.years * 250);
        // measured (2.71): about 4 minutes of work per million stock-days with all 420 conditions on a PC, about 3
        // times that on a phone, plus the download of the prices
        const work = rows / 1e6 * 4 * (0.2 + 0.8 * nConds() / Math.max(1, cat.conditions.length)) * (cat.max_rows < 1e6 ? 3 : 1);
        const min = Math.max(1, Math.round(work + f.max_symbols / 300));
        est.replaceChildren("בערך ", num((rows / 1e6).toFixed(1)), " מיליון ימי מסחר של מניות, ", num(String(nConds())), " תנאים. זמן משוער: ",
          num(String(min)), " דקות או יותר (ההורדה הראשונה של המחירים לוקחת הכי הרבה). ",
          f.max_symbols * f.years * 250 > cat.max_rows ? "זה יותר ממה שנכנס בזיכרון של המכשיר, ולכן ייבדקו פחות מניות (מדגם קבוע)." : "");
      };
      const gp = groupPicker(f, cat.stock_groups || []);
      const mk = (m, label) => h("label", { class: "gpick" }, h("input", { type: "checkbox", checked: f.markets.includes(m), onchange: (ev) => {
        f.markets = ev.target.checked ? f.markets.concat(m) : f.markets.filter((x) => x !== m); } }), " " + label);
      const cg = h("div", { class: "groups" }, h("div", { class: "grow" }, ...cat.groups.map((g) => h("label", { class: "gpick" },
        h("input", { type: "checkbox", checked: f.cgroups.includes(g.id), onchange: (ev) => {
          f.cgroups = ev.target.checked ? f.cgroups.concat(g.id) : f.cgroups.filter((x) => x !== g.id); estimate(); } }),
        " " + g.label + " ", h("span", { class: "muted" }, "(", num(String(g.n)), ")")))));
      const each = h("details", { class: "more" }, h("summary", { text: "תנאים בודדים: לבטל תנאי מסוים (" + f.off.length + " בוטלו)" }));
      each.addEventListener("toggle", () => {
        if (!each.open || each.dataset.built) return;
        each.dataset.built = "1";
        for (const g of cat.groups) {
          each.append(h("h4", { text: g.label }), h("div", { class: "condlist" }, ...cat.conditions.filter((c) => c.group === g.id).map((c) =>
            h("label", { class: "gpick small" }, h("input", { type: "checkbox", checked: !f.off.includes(c.id), onchange: (ev) => {
              f.off = ev.target.checked ? f.off.filter((x) => x !== c.id) : f.off.concat(c.id); estimate(); } }), " " + c.label))));
        }
      });
      const go = h("button", { class: "btn primary", text: st.running ? "מחפש..." : "הפעל את מנוע הגילוי", disabled: !!st.running, onclick: async () => {
        const res = await api("/api/discover/start", { years: f.years, max_symbols: f.max_symbols, markets: f.markets, groups: f.groups || undefined,
          sectors: f.sectors, cond_groups: f.cgroups, off: f.off });
        if (!res.ok) toast(res.message, true);
        draw();
      } });
      const runBox = h("details", { class: "more fd-run", "data-help": "discover" }, h("summary", { text: st.running ? "מנוע הגילוי רץ עכשיו" : "הרצה חדשה של מנוע הגילוי" }));
      runBox.open = !!st.running || !st.report || !!S.dsRunOpen;
      runBox.addEventListener("toggle", () => { S.dsRunOpen = runBox.open; });
      const runParts = [h("h3", { text: "מנוע גילוי: נוסחה שהמנוע מוצא לבד" }),
        h("p", { class: "hint", text: "בלי שום מסנן ובלי אסטרטגיה: כל מניה בכל יום היא נקודת התחלה. המנוע מחשב על כל יום את כל תנאי הניתוח הטכני (" + cat.conditions.length + " תנאים: מגמה וממוצעים, מתנדים, תנודתיות, נפח, " +
          "כל סוגי הנרות היפניים, פערים, תבניות גרף, תמיכה והתנגדות, פיבונאצ'י, חוזק מול השוק והענף, מצב השוק ועונתיות), ומחפש נוסחה של תנאי אחד עד שלושה שאחריה התוצאה טובה בבירור מהממוצע של כל המניות באותם ימים. " +
          "כל נוסחה נמדדת בחמש דרכים לכל צד (החזקה 5, 10 ו-20 ימים, וסטופ ויעד לפי התנודה), אחרי עלויות. החיפוש רק בשנים הישנות; המובילות נבדקות שוב בשנים החדשות, שהחיפוש לא ראה." }),
        h("div", { class: "groups" }, h("div", { class: "grow" }, h("b", { class: "small", text: "שווקים:" }), mk("US", "ארה״ב"), mk("TA", "ת״א"))),
        gp.el, sectorPicker(f),
        h("details", { class: "more", "data-help": "ds-conds" }, h("summary", { text: "אילו תנאים לבדוק (כולם מסומנים)" }), cg, each),
        h("div", { class: "actions" },
          h("label", { class: "small" }, "שנים ", sel([[1, "1"], [2, "2"], [3, "3"], [5, "5"], [7, "7"], [10, "10"]], f.years, (v) => { f.years = +v; estimate(); })),
          h("label", { class: "small" }, "מניות ", sel([[100, "100"], [300, "300"], [500, "500"], [1000, "1,000"], [1500, "1,500"], [cat.max_stocks, "כולן"]], f.max_symbols,
            (v) => { f.max_symbols = +v; gp.recount(); estimate(); })), go,
          st.running ? h("button", { class: "btn danger", text: "בטל", onclick: async () => { await api("/api/discover/cancel", {}); setTimeout(draw, 800); } }) : null),
        est];
      estimate();
      if (st.running) {
        const pct = st.total ? Math.round(100 * st.done / st.total) : 0;
        runParts.push(h("p", { class: "small", text: (st.text || "") + (st.total > 1 ? " (" + st.done + " מתוך " + st.total + ")" : "") }),
          h("div", { class: "progress" }, h("div", { class: "track" }, h("i", { class: "fill", style: "width:" + pct + "%" }))));
        dsTimer = setTimeout(draw, 2500);
      }
      if (st.error) runParts.push(h("div", { class: "banner error" }, h("span", { text: st.error })));
      runBox.append(...runParts);
      const parts = [];
      if ((cat.formulas || []).length) parts.push(savedFormulas(cat.formulas, draw));
      parts.push(runBox);
      if (st.report && !st.running) parts.push(...discoverReport(st.report, cat, draw));
      card.replaceChildren(...parts);
    };
    draw();
    return card;
  }
  const dsPct = (v, d) => v === null || v === undefined ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + fmtNum(Math.abs(v), d === undefined ? 2 : d) + "%";
  function discoverReport(R, cat, redraw) {
    const out = [];
    const rich = (t) => t.split(/([+−-]?\d[\d,]*(?:\.\d+)?%?)/).map((p, i) => i % 2 ? num(p) : p);
    if (R.verdict) out.push(helpOn(h("div", { class: "verdict " + (R.verdict.tone || "neutral") }, h("b", { class: "verdict-head", text: "בשורה התחתונה" }),
      ...R.verdict.lines.map((t) => h("p", {}, ...rich(t)))), "ds-verdict", R.verdict.lines.join(" ")));
    const sc = R.scope || {};
    out.push(helpOn(h("p", { class: "small" }, "נבדקו ", num(String(R.stocks || 0)), " מניות",
      (sc.markets || []).length ? " (" + sc.markets.map(marketLabel).join(", ") + ")" : "",
      (sc.groups || []).length ? ", קבוצות: " + sc.groups.join(", ") : "", (sc.sectors || []).length ? ", ענפים: " + sc.sectors.join(", ") : "",
      ", ", num(fmtDate(R.from)), " עד ", num(fmtDate(R.to)), ": ", num((R.rows || 0).toLocaleString("en-US")), " ימי מסחר של מניות, ",
      num(String(R.conditions || 0)), " תנאים. החיפוש ראה רק את הימים שלפני ", num(fmtDate(R.split_day)), ", והבדיקה היא מ-", num(fmtDate(R.split_day)), " והלאה. עודכן ", num(fmtStamp(R.at)), "."),
      "ds-scope"), survivorNote());
    for (const n of R.notes || []) out.push(h("p", { class: "muted small", text: n }));
    out.push(helpOn(h("p", { class: "muted small" }, "נוסחאות שנבדקו (צירוף תנאים ודרך מדידה): ", num((R.tried || 0).toLocaleString("en-US")),
      ". במזל בלבד הטובה שבהן מגיעה בשנים הישנות לבערך z של ", num(String(R.luck_z || "–")), ". לכן מה שקובע הוא הבדיקה בשנים החדשות."), "ds-luck"));
    const side = sideNow();
    const S2 = R[side] || {};
    const fins = S2.finalists || [];
    out.push(h("h3", { text: (side === "short" ? "שורט" : "לונג") + ": הנוסחאות המובילות (" + fins.length + ")" }));
    if (!fins.length) out.push(h("p", { class: "hint", text: "אף נוסחה לא הייתה טובה בבירור מהממוצע בשנים הישנות (z של " + (R.older_z || 3) + " ויותר, לפחות " + (R.min_older || 100) + " עסקאות). " +
      "בצד הזה לא נמצא משהו שכדאי לבדוק. אפשר לנסות היקף אחר: שוק, ענף, יותר שנים או יותר מניות." }));
    const savedIds = new Set((cat.formulas || []).map((x) => x.id));
    for (const fin of fins) out.push(dsFinalist(fin, savedIds.has(fin.id), redraw));
    return out;
  }
  function dsStatsRow(label, st) {
    if (!st || !st.n) return h("tr", {}, h("td", { text: label }), h("td", { colspan: "6", class: "muted", text: "אין עסקאות" }));
    return h("tr", {}, h("td", { text: label }), h("td", {}, num(fmtNum(st.n))), h("td", { class: st.excess > 0 ? "up" : "neg" }, num(dsPct(st.excess))),
      h("td", { class: st.avg > 0 ? "up" : "neg" }, num(dsPct(st.avg))), h("td", {}, num(fmtNum(st.win, 1) + "%")),
      h("td", {}, num(st.z === null || st.z === undefined ? "–" : fmtNum(st.z, 1))), h("td", {}, num(String(st.months || 0))));
  }
  // 2.73: where a formula fits best - chosen in the older years only, checked once in the newer years
  const FIT_WORD = { fits: ["up", "✓ מתאימה במיוחד ל"], everywhere: ["muted", "עובדת גם ב"], all: ["muted", "בלי ענף או קבוצה שבולטים"],
    weak: ["muted", "לא בבירור ב"], no: ["neg", "✗ לא החזיקה ב"], few: ["muted", "מעט מדי עסקאות כדי לדעת ב"] };
  function dsFit(fin) {
    const fit = fin.fit;
    if (!fit) return h("p", { class: "muted small", text: "התאמה לענף ולקבוצה: הרץ שוב את מנוע הגילוי כדי לראות אותה (נוספה בגרסה 2.73)." });
    const [cls, word] = FIT_WORD[fit.status] || ["muted", ""];
    const nw = fit.newer || {}, rs = fit.rest || {};
    const head = fit.status === "all" ? word + ": עובדת על כל המניות שנבדקו."
      : fit.status === "everywhere" ? word + fit.label + ", אבל לא בבירור יותר משאר השוק."
      : fit.label ? word + fit.label + (fit.status === "fits" ? "." : ".") : "מעט מדי עסקאות בכל ענף וקבוצה כדי לבחור.";
    const row = (x) => h("tr", {}, h("td", { "data-label": "היקף" }, x.label, x.candidate ? null : h("span", { class: "muted small", text: " (מעט עסקאות)" })),
      h("td", { "data-label": "ישנות: עסקאות" }, num(String((x.older || {}).n || 0))), h("td", { "data-label": "ישנות: מעל הממוצע", class: ((x.older || {}).excess > 0 ? "up" : "neg") }, num(dsPct((x.older || {}).excess))),
      h("td", { "data-label": "חדשות: עסקאות" }, num(String((x.newer || {}).n || 0))), h("td", { "data-label": "חדשות: מעל הממוצע", class: ((x.newer || {}).excess > 0 ? "up" : "neg") }, num(dsPct((x.newer || {}).excess))));
    return helpOn(h("div", { class: "dsfit" },
      h("b", { class: "small", text: "איפה היא מתאימה: " }), h("span", { class: "small " + cls, text: head }),
      fit.label && nw.n ? h("p", { class: "small" }, "בשנים החדשות ב", fit.label, ": ", num(String(nw.n)), " עסקאות, ", num(dsPct(nw.excess)), " מעל הממוצע, ", num(dsPct(nw.avg)), " לעסקה אחרי עלויות, z ", num(nw.z === null || nw.z === undefined ? "–" : String(nw.z)),
        rs.n ? [" · בשאר השוק: ", num(dsPct(rs.excess)), " מעל הממוצע"] : "", ".") : null,
      h("p", { class: "muted small", text: "ההיקף נבחר לפי השנים הישנות בלבד, מתוך " + (fit.tried || 0) + " אפשרויות (שוק, קבוצה, ענף, קבוצה וענף), ונבדק פעם אחת בשנים החדשות. \"מתאימה\" = שם היא טובה בבירור מהממוצע, מרוויחה אחרי עלויות, וטובה בבירור יותר משאר השוק." }),
      (fit.table || []).length ? h("details", { class: "more" }, h("summary", { text: "האפשרויות המובילות בשנים הישנות" }),
        h("div", { class: "tablewrap" }, h("table", { class: "plain dstbl" },
          h("thead", {}, h("tr", {}, ["היקף", "ישנות: עסקאות", "ישנות: מעל הממוצע", "חדשות: עסקאות", "חדשות: מעל הממוצע"].map((t) => h("th", { scope: "col", text: t })))),
          h("tbody", {}, ...fit.table.map(row))))) : null), "ds-fit", "איפה היא מתאימה: " + head);
  }
  function dsBookButton(fin, redraw) {
    const holder = h("div", {});
    const btn = h("button", { type: "button", class: "btn small" + ((fin.fit || {}).status === "fits" ? " primary" : ""), text: "פתח סימולטור לנוסחה הזו" });
    btn.addEventListener("click", () => {
      if (holder.firstChild) { holder.replaceChildren(); return; }
      const fit = fin.fit || {}, sc = fit.scope || {};
      const pre = fit.status === "fits" ? { market: sc.market, groups: sc.group ? [sc.group] : [], sectors: sc.sector ? [sc.sector] : [] } : { market: sc.market || "US" };
      holder.replaceChildren(bookForm(pre, async (spec) => {
        if (fin.status !== "holds" && fit.status !== "fits" && !confirm("הנוסחה הזו לא החזיקה עד הסוף בשנים החדשות, ולא נמצא לה היקף שמתאים במיוחד. לפתוח לה סימולטור בכל זאת? הנוסחה תישמר ותופעל בסריקה.")) return false;
        const res = await api("/api/books/finalist", { id: fin.id, book: spec });
        if (!res.ok) { toast(res.message, true); return false; }
        toast("הסימולטור נוצר" + (res.note ? ", ו" + res.note : ".") + " הוא נמצא בלשונית הסימולטור" + (res.wait ? ". " + res.wait : ", ויפתח לבד את האיתותים של הנוסחה מהסריקה הבאה."));
        S.dsCat = null; S.simBook = res.book.id; holder.replaceChildren(); redraw(); return true;
      }, () => holder.replaceChildren(), (fin.side === "short" ? "שורט: " : "לונג: ") + fin.labels.join(" + ") + " · " + fin.exit_label));
    });
    return [btn, holder];
  }
  function dsFinalist(fin, saved, redraw) {
    const [word, cls] = DS_STATUS[fin.status] || ["", ""];
    const conds = h("ul", { class: "dsconds" }, ...fin.labels.map((l, i) => h("li", {}, l, " ", h("span", { class: "tag", text: ((S.dsCat || {}).groups || []).find((g) => g.id === fin.groups[i])?.label || "" }))));
    const tbl = h("div", { class: "tablewrap" }, h("table", { class: "plain dstbl" },
      h("thead", {}, h("tr", {}, ["", "עסקאות", "מעל הממוצע", "ממוצע לעסקה", "ברווח", "z", "חודשים"].map((t) => h("th", { scope: "col", text: t })))),
      h("tbody", {}, dsStatsRow("שנים ישנות (החיפוש)", fin.older), dsStatsRow("שנים חדשות (הבדיקה)", fin.newer), dsStatsRow("כל התקופה", fin.all))));
    const nw = fin.newer || {};
    const halves = (nw.halves || []).length === 2 ? h("p", { class: "small" }, "השנים החדשות בשני חצאים, מעל הממוצע: ", num(dsPct(nw.halves[0])), " ואז ", num(dsPct(nw.halves[1])), ".") : null;
    const tr = fin.truth || {};
    const years = h("div", { class: "tablewrap" }, h("table", { class: "plain" }, h("thead", {}, h("tr", {}, ["שנה", "עסקאות", "ממוצע לעסקה"].map((t) => h("th", { scope: "col", text: t })))),
      h("tbody", {}, ...((fin.all || {}).by_year || []).map((y) => h("tr", {}, h("td", {}, num(y.year)), h("td", {}, num(String(y.n))), h("td", { class: y.avg > 0 ? "up" : "neg" }, num(dsPct(y.avg))))))));
    const bd = fin.breakdown || {};
    const list = (title, items) => items && items.length ? h("div", {}, h("b", { class: "small", text: title }),
      h("div", { class: "statlist" }, items.map((x) => h("div", { class: "statrow" }, h("div", { class: "st-name", text: x.label }),
        h("div", { class: "st-nums" }, num(fmtNum(x.n)), " עסקאות · ", h("b", { class: (x.avg > 0 ? "up" : "neg") + " num", text: dsPct(x.avg) }), " לעסקה"))))) : null;
    const more = h("details", { class: "more" }, h("summary", { text: "פירוט: לפי שנה, שוק, קבוצה וענף" }),
      h("p", { class: "small" }, "חציון לעסקה ", num(dsPct(tr.median)), " · ממוצע בלי 5% העסקאות הטובות ", num(dsPct(tr.avg_wo_best)),
        " · רצף הפסדים ארוך ", num(String(tr.losing_streak || 0)), " · ", num(fmtNum(tr.per_year, 0)), " עסקאות בשנה, ב-", num(String(tr.stocks || 0)), " מניות"),
      years, list("לפי שוק", bd.market), list("לפי קבוצת מניות", bd.group), list("לפי ענף", bd.sector));
    const btn = saved ? h("span", { class: "muted small", text: "✓ שמורה ברשימת הנוסחאות שלמעלה" })
      : h("button", { type: "button", class: "btn small" + (fin.status === "holds" ? " primary" : ""), text: "שמור את הנוסחה", onclick: async (ev) => {
        if (fin.status !== "holds" && !confirm("הנוסחה הזו לא החזיקה עד הסוף בבדיקה בשנים החדשות. לשמור אותה בכל זאת? שמירה לא מפעילה אותה בסריקה.")) return;
        ev.target.disabled = true;
        const res = await api("/api/formulas/save", { id: fin.id });
        if (!res.ok) { toast(res.message, true); ev.target.disabled = false; return; }
        toast("הנוסחה נשמרה. אפשר להפעיל אותה בסריקה ברשימה שלמעלה." + (weeklyScan() ? " היא קוראת גרף יומי, ולכן תמתין כל עוד הסריקה שבועית." : ""));
        S.dsCat = null; redraw();
      } });
    const [bookBtn, bookHolder] = dsBookButton(fin, redraw);
    return helpOn(h("div", { class: "dsfin " + fin.status },
      h("div", { class: "dsfin-head" }, h("span", { class: "chip " + cls, text: word }), h("span", { class: "small", text: fin.exit_label })),
      conds, tbl, halves, dsFit(fin), more, h("div", { class: "actions" }, btn, bookBtn), bookHolder), "ds-fin",
      "נוסחה: " + fin.labels.join(" + ") + ". " + fin.exit_label + ". " + word + ". בשנים החדשות: " + (nw.n || 0) + " עסקאות, " + dsPct(nw.excess) + " מעל הממוצע, " + dsPct(nw.avg) + " לעסקה אחרי עלויות, z " + (nw.z === undefined || nw.z === null ? "–" : nw.z) + ".");
  }
  // 2.128, user 2026-12-24: only stocks of the weekly chart
  const FM_WAIT = "הנוסחאות קוראות את הגרף היומי, והסריקה קוראת עכשיו רק את הגרף השבועי. לכן הן ממתינות: הן שמורות ולא נבדקות, ויחזרו לבד אם תעביר את הסריקה לגרף היומי (בלשונית מסננים).";
  function savedFormulas(list, redraw) {
    const card = h("div", { class: "dssaved", "data-help": "ds-saved" }, h("h3", { text: "הנוסחאות ששמרת" }),
      weeklyScan() ? h("div", { class: "banner info", "data-help": "fm-wait" }, h("span", { text: FM_WAIT })) : null,
      h("p", { class: "hint", text: "נוסחה פעילה נבדקת בכל סריקה, ליד האסטרטגיה הרגילה. האיתותים שלה מופיעים בתוצאות בקבוצה \"נוסחאות\", נרשמים בלוח התוצאות לחוד, ואפשר לפתוח אותם בסימולטור באותן פקודות שהמנוע מדד." }));
    for (const fm of list) {
      const [word, cls] = DS_STATUS[fm.status] || ["", ""];
      const tog = h("input", { type: "checkbox", checked: !!fm.active, onchange: async (ev) => {
        const on = ev.target.checked;
        if (on && fm.status !== "holds" && !confirm("הנוסחה הזו לא החזיקה עד הסוף בבדיקה בשנים החדשות. להפעיל אותה בסריקה בכל זאת?")) { ev.target.checked = false; return; }
        const res = await api("/api/formulas/active", { id: fm.id, on });
        if (!res.ok) { toast(res.message, true); ev.target.checked = !on; return; }
        toast(!on ? "הנוסחה כובתה: היא לא תיבדק בסריקות." : weeklyScan() ? "הנוסחה סומנה כפעילה, והיא ממתינה: הסריקה קוראת עכשיו רק את הגרף השבועי." : "הנוסחה פעילה: היא תיבדק בסריקה הבאה.");
        S.dsCat = null;
      } });
      const del = h("button", { type: "button", class: "btn link", text: "מחק", onclick: async () => {
        if (!confirm("למחוק את הנוסחה מהרשימה? העסקאות שכבר נרשמו בלוח התוצאות נשארות.")) return;
        const res = await api("/api/formulas/delete", { id: fm.id });
        if (!res.ok) { toast(res.message, true); return; }
        S.dsCat = null; redraw();
      } });
      const nw = fm.newer || {};
      card.append(h("div", { class: "dssaved-row" },
        h("label", { class: "chk" }, tog, h("span", {}, h("b", { text: (fm.side === "short" ? "שורט: " : "לונג: ") + (fm.labels || []).join(" + ") }),
          h("span", { class: "muted small", style: "display:block" }, fm.exit_label + " · ", h("span", { class: cls, text: word }),
            nw.n ? [" · בשנים החדשות: ", num(String(nw.n)), " עסקאות, ", num(dsPct(nw.avg)), " לעסקה"] : "", " · נשמרה ", num(fmtDate(fm.saved_at))))),
        del));
    }
    return card;
  }
  // 2.51: the double check again in the careful count (finder.careful). Only a line: the order, the button and the
  // verdict stay with the check above it.
  const CAREFUL = { holds: ["up", "✓ עובר גם כך"], same: ["muted", "מרוויח, אבל לא בבירור יותר מהאסטרטגיה הבסיסית"],
    weak: ["muted", "לא בבירור: יכול להיות מזל"], no: ["neg", "✗ לא מרוויח"] };
  const carefulTwice = (x) => {
    const c = x.careful && CAREFUL[x.careful.twice];
    return c ? h("div", { class: "fd-line small" }, h("span", { class: "muted", text: "בספירה זהירה: " }), h("span", { class: c[0], text: c[1] })) : null;
  };
  const carefulNote = () => h("p", { class: "muted small", text: "\"בספירה זהירה\": עסקאות מאותו שבוע עולות ויורדות יחד עם השוק, ולכן כאן כל שבוע נספר כאירוע אחד, ולא כל עסקה בנפרד. "
    + "אם המילה הזהירה חלשה יותר מהרגילה, התוצאה פחות בטוחה ממה שנראה. זה מידע בלבד: הספים, הכפתורים וההמלצות לא משתנים בגללו." });
  const TWICE = { holds: ["up", "✓ עבר את הבדיקה: הרוויח בבירור גם בשנים שהחיפוש לא ראה, ויותר מהאסטרטגיה הבסיסית"],
    same: ["muted", "הרוויח גם בשנים האחרונות, אבל לא יותר מהאסטרטגיה הבסיסית"],
    weak: ["muted", "הרוויח בשנים האחרונות, אבל לא בבירור: יכול להיות מזל"],
    few: ["muted", "מעט מדי עסקאות בשנים האחרונות כדי לבדוק"],
    no: ["neg", "✗ לא חזר: בשנים שהחיפוש לא ראה הוא לא הרוויח. כנראה מקרה"] };
  function truthBox(t, risk) {
    if (!t || t.median_r === undefined) return null;
    const R = (v) => num(rSigned(v));
    const li = (...c) => h("li", {}, ...c);
    return h("ul", { class: "truth" },
      li("חציון: ", R(t.median_r), " לעסקה. חצי מהעסקאות היו מעליו וחצי מתחתיו, אז עסקאות ענק בודדות לא משפיעות עליו."),
      t.cut ? li("בלי ", num(String(t.cut)), " העסקאות הכי טובות (5%): ", R(t.avg_wo_best), " לעסקה.", t.avg_wo_best <= 0 ? h("b", { class: "neg", text: " בלעדיהן אין רווח." }) : "") : null,
      t.top5_share !== null && t.top5_share !== undefined ? li("5 העסקאות הכי טובות הביאו ", num(t.top5_share + "%"), " מכל הרווח.") : null,
      li("רצף ההפסדים הארוך ביותר: ", num(String(t.losing_streak)), " עסקאות ברצף. כך נראה שבוע רע שעדיין \"נורמלי\" לשיטה הזו."),
      li("הירידה הגדולה ביותר מהשיא: ", R(t.max_dd_r), risk ? [". בסיכון של ", num(risk + "%"), " לעסקה: בערך ", num(fmtNum(Math.abs(t.max_dd_r) * risk, 0) + "%"), " מהחשבון"] : "", "."),
      t.avg_days ? li("עסקה נמשכה בממוצע ", num(String(t.avg_days)), " ימי מסחר.") : null,
      li("כ-", num(String(t.per_year)), " עסקאות בשנה, כ-", R(t.r_per_year), " בשנה."),
      t.years_n ? li("שנים ברווח: ", num(t.years_pos + " מתוך " + t.years_n), " (", ...(t.by_year || []).flatMap((y, i) => [i ? ", " : "", num(y.year), ": ", R(y.total_r)]), ").") : null);
  }
  function finderCard() {
    const card = h("div", { class: "card" });
    const f = S.fdForm = S.fdForm || { years: 5, max_symbols: 1000, groups: null };
    const sel = (items, cur, on) => h("select", { onchange: (ev) => on(ev.target.value) }, items.map(([v, t]) => h("option", { value: v, text: t, selected: String(v) === String(cur) })));
    const draw = async () => {
      clearTimeout(fdTimer);
      if (!card.isConnected && card.dataset.drawn) return;
      card.dataset.drawn = "1";
      let st;
      try { st = await api("/api/finder"); } catch (e) { card.replaceChildren(h("p", { class: "neg", text: "המנוע לא נטען: " + e.message })); return; }
      const gp = groupPicker(f, st.groups || []);
      const go = h("button", { class: "btn primary", text: st.running ? "מחפש..." : "הפעל את המנוע", disabled: !!st.running, onclick: async () => {
        const res = await api("/api/finder/start", { years: f.years, max_symbols: f.max_symbols, groups: f.groups || undefined, sectors: f.sectors || [] });
        if (!res.ok) toast(res.message, true);
        draw();
      } });
      let board = null;
      try { board = await api("/api/forward"); } catch (e) { board = null; }
      const runBox = h("details", { class: "more fd-run", "data-help": "finder" }, h("summary", { text: st.running ? "המנוע רץ עכשיו" : "הרצה חדשה של המנוע (חיפוש על שנים אחורה)" }));
      runBox.open = !!st.running || !st.report || !!S.fdRunOpen;
      runBox.addEventListener("toggle", () => { S.fdRunOpen = runBox.open; });
      const runParts = [h("h3", { text: "מנוע אסטרטגיות: מה עבד, לבד או בשילוב" }),
        h("p", { class: "hint", text: "המנוע עובר על כל הסיגנלים של אסטרטגיית התיקון בשנים ובמניות שבחרת, וגם על כל סיגנלי השורט: שני חיפושים נפרדים באותה ריצה. הוא בודק כל תנאי לבד, כל זוג תנאים, ושלשות שנבנות מהזוגות הכי טובים, וכל אחד מהם עם 4 סוגי יציאה: יעד 1:1, 1.5:1, 2:1 וסטופ רחב. כשבודקים כל כך הרבה שילובים, חלק ייראו מעולים סתם במקרה. לכן החיפוש רואה רק את 70% השנים הישנות, והשילובים הכי טובים נבדקים פעם אחת על 30% השנים האחרונות, שהחיפוש לא ראה. שילוב מסומן ✓ רק אם הוא הרוויח שם בבירור, וגם יותר מהאסטרטגיה הבסיסית." }),
        h("p", { class: "muted small", text: "המסננים הנוספים שהפעלת לא מופעלים כאן: כל שילוב נבדק מאותה נקודת התחלה. מומלץ 5 עד 10 שנים והרבה מניות. זה לוקח זמן, לפעמים יותר משעה, כי צריך להוריד מחירים של שנים. אפשר לעבור לאפליקציה אחרת: המנוע ממשיך ברקע, ובסוף מגיעה התראה. עדיף מחובר לחשמל ול-Wi-Fi." }),
        gp.el, sectorPicker(f),
        h("div", { class: "actions" }, h("label", { class: "small" }, "שנים ", sel([[1, "1"], [2, "2"], [3, "3"], [5, "5"], [7, "7"], [10, "10"]], f.years, (v) => { f.years = +v; })),
          h("label", { class: "small" }, "מניות ", sel([[300, "300"], [1000, "1,000"], [3000, "3,000"], [st.max_stocks || 6000, "כולן"]], f.max_symbols, (v) => { f.max_symbols = +v; gp.recount(); })), go,
          st.running ? h("button", { class: "btn danger", text: "בטל", onclick: async () => { await api("/api/finder/cancel", {}); setTimeout(draw, 800); } }) : null),
        h("p", { class: "muted small", text: st.other_running
          ? "בדיקת העבר רצה עכשיו במקביל. אפשר להריץ את שניהם ביחד; כל אחד ירוץ קצת לאט יותר, כי הם חולקים את אותו מעבד ואת אותו אינטרנט."
          : "אפשר להריץ את המנוע ואת בדיקת העבר באותו זמן." })];
      if (st.running) {
        const pct = st.total ? Math.round(100 * st.done / st.total) : 0;
        runParts.push(h("p", { class: "small", text: (st.text || "") + (st.total > 1 ? " (" + st.done + " מתוך " + st.total + ")" : "") }),
          h("div", { class: "progress" }, h("div", { class: "track" }, h("i", { class: "fill", style: "width:" + pct + "%" }))));
        fdTimer = setTimeout(draw, 2500);
      }
      if (st.error) runParts.push(h("div", { class: "banner error" }, h("span", { text: st.error })));
      runBox.append(...runParts.filter(Boolean));
      const parts = [];
      const short = sideNow() === "short";
      const shownBoard = board && (short ? board.short : board);
      if (shownBoard) parts.push(forwardBoard(shownBoard));
      parts.push(runBox);
      const shownReport = st.report && (short ? (st.report.short ? Object.assign({ notes: st.report.notes, groups: st.report.groups }, st.report.short) : null) : st.report);
      if (st.report && !st.running && short && !shownReport) parts.push(h("div", { class: "banner info" }, h("span", { text: "הריצה האחרונה של המנוע הייתה לפני שנוסף השורט (גרסה 2.67). הפעל אותו שוב: באותה ריצה הוא יחפש גם ללונג וגם לשורט." })));
      if (shownReport && !st.running) {
        const last = h("details", { class: "more fd-last" }, h("summary", { text: "תוצאות הריצה האחרונה של המנוע" + (short ? ", שורט" : "") + " (" + fmtDate(shownReport.at) + ")" }), ...finderReport(shownReport));
        last.open = !!S.fdLastOpen || (Date.now() - Date.parse(shownReport.at) < 36e5 * 24);
        last.addEventListener("toggle", () => { S.fdLastOpen = last.open; });
        parts.push(last);
      }
      card.replaceChildren(...parts);
    };
    draw();
    return card;
  }
  // 2.126: a test that read the other chart says nothing about the scan of now: said at its top, and nothing is applied from it
  const repWeek = (R) => ((R || {}).frame || "day") === "week";
  const otherChart = (R) => !!R && repWeek(R) !== scanWeek();
  // 2.127: so does one from before the correction was limited by the Fibonacci range alone (every correction was held to 10%)
  const oldLimit = (R) => !!R && R.limit !== "fib";
  const notNow = (R) => otherChart(R) || oldLimit(R);
  const otherNote = (R) => (otherChart(R) ? h("div", { class: "banner info" }, h("span", { text: "הדוח הזה קרא את הגרף ה" + (repWeek(R) ? "שבועי" : "יומי") +
    ", והסריקה קוראת עכשיו את הגרף ה" + (scanWeek() ? "שבועי" : "יומי") + ". הרץ אותו שוב כדי לקבל מספרים שמתאימים לסריקה. עד אז אי אפשר להחיל ממנו שינויים." }))
    : oldLimit(R) ? h("div", { class: "banner info" }, h("span", { text: "הדוח הזה נעשה כשכל תיקון הוגבל ל-10%. מגרסה 2.127 הגבול הוא לפי פיבונאצ'י בלבד, ולכן המספרים כאן כבר לא מתארים את הסריקה. הרץ אותו שוב. עד אז אי אפשר להחיל ממנו שינויים." })) : null);
  function finderReport(R) {
    const out = [otherNote(R)].filter(Boolean);
    const rich = (t) => t.split(/([+−-]?\d+(?:\.\d+)?R|\d[\d,]*(?:\.\d+)?%?)/).map((p, i) => i % 2 ? num(p) : p);
    if (R.verdict) out.push(helpOn(h("div", { class: "verdict " + (R.verdict.tone || "neutral") }, h("b", { class: "verdict-head", text: "בשורה התחתונה" }),
      ...R.verdict.lines.map((t) => h("p", {}, ...rich(t)))), "finder-verdict", R.verdict.lines.join(" ")));
    out.push(h("p", { class: "small" }, "נבדקו ", num(String(R.stocks || 0)), " מניות", (R.groups || []).length ? " (" + R.groups.join(", ") + ")" : "", ", ",
      num(fmtDate(R.from)), " עד ", num(fmtDate(R.to)), ": ", num((R.signals || 0).toLocaleString("en-US")), " סיגנלים. ",
      R.split_day ? ["החיפוש: עד ", num(fmtDate(R.split_day)), ". הבדיקה: מ-", num(fmtDate(R.split_day)), ". "] : "",
      "עודכן ", num(fmtStamp(R.at)), "."), survivorNote(), exportButton("finder", "תוצאות המנוע"));
    for (const n of R.notes || []) out.push(h("p", { class: "muted small", text: n }));
    const risk = Number(((S.state.settings || {}).track || {}).risk_per_trade_pct) || 0;
    const b = R.base;
    const short = R.side === "short";
    if (b && b.n) out.push(helpOn(h("h3", { text: short ? "השורט הבסיסי, בלי תנאים נוספים" : "האסטרטגיה הבסיסית, בלי תנאים נוספים" }), "finder-base"),
      ...[["כל התקופה", b], ["השנים הישנות (החיפוש)", b.older], ["השנים האחרונות (הבדיקה)", b.newer]].map(([lab, x]) => helpOn(statList([{ label: lab, n: x.n, win: x.win, avg_r: x.avg_r }]), "finder-base",
        (short ? "השורט הבסיסי" : "האסטרטגיה הבסיסית") + ", " + lab + ": " + sayStats(x))),
      helpOn(h("details", { class: "more" }, h("summary", { text: "האמת על המספר" }), truthBox(b.truth, risk)), "finder-truth"));
    const fin = R.finalists || [];
    if (fin.length) out.push(h("h3", { text: "השילובים הכי טובים (" + fin.length + ")" }),
      h("p", { class: "muted small", text: "לפי הסדר: קודם מה שעבר את הבדיקה, ובתוך כל קבוצה לפי תוצאת החיפוש. תנאי שלא מוסיף כלום לשילוב קצר יותר הוסר, כי פחות תנאים משאירים יותר עסקאות." }),
      carefulNote());
    for (const x of fin) {
      const [cls, word] = TWICE[x.twice] || ["muted", ""];
      const line = (t, st) => h("div", { class: "fd-line" }, h("span", { class: "muted", text: t }), " ", h("b", { class: (st.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(st.avg_r) }),
        " · ", num(String(st.n || 0)), " עסקאות", st.n ? [" · ", num(st.win + "%"), " ברווח"] : "");
      const apply = x.twice === "holds" && !x.plain && !notNow(R) ? (() => {
        const holder = h("div", { class: "applybox" });
        const ids = x.filters.concat(x.exit);
        const where = short ? "במסנני השורט" : "במסננים";
        const btn = h("button", { type: "button", class: "btn primary small", text: short ? "הכנס את השילוב למסנני השורט" : "הכנס את השילוב למסננים", onclick: () => holder.replaceChildren(
          h("p", { class: "small", text: where + " יופעלו רק: " + (x.filters.length ? x.label + ", " : "") + x.exit_label + ". " + (short ? "מסנני השורט" : "המסננים") + " הנוספים שפעילים עכשיו ייכבו, ובמסך \"מסננים\" אפשר להדליק אותם שוב. התנאים של האסטרטגיה שלך נשארים, והשילוב נמדד בלעדיהם. להמשיך?" }),
          h("button", { type: "button", class: "btn small primary", text: "כן", onclick: async () => {
            const res = await rulesCall("/api/rules/apply_set", { ids, side: short ? "short" : "long", source: { finder: true, report_at: R.at, years: R.years, stocks: R.stocks, n: x.all.n, avg_r: x.all.avg_r, win: x.all.win, newer_avg_r: x.newer.avg_r, newer_n: x.newer.n } }, short ? "השילוב נכנס למסנני השורט." : "השילוב נכנס למסננים.");
            if (res && S.simToolDraw) S.simToolDraw();
          } }), " ", h("button", { type: "button", class: "btn small", text: "לא", onclick: () => holder.replaceChildren(btn) })) });
        holder.append(btn);
        return holder;
      })() : null;
      out.push(helpOn(h("div", { class: "fcard " + x.twice },
        h("div", { class: "fd-title", text: x.label }), h("div", { class: "muted small", text: x.exit_label + (x.share ? " · " + x.share + "% מהסיגנלים" : "") }),
        line("בשנים הישנות (החיפוש):", x.older), line("בשנים האחרונות (הבדיקה):", x.newer),
        h("div", { class: "fd-twice " + cls, text: word }), carefulTwice(x),
        h("details", { class: "more" }, h("summary", { text: "האמת על המספר" }), truthBox(x.truth, risk)),
        (x.groups || []).length > 1 ? h("details", { class: "more" }, h("summary", { text: "לפי קבוצת מניות" }), statList(x.groups.map((g) => ({ label: g.label, n: g.n, win: g.win, avg_r: g.avg_r,
          extra: g.n < 30 ? h("span", { class: "muted small", text: "מעט מדי כדי לשפוט" }) : null })))) : null,
        apply), "finder-finalist", "שילוב: " + x.label + ", " + x.exit_label + ". " + sayStats(x.older, "בשנים הישנות, שבהן החיפוש בחר אותו") + " " + sayStats(x.newer, "בשנים האחרונות, שהחיפוש לא ראה") + " " + word + "." + (apply ? " אפשר להכניס אותו למסננים בכפתור." : otherChart(R) ? " אי אפשר להכניס אותו עכשיו: הוא נמצא על הגרף השני." : " אי אפשר להכניס אותו, כי הוא לא עבר את הבדיקה בשנים האחרונות.")));
    }
    return out;
  }
  // ------------------------------------------------ the person's improvements (2.29)
  // 2.67: long and short. One switch (S.side) for the simulator's tools and the Filters screen; each side has its
  // own list of improvements (settings.strategy_rules / strategy_rules_short), its own report and its own tracking.
  const SIDE_NAME = { long: "לונג", short: "שורט" };
  function sideNow() { return S.side === "short" ? "short" : "long"; }
  function myRules(side) {
    const key = (side || sideNow()) === "short" ? "strategy_rules_short" : "strategy_rules";
    return ((S.state.settings || {})[key] || []).filter((r) => r && r.id);
  }
  // both lists, for screens that show both sides at once (the results)
  function allActiveRules() {
    return myRules("long").filter((r) => r.active !== false)
      .concat(myRules("short").filter((r) => r.active !== false).map((r) => Object.assign({}, r, { label: "שורט: " + r.label })));
  }
  function sideSwitch(onChange, note) {
    const seg = h("div", { class: "gseg sideseg", role: "group", "aria-label": "צד העסקאות" }, ["long", "short"].map((v) => h("button", {
      type: "button", class: sideNow() === v ? "on" : "", "aria-pressed": sideNow() === v ? "true" : "false", text: SIDE_NAME[v],
      onclick: () => { if (sideNow() === v) return; S.side = v; onChange(); } })));
    return h("div", { class: "sidebox" }, h("span", { class: "small", text: "מציג: " }), seg, note ? h("span", { class: "muted small", text: note }) : null);
  }
  async function rulesCall(path, body, okText) {
    try {
      body = Object.assign({ side: sideNow() }, body);           // the list of the side on screen (2.67)
      const res = await api(path, body);
      if (!res.ok) { toast(res.message || "השינוי לא נשמר.", true); return null; }
      await reloadState();
      if (okText) toast(okText + ((res.replaced || []).length ? " במקום: " + res.replaced.join(", ") + "." : "") + " הסריקה הבאה תציג את התוצאות לפיו.");
      return res;
    } catch (e) { toast("השינוי לא נשמר: " + e.message, true); return null; }
  }
  // "Apply" next to a row of the test: one more tap to confirm, in the page itself.
  function applyButton(id, label, source, R) {
    if (notNow(R)) return h("span", { class: "muted small", text: otherChart(R) ? "הדוח מהגרף השני: לא להחלה עכשיו." : "הדוח מלפני הגבול לפי פיבונאצ'י: לא להחלה עכשיו." });
    const exit = ["r15", "r20", "wide"].includes(id);
    const where = R.side === "short" ? "במסנני השורט" : "במסננים", to = R.side === "short" ? "למסנני השורט" : "למסננים";
    const holder = h("span", { class: "applybox" });
    const ask = () => holder.replaceChildren(h("span", { class: "small", text: (exit ? "לקבוע " + where + ": " : "להוסיף " + to + ": ") + label + "? " }),
      h("button", { type: "button", class: "btn small primary", text: "כן", onclick: async () => {
        const res = await rulesCall("/api/rules/apply", { id, side: R.side === "short" ? "short" : "long", source: Object.assign({ report_at: R.at, years: R.years, stocks: R.stocks }, source) },
          (exit ? "נקבע " + where + ": " : "נוסף " + to + ": ") + label + ".");
        if (res && S.simToolDraw) S.simToolDraw();
      } }),
      h("button", { type: "button", class: "btn small", text: "לא", onclick: () => holder.replaceChildren(btn) }));
    const btn = h("button", { type: "button", class: "btn small", text: exit ? "קבע " + where : "הוסף " + to, onclick: ask });
    holder.append(btn);
    return holder;
  }
  // ------------------------------------------------ the past test's report, in order (2.69)
  // User 2026-12-14: "what is the basic strategy? ... I did not understand what the numbers mean with the filters ...
  // some I can not choose ... the ideas give good results but I can not apply them ... make order in the results of
  // the past test, clearer, more detailed, more explained, more accessible; if there are things worth applying, so
  // that they can be applied". The order: the bottom line; without your filters against with them; what is worth
  // doing (each with its button); then every part folded, each with a plain explanation of how to read it.
  // Every item carries the assistant's hooks (helpOn): its guide topic, and a sentence of what its own numbers say.
  const CLEAR = 3, MIN_N = 30;
  function helpOn(el, topic, say) {
    if (el && el.setAttribute) { if (topic) el.setAttribute("data-help", topic); if (say) el.setAttribute("data-say", say); }
    return el;
  }
  const per100 = (r) => Math.abs(Math.round((r || 0) * 100));
  function sayStats(st, what) {
    if (!st || !st.n) return (what ? what + ": " : "") + "אין עסקאות שנסגרו.";
    return (what ? what + ": " : "") + st.n + " עסקאות, " + st.win + "% מהן ברווח, ממוצע " + rSigned(st.avg_r) + " לעסקה - "
      + (st.avg_r > 0 ? "רווח" : st.avg_r < 0 ? "הפסד" : "בלי רווח ובלי הפסד") + " של בערך " + per100(st.avg_r) + " ₪ על כל 100 ₪ שמסכנים בעסקה.";
  }
  function sayDiff(z, n, twice) {
    if ((n || 0) < MIN_N) return "מעט מדי עסקאות כדי לשפוט: תוצאה כזו יכולה לצאת גם במזל.";
    if (z === null || z === undefined) return "";
    const tw = twice === "holds" ? " וזה חזר גם בשנים האחרונות." : twice === "no" ? ", אבל זה לא חזר בשנים האחרונות - כנראה מקרה." : twice === "weak" ? ", ובשנים האחרונות זה חזר רק חלש." : ".";
    if (z >= CLEAR) return "ההבדל ברור (z " + fmtNum(z, 1) + ": קשה להסביר אותו במזל)" + tw;
    if (z <= -CLEAR) return "ההבדל ברור לרעה (z " + fmtNum(z, 1) + ")" + tw;
    if (Math.abs(z) >= 1.5) return "יש רמז להבדל (z " + fmtNum(z, 1) + "), אבל הוא לא ברור: יכול להיות מזל.";
    return "אין הבדל ברור (z " + fmtNum(z, 1) + "): כנראה מזל.";
  }
  // a condition's row, in one word (the Filters screen's rule: z of 3, 30 trades, not failing the newer years)
  function rowWord(r) {
    if (!r || !r.n || r.n < MIN_N) return ["few", "muted", "מעט מדי עסקאות"];
    if (r.applied && (r.z || 0) <= -CLEAR) return ["hurts", "neg", "פעיל אצלך ופוגע"];
    if (r.applied) return ["on", "on", "✓ כבר פעיל אצלך"];
    if ((r.z || 0) >= CLEAR && r.twice !== "no") return ["good", "up", "עוזר בבירור"];
    if ((r.z || 0) >= CLEAR) return ["luck", "muted", "נראה טוב, אבל לא חזר"];
    if ((r.z || 0) <= -CLEAR) return ["bad", "neg", "פוגע בבירור"];
    if (Math.abs(r.z || 0) >= 1.5) return ["maybe", (r.z > 0 ? "up" : "neg") + " soft", r.z > 0 ? "אולי עוזר, לא ברור" : "אולי פוגע, לא ברור"];
    return ["same", "muted", "בלי הבדל ברור"];
  }
  function fold(title, brief, kids, open, topic) {
    const d = h("details", { class: "card pbfold" }, h("summary", {}, h("span", { class: "st-title", text: title }), brief ? h("span", { class: "st-brief muted small", text: brief }) : null), ...kids.filter(Boolean));
    d.open = !!open;
    return helpOn(d, topic);
  }
  function pbReport(R) {
    const b = R.base || {};
    const side = R.side === "short" ? "short" : "long";
    const short = side === "short";
    const yours = short ? "מסנני השורט שלך" : "המסננים שלך";
    const act = myRules(side).filter((r) => r.active !== false);
    const fresh = "mine" in R;
    const out = [otherNote(R)].filter(Boolean);
    if (R.verdict && (R.verdict.lines || []).length) {
      const rich = (t) => t.split(/([+−-]?\d+(?:\.\d+)?R|\d+%)/).map((p, i) => i % 2 ? num(p) : p);
      out.push(helpOn(h("div", { class: "verdict " + (R.verdict.tone || "neutral") },
        h("b", { class: "verdict-head", text: "בשורה התחתונה" }),
        ...R.verdict.lines.map((t) => h("p", {}, ...rich(t)))), "pb-verdict", R.verdict.lines.join(" ")));
    }
    if (!fresh && act.length) out.push(h("div", { class: "banner" }, h("span", { text: "הדוח הזה נוצר בגרסה קודמת. הרץ את הבדיקה שוב כדי לראות את ההשוואה עם המסננים שלך." })));
    out.push(helpOn(h("p", { class: "small" }, "נבדקו ", num(String(R.stocks)), " מניות", (R.groups || []).length ? " (" + R.groups.join(", ") + ")" : "", ", ", num(fmtDate(R.from)), " עד ", num(fmtDate(R.to)), ". ",
      num(String(R.signals)), " איתותים, ", num(String(b.n || 0)), " עסקאות שנסגרו. עודכן ", num(fmtStamp(R.at)), "."), "pb-scope",
      "הבדיקה עברה על " + R.stocks + " מניות, מ-" + fmtDate(R.from) + " עד " + fmtDate(R.to) + ". היא מצאה " + R.signals + " איתותים" + (short ? " שורט" : "") + ", ומהם " + (b.n || 0) + " עסקאות הגיעו לסוף (יעד, סטופ או תום הזמן). עסקה שלא נכנסה (המחיר לא הגיע ללימיט) או שעוד לא הסתיימה לא נספרת."));
    if (!b.n) return out.concat([h("p", { class: "muted", text: "לא נמצאו עסקאות שנסגרו בתקופה הזו." })]);
    out.push(pbCompare(R, side, act), pbTodo(R, side));
    out.push(pbConditions(R, side), pbExits(R, side));
    if ((R.by_group || []).length > 1) out.push(pbGroups(R));
    out.push(...pbIdeas(R, side), pbHowTo(R), exportButton("pbtest", "הבדיקה וכל העסקאות שלה"));
    if ((R.notes || []).length) out.push(h("p", { class: "muted small", text: R.notes.join(" ") }));
    out.push(h("p", { class: "muted small", text: "תוצאות עבר אינן מבטיחות תוצאות בעתיד. שום שינוי לא נכנס לבד: רק לחיצה שלך מפעילה, ואפשר לכבות כל דבר במסך \"מסננים\"." }));
    return out.filter(Boolean);
  }
  // 1. without your filters against with them - what "the basic strategy" is, in words
  function pbCompare(R, side, act) {
    const short = side === "short", b = R.base || {}, M = R.mine;
    const cur = (R.exits || []).find((e) => e.current) || {};
    const exitNow = cur.label ? cur.label.replace(" (ברירת המחדל)", "") : "יעד 1:1";
    const filtersOn = act.filter((r) => r.kind === "filter");
    const box = (title, sub, st, topic, say, cls) => helpOn(h("div", { class: "pbbox " + (cls || "") },
      h("b", { class: "pbbox-title", text: title }), h("div", { class: "muted small pbbox-sub", text: sub }),
      st && st.n ? h("div", { class: "pbbox-nums" },
        h("div", {}, h("span", { class: "muted small", text: "ממוצע לעסקה" }), h("b", { class: (st.avg_r > 0 ? "up" : "neg") + " num big", text: rSigned(st.avg_r) })),
        h("div", {}, h("span", { class: "muted small", text: "ברווח" }), h("b", { class: "num", text: st.win + "%" })),
        h("div", {}, h("span", { class: "muted small", text: "עסקאות" }), h("b", { class: "num", text: String(st.n) })))
        : h("p", { class: "muted small", text: "אין מספיק עסקאות." })), topic, say);
    const wk = repWeek(R), now = wk ? "השבוע" : "היום", trend = wk ? "שבועית" : "חודשית";
    const deep = oldLimit(R) ? "של עד 10%" : "בכל עומק", yoursOff = oldLimit(R) ? "בלי אף מסנן שלך." : "בלי אף מסנן שלך, גם בלי הגבול של פיבונאצ'י.";
    const plainWhat = short ? "כל איתות שורט שהסריקה מוצאת: מגמה " + trend + " יורדת, תיקון למעלה " + deep + ", נר אדום " + now + ", מניה נזילה. " + yoursOff
      : "כל איתות שהסריקה מוצאת: מגמה " + trend + " עולה, תיקון " + deep + ", נר חזרה " + now + ", מניה נזילה. " + yoursOff;
    const left = box(short ? "השורט הבסיסי" : "האסטרטגיה הבסיסית", plainWhat + " יציאה: " + exitNow + ".", cur.n ? cur : b, "pb-base",
      (short ? "השורט הבסיסי" : "האסטרטגיה הבסיסית") + " = " + plainWhat + " " + sayStats(cur.n ? cur : b, "בבדיקה הזו"));
    let right, line;
    if (filtersOn.length && M && M.n !== undefined) {
      right = box(short ? "עם מסנני השורט שלך" : "עם המסננים שלך", filtersOn.map((r) => r.label).join(" + ") + ". זה מה שהסריקה ממליצה עליו היום.", M, "pb-mine",
        "רק האיתותים שעוברים את כל " + (short ? "מסנני השורט" : "המסננים") + " שהפעלת (" + filtersOn.map((r) => r.label).join(", ") + "). " + sayStats(M) + " האיתותים שלא עוברים אותם: " + rSigned((M.other || {}).avg_r) + " לעסקה. " + sayDiff(M.z, Math.min(M.n || 0, (M.other || {}).n || 0), M.twice), "mine");
      const d = (M.avg_r || 0) - ((cur.n ? cur : b).avg_r || 0);
      const clear = (M.n || 0) >= MIN_N && Math.abs(M.z || 0) >= CLEAR;
      line = (M.n || 0) < MIN_N ? yoursWord(short) + " משאירים רק " + (M.n || 0) + " עסקאות: מעט מדי כדי לדעת אם הם עוזרים."
        : clear && d > 0 ? yoursWord(short) + " עוזרים בבירור: " + rSigned(M.avg_r) + " לעסקה במקום " + rSigned((cur.n ? cur : b).avg_r) + "."
        : clear ? yoursWord(short) + " פוגעים בבירור: כדאי לשקול לכבות אותם (במסך \"מסננים\")."
        : yoursWord(short) + " משנים את התוצאה (" + rSigned(M.avg_r) + " במקום " + rSigned((cur.n ? cur : b).avg_r) + "), אבל ההבדל לא ברור: יכול להיות מזל.";
    } else {
      right = box(short ? "עם מסנני השורט שלך" : "עם המסננים שלך", "אין מסננים נוספים פעילים, אז זה אותו דבר כמו הבסיסית.", null, "pb-mine", "", "mine");
      line = "אין לך כרגע מסננים נוספים" + (short ? " בשורט" : "") + ": הסריקה ממליצה על כל איתות בסיסי. למטה, ב\"מה כדאי לעשות\", מה הבדיקה מציעה להוסיף.";
    }
    return helpOn(h("div", { class: "card pbcompare" }, h("h3", { text: "בלי המסננים שלך, ועם המסננים שלך" }),
      h("div", { class: "pbpair" }, left, right), h("p", { class: "small pbline", text: line }),
      h("p", { class: "muted small", text: "R = הסכום שמסכנים בעסקה (מהלימיט עד הסטופ). " + rSigned(0.2) + " = רווח של כ-20 ₪ על כל 100 ₪ שסיכנת, " + rSigned(-0.05) + " = הפסד של כ-5 ₪. ירוק = מרוויח אחרי עמלות, אדום = מפסיד. ביעד 1:1 צריך יותר מ-50% עסקאות מרוויחות כדי להרוויח." })),
      "pb-compare");
  }
  const yoursWord = (short) => short ? "מסנני השורט שלך" : "המסננים שלך";
  // 2. what is worth doing: only what the test is sure of, each with its button
  function pbTodo(R, side) {
    const short = side === "short", items = [];
    const cur = (R.exits || []).find((e) => e.current) || {};
    for (const r of R.filters || []) {
      const [w] = rowWord(r);
      if (w === "good") items.push(["add", r, h("div", { class: "todo add" },
        h("div", {}, h("b", { text: "להוסיף: " + r.label })),
        h("div", { class: "small" }, "עם התנאי ", num(rSigned(r.avg_r)), " לעסקה (", num(String(r.n)), " עסקאות), בלעדיו ", num(rSigned((r.other || {}).avg_r)), ". ", twiceWord(r)),
        h("div", { class: "actions" }, applyButton(r.id, r.label, { n: r.n, win: r.win, avg_r: r.avg_r, other_avg_r: (r.other || {}).avg_r, z: r.z }, R)))]);
      if (w === "hurts") items.push(["off", r, h("div", { class: "todo off" },
        h("b", { text: "לשקול לכבות: " + r.label }),
        h("div", { class: "small" }, "האיתותים שעומדים בו: ", num(rSigned(r.avg_r)), ", השאר ", num(rSigned((r.other || {}).avg_r)), ". מכבים במסך \"מסננים\"."))]);
    }
    for (const e of R.exits || []) {
      if (e.current || !e.n || e.n < MIN_N || (e.z || 0) < CLEAR || e.twice === "no" || (e.avg_r || 0) <= (cur.avg_r || 0)) continue;
      items.push(["exit", e, h("div", { class: "todo add" }, h("b", { text: "להחליף יציאה: " + e.label }),
        h("div", { class: "small" }, num(rSigned(e.avg_r)), " לעסקה במקום ", num(rSigned(cur.avg_r)), ". ", twiceWord(e)),
        h("div", { class: "actions" }, applyButton(e.id, e.label, { n: e.n, win: e.win, avg_r: e.avg_r, other_avg_r: cur.avg_r }, R)))]);
    }
    items.sort((x, y) => ((y[1].avg_r || 0) - ((y[1].other || {}).avg_r || 0)) - ((x[1].avg_r || 0) - ((x[1].other || {}).avg_r || 0)));
    const kids = [h("h3", { text: "מה כדאי לעשות" })];
    if (!items.length) kids.push(h("p", { class: "small", text: "אין כרגע שינוי שהבדיקה בטוחה בו." }),
      h("p", { class: "muted small", text: "שורה שנראית טובה למטה אבל לא מסומנת \"עוזר בבירור\" היא על מעט עסקאות, או שההבדל קטן מכדי לדעת שהוא לא מזל, או שהוא לא חזר בשנים האחרונות. הפעלה של דבר כזה היא הימור. אפשר להריץ בדיקה גדולה יותר (יותר שנים ומניות) כדי לקבל תשובה ברורה יותר." }));
    else kids.push(h("p", { class: "muted small", text: "רק מה שהבדיקה בטוחה בו: הבדל ברור על לפחות " + MIN_N + " עסקאות, שחזר גם בשנים האחרונות. כל דבר נבדק לבד, ולכן עדיף להפעיל אחד, להריץ את הבדיקה שוב, ולראות ב\"" + yoursWord(short) + "\" אם הוא עדיין עוזר." }),
      ...items.slice(0, 6).map((x) => helpOn(x[2], x[0] === "exit" ? "pb-exits" : "pb-todo", (x[0] === "off" ? "מסנן שפעיל אצלך ופוגע: " : x[0] === "exit" ? "יציאה טובה יותר: " : "מסנן שעוזר בבירור: ") + x[1].label + ". " + sayStats(x[1], "עם השינוי") + " " + (x[1].other ? "בלעדיו: " + rSigned(x[1].other.avg_r) + ". " : "") + sayDiff(x[1].z, x[1].n, x[1].twice))));
    return helpOn(h("div", { class: "card pbtodo" }, ...kids), "pb-todo");
  }
  // 3. every condition alone: cards, sorted by what matters, each with its word and its button
  function pbConditions(R, side) {
    const short = side === "short";
    const rank = { good: 0, hurts: 1, on: 2, maybe: 3, luck: 4, bad: 5, same: 6, few: 7 };
    const rows = (R.filters || []).slice().sort((a, b) => (rank[rowWord(a)[0]] - rank[rowWord(b)[0]]) || ((b.avg_r || 0) - (a.avg_r || 0)));
    const good = rows.filter((r) => rowWord(r)[0] === "good").length;
    const cards = rows.map((r) => {
      const [w, cls, word] = rowWord(r);
      const o = r.other || {};
      const btn = r.applied ? h("span", { class: "muted small", text: "כבר פעיל: מכבים במסך \"מסננים\"." })
        : r.n ? applyButton(r.id, r.label, { n: r.n, win: r.win, avg_r: r.avg_r, other_avg_r: o.avg_r, z: r.z }, R) : null;
      return helpOn(h("div", { class: "fcard pbcond " + w },
        h("div", { class: "pbcond-head" }, h("span", { class: "fd-title", text: r.label }), h("span", { class: "chip " + cls, text: word })),
        h("div", { class: "fd-line small" }, h("span", { class: "muted", text: "עם התנאי: " }), num(String(r.n || 0)), " עסקאות (", num((r.share || 0) + "%"), " מהאיתותים)",
          r.n ? [" · ", num(r.win + "%"), " ברווח · ", h("b", { class: (r.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(r.avg_r) })] : null),
        h("div", { class: "fd-line small" }, h("span", { class: "muted", text: "בלעדיו: " }), num(String(o.n || 0)), " עסקאות", o.n ? [" · ", h("b", { class: (o.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(o.avg_r) })] : null),
        h("div", { class: "fd-line small" }, zWord(r.z, Math.min(r.n || 0, o.n || 0)), carefulZ(r.cz, Math.min(r.n || 0, o.n || 0)), twiceWord(r) ? [" · ", twiceWord(r)] : null),
        h("div", { class: "fd-line" }, btn)),
        "pf-" + r.id, r.label + ". " + sayStats(r, "האיתותים שעומדים בתנאי") + " " + (o.n ? "האיתותים שלא עומדים בו: " + rSigned(o.avg_r) + " לעסקה. " : "") + sayDiff(r.z, Math.min(r.n || 0, o.n || 0), r.twice) + (r.applied ? " המסנן הזה כבר פעיל אצלך." : ""));
    });
    return fold("כל מסנן לבד", (R.filters || []).length + " מסננים" + (good ? ", " + good + " עוזרים בבירור" : ", אף אחד לא עוזר בבירור"), [
      h("p", { class: "muted small", text: "כל כרטיס: מכל האיתותים לוקחים רק את אלה שעומדים בתנאי, ומשווים לאלה שלא. \"עוזר בבירור\" = ההבדל גדול מספיק כדי שקשה להסביר אותו במזל (z של 3 ומעלה על לפחות 30 עסקאות), והוא חזר גם בשנים האחרונות. כרטיס עם מספר יפה שלא מסומן כך הוא כנראה מזל או מעט עסקאות. כל מסנן נמדד לבד, לא ביחד עם אחרים." }),
      carefulNote(), ...cards], false, "pb-conditions");
  }
  // 4. the exit: where the target and the stop are
  function pbExits(R, side) {
    const cur = (R.exits || []).find((e) => e.current) || {};
    const rows = (R.exits || []).map((e) => {
      const better = !e.current && e.n >= MIN_N && (e.z || 0) >= CLEAR && e.twice !== "no" && (e.avg_r || 0) > (cur.avg_r || 0);
      const back = !e.current && e.id === "base";
      return helpOn(h("div", { class: "fcard pbcond " + (e.current ? "on" : better ? "good" : "") },
        h("div", { class: "pbcond-head" }, h("span", { class: "fd-title", text: e.label.replace(" (ברירת המחדל)", "") }),
          h("span", { class: "chip " + (e.current ? "on" : better ? "up" : "muted"), text: e.current ? "✓ היציאה שלך היום" : better ? "עדיף בבירור" : "לא עדיף בבירור" })),
        h("div", { class: "fd-line small" }, num(String(e.n || 0)), " עסקאות · ", num((e.win || 0) + "%"), " ברווח · ", h("b", { class: (e.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(e.avg_r) }), " לעסקה",
          e.n ? [" · ", h("span", { class: "muted" }, "סך הכל ", num(rSigned(e.total_r)))] : null),
        twiceWord(e) ? h("div", { class: "fd-line small" }, twiceWord(e)) : null,
        e.current ? null : h("div", { class: "fd-line" }, back ? h("button", { type: "button", class: "btn small", text: "חזור ליעד 1:1", onclick: async () => {
          for (const r of myRules(side).filter((x) => ["r15", "r20", "wide"].includes(x.id))) await rulesCall("/api/rules/toggle", { id: r.id, active: false, side });
          toast("היעד והסטופ חזרו לברירת המחדל (1:1)."); if (S.simToolDraw) S.simToolDraw(); } })
          : applyButton(e.id, e.label, { n: e.n, win: e.win, avg_r: e.avg_r, other_avg_r: cur.avg_r }, R))),
        "px-" + e.id, e.label + ": " + sayStats(e, "באותם איתותים") + (e.current ? " זו היציאה שלך היום." : " היציאה שלך היום: " + rSigned(cur.avg_r) + ". " + (better ? "היציאה הזו עדיפה בבירור." : "היציאה הזו לא עדיפה בבירור: ההבדל יכול להיות מזל.")));
    });
    return fold("יעד וסטופ", "היציאה שלך: " + ((cur.label || "יעד 1:1").replace(" (ברירת המחדל)", "")), [
      h("p", { class: "muted small", text: "אותם איתותים בדיוק, עם יעד וסטופ אחרים. כאן לא בוחרים מניות אחרות, רק מתי יוצאים מהעסקה. יעד רחוק יותר = פחות עסקאות מרוויחות אבל רווח גדול יותר בכל אחת." }),
      ...rows], false, "pb-exits");
  }
  function pbGroups(R) {
    return fold("לפי קבוצת מניות", R.by_group.length + " קבוצות", [
      h("p", { class: "muted small", text: "אותה אסטרטגיה, בכל קבוצה בנפרד (למשל מניות גדולות מול קטנות). כדי לבדוק את המסננים רק על קבוצה אחת, סמן רק אותה למעלה והרץ שוב." }),
      ...R.by_group.map((g) => helpOn(statList([{ label: g.label, n: g.n, win: g.win, avg_r: g.avg_r,
        extra: g.n < MIN_N ? h("span", { class: "muted small", text: "מעט מדי עסקאות כדי לשפוט" }) : h("span", { class: "muted" }, "סך הכל ", num(rSigned(g.total_r))) }]),
        "pb-groups", g.label + ": " + sayStats(g)))], false, "pb-groups");
  }
  // 5. ideas still under test (2.69: only the two "back to the average" exits) and the account view
  function pbIdeas(R, side) {
    const C = R.candidates || {}, rows = C.rows || [], acc = C.account_mine, ar = C.account_rules || {};
    const out = [];
    if (rows.length) out.push(fold("רעיונות בבדיקה (עוד אי אפשר להפעיל)", rows.length + " רעיונות", [
      h("p", { class: "muted small", text: "רעיונות שהבדיקה מודדת על האיתותים שלך, אבל עוד אי אפשר להפעיל: אפשר רק לראות איך הם היו יוצאים." }),
      ...rows.map((r) => {
        const [cls, word] = CAND_WORD[r.word] || ["muted", ""];
        const o = r.other || {};
        return helpOn(h("div", { class: "fcard cand " + (r.word || "") },
          h("div", { class: "pbcond-head" }, h("span", { class: "fd-title", text: r.label }), h("span", { class: "chip " + cls, text: word })),
          h("div", { class: "fd-line small" }, h("span", { class: "muted", text: "לעסקה: " }), h("b", { class: (r.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(r.avg_r) }),
            " · ", h("span", { class: "muted" }, "היציאה שלך היום ", num(rSigned(o.avg_r))), " · ", zWord(r.z, r.n || 0, 2)),
          h("div", { class: "fd-line small" }, h("span", { class: "muted", text: "בחשבון: " }), accLine(r.account), h("span", { class: "muted", text: " · היום: " }), accLine(acc)),
          twiceWord(r) ? h("div", { class: "fd-line small" }, twiceWord(r)) : null),
          "pb-ideas", r.label + ". " + sayStats(r, "עם היציאה הזו") + " עם היציאה שלך היום: " + rSigned(o.avg_r) + ". " + sayDiff(r.z, r.n, r.twice) + " עוד אי אפשר להפעיל אותה.");
      })], false, "pb-ideas"));
    const rowsT = [["ההגדרות שלך היום", acc]].concat(rows.map((r) => [r.label, r.account]),
      (C.exits || []).map((e) => [h("span", {}, h("span", { class: "muted small", text: "המסננים שלך, עם יציאה: " }), e.label), e.account]));
    for (const e of C.engine || []) rowsT.push([h("span", {}, h("span", { class: "muted small", text: "ממנוע האסטרטגיות: " }), e.label + ", " + e.exit_label,
      e.n ? h("div", { class: "muted small" }, num(rSigned(e.avg_r)), " לעסקה, ", num(String(e.n)), " עסקאות") : null), e.account]);
    if (C.account_plain) rowsT.push([side === "short" ? "השורט הבסיסי, יעד 1:1" : "האסטרטגיה הבסיסית, יעד 1:1", C.account_plain]);
    const HOLD_NAME = { US: ["המדד האמריקאי (", num("S&P 500"), ")"], TA: ["מדד ת״א-125"] };
    for (const hb of C.hold || []) rowsT.push([h("b", {}, "קנייה והחזקה של ", ...((hb.symbol === "SPY" || hb.symbol === "^TA125.TA") && HOLD_NAME[hb.market] || ["המדד ", num(hb.symbol)])),
      { annual: hb.annual, annual_low: hb.annual, annual_high: hb.annual, dd: hb.dd, per_year: null, invested: 100 }]);
    if (acc || rows.length) out.push(fold("מה היה קורה לחשבון", acc ? "ההגדרות שלך: " + pctTxt(acc.annual) + " בשנה" : "", [
      h("p", { class: "muted small", text: "כאן לא ממוצע לעסקה, אלא חשבון אחד לאורך כל התקופה: כמה הוא היה גדל בשנה, וכמה הוא ירד בתקופה הכי רעה (\"צניחה\")." }),
      tbl(["", "תשואה בשנה", "הצניחה הכי גדולה", "עסקאות בשנה", "זמן בהשקעה"], rowsT.map(([label, a]) => [label,
        a ? [num(pctTxt(a.annual)), a.annual_low !== a.annual_high ? h("div", { class: "muted small" }, num(pctTxt(a.annual_low)), " עד ", num(pctTxt(a.annual_high))) : null] : "–",
        a ? num(pctTxt(a.dd)) : "–", a && a.per_year !== null ? num(fmtNum(a.per_year, 0)) : "–", a ? num(a.invested + "%") : "–"])),
      (C.hold || []).length ? h("p", { class: "muted small" }, "קנייה והחזקה של המדד = לקנות אותו ביום הראשון של התקופה ולא לגעת בו עד היום. זה קנה המידה: אסטרטגיה שווה את המאמץ רק אם היא עוברת אותו. בלי דיבידנדים, שהיו מוסיפים למדד עוד אחוז או שניים בשנה.") : null,
      h("p", { class: "muted small" }, "חשבון אחד: כל עסקה מסכנת ", num((ar.risk_pct || 1) + "%"), " מהחשבון (כמו בתוכנית), עד ", num(String(ar.max_open || 8)),
        " עסקאות פתוחות (המגבלה שלך ב\"התיק שלי\"), בלי מינוף. כשבאותו יום יש יותר איתותים ממקומות פנויים, נבחרים באקראי: המספר הוא החציון של 10 הגרלות, ובסוגריים הגרוע והטוב שבהן.")], false, "pb-account"));
    return out;
  }
  // 6. how to read the numbers, together in one place
  function pbHowTo(R) {
    return fold("איך לקרוא את המספרים", "R, ברור או מזל, עמלות, הטיית שורדים", [
      helpOn(h("p", { class: "small" }, h("b", { text: "R: " }), "הסכום שמסכנים בעסקה, מהלימיט עד הסטופ. ", num("+1 R"), " = הרווחת בדיוק את מה שסיכנת, ", num("−1 R"), " = הפסדת את מה שסיכנת. \"ממוצע לעסקה\" הוא המספר הכי חשוב: מעל 0 = השיטה מרוויחה לאורך זמן."), "pb-r"),
      helpOn(h("p", { class: "small" }, h("b", { text: "ברור או מזל: " }), "z אומר כמה ההבדל גדול לעומת המזל הרגיל. מ-3 ומעלה, על לפחות 30 עסקאות, נחשב \"ברור\". מתחת לזה, גם מספר יפה יכול לצאת במקרה."), "pb-z"),
      R.split_day ? helpOn(h("p", { class: "small" }, h("b", { text: "הבדיקה הכפולה: " }), "התקופה נחתכת לשניים. מה שנראה ב-", num(String(100 - (R.newer_pct || 30)) + "%"), " הישנים נבדק שוב על ה-", num(String(R.newer_pct || 30) + "%"), " האחרונים (מ-", num(fmtDate(R.split_day)), "). \"✓ חזר גם בשנים האחרונות\" = ההבדל הופיע בשני החלקים, ולכן כנראה אינו מזל."), "pb-twice") : null,
      costsLine(R.costs), survivorNote()], false, "pb-howto");
  }
  // An export link (2.41.1). On a computer the browser saves the file (the "download" mark). Inside the phone app
  // the mark must not be there: with it, the phone's browser part treats the tap as a download it has nowhere to
  // put, and nothing happens - without it, the app catches the tap and opens Android's share menu.
  function exportLink(href, filename, text) {
    const a = h("a", { class: "btn small", href, text });
    if (!(S.state && S.state.android)) a.setAttribute("download", filename);
    return a;
  }
  // 2.41: every test to one orderly file (the phone app shares it; a computer saves it)
  function exportButton(kind, what) {
    return h("div", { class: "actions" }, exportLink("/api/export.csv?report=" + kind, "yair-trade-" + kind + ".csv", "ייצוא " + what + " לקובץ"));
  }
  // 2.40: the stocks of the test are today's lists - said plainly, with what it means, at the top of every report
  function survivorNote() {
    return h("div", { class: "banner survivor" }, h("span", {}, h("b", { text: "הטיית שורדים: " }),
      "הבדיקה רצה על רשימות המניות של היום. חברות שנפלו, נמחקו או יצאו מהמדד בשנים האלה לא נמצאות בה, ולכן התוצאות כאן טובות מהמציאות, במיוחד באסטרטגיה שקונה אחרי ירידה. השופט האמיתי הוא המעקב קדימה בלוח התוצאות: הוא רושם כל איתות ביום שלו."));
  }
  // 2.40: what the costs take from a trade (the simulator takes them off too now)
  function costsLine(c) {
    const parts = [];
    if (c && c.US) parts.push([num(c.US.pct + "%"), " בארה״ב (בממוצע ", num(rSigned(-c.US.r)), " לעסקה)"]);
    if (c && c.TA) parts.push([num(c.TA.pct + "%"), " בת״א (", num(rSigned(-c.TA.r)), " לעסקה)"]);
    if (!parts.length) return null;
    return h("p", { class: "muted small" }, "העלויות כבר ירדו מכל עסקה כאן: ", ...parts.flatMap((p, i) => (i ? [" ו-"] : []).concat(p)), ".");
  }
  // 2.40: the four ideas from the market research, measured before they are added (user 2026-12-08)
  const CAND_WORD = { better: ["up", "עדיף ממה שיש היום"], worse: ["neg", "לא עדיף ממה שיש היום"], unclear: ["muted", "לא ברור: אין הבדל ודאי"],
    few: ["muted", "מעט מדי עסקאות כדי לשפוט"] };
  const pctTxt = (v) => (v === null || v === undefined) ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + fmtNum(Math.abs(v), 1) + "%";
  function accLine(a) {
    if (!a) return h("span", { class: "muted", text: "מעט מדי עסקאות" });
    return h("span", {}, num(pctTxt(a.annual)), " בשנה, צניחה עד ", num(pctTxt(a.dd)));
  }
  // ---------------------------------------------------------------- 2.73: the person's simulators
  const curOf = (b) => (b && b.market === "TA") ? "₪" : "$";
  const moneyS = (v, cur) => v === null || v === undefined ? "–" : (v < 0 ? "−" : "") + cur + fmtNum(Math.abs(Math.round(v)), 0);
  function bookStrip(books, data) {
    const mainSum = data.summary || {};
    const chip = (id, label, sub, cls) => h("button", { type: "button", class: "bookchip" + ((S.simBook || "") === id ? " on" : "") + (cls ? " " + cls : ""),
      role: "tab", "aria-selected": (S.simBook || "") === id ? "true" : "false",                 // 2.110: a tab of the strip
      onclick: () => { S.simBook = id; S.bookNew = false; renderSim(undefined, data); } }, h("span", { text: label }), sub ? h("span", { class: "sub num", text: sub }) : null);
    const row = h("div", { class: "bookstrip", role: "tablist" },
      chip("", "הראשי", mainSum.total ? String(mainSum.total) + " עסקאות" : ""),
      ...books.map((b) => chip(b.id, b.name, b.account.return_pct === null || b.account.return_pct === undefined ? "" : fmtSigned(b.account.return_pct, 1), b.active ? "" : "paused")),
      books.length ? chip("*", "השוואה", String(books.length) + " סימולטורים") : null,
      h("button", { type: "button", class: "bookchip add", role: "tab", "aria-selected": "false", text: "+ סימולטור חדש", onclick: () => { S.bookNew = true; renderSim(undefined, data); } }));
    return helpOn(h("div", { class: "card bookbar" }, h("div", { class: "muted small", text: "סימולטורים" }), row), "books",
      "סימולטורים: הראשי (העסקאות שפתחת בעצמך) ו-" + books.length + " סימולטורים שפותחים לבד את האיתותים שמתאימים להם.");
  }
  function bookHead(b, refresh) {
    const a = b.account || {}, cur = curOf(b);
    const kpi = (label, value, say) => helpOn(h("div", { class: "kpi" }, h("span", { class: "muted small", text: label }), h("b", {}, value)), "book-money", say);
    const sk = b.skipped || {}, skN = Object.values(sk).reduce((x, y) => x + y, 0);
    const labels = (S.bookOpts || {}).skip_labels || {};
    const act = async (path, body, msg) => { const res = await api(path, body); if (!res.ok) { toast(res.message, true); return; } if (msg) toast(msg); renderSim(); };
    const src = b.source || null;
    return h("div", { class: "card bookhead" + (b.active ? "" : " paused") },
      helpOn(h("h2", {}, b.name, b.active ? null : h("span", { class: "chip wait", text: "מושהה" })), "books"),
      h("p", { class: "small" }, h("b", { text: b.strategy_label }), " · ", b.scope_label),
      h("p", { class: "muted small" }, "התחלה ", num(moneyS(a.capital, cur)), " · סיכון ", num(String(b.risk_pct) + "%"), " מהכסף לכל עסקה · עד ", num(String(b.max_open)), " עסקאות פתוחות"),
      src && src.fit_label ? h("p", { class: "muted small" }, "נוצר מנוסחה של מנוע הגילוי. ההתאמה שנמצאה: ", src.fit_label, src.fit_status === "fits" ? " (נבחרה בשנים הישנות ונבדקה בחדשות)" : "") : null,
      ...(b.notes || []).map((n) => h("div", { class: "banner warn" }, h("span", { text: n }))),
      h("div", { class: "kpis" },
        kpi("שווי עכשיו", num(moneyS(a.value, cur)), "שווי עכשיו: הכסף שהתחיל, ועוד הרווח וההפסד של העסקאות שנסגרו ושל הפתוחות לפי המחיר האחרון, אחרי עלויות."),
        kpi("תשואה", num(fmtSigned(a.return_pct, 1), a.return_pct > 0 ? "up" : a.return_pct < 0 ? "neg" : ""), "תשואה: כמה השווי עלה או ירד מאז שהסימולטור התחיל."),
        kpi("כסף פנוי", num(moneyS(a.free, cur)), "כסף פנוי: הכסף שלא קשור בעסקאות פתוחות או בפקודות שממתינות לכניסה. מזה נקבע גודל העסקה הבאה."),
        kpi("פתוחות", num((a.live || 0) + "/" + b.max_open), "פתוחות: עסקאות פעילות או ממתינות, מתוך המקסימום שקבעת."),
        kpi("נסגרו", num(String(a.finished || 0)), "נסגרו: עסקאות שנכנסו ויצאו."),
        kpi("ברווח", a.win_pct === null || a.win_pct === undefined ? "–" : num(a.win_pct + "%"), "ברווח: מתוך העסקאות שנסגרו, אחרי עלויות."),
        kpi("ממוצע לעסקה", num(rSigned(a.avg_r)), "ממוצע לעסקה ביחידות סיכון (R): מעל 0 = מרוויח לאורך זמן."),
        kpi("ירידה מרבית", num(fmtNum(a.max_dd_pct, 1) + "%"), "ירידה מרבית: הנפילה הגדולה ביותר של הכסף מהשיא שלו, לפי העסקאות שנסגרו.")),
      skN ? h("p", { class: "muted small" }, "דילג על ", num(String(skN)), " איתותים שלא היה להם מקום: ",
        Object.entries(sk).map(([k, v]) => (labels[k] || k) + " " + v).join(" · "), ".") : null,
      b.last ? h("p", { class: "muted small" }, "בסריקה האחרונה (", num(fmtDate(b.last.at)), "): נפתחו ", num(String(b.last.opened || 0)), " עסקאות.") : null,
      h("div", { class: "actions" }, refresh,
        h("button", { type: "button", class: "btn", text: b.active ? "השהה" : "המשך", onclick: () => act("/api/books/active", { id: b.id, on: !b.active },
          b.active ? "הסימולטור מושהה: הוא לא יפתח עסקאות חדשות. העסקאות הפתוחות ממשיכות עד שייסגרו." : "הסימולטור ממשיך לפתוח עסקאות מהסריקה הבאה.") }),
        h("button", { type: "button", class: "btn", text: "שנה שם", onclick: () => { const n = prompt("שם חדש לסימולטור:", b.name); if (n) act("/api/books/rename", { id: b.id, name: n }); } }),
        h("button", { type: "button", class: "btn link", text: "מחק את הסימולטור", onclick: () => {
          if (!confirm("למחוק את הסימולטור \"" + b.name + "\" ואת כל " + (a.total || 0) + " העסקאות שלו? אי אפשר לבטל את זה.")) return;
          S.simBook = ""; act("/api/books/delete", { id: b.id }, "הסימולטור נמחק."); } })));
  }
  function bookCompare(books) {
    const rows = books.slice().sort((x, y) => (y.account.return_pct || 0) - (x.account.return_pct || 0));
    const pct = (v) => h("td", { "data-label": "תשואה", class: v > 0 ? "up" : v < 0 ? "neg" : "" }, num(fmtSigned(v, 1)));
    return helpOn(h("div", { class: "card" }, h("h2", { text: "השוואת הסימולטורים" }),
      h("p", { class: "hint", text: "כל סימולטור פותח לבד את האיתותים שמתאימים לו, מהכסף שלו. לחיצה על שורה פותחת אותו. ההשוואה הוגנת רק בין סימולטורים שרצים אותה תקופה; עד 30 עסקאות שנסגרו, מוקדם לשפוט." }),
      h("div", { class: "tablewrap" }, h("table", { class: "plain bookcmp" },
        h("thead", {}, h("tr", {}, ["סימולטור", "עוקב אחרי", "שווי", "תשואה", "נסגרו", "ברווח", "ממוצע לעסקה", "ירידה מרבית", "פתוחות"].map((t) => h("th", { scope: "col", text: t })))),
        h("tbody", {}, ...rows.map((b) => {
          const a = b.account;
          const tr = h("tr", { class: "clickrow", tabindex: 0 },
            h("td", { "data-label": "סימולטור" }, h("b", { text: b.name }), b.active ? null : h("span", { class: "muted small", text: " (מושהה)" }), h("div", { class: "muted small", text: b.scope_label })),
            h("td", { "data-label": "עוקב אחרי", text: b.strategy_label }),
            h("td", { "data-label": "שווי" }, num(moneyS(a.value, curOf(b)))), pct(a.return_pct),
            h("td", { "data-label": "נסגרו" }, num(String(a.finished || 0))),
            h("td", { "data-label": "ברווח" }, num(a.win_pct === null || a.win_pct === undefined ? "–" : a.win_pct + "%")),
            h("td", { "data-label": "ממוצע לעסקה" }, num(rSigned(a.avg_r))),
            h("td", { "data-label": "ירידה מרבית" }, num(fmtNum(a.max_dd_pct, 1) + "%")),
            h("td", { "data-label": "פתוחות" }, num((a.live || 0) + "/" + b.max_open)));
          const go = () => { S.simBook = b.id; renderSim(); };
          tr.addEventListener("click", go);
          tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter") go(); });
          return tr;
        }))))), "book-compare", "השוואת " + books.length + " סימולטורים.");
  }
  async function bookOptions() {
    if (!S.bookOpts) { const d = await api("/api/sim"); S.bookOpts = d.book_options; }
    return S.bookOpts || {};
  }
  // The form of a new simulator. pre: values to start from (a formula's fit); fixed: the strategy is given.
  function bookForm(pre, onSubmit, onCancel, fixed) {
    const box = h("div", { class: "card bookform" }, h("p", { class: "muted", text: "טוען..." }));
    bookOptions().then((o) => {
      const f = { market: pre.market || "US", groups: (pre.groups || []).slice(), sectors: (pre.sectors || []).slice() };
      const strat = fixed ? null : h("select", {}, (o.strategies || []).map((x) => h("option", { value: x.id, text: x.label + (x.wait ? " (גרף יומי: ממתינה)" : x.id.startsWith("formula:") && !x.active ? " (כבויה בסריקה: תופעל)" : x.id.startsWith("eng:") && x.active === false ? " (המנוע כבוי בסריקה)" : ""), selected: x.id === pre.strategy })));
      const name = h("input", { type: "text", maxlength: 40, value: pre.name || "", placeholder: "לא חובה: ייקרא לפי מה שבחרת" });
      const cap = h("input", { type: "number", min: 100, step: 100, inputmode: "decimal", value: pre.capital || "", style: "width:140px;direction:ltr" });
      const risk = h("input", { type: "number", min: 0.1, max: 10, step: 0.1, inputmode: "decimal", value: pre.risk_pct || o.risk_pct || "", style: "width:90px;direction:ltr" });
      const mx = h("input", { type: "number", min: 1, max: 100, step: 1, inputmode: "numeric", value: pre.max_open || "", style: "width:90px;direction:ltr" });
      const curEl = h("span", { class: "muted" });
      const groupsBox = h("div", { class: "grow" });
      const drawGroups = () => {
        curEl.textContent = f.market === "TA" ? "₪" : "$";
        const mine = (o.groups || []).filter((g) => g.market === f.market);
        f.groups = f.groups.filter((g) => mine.some((x) => x.id === g));
        groupsBox.replaceChildren(...mine.map((g) => h("label", { class: "gpick" }, h("input", { type: "checkbox", checked: f.groups.includes(g.id), onchange: (ev) => {
          f.groups = ev.target.checked ? f.groups.concat(g.id) : f.groups.filter((x) => x !== g.id); } }), " " + g.label)));
      };
      const mk = (o.markets || []).map((m) => h("label", { class: "gpick" }, h("input", { type: "radio", name: "bookmkt", checked: f.market === m.id, onchange: () => { f.market = m.id; drawGroups(); } }), " " + m.label + " (" + m.currency + ")"));
      drawGroups();
      const go = h("button", { type: "button", class: "btn primary", text: "צור את הסימולטור" });
      go.addEventListener("click", async () => {
        const spec = { name: name.value, market: f.market, groups: f.groups, sectors: f.sectors, capital: cap.value, risk_pct: risk.value, max_open: mx.value };
        if (strat) spec.strategy = strat.value;
        if (!cap.value || !mx.value) { toast("כתוב סכום התחלה ומספר עסקאות פתוחות מרבי.", true); return; }
        const sid = spec.strategy || "";
        const fo = (o.strategies || []).find((x) => x.id === sid);
        if (fo && fo.wait) { if (!confirm(FM_WAIT + " הסימולטור יחכה יחד איתן. ליצור אותו בכל זאת?")) return; }
        else if (fo && sid.startsWith("formula:") && !fo.active && !confirm("הנוסחה כבויה בסריקה. כדי שהסימולטור יקבל עסקאות היא תופעל בסריקה, והאיתותים שלה יופיעו גם בתוצאות ובלוח. להמשיך?")) return;
        go.disabled = true;
        const ok = await onSubmit(spec);
        if (!ok) go.disabled = false;
      });
      const lab = (t, ...kids) => h("label", { class: "small bookfield" }, h("span", { text: t }), ...kids);
      box.replaceChildren(
        helpOn(h("h3", { text: fixed ? "סימולטור לנוסחה הזו" : "סימולטור חדש" }), "book-new"),
        h("p", { class: "hint", text: "הסימולטור יפתח לבד, אחרי כל סריקה על מחירים אמיתיים, כל איתות שמתאים לאסטרטגיה ולמניות שתבחר. גודל כל עסקה נקבע מהכסף שלו: הסיכון שתקבע מתוך הכסף, לפי המרחק לסטופ; איתות שאין לו מקום (כבר פתוחות המקסימום, או אין מספיק כסף פנוי) מדולג ונספר." }),
        fixed ? h("p", { class: "small" }, h("b", { text: fixed })) : lab("עוקב אחרי", strat),
        h("div", { class: "small" }, h("span", { text: "שוק (הכסף במטבע שלו): " }), ...mk),
        h("details", { class: "more secpick", open: f.groups.length > 0 }, h("summary", { text: "קבוצות מניות (לא סומן = כל הקבוצות בשוק)" }), h("div", { class: "groups" }, groupsBox)),
        sectorPicker(f, "לא סומן ענף = כל הענפים. הענף של כל מניה נקרא מהמקורות שבמנוע הגילוי."),
        h("div", { class: "bookfields" }, lab("סכום התחלה", cap, " ", curEl), lab("סיכון לעסקה (%)", risk, h("span", { class: "muted", text: " ההגדרה שלך" })), lab("עד כמה עסקאות פתוחות", mx), lab("שם", name)),
        h("div", { class: "actions" }, go, h("button", { type: "button", class: "btn", text: "ביטול", onclick: onCancel })));
    }).catch((e) => box.replaceChildren(h("div", { class: "banner error" }, h("span", { text: "טעינה נכשלה: " + e.message }))));
    return box;
  }
  // 2.120, user 2026-12-22: a warning when many trades of one day go in the same direction or sector (cluster.py). It
  // only tells: nothing is blocked. bookName: for the view of all the simulators, whose trades these are.
  function clusterCtl(c) {
    if (!c) return null;
    const save = async (part, el) => {
      el.disabled = true;
      try {
        const res = await api("/api/sim/cluster", part);
        if (!res.ok) throw new Error(res.message || "");
        toast(res.cluster_cfg.enabled ? "נשמר: אזהרה מ-" + res.cluster_cfg.side + " עסקאות באותו כיוון, או מ-" + res.cluster_cfg.sector + " באותו ענף." : "האזהרה כבויה.");
        S.clusterOpen = true;
        renderSim();
      } catch (e) { toast("השמירה לא הצליחה. " + (e.message || ""), true); el.disabled = false; }
    };
    const pick = (key, opts, label) => {
      const vals = [...new Set([...opts, c[key]])].sort((a, b) => a - b);
      const s = h("select", { "aria-label": label }, ...vals.map((v) => h("option", { value: String(v), text: String(v), selected: v === c[key] })));
      s.addEventListener("change", () => save({ [key]: Number(s.value) }, s));
      return s;
    };
    const on = h("input", { type: "checkbox", checked: c.enabled });
    on.addEventListener("change", () => save({ enabled: on.checked }, on));
    return h("div", { class: "clusterctl", "data-help": "sim-cluster" },
      h("label", { class: "chk small" }, on, " הזהר כשהרבה עסקאות מאותו יום הולכות לאותו כיוון או ענף"),
      c.enabled ? h("div", { class: "small" }, "מ-", pick("side", [3, 5, 6, 8, 10, 12, 15, 20], "כמה עסקאות באותו כיוון"), " עסקאות באותו כיוון, או מ-",
        pick("sector", [2, 3, 4, 5, 6, 8, 10], "כמה עסקאות באותו ענף"), " באותו ענף") : null);
  }
  function clusterBox(list, c, bookName) {
    if (!list || !list.length) return null;
    const one = (g) => {
      const short = g.side === "short", word = short ? "שורט" : "לונג";
      const title = g.many ? g.n + " עסקאות " + word + " מאותו יום" : g.sectors.map((s) => s.n + " עסקאות " + word + " בענף " + s.label).join(", ");
      const key = g.book_id + g.day + g.side;
      const box = h("details", { class: "clusterone", open: !!(S.clusterSeen || {})[key] },
        h("summary", {}, h("b", { text: title }), " (", num(fmtDate(g.day, true)), ")", bookName ? " · " + bookName(g.book_id) : "",
          g.now_r !== null ? h("span", { class: "clusternow" }, " · כרגע יחד ", num(rSigned(g.now_r))) : null),
        g.many ? h("p", { class: "small", text: "עסקאות מאותו יום ובאותו כיוון נוטות להרוויח ולהפסיד ביחד. ב-17 שנה של נתונים, " + g.n + " עסקאות " + word + " כאלה התנהגו כמו " + (g.alike === 1 ? "עסקה אחת" : "כ-" + g.alike + " עסקאות נפרדות") + ", לא כמו " + g.n + "." }) :
          h("p", { class: "small", text: "מניות מאותו ענף, מאותו יום ובאותו כיוון נוטות לזוז ביחד." }),
        g.with_stop > 1 ? h("p", { class: "small", text: "אם כולן ייעצרו בסטופ, ההפסד מהכניסה הוא בערך פי " + g.with_stop + " מהסיכון בעסקה אחת." }) : null,
        g.many && g.sectors.length ? h("p", { class: "small" }, h("b", { text: "ריכוז בענף: " }), g.sectors.map((s) => s.label + " " + s.n + " (" + s.symbols.join(", ") + ")").join(" · ")) : null,
        h("p", { class: "small" }, h("b", { text: "המניות: " }), h("span", { class: "ltr", text: g.symbols.join(", ") })));
      box.addEventListener("toggle", () => { (S.clusterSeen = S.clusterSeen || {})[key] = box.open; });
      return box;
    };
    const ctl = h("details", { class: "more", open: !!S.clusterOpen }, h("summary", { class: "small", text: "מתי להזהיר" }), clusterCtl(c));
    ctl.addEventListener("toggle", () => { S.clusterOpen = ctl.open; });
    return helpOn(h("section", { class: "banner warn clusterbox", "aria-label": "אזהרה: הרבה עסקאות מאותו יום" },
      h("div", { class: "clustertitle" }, h("span", { "aria-hidden": "true", text: "⚠ " }), h("b", { text: "ריכוז גבוה: הרבה עסקאות מאותו יום" })),
      ...list.map(one), h("p", { class: "small", text: "זו אזהרה בלבד. שום עסקה לא נחסמת ולא נסגרת." }), ctl), "sim-cluster",
      list.map((g) => (g.many ? g.n + " עסקאות " : "") + (g.side === "short" ? "שורט" : "לונג") + " מ-" + fmtDate(g.day, true)).join(", ") + ".");
  }
  async function renderSim(fresh, given) {
    const root = $("#tab-sim");
    let data = given;
    if (!data) {
      try { data = fresh ? await simFetch() : await api("/api/sim"); }
      catch (e) { root.replaceChildren(h("div", { class: "banner error" }, h("span", { text: "טעינת הסימולטור נכשלה: " + e.message }))); return; }
      if (fresh && (data.wins || []).length) toast(data.wins.join("\n\n"));
      if (!fresh && !S.simNext) S.simNext = Date.now();      // shown before the opening's refresh came back: due now
    }
    // 2.73: several simulators. The main one (opened by hand) and the person's own, which open their signals by
    // themselves; "*" = all of them side by side.
    const books = data.books || [];
    S.bookOpts = data.book_options || S.bookOpts;
    if (S.simBook && S.simBook !== "*" && !books.some((b) => b.id === S.simBook)) S.simBook = "";
    if (S.simBook === "*" && !books.length) S.simBook = "";
    const book = books.find((b) => b.id === S.simBook) || null;
    const strip = bookStrip(books, data);
    const bookNew = S.bookNew ? bookForm({}, async (spec) => {
      const res = await api("/api/books/create", { book: spec });
      if (!res.ok) { toast(res.message, true); return false; }
      toast("הסימולטור נוצר. " + (res.wait || "הוא יפתח לבד את האיתותים שמתאימים לו, מהסריקה הבאה.") + (res.note ? " " + res.note : ""));
      S.bookNew = false; S.simBook = res.book.id; renderSim(); return true;
    }, () => { S.bookNew = false; renderSim(); }) : null;
    const nav = simNav();
    setTimeout(() => { const on = nav.querySelector(".simnav-btn.on"); if (on && on.scrollIntoView) on.scrollIntoView({ block: "nearest", inline: "center" }); }, 0);
    if (S.simTool) {                     // a test or an engine: alone, under the navigation
      root.replaceChildren(nav, ...(S.simTool === "finder" ? [forwardStrip()] : []), simTools());
      markFields(root);
      return;
    }
    if (S.simBook === "*") {
      const names = new Map(books.map((b) => [b.id, b.name]));
      root.replaceChildren(...[nav, strip, bookNew, clusterBox(data.clusters, data.cluster_cfg, (id) => names.get(id) || "הסימולטור הראשי"), bookCompare(books)].filter(Boolean));
      markFields(root);
      return;
    }
    const sm = book ? book.account : (data.summary || {});
    S.simData = data;
    const bookItems = (data.items || []).filter((it) => (it.book_id || "") === (S.simBook || ""));
    const q = (S.simQ || "").trim();
    const items = bookItems.filter((it) => simMatch(it, q));
    const search = bookItems.length ? simSearch(bookItems, (v) => {
      if ((S.simQ || "") === v) return;
      const focused = document.activeElement && document.activeElement.classList.contains("simsearch-in");
      S.simQ = v;
      renderSim(false, S.simData).then(() => {
        const inp = document.querySelector("#tab-sim .simsearch-in");
        if (inp && focused) { inp.focus(); const n = inp.value.length; try { inp.setSelectionRange(n, n); } catch (e) { /* a search box */ } }
      });
    }) : null;
    const found = q ? h("p", { class: "muted small simsearch-n", text: items.length ? "נמצאו " + items.length + (items.length === 1 ? " עסקה" : " עסקאות") + " של \"" + q + "\"." : "אין בסימולטור הזה עסקה של \"" + q + "\"." }) : null;
    const refresh = h("button", { class: "btn", text: "עדכן מחירים עכשיו" });
    refresh.addEventListener("click", async () => { refresh.disabled = true; refresh.textContent = "מעדכן..."; await renderSim(true); });
    const kpi = (label, value, topic, say) => helpOn(h("div", { class: "kpi" }, h("span", { class: "muted small", text: label }), h("b", {}, value)), topic, say);
    const nDone = sm.finished || 0;
    const tile = (label, value, cls, topic, say) => helpOn(h("div", { class: "simtile" + (cls ? " " + cls : "") }, h("span", { class: "simtile-label", text: label }), h("b", { class: "simtile-value" }, value)), topic, say);
    const head = h("div", { class: "card simhead" },
      h("div", { class: "simhead-top" }, helpOn(h("h2", { text: "הסימולטור הראשי" }), "sim-main"),
        h("span", { class: "muted small", text: (data.at || S.simWhen) ? "מחירים מ-" + String(data.at || S.simWhen).slice(11, 16) + (S.simNext && S.simNext - Date.now() <= 60000 ? " · התוצאות כל דקה, המחיר שבשורות כל כמה שניות" : "") : "" })),
      h("div", { class: "simtiles" },
        tile("ברווח", sm.win_pct === null || sm.win_pct === undefined ? "–" : num(sm.win_pct + "%"), "", "sim-kpi", "ברווח: מתוך העסקאות שנסגרו, אחרי עלויות."),
        tile("ממוצע לעסקה", sm.avg_r === null || sm.avg_r === undefined ? "–" : num(rSigned(sm.avg_r)), sm.avg_r > 0 ? "up" : sm.avg_r < 0 ? "neg" : "", "sim-kpi",
          sm.avg_r === null || sm.avg_r === undefined ? "ממוצע לעסקה: עוד אין עסקאות שנסגרו." : "ממוצע לעסקה: " + rSigned(sm.avg_r) + " - בממוצע כל עסקה שנסגרה " + (sm.avg_r >= 0 ? "הרוויחה" : "הפסידה") + " בערך " + Math.abs(Math.round(sm.avg_r * 100)) + " ₪ על כל 100 ₪ שסיכנת. מעל 0 = מרוויח לאורך זמן."),
        tile("סך הכול", sm.total_r === null || sm.total_r === undefined ? "–" : num(rSigned(sm.total_r)), sm.total_r > 0 ? "up" : sm.total_r < 0 ? "neg" : "", "sim-kpi",
          sm.total_r === null || sm.total_r === undefined ? "סך הכול: עוד אין עסקאות שנסגרו." : "סך הכול: " + rSigned(sm.total_r) + " - כל העסקאות שנסגרו יחד."),
        tile("עסקאות", num(String(sm.total || 0)), "", "sim-kpi", "עסקאות: " + (sm.total || 0) + " בסך הכול: פעילות, שנסגרו ושלא בוצעו.")),
      h("details", { class: "more simhow" }, h("summary", { text: "איך הסימולטור עובד" }),
        h("p", { class: "small", text: "כל עסקה מבצעת בדיוק את הפקודות שהתוכנה המליצה עליהן (קנייה בלימיט, סטופ לוס ויעד) על המחירים האמיתיים מיום האיתות והלאה. המחירים מתעדכנים בכל פתיחה, בכל סריקה ובכפתור, ובזמן מסחר כל דקה כל עוד המסך פתוח." }),
        clusterCtl(data.cluster_cfg),
        sm.costs ? h("p", { class: "small muted" }, "התוצאות אחרי עלויות: ", num(sm.costs.US + "%"), " לעסקה בארה״ב ו-", num(sm.costs.TA + "%"), " בת״א. אפשר לשנות בהגדרות.") : null),
      h("div", { class: "actions" }, refresh,
        h("button", { class: "btn", text: "עסקה ידנית חדשה", onclick: () => { S.simManual = !S.simManual; renderSim(); } })),
      (data.problems || []).length ? h("div", { class: "banner error" }, h("span", { text: "חלק מהמחירים לא נטענו: " + data.problems.join("; ") })) : null);
    const form = S.simManual && !book ? manualForm({ symbol: "" }, () => { S.simManual = false; renderSim(true); }) : null;
    const top = book ? bookHead(book, refresh) : head;
    if (!items.length && q) {
      root.replaceChildren(...[nav, strip, bookNew, top, search, found, form].filter(Boolean));
      markFields(root);
      return;
    }
    if (!items.length) {
      root.replaceChildren(...[nav, strip, bookNew, top, form, h("div", { class: "card empty" }, h("p", { text: book
        ? "לסימולטור הזה עוד אין עסקאות. אחרי כל סריקה על מחירים אמיתיים הוא פותח לבד את האיתותים שמתאימים לו, כל עוד יש לו מקום ומספיק כסף."
        : "עוד לא פתחת עסקה מדומה. פתח מניה בלשונית התוצאות או בבדוק מניה, ולחץ על \"פתח את העסקה הזו בסימולטור\" מתחת לתוכנית העסקה." }))].filter(Boolean));
      markFields(root);
      return;
    }
    // 2.54, user: "trades that closed, at the stop or at the take profit, move from the list to a new list below,
    // split into trades that closed in profit and ones that closed in a loss". On top only the active trades; below,
    // every finished one (target, stop, time, closed by hand) by its result after costs, as "ברווח" above counts
    // it, newest exit first; an entry order that never filled has no profit or loss, so it waits in its own fold.
    const LIVE_ST = ["waiting", "open"], DONE_ST = ["target", "stop", "expired", "closed"];
    const resOf = (it) => (it.result_r !== null && it.result_r !== undefined ? it.result_r : it.result_pct);
    const newest = (a, b) => String(b.exit_date || "").localeCompare(String(a.exit_date || "")) || b.id - a.id;
    const active = items.filter((it) => LIVE_ST.includes(it.status));
    const done = items.filter((it) => DONE_ST.includes(it.status) && resOf(it) !== null && resOf(it) !== undefined).sort(newest);
    const wins = done.filter((it) => resOf(it) > 0), losses = done.filter((it) => resOf(it) <= 0);
    const rest = items.filter((it) => !active.includes(it) && !done.includes(it)).sort(newest);
    const restOdd = rest.some((it) => it.status !== "unfilled");
    const list = h("div", { class: "sim-list" });
    if (active.length) for (const it of active) list.append(simCard(it));
    else list.append(h("p", { class: "muted", text: "אין כרגע עסקאות פעילות. העסקאות שהסתיימו נמצאות למטה." }));
    S.simFold = S.simFold || { win: false, loss: false, none: false };      // 2.78: the finished ones folded; opened by a tap
    const sumR = (arr) => { const rs = arr.map((it) => it.result_r).filter((r) => r !== null && r !== undefined); return rs.length ? rs.reduce((a, b) => a + b, 0) : null; };
    const group = (key, title, cls, arr, note) => {
      if (!arr.length) return null;
      const tot = sumR(arr);
      const lst = h("div", { class: "sim-list" });
      const box = h("details", { class: "card sim-group " + cls, id: "simgrp-" + key, open: !!S.simFold[key] || !!q },
        h("summary", { "data-help": "sim-groups", "data-say": title + ": " + arr.length + " עסקאות" + (tot !== null ? ", יחד " + rSigned(Math.round(tot * 100) / 100) + "." : ".") }, h("b", { text: title + " (" + arr.length + ")" }),
          tot !== null ? h("span", { class: "muted" }, "  ·  סך הכול ", num(rSigned(Math.round(tot * 100) / 100), tot > 0 ? "up" : tot < 0 ? "neg" : "")) : null),
        note ? h("p", { class: "muted small", text: note }) : null,
        lst);
      // 2.116: a folded group's trades are built when it opens (finished trades pile up over the months)
      const fill = () => { if (!lst.childElementCount) lst.append(...arr.map(simCard)); };
      if (box.open) fill();
      box.addEventListener("toggle", () => { if (box.open) fill(); if (!q) S.simFold[key] = box.open; });
      return box;
    };
    const closedHead = h("h2", { class: "sim-closed-title", id: "simgrp-closed", text: "עסקאות שנסגרו (" + done.length + ")" });
    // 2.78: the results as a banner: each closed group one tap away (opens it and goes down to it)
    const jumpTo = (key) => { S.simFold[key] = true; const el = document.getElementById("simgrp-" + key); if (el) { if (el.tagName === "DETAILS") el.open = true; el.scrollIntoView({ behavior: "smooth", block: "start" }); } };
    const pill = (key, icon, label, arr, cls) => {
      const tot = sumR(arr);
      return h("button", { type: "button", class: "simpill " + cls, disabled: !arr.length, onclick: () => jumpTo(key) },
        h("span", { class: "simpill-icon", "aria-hidden": "true", text: icon }),
        h("span", { class: "simpill-text" }, h("b", { class: "num", text: String(arr.length) }), " " + label),
        tot !== null && arr.length ? h("span", { class: "simpill-sum num", text: rSigned(Math.round(tot * 100) / 100) }) : null,
        arr.length ? h("span", { class: "simpill-go", "aria-hidden": "true", text: "⌄" }) : null);
    };
    const jump = helpOn(h("div", { class: "card simjump" },
      h("div", { class: "simpills" },
        pill("win", "✓", "נסגרו ברווח", wins, "win"),
        pill("loss", "✗", "נסגרו בהפסד", losses, "loss"),
        rest.length ? pill("none", "–", restOdd ? "בלי רווח או הפסד" : "לא בוצעו", rest, "none") : null,
        h("button", { type: "button", class: "simpill live", disabled: !active.length, onclick: () => { const el = document.getElementById("simgrp-live"); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" }); } },
          h("span", { class: "simpill-icon", "aria-hidden": "true", text: "●" }), h("span", { class: "simpill-text" }, h("b", { class: "num", text: String(active.length) }), " פעילות")))),
      "sim-groups", "ברווח " + wins.length + ", בהפסד " + losses.length + ", פעילות " + active.length + ". לחיצה מקפיצה לרשימה.");
    const closedNote = done.length ? null : h("p", { class: "muted small", text: "עסקה שתיסגר, ביעד, בסטופ או בתום הזמן, תעבור לכאן, לרשימת הרווחים או לרשימת ההפסדים." });
    const T = selTools("sim", items.map((it) => it.id), { verb: "מחק את המסומנות",
      ask: (n) => many(n, "למחוק את העסקה המדומה המסומנת?", "למחוק N עסקאות מדומות?") + " אי אפשר לבטל את זה.",
      run: (ids) => api("/api/sim/delete", { ids }), done: (n) => many(n, "העסקה נמחקה.", "נמחקו N עסקאות."), after: () => renderSim() });
    const warnBox = q ? null : clusterBox((data.clusters || []).filter((g) => (g.book_id || "") === (S.simBook || "")), data.cluster_cfg);
    root.replaceChildren(...[nav, strip, bookNew, top, search, found, jump, form, warnBox,
      helpOn(h("h2", { class: "sim-closed-title", id: "simgrp-live", text: "עסקאות פעילות (" + active.length + ")" }), "sim-groups", "עסקאות פעילות: " + active.length + " עסקאות שעוד רצות."),
      h("div", { class: "selhead" }, T.head), list,
      closedHead, closedNote,
      group("win", "נסגרו ברווח", "win", wins),
      group("loss", "נסגרו בהפסד", "loss", losses),
      group("none", restOdd ? "בלי רווח או הפסד" : "הפקודה לא בוצעה", "none", rest, restOdd
        ? "עסקאות שהכניסה שלהן לא התמלאה (או שהמניה עברה את הסטופ לפני הכניסה), ועסקאות שהסתיימו בלי מחיר יציאה ידוע."
        : "הכניסה לא התמלאה (או שהמניה עברה את הסטופ לפני הכניסה), ולכן אין כאן רווח או הפסד."),
      T.bar].filter(Boolean));
    markFields(root);
  }
  // A trade written by hand, with a broker's order types. Opens in the simulator; nothing is sent anywhere.
  function manualForm(r, onDone) {
    const ta = r.market === "TA" || /\.TA$/i.test(r.symbol || "");
    const cur = ta ? "אג׳" : "$";
    const inp = (ph, w, v) => h("input", { type: "number", step: "any", min: 0, placeholder: ph || "", value: v === undefined || v === null ? "" : v, style: "width:" + (w || 110) + "px;direction:ltr" });
    const sel = (opts, v) => h("select", {}, opts.map(([k, t]) => h("option", { value: k, text: t, selected: k === v })));
    const sym = h("input", { type: "text", value: r.symbol || "", placeholder: "AAPL", style: "width:110px;direction:ltr;text-transform:uppercase" });
    const day = h("input", { type: "date", value: r.date || new Date().toISOString().slice(0, 10), style: "direction:ltr" });
    const side = sel([["long", "קנייה (לונג)"], ["short", "מכירה בחסר (שורט)"]], r.side || "long");
    const et = sel([["LMT", "Limit (לימיט)"], ["MKT", "Market (שוק)"], ["STP", "Stop (סטופ)"], ["STPLMT", "Stop Limit"]], "LMT");
    const lim = inp("מחיר", 110, r.close), trg = inp("מחיר הפעלה", 110);
    const tif = sel([["GTC", "GTC: עד ביטול"], ["DAY", "DAY: יום אחד"], ["GTD", "GTD: מספר ימים"]], "GTC");
    const tifDays = inp("ימים", 70, 5);
    const qty = inp("מניות", 90);
    const stopType = sel([["STP", "סטופ לוס במחיר"], ["TRAIL", "סטופ נגרר"], ["NONE", "בלי סטופ"]], "STP");
    const stop = inp("מחיר", 110), trailKind = sel([["pct", "%"], ["amt", cur]], "pct"), trail = inp("מרחק", 80);
    const target = inp("מחיר (לא חובה)", 130), maxDays = inp("0 = בלי", 80, 0);
    const preview = h("div", { class: "small muted" });
    const lab = (t, ...kids) => h("label", { class: "small" }, t + " ", ...kids);
    const limL = lab("מחיר לימיט", lim), trgL = lab("מחיר הפעלה (סטופ)", trg), tifL = lab("ימים", tifDays);
    const stopL = lab("מחיר", stop), trailL = lab("מרחק", trail, trailKind);
    function sync() {
      const e = et.value;
      limL.hidden = !(e === "LMT" || e === "STPLMT"); trgL.hidden = !(e === "STP" || e === "STPLMT");
      tifL.hidden = tif.value !== "GTD";
      stopL.hidden = stopType.value !== "STP"; trailL.hidden = stopType.value !== "TRAIL";
      const ref = Number(e === "STP" ? trg.value : (e === "MKT" ? (r.close || 0) : lim.value)) || 0, n = Number(qty.value) || 0;
      const sh = side.value === "short", s0 = stopType.value === "STP" ? Number(stop.value) || 0
        : stopType.value === "TRAIL" && trail.value ? (trailKind.value === "pct" ? ref * (1 + (sh ? 1 : -1) * Number(trail.value) / 100) : ref + (sh ? 1 : -1) * Number(trail.value)) : 0;
      const t = Number(target.value) || 0, unit = ta ? 0.01 : 1, mcur = ta ? "₪" : "$";
      const bits = [];
      if (ref && n) bits.push((sh ? "שווי המכירה" : "עלות") + " בערך " + mcur + fmtNum(Math.round(ref * n * unit), 0));
      if (ref && s0 && n) bits.push("סיכון עד הסטופ " + mcur + fmtNum(Math.round(Math.abs(ref - s0) * n * unit), 0) + " (" + fmtNum(Math.abs(ref / s0 - 1) * 100, 1) + "%)");
      if (ref && s0 && t) bits.push("סיכון מול רווח 1 : " + fmtNum(Math.abs(t - ref) / Math.abs(ref - s0), 2));
      if (e === "MKT") bits.push("פקודת שוק מתבצעת בפתיחה הבאה, במחיר הפתיחה");
      preview.textContent = bits.join(" · ");
    }
    for (const el of [et, tif, stopType, side, lim, trg, qty, stop, trail, trailKind, target]) { el.addEventListener("change", sync); el.addEventListener("input", sync); }
    const go = h("button", { class: "btn primary", type: "button", text: "פתח בסימולטור" });
    go.addEventListener("click", async () => {
      const manual = { side: side.value, entry_type: et.value, limit: lim.value, trigger: trg.value, tif: tif.value, tif_days: tifDays.value,
        shares: qty.value, stop_type: stopType.value, stop: stop.value, target: target.value, max_days: maxDays.value,
        trail_pct: trailKind.value === "pct" ? trail.value : null, trail_amt: trailKind.value === "amt" ? trail.value : null };
      go.disabled = true;
      try {
        const res = await api("/api/sim/open", { manual: manual, symbol: sym.value.trim().toUpperCase(), name: r.name || "", start_date: day.value });
        if (!res.ok) { toast(res.message, true); return; }
        toast(sym.value.toUpperCase() + " נפתחה בסימולטור." + (res.warn ? " " + res.warn : ""));
        if (onDone) onDone();
      } catch (e) { toast("הפתיחה נכשלה: " + e.message, true); }
      finally { go.disabled = false; }
    });
    sync();
    return h("div", { class: "card manual" },
      h("h3", { text: "עסקה ידנית בסימולטור" }),
      h("p", { class: "hint", text: "ממלאים את הפקודות כמו אצל ברוקר. הסימולטור מבצע אותן על הנרות היומיים האמיתיים מהיום שבחרת והלאה: פקודה שהמחיר לא הגיע אליה לא מתבצעת, ופער פתיחה מתבצע במחיר הפתיחה. עסקה מדומה בלבד, לא נשלח שום דבר לברוקר." }),
      h("div", { class: "fields" }, lab("מניה", sym), lab("הפקודה נשלחת אחרי סגירת יום", day), lab("כיוון", side)),
      h("h4", { text: "כניסה" }),
      h("div", { class: "fields" }, lab("סוג פקודה", et), limL, trgL, lab("תוקף", tif), tifL, lab("כמות", qty)),
      h("h4", { text: "יציאה (Bracket: הסטופ והיעד מבטלים זה את זה)" }),
      h("div", { class: "fields" }, lab("סטופ לוס", stopType), stopL, trailL, lab("יעד (Take Profit)", target), lab("יציאה בסגירה אחרי ימי מסחר", maxDays)),
      preview, h("div", { class: "actions" }, go));
  }
  // ------------------------------------------------ several at once (2.43)
  // User 2026-12-08: "a V beside every stock - in the simulator, the results, the scans, wherever it fits - and then
  // delete several in one go instead of one by one". A box beside every item and "סמן הכול" above the list; while
  // something is checked, a bar at the bottom says how many and does the action for all of them (one question).
  S.sel = S.sel || {};
  function selSet(list) { return S.sel[list] || (S.sel[list] = new Set()); }
  function selBox(list, id, label) {
    const s = selSet(list);
    const i = h("input", { type: "checkbox", class: "selbox", "data-list": list, checked: s.has(id), "aria-label": "סמן " + (label || "") });
    i.addEventListener("change", () => { if (i.checked) s.add(id); else s.delete(id); const f = (S.selUpd || {})[list]; if (f) f(); });
    const w = h("label", { class: "selwrap", title: "סמן" }, i);
    for (const t of ["click", "keydown"]) w.addEventListener(t, (ev) => ev.stopPropagation());   // not the row's own click
    return w;
  }
  // o: verb (the button), ask(n) (the question; none = no question), run(chosen) -> the server's answer,
  //    done(n) (the note after), after(answer)
  function selTools(list, ids, o) {
    const s = selSet(list);
    for (const x of [...s]) if (!ids.includes(x)) s.delete(x);
    const all = h("input", { type: "checkbox", disabled: !ids.length });
    const head = h("label", { class: "chk small selall" }, all, " סמן הכול");
    const count = h("b", { class: "num" });
    const acts = o.actions || [o];                       // 2.49: one action, or several side by side
    const gos = acts.map((a) => h("button", { type: "button", class: "btn small " + (a.danger === false ? "primary" : a.danger === "plain" ? "" : "danger"), text: a.verb }));
    const clear = h("button", { type: "button", class: "btn small", text: "בטל סימון" });
    const bar = h("div", { class: "selbar", role: "region", "aria-label": "פעולה על המסומנים", hidden: true }, h("span", {}, "נבחרו ", count), ...gos, clear);
    const boxes = () => document.querySelectorAll('input.selbox[data-list="' + list + '"]');
    const upd = () => {
      const n = ids.filter((x) => s.has(x)).length;
      all.checked = n > 0 && n === ids.length;
      all.indeterminate = n > 0 && n < ids.length;
      count.textContent = String(n);
      bar.hidden = !n;
    };
    (S.selUpd = S.selUpd || {})[list] = upd;
    all.addEventListener("change", () => { if (all.checked) ids.forEach((x) => s.add(x)); else s.clear(); boxes().forEach((el) => { el.checked = all.checked; }); upd(); });
    clear.addEventListener("click", () => { s.clear(); boxes().forEach((el) => { el.checked = false; }); upd(); });
    acts.forEach((a, k) => gos[k].addEventListener("click", async () => {
      const go = gos[k];
      const chosen = ids.filter((x) => s.has(x));
      if (!chosen.length || (a.ask && !confirm(a.ask(chosen.length)))) return;
      go.disabled = true;
      let res;
      try {
        res = await a.run(chosen);
        if (res && res.ok === false) throw new Error(res.message || "");
      } catch (e) { toast("הפעולה לא הצליחה. " + (e.message || ""), true); go.disabled = false; return; }
      // 2.98, user 2026-12-17 ("why won't it let me open it in the simulator", ORLY ticked): after an action that
      // does not redraw the list (open in the simulator), the button stayed disabled and the boxes stayed ticked, so
      // the next stocks chosen met a dead button. Now the choice is cleared and the button works again.
      go.disabled = false;
      if (a.keep) return;                                        // 2.125: an action that only shows something (share): the marks stay
      s.clear();
      boxes().forEach((el) => { el.checked = false; });
      upd();
      if (a.done) toast(a.done(chosen.length, res));
      if (a.after) a.after(res);
    }));
    upd();
    return { head, bar };
  }
  const many = (n, one, several) => n === 1 ? one : several.replace("N", String(n));

  // ---------------------------------------------------------------- 2.75: the combinations of filters
  async function combosData(force) {
    if (!S.combos || force) {
      const minMonths = (((S.run || {}).summary || {}).pullback || {}).months || 3;
      S.combos = await api("/api/combos/list", { screen: JSON.parse(JSON.stringify(pbState())), minMonths });
    }
    return S.combos;
  }
  // The stock's readings on the signal day, in words (what a trade from before 2.75 keeps of how it was found)
  function pbReadingLines(pb, group) {
    if (!pb || !pb.state) return [];
    const g = group === "short" ? "short" : "long", up = g === "long", mo = pb.monthly || {};
    const names = PB_MONTH_SHORT[g];
    return [
      "מצב: " + (pb.state === "rebound" ? (up ? "חזרה לעלייה" : "חזרה לירידה") : pb.early ? "בתחילת תיקון" : "באמצע תיקון"),
      "גרף חודשי: " + ["green", "closes", "hhhl"].map((k) => names[k] + " " + (mo[k] || 0)).join(", ") + " (חודשים ברצף)",
      "ימי תיקון: " + (pb.down_days || 0) + " · עומק " + fmtNum(pb.depth_pct, 1) + "%",
      "נר החזרה: " + returnText(pb, g) + (pb.doji ? " · אחרי דוג'י" : ""),
      pb.erased_pct !== null && pb.erased_pct !== undefined ? "התיקון מחק " + fmtNum(pb.erased_pct, 0) + "% " + (up ? "מהעלייה" : "מהירידה") : null,
      pb.liquid ? "נזילה" : "לא נזילה לפי הסף",
      pb.near_line ? (up ? "קרובה להתנגדות: " : "קרובה לתמיכה: ") + fmtNum(pb.near_line.gap_pct, 1) + "% מהקו, בלי " + (up ? "פריצה" : "שבירה") : null,
      hardFails(pb).length ? "לא עברה את המסננים שלי: " + hardFails(pb).join(", ") : null].filter(Boolean);
  }
  function comboParts(c) {
    return h("div", { class: "comboparts" }, ...(c.parts || []).map((p) => h("div", {}, h("b", { class: "small", text: p.label }),
      h("ul", { class: "small" }, ...p.lines.map((x) => h("li", { text: x }))))), c.note ? h("p", { class: "muted small", text: c.note }) : null);
  }
  function comboStats(st) {
    if (!st || !st.total) return "אין עסקאות בסימולטור בצירוף הזה.";
    return st.total + " עסקאות · " + (st.finished || 0) + " נסגרו" + (st.finished ? " · " + (st.wins || 0) + " ברווח (" + st.win_pct + "%) · ממוצע " + rSigned(st.avg_r) + (st.avg_pct !== null && st.avg_pct !== undefined ? " / " + fmtSigned(st.avg_pct) : "") : "") + (st.live ? " · " + st.live + " פתוחות" : "");
  }
  // Put a combination back: the parts that differ from now, ticked; nothing changes before his tap
  function comboRestore(c, after) {
    const box = h("div", { class: "comborestore" });
    // 2.114, user 2026-12-21: a combination of a long changes only the long's filters, of a short only the short's.
    // What both sides share is shown apart and never ticked by itself.
    const parts = (c.can_restore || []).filter((p) => ["screen", "screen_common", "rules", "scan", "plan"].includes(p));
    const diffs = Object.fromEntries((c.diff || []).map((d) => [d.part, d]));
    const grp = ((c.parts || []).find((x) => x.part === "screen") || { lines: [] }).lines.find((l) => l.startsWith("קבוצה: "));
    const sideWord = !grp ? "" : grp.includes("שורט") ? "השורט" : grp.includes("לונג") ? "הלונג" : "הדשדוש";
    const SHARED = ["screen_common", "scan", "plan"];
    const label = { screen: "הסינון במסך" + (sideWord ? " של " + sideWord : ""), screen_common: "הסינון המשותף במסך (נזילות, שווי שוק, חדשות)",
      rules: "המסננים שלי (שיפורים)" + (sideWord ? " של " + sideWord : ""), scan: "הסריקה (רשימות, אסטרטגיה)", plan: "תוכנית העסקה" };
    const ticks = {};
    const rows = parts.map((p) => {
      const d = diffs[p], shared = SHARED.includes(p);
      const cb = h("input", { type: "checkbox", checked: !!d && !shared });
      ticks[p] = cb;
      return h("div", { class: "comborow" + (shared ? " shared" : "") }, h("label", { class: "chk" }, cb, " ", h("b", { text: label[p] }), d ? "" : h("span", { class: "muted small", text: " (כמו עכשיו)" }),
          shared ? h("span", { class: "sharedtag", text: "משותף ללונג ולשורט: ישנה את שניהם" }) : null),
        d ? h("div", { class: "small" }, d.then.length ? h("div", {}, h("span", { class: "muted", text: "בצירוף: " }), d.then.join(" · ")) : null,
          d.now.length ? h("div", {}, h("span", { class: "muted", text: "עכשיו: " }), d.now.join(" · ")) : null) : null);
    });
    const go = h("button", { type: "button", class: "btn primary", text: "החזר את מה שסימנתי" });
    go.addEventListener("click", async () => {
      const chosen = parts.filter((p) => ticks[p].checked);
      if (!chosen.length) { toast("סמן מה להחזיר.", true); return; }
      if (chosen.some((p) => p !== "screen") && !confirm("זה משנה את ההגדרות של הסריקה (" + chosen.filter((p) => p !== "screen").map((p) => label[p]).join(", ") + "). לוח התוצאות יתחיל מהיום תקופה חדשה להגדרות האלה. להמשיך?")) return;
      go.disabled = true;
      const res = await api("/api/combos/apply", { id: c.id, parts: chosen });
      go.disabled = false;
      if (!res.ok) { toast(res.message, true); return; }
      if (res.pb_screen) { S.pf = JSON.parse(JSON.stringify(res.pb_screen)); S.pfSaved = JSON.stringify(S.pf); }
      if (chosen.some((p) => p !== "screen")) { try { S.state = await api("/api/state"); } catch (e) { /* the next load has it */ } }
      S.combos = null;
      toast("הצירוף \"" + c.name + "\" הוחזר. " + (res.notes || []).join(" "));
      if (after) after();
    });
    box.append(h("p", { class: "small", text: parts.length ? "מה להחזיר מהצירוף הזה (מסומן מה ששונה ממה שיש עכשיו):" : "אין מה להחזיר מהצירוף הזה." }), ...rows,
      parts.length ? h("div", { class: "actions" }, go, h("button", { type: "button", class: "btn", text: "ביטול", onclick: () => box.remove() })) : null);
    return box;
  }
  function simComboBox(it) {
    const inner = h("div", {}, h("p", { class: "muted small", text: "טוען..." }));
    const box = helpOn(h("details", { class: "more combobox" }, h("summary", { text: "המסננים שדרכם הגענו למניה" }), inner), "combo-trade");
    box.addEventListener("toggle", async () => {
      if (!box.open || inner.dataset.done) return;
      inner.dataset.done = "1";
      let data;
      try {
        data = await combosData();
        if (it.combo_id && !(data.combos || []).some((x) => x.id === it.combo_id)) data = await combosData(true);   // a trade opened since
      } catch (e) { inner.replaceChildren(h("p", { class: "muted small", text: "טעינה נכשלה: " + e.message })); inner.dataset.done = ""; return; }
      const c = it.combo_id ? (data.combos || []).find((x) => x.id === it.combo_id) : null;
      if (it.combo_id && !c) { inner.replaceChildren(h("p", { class: "muted small", text: "הצירוף של העסקה לא נמצא." })); return; }
      const goAll = h("button", { type: "button", class: "btn small", text: "לכל הצירופים", onclick: () => { S.simTool = "combos"; S.comboOpen = it.combo_id || "legacy"; renderSim(); } });
      if (c) {
        const back = h("button", { type: "button", class: "btn small primary", text: "החזר את המסננים האלה" });
        const holder = h("div", {});
        back.addEventListener("click", () => holder.replaceChildren(comboRestore(c, () => { inner.dataset.done = ""; renderSim(); })));
        inner.replaceChildren(h("p", { class: "small" }, h("b", { text: c.name }), c.current ? h("span", { class: "chip up", text: "מה שמוגדר עכשיו" }) : null,
          h("span", { class: "muted", text: " · " + c.origin })),
          comboParts(c), h("p", { class: "small" }, h("b", { text: "בצירוף הזה: " }), comboStats(c.stats)),
          h("div", { class: "actions" }, back, goAll), holder);
        return;
      }
      const old = ((data.legacy || {}).trades || []).find((x) => x.id === it.id) || it;
      const lines = pbReadingLines(old.pb, old.group || it.group);
      inner.replaceChildren(h("p", { class: "small", text: "המסננים של העסקה הזו לא נשמרו: היא נפתחה לפני גרסה 2.75, לפני שהתוכנה זכרה אותם." }),
        lines.length ? h("div", {}, h("b", { class: "small", text: "מה היה במניה ביום האיתות (" + fmtDate(it.signal_date) + "):" }), h("ul", { class: "small" }, ...lines.map((x) => h("li", { text: x }))),
          h("p", { class: "muted small", text: "בכלי \"צירופי מסננים\" אפשר לבחור כמה עסקאות כאלה, למשל את אלה שהרוויחו, ולבנות מהן את המסנן הצר ביותר שכולן עוברות." }))
          : h("p", { class: "muted small", text: "גם הנתונים של המניה מיום האיתות לא נשמרו, והסריקה של אותו יום כבר לא שמורה." }),
        h("div", { class: "actions" }, goAll));
    });
    return box;
  }
  function combosCard() {
    const box = h("div", { class: "card combocard" }, h("p", { class: "muted", text: "טוען..." }));
    const draw = (data) => {
      const all = data.combos || [];
      const withTrades = all.filter((c) => c.stats.total).sort((a, b) => (b.stats.finished || 0) - (a.stats.finished || 0) || (b.stats.total - a.stats.total) || String(b.last_seen).localeCompare(String(a.last_seen)));
      const without = all.filter((c) => !c.stats.total);
      const item = (c) => {
        const head = h("summary", {}, h("b", { text: c.name }), c.current ? h("span", { class: "chip up", text: "עכשיו" }) : null,
          h("div", { class: "small" }, comboStats(c.stats)),
          h("div", { class: "muted small" }, c.origin, " · בשימוש ", num(fmtDate(c.first_seen)), c.last_seen && fmtDate(c.last_seen) !== fmtDate(c.first_seen) ? [" עד ", num(fmtDate(c.last_seen))] : "",
            c.first_trade ? [" · עסקאות מ-", num(fmtDate(c.first_trade)), " עד ", num(fmtDate(c.last_trade))] : ""));
        const holder = h("div", {});
        const back = h("button", { type: "button", class: "btn small primary", text: "החזר את הצירוף הזה", onclick: () => holder.replaceChildren(comboRestore(c, () => load(true))) });
        const ren = h("button", { type: "button", class: "btn small", text: "תן שם", onclick: async () => {
          const n = prompt("שם לצירוף (למשל: המסנן של תחילת דצמבר):", c.custom_name ? c.name : "");
          if (n === null) return;
          const res = await api("/api/combos/rename", { id: c.id, name: n });
          if (!res.ok) toast(res.message, true); else load(true); } });
        const diffs = (c.diff || []).length ? h("div", { class: "small combodiff" }, h("b", { text: "מה שונה ממה שמוגדר עכשיו:" }),
          h("ul", {}, ...c.diff.map((d) => h("li", {}, h("b", { text: d.label + ": " }), d.then.length ? "בצירוף " + d.then.join(" · ") : "", d.now.length ? (d.then.length ? "; " : "") + "עכשיו " + d.now.join(" · ") : "")))) : null;
        const el = h("details", { class: "comboitem" + (c.current ? " current" : ""), open: S.comboOpen === c.id }, head, comboParts(c), diffs,
          h("div", { class: "actions" }, c.current ? null : back, ren), holder);
        el.addEventListener("toggle", () => { if (el.open) S.comboOpen = c.id; });
        if (S.comboJump === c.id) {          // 2.77: the filter just rebuilt: open, marked, and brought into view
          S.comboJump = null;
          el.classList.add("justbuilt");
          setTimeout(() => { let p = el.parentElement; while (p) { if (p.tagName === "DETAILS") p.open = true; p = p.parentElement; } el.scrollIntoView({ behavior: "smooth", block: "start" }); }, 80);
        }
        return el;
      };
      const parts = [helpOn(h("h2", { text: "צירופי מסננים" }), "combos"),
        h("p", { class: "hint", text: "כל צירוף של מסננים שהשתמשת בו נשמר: הסינון במסך, המסננים שלי, הגדרות הסריקה ותוכנית העסקה. כל עסקה בסימולטור זוכרת דרך איזה צירוף הגעת אליה. כאן רואים מה כל צירוף נתן בפועל (אחרי עלויות), ואפשר להחזיר צירוף שעבד. עד 30 עסקאות שנסגרו, ההבדלים בין צירופים יכולים להיות מזל." }),
        data.current ? h("p", { class: "small" }, h("b", { text: "עכשיו מוגדר: " }), data.current.title) : null];
      parts.push(withTrades.length ? h("div", {}, ...withTrades.map(item)) : h("p", { class: "muted", text: "עוד אין עסקאות בסימולטור עם צירוף שמור. מעכשיו כל עסקה שתפתח תישמר עם המסננים שלה." }));
      if (without.length) parts.push(h("details", { class: "more" }, h("summary", { text: "צירופים שהשתמשת בהם בלי עסקאות בסימולטור (" + without.length + ")" }), ...without.map(item)));
      const lg = data.legacy;
      if (lg && lg.n) parts.push(legacyBox(lg));
      box.replaceChildren(...parts);
    };
    const legacyBox = (lg) => {
      const trades = (lg.trades || []).filter((t) => t.pb && t.pb.state && !t.book_id && t.group !== "base");
      const chosen = new Set(trades.filter((t) => t.result_pct !== null && t.result_pct > 0 && !["waiting", "open"].includes(t.status)).map((t) => t.id));
      const list = h("div", { class: "condlist" }, ...trades.map((t) => h("label", { class: "chk", "data-stock": stockKey(t) },
        h("input", { type: "checkbox", checked: chosen.has(t.id), onchange: (ev) => { if (ev.target.checked) chosen.add(t.id); else chosen.delete(t.id); } }),
        " ", h("b", { class: "num", text: t.symbol }), " ", h("span", { class: "muted small", text: fmtDate(t.signal_date) + " · " + (t.side === "short" ? "שורט · " : "") + (t.label || t.status) }),
        t.result_pct !== null && t.result_pct !== undefined ? h("span", { class: "small " + (t.result_pct > 0 ? "up" : "neg") }, " ", num(fmtSigned(t.result_pct))) : null)));
      const go = h("button", { type: "button", class: "btn primary", text: "בנה את המסנן הצר ביותר שכולן עוברות" });
      go.addEventListener("click", async () => {
        if (!chosen.size) { toast("סמן עסקאות.", true); return; }
        const res = await api("/api/combos/rebuild", { ids: [...chosen] });
        if (!res.ok) { toast(res.message, true); return; }
        S.comboOpen = res.id;
        S.comboJump = res.id;
        toast("נבנה צירוף מ-" + chosen.size + " עסקאות. הוא פתוח עכשיו למעלה, ואפשר להחזיר אותו.");
        load(true);
      });
      return helpOn(h("div", { class: "combolegacy" }, h("h3", { text: "עסקאות מלפני שהמסננים נשמרו" }),
        h("p", { class: "small" }, comboStats(lg)),
        h("p", { class: "hint", text: "לעסקאות האלה לא נשמר הצירוף. מה שכן ידוע: מה היה במניה ביום האיתות (נלקח מהסריקות השמורות). סמן עסקאות, למשל את אלה שהרוויחו, והתוכנה תבנה מהן את המסנן הצר ביותר שכולן עוברות. זה שחזור, לא המסנן המדויק שהיה אז." }),
        trades.length > 5 ? stockSearch("combos-legacy", list, "חיפוש מניה ברשימה") : null,
        trades.length ? list : h("p", { class: "muted small", text: "לאף אחת מהן לא נמצאו נתוני המניה מיום האיתות (הסריקות של אותם ימים כבר לא שמורות)." }),
        trades.length ? h("div", { class: "actions" }, go, h("span", { class: "muted small", text: "מסומנות מראש: אלה שנסגרו ברווח." })) : null), "combo-rebuild");
    };
    const load = async (force) => {
      try { draw(await combosData(force)); } catch (e) { box.replaceChildren(h("div", { class: "banner error" }, h("span", { text: "טעינה נכשלה: " + e.message }))); }
    };
    load(true);
    return box;
  }
  function simCard(it) {
    const r = { symbol: it.symbol, market: it.market };
    // 2.105, user 2026-12-19 (a screenshot: each trade a big open card, long scrolling): one short line for each trade -
    // the symbol, long or short, its state, the result and when - and a tap opens everything as before.
    const open = S.simOpen.has(it.id);
    const full = h("div", { class: "sim-full", hidden: !open });
    // 2.116: what opens (the grid, the orders, the broker guide, the filters of the signal day) is built the first time
    // the trade opens. A closed line was about 145 screen elements, all built for every trade, again every minute.
    let built = false;
    const build = () => {
      if (built) return;
      built = true;
      const live = it.status === "waiting" || it.status === "open";
      const higher = it.side === "short" && !it.manual && it.entry_ref > 0 && it.limit_price > it.entry_ref;       // 2.126: a sale that waits over the close
      const good = it.result_r !== null && it.result_r > 0;
      const res = it.result_pct === null ? "–" : [num(fmtSigned(it.result_pct), it.result_pct < 0 ? "neg" : ""),
        it.result_r === null ? "" : h("span", { class: "muted num", text: "  (" + rSigned(it.result_r) + ")" })];
      const tiers = Object.fromEntries((S.state.filters.tiers || []).map((t) => [t.id, t.name]));
      const cell = (label, value, topic, say) => helpOn(h("div", {}, h("span", { class: "muted small", text: label }), h("b", {}, value)), topic, say);
      const P = (v) => fmtPrice(v, it.market);
      const sh = it.side === "short";
      const risk1 = it.limit_price && it.stop ? Math.abs(it.limit_price - it.stop) : null;
      const fills = it.fill_price ? [num(fmtPrice(it.fill_price, it.market)), h("span", { class: "muted small", text: " ב-" + fmtDate(it.fill_date) })]
                                  : it.manual && it.manual.entry_type === "MKT" ? ["בפתיחה הבאה"]
                                  : it.manual && it.manual.entry_type === "STP" ? ["בהפעלה ב-", num(fmtPrice(it.limit_price, it.market))]
                                  : [it.side === "short" ? "לפחות " : "עד ", num(fmtPrice(it.limit_price, it.market))];
      const guide = h("details", { class: "more bg-wrap" + (good ? " good" : ""), "data-help": "sim-broker" }, h("summary", { text: "איך לבצע את זה בברוקר שלך, צעד אחר צעד" }),
        it.exit_hold ? fmHoldGuide({ market: it.market, shares: it.shares || null, plan: { side: it.side, limit: it.limit_price, valid_days: it.valid_days, exit_hold: it.exit_hold, entry: it.limit_price } }) : brokerGuide({ market: it.market, side: it.side, limit: it.limit_price, stop: it.stop, target: it.target, exit_ma: it.exit_ma || null, valid_days: it.valid_days,
          max_days: it.max_days, shares: it.shares, signal_date: it.signal_date, status: it.status, fill_date: it.fill_date,
          over_pct: higher ? 100 * (it.limit_price / it.entry_ref - 1) : null,
          fill_price: it.fill_price, exit_date: it.exit_date, note: it.note, manual_orders: it.manual ? it.orders.map((o) => o.text) : null }));
      const body = h("div", { class: "sim-body", hidden: !S.simOpen.has(it.id) },
        live ? liveLine(it.symbol, it.market, { price: it.last_close }, it.side) : null,
        live && !it.exit_hold ? warnEl(null, { symbol: it.symbol, market: it.market, side: sh ? "short" : "long", stop: it.stop || null, signal_date: it.signal_date,
          week: it.frame === "week", ref: it.entry_ref || null, sell: higher && it.status === "waiting" ? it.limit_price : null }) : null,
        it.due_text ? helpOn(h("div", { class: "banner warn" }, h("span", {}, h("b", { text: "מחר בפתיחה: " }), it.due_text)), "sim-ma-due") : null,
        live && !it.manual && !it.exit_hold ? h("div", { class: "actions" }, tvTradeButton({ symbol: it.symbol, market: it.market, side: it.side, limit: it.limit_price, stop: it.stop,
          target: it.target, exit_ma: it.exit_ma || null, valid_days: it.valid_days, max_days: it.max_days, signal_date: it.signal_date, status: it.status, fill_date: it.fill_date,
          sector: it.sector || null, earnings: it.next_earnings_date || null,
          shares: it.shares || sizing({ market: it.market, plan: { limit: it.limit_price, entry: it.limit_price, stop: it.stop, target: it.target, side: it.side } }).shares || null }))
          : null,
        guide,
        helpOn(h("h4", { text: "הפקודות שהסימולטור מבצע" }), "sim-orders"),
        h("ul", { class: "small" }, ...it.orders.map((o) => h("li", { text: o.text }))),
        it.note ? h("p", { class: "hint", text: it.note }) : null,
        simComboBox(it),
        (it.filters || []).length ? helpOn(h("h4", { text: "איך המניה עמדה במסננים ביום האיתות (" + fmtDate(it.signal_date) + ")" }), "sim-filters-day") : null,
        h("ul", { class: "flist" }, ...(it.filters || []).map((f) => h("li", { class: f.status },
          h("span", { class: "ic", text: { pass: "✓", near: "", fail: "✕", na: "–" }[f.status] || "" }),
          h("div", {}, h("div", { class: "fname", text: f.name + (f.status === "near" ? " (כמעט)" : "") }), h("div", { class: "ftext", text: f.text || "" })),
          h("span", { class: "pts", text: f.required ? "חובה" : (f.weight ? fmtNum(f.weight, 0) + " נק׳" : "מידע") })))),
        h("div", { class: "actions" },
          h("a", { class: "btn", href: tvLink(r), target: "_blank", rel: "noopener", text: "פתח ב-TradingView" }),
          live ? h("button", { class: "btn", text: it.status === "waiting" ? "בטל את פקודת הכניסה" : "סגור עכשיו במחיר האחרון",
            onclick: async () => { const x = await api("/api/sim/close", { id: it.id }); if (!x.ok) toast(x.message, true); renderSim(); } }) : null,
          h("button", { class: "btn danger", text: "מחק",
            onclick: async () => { if (confirm("למחוק את העסקה המדומה של " + it.symbol + "?")) { await api("/api/sim/delete", { id: it.id }); renderSim(); } } })));
      const top = h("button", { class: "sim-top", type: "button", "aria-expanded": S.simOpen.has(it.id) ? "true" : "false" },
        h("div", { class: "sim-title" }, h("b", { class: "num", dir: "ltr", text: shownSymbol(r) }), " ",
          // 2.79, user 2026-12-15: "say in the simulator which trade it is, long or short" - always, with the engine that found it
          h("span", { class: "sidebadge " + (sh ? "short" : "long"), "data-help": "sim-side", "data-say": sh ? "שורט ↓: עסקה שמרוויחה כשהמחיר של " + shownSymbol(r) + " יורד. הכניסה היא מכירה בחסר, הסטופ מעל הכניסה והיעד מתחתיה." : "לונג ↑: עסקה שמרוויחה כשהמחיר של " + shownSymbol(r) + " עולה. הכניסה היא קנייה, הסטופ מתחת לכניסה והיעד מעליה.", title: sh ? "עסקת שורט: מרוויחה כשהמחיר יורד" : "עסקת לונג: מרוויחה כשהמחיר עולה", text: sh ? "שורט ↓" : "לונג ↑" }), " ",
          it.engine && !it.manual ? h("span", { class: "tag", "data-help": "sim-side", "data-say": "המנוע שמצא את העסקה: " + ((ENGINE_NAME[sh ? "short" : "long"] || {})[it.engine] || it.engine) + ". " + engineHint(sh ? "short" : "long", it.engine, it.frame === "week") + " כך אפשר לראות בסימולטור איזה מנוע מביא עסקאות טובות יותר.", text: (ENGINE_NAME[sh ? "short" : "long"] || {})[it.engine] || it.engine }) : null, " ",
          it.frame === "week" && !it.manual ? h("span", { class: "tag", "data-help": "scan-frame", "data-say": "העסקה הזו נמצאה בסריקה של הגרף השבועי.", text: "גרף שבועי" }) : null, " ",
          it.manual ? h("span", { class: "tag", text: "ידנית · " + ({ MKT: "Market", LMT: "Limit", STP: "Stop", STPLMT: "Stop Limit" }[it.manual.entry_type] || "") }) : null, " ",
          h("span", { class: "muted small", text: (it.name || "") + (it.tier ? " · " + (tiers[it.tier] || "") + " · ציון " + shownScore(it.score) : "") }), stockMeta(it, "block")),
        helpOn(h("span", { class: "sim-status " + it.status + (good && it.status !== "open" && it.status !== "waiting" ? " good" : ""), text: it.label }), "sim-status", "מצב העסקה של " + shownSymbol(r) + ": " + it.label + "."),
        simExitWhen(it),
        h("div", { class: "sim-grid" },
          cell("איתות", num(fmtDate(it.signal_date)), "sim-cell", "איתות: " + fmtDate(it.signal_date) + " - היום שבו הסריקה מצאה את " + shownSymbol(r) + ". הפקודות מתחילות לפעול מיום המסחר שאחריו."),
          cell(sh ? "מכירה בחסר" : "כניסה", fills, "sim-cell", it.fill_price ? (sh ? "מכירה בחסר: נמכרה ב-" : "כניסה: נקנתה ב-") + P(it.fill_price) + " ב-" + fmtDate(it.fill_date) + "."
            : (sh ? "מכירה בחסר: פקודה למכור לפחות ב-" : "כניסה: פקודת קנייה בלימיט, עד ") + P(it.limit_price) + ". היא עוד לא התמלאה" + (it.valid_days ? ", ותקפה " + it.valid_days + " ימי מסחר. אם המחיר לא יגיע אליה בזמן, העסקה \"לא בוצעה\"." : ".")),
          cell(it.manual && it.manual.stop_type === "TRAIL" ? "סטופ נגרר" : "סטופ", it.stop ? num(P(it.stop)) : "–", "sim-cell", it.stop ? "סטופ: " + P(it.stop) + " - אם המחיר " + (sh ? "עולה" : "יורד") + " לשם, העסקה נסגרת בהפסד" + (risk1 ? " של בערך 1R (המרחק מהלימיט: " + P(risk1) + " למניה)" : "") + "." : "סטופ: אין סטופ בעסקה הזו."),
          it.exit_hold ? cell("יציאה", "אחרי " + it.exit_hold + " ימים", "sim-cell", "יציאה: אין סטופ ואין יעד. " + fmHoldWords({ exit_hold: it.exit_hold }, sh) + ", כמו שהנוסחה נמדדה במנוע הגילוי.") :
          it.exit_ma ? cell("יציאה", "ממוצע " + it.exit_ma + " ימים", "sim-cell", "יציאה: אין יעד. " + maExitWords(it, sh) + (it.due_text ? ". " + it.due_text : ". בכל ערב הסימולטור בודק את הסגירה מול הממוצע.")) :
          cell("יעד", it.target ? num(P(it.target)) : "–", "sim-cell", it.target ? "יעד: " + P(it.target) + " - אם המחיר " + (sh ? "יורד" : "עולה") + " לשם, העסקה נסגרת ברווח" + (risk1 && it.limit_price ? " של בערך " + fmtNum(Math.abs(it.target - it.limit_price) / risk1, 1) + "R" : "") + "." : "יעד: אין יעד בעסקה הזו."),
          cell(live ? "אחרון" : "יציאה", it.exit_price ? num(P(it.exit_price)) : (it.last_close ? num(P(it.last_close)) : "–"), "sim-cell", it.exit_price ? "יציאה: העסקה נסגרה ב-" + P(it.exit_price) + (it.exit_date ? " ב-" + fmtDate(it.exit_date) : "") + "." : it.last_close ? "אחרון: מחיר הסגירה האחרון שידוע לסימולטור, " + P(it.last_close) + "." : ""),
          cell(live ? "רווח/הפסד עכשיו" : "תוצאה", res, "sim-cell", it.result_pct === null ? (live ? "רווח/הפסד עכשיו: העסקה עוד לא נכנסה." : "תוצאה: אין, העסקה לא נכנסה.")
            : (live ? "רווח/הפסד עכשיו: " : "תוצאה: ") + fmtSigned(it.result_pct) + (it.result_r !== null ? " (" + rSigned(it.result_r) + ")" : "") + " - " + (it.result_pct >= 0 ? "רווח" : "הפסד") + " של " + fmtNum(Math.abs(it.result_pct), 1) + "% מהמחיר" + (it.result_r !== null ? ", כלומר פי " + fmtNum(Math.abs(it.result_r), 2) + " מהסכום שסיכנת" : "") + (live ? ". זה לפי המחיר האחרון, והעסקה עוד פתוחה." : ", אחרי עמלות.")),
          cell("ימים בעסקה", num(String(it.days || 0)), "sim-cell", "ימים בעסקה: " + (it.days || 0) + " ימי מסחר מאז הכניסה" + (it.max_days ? ". אחרי " + it.max_days + " ימים העסקה נסגרת בסגירה של היום, גם בלי יעד או סטופ." : "."))));
      body.hidden = false;
      top.addEventListener("click", () => { body.hidden = !body.hidden; top.setAttribute("aria-expanded", String(!body.hidden)); if (!body.hidden) setTimeout(liveTick, 60); });
      full.append(top, body);
    };
    if (open) build();
    const line = simLine(it);
    line.setAttribute("aria-expanded", open ? "true" : "false");
    line.addEventListener("click", () => {
      if (full.hidden) build();
      full.hidden = !full.hidden;
      line.setAttribute("aria-expanded", String(!full.hidden));
      line.classList.toggle("on", !full.hidden);
      if (full.hidden) S.simOpen.delete(it.id); else { S.simOpen.add(it.id); setTimeout(liveTick, 60); }
    });
    if (open) line.classList.add("on");
    return h("div", { class: "card sim-card side-" + (it.side === "short" ? "short" : "long") }, h("div", { class: "sim-row" }, selBox("sim", it.id, it.symbol), line), full);
  }
  const SIM_SHORT = { waiting: "ממתינה", open: "פתוחה", target: "טייק פרופיט", stop: "סטופ לוס", expired: "תום הזמן",
    unfilled: "לא בוצעה", closed: "נסגרה ידנית", ma: "לפי הממוצע" };
  // 2.112, user 2026-12-21: "on every stock in the simulator a green arrow up or a red arrow down, and the price
  // online, refreshed every few seconds, so that I see by the arrows which trade goes the good way and which drifts
  // the bad way". On each live trade (waiting or open): the newest price, today's change, and an arrow for the trade's
  // own side - green ▲ when today's move is in its favour (a long rising, a short falling), red ▼ when against it.
  // Kept fresh by liveTick: every 5 seconds while its market trades (10 when more than 10 are on the screen).
  function simLive(it) {
    const el = h("span", { class: "simlive", "data-live": it.symbol, "data-market": it.market || marketOf(it.symbol), "data-side": it.side === "short" ? "short" : "long" });
    fillLive(el);
    setTimeout(liveTick, 60);
    return el;
  }
  function simLine(it) {
    const sh = it.side === "short";
    const live = it.status === "waiting" || it.status === "open";
    const bits = [];
    if (it.result_pct !== null && it.result_pct !== undefined && it.status !== "waiting") bits.push(num(fmtSigned(it.result_pct), it.result_pct < 0 ? "neg" : it.result_pct > 0 ? "up" : ""));
    if (it.status === "open") bits.push(h("span", { class: "muted", text: (it.days || 0) + " ימים" }));
    else if (it.status === "waiting") bits.push(h("span", { class: "muted num", text: "כניסה " + fmtPrice(it.limit_price, it.market) }));
    else if (it.exit_date) {
      let when = fmtDate(it.exit_date, true);
      if (it.exit_time) { const d = new Date(it.exit_time); if (!isNaN(d)) when = String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0") + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); }
      bits.push(h("span", { class: "muted num", text: when }));
    }
    if (it.score && !it.manual) bits.push(h("span", { class: "muted", text: "ציון " + shownScore(it.score) }));
    const good = it.result_pct > 0;
    return h("button", { type: "button", class: "sim-line", "data-help": "sim-line",
      "data-say": it.symbol + (sh ? ", שורט" : ", לונג") + ": " + (it.label || "") + ". לחיצה פותחת את כל הפרטים של העסקה." },
      h("b", { class: "num sim-sym", dir: "ltr", text: shownSymbol({ symbol: it.symbol, market: it.market }) }),
      // 2.113, user 2026-12-21: "a difference between short and long I can see" - a badge in the side's own colour
      // (blue / orange, apart from the green and red that say good or bad), and the card's edge in the same colour
      h("span", { class: "simside " + (sh ? "short" : "long"), text: sh ? "שורט ↓" : "לונג ↑" }),
      live ? simLive(it) : null,
      h("span", { class: "sim-st " + it.status + (live ? "" : good ? " good" : " bad"), text: SIM_SHORT[it.status] || it.label }),
      h("span", { class: "sim-bits" }, ...bits.flatMap((x, k) => (k ? [h("span", { class: "muted", text: " · " }), x] : [x]))),
      h("span", { class: "sim-chev", "aria-hidden": "true", text: "⌄" }));
  }
  // 2.105, user 2026-12-19: "a search of the stocks in the list, with autocomplete". The list below shows only the
  // trades of the matching stocks; the suggestions under the box are the stocks of this simulator, as you type.
  function simMatch(it, q) {
    if (!q) return true;
    const u = q.toUpperCase();
    return String(it.symbol || "").toUpperCase().includes(u) || String(it.name || "").toUpperCase().includes(u);
  }
  // 2.111, user 2026-12-21 (a voice call): "in every page that has a set of stocks, a search, to get to the stock I
  // want at once". One box for any list: it hides the items (data-stock: symbol and name) that do not match, and a
  // group (data-stock-group) left with none. What was typed stays while the page refreshes.
  function stockSearch(key, root, place) {
    const input = h("input", { type: "search", class: "listsearch", placeholder: "🔍 " + (place || "חיפוש מניה"), value: S.listQ[key] || "",
      autocomplete: "off", dir: "auto", "aria-label": place || "חיפוש מניה ברשימה" });
    const none = h("p", { class: "muted small listsearch-none", hidden: true, text: "אין ברשימה מניה כזו." });
    const run = () => {
      const q = input.value.trim().toUpperCase();
      S.listQ[key] = input.value.trim();
      let shown = 0;
      root.querySelectorAll("[data-stock]").forEach((el) => {
        const ok = !q || String(el.dataset.stock || "").toUpperCase().includes(q);
        el.hidden = !ok;
        if (ok) shown += 1;
        if (ok && q && el.tagName === "DETAILS") el.open = true;
      });
      root.querySelectorAll("[data-stock-group]").forEach((g) => { g.hidden = !!q && !g.querySelector("[data-stock]:not([hidden])"); });
      none.hidden = !q || shown > 0;
    };
    input.addEventListener("input", run);
    setTimeout(run, 0);
    return h("div", { class: "listsearch-wrap", "data-help": "list-search" }, input, none);
  }
  const stockKey = (it) => [it.symbol || "", shownSymbol(it), it.name || ""].join(" ");
  function simSearch(items, onPick) {
    const box = h("div", { class: "simsearch", "data-help": "sim-search" });
    const input = h("input", { type: "search", class: "simsearch-in", placeholder: "🔍 חיפוש מניה בסימולטור", value: S.simQ || "", autocomplete: "off",
      "aria-label": "חיפוש מניה ברשימת העסקאות", dir: "auto" });
    const sug = h("div", { class: "simsearch-sug", role: "listbox" });
    const stocks = [];
    const seen = new Set();
    for (const it of items) { if (!seen.has(it.symbol)) { seen.add(it.symbol); stocks.push({ symbol: it.symbol, name: it.name || "", n: items.filter((x) => x.symbol === it.symbol).length }); } }
    const draw = () => {
      const q = input.value.trim();
      const exact = stocks.some((x) => x.symbol.toUpperCase() === q.toUpperCase());
      const list = q && !exact ? stocks.filter((x) => simMatch(x, q))
        .sort((a, b) => (b.symbol.toUpperCase().startsWith(q.toUpperCase()) - a.symbol.toUpperCase().startsWith(q.toUpperCase())) || a.symbol.localeCompare(b.symbol)).slice(0, 8) : [];
      sug.replaceChildren(...list.map((x) => h("button", { type: "button", role: "option", class: "simsearch-opt",
        onclick: () => { input.value = x.symbol; sug.replaceChildren(); onPick(x.symbol); } },
        h("b", { class: "num", dir: "ltr", text: x.symbol }), x.name ? h("span", { class: "muted small", text: " " + x.name }) : null,
        h("span", { class: "muted small num", text: " · " + x.n + (x.n === 1 ? " עסקה" : " עסקאות") }))));
    };
    input.addEventListener("input", () => { draw(); clearTimeout(S.simQT); S.simQT = setTimeout(() => onPick(input.value.trim()), 350); });
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { const first = sug.querySelector(".simsearch-opt"); if (first) first.click(); else onPick(input.value.trim()); } });
    const clear = S.simQ ? h("button", { type: "button", class: "btn small", text: "✕ נקה", onclick: () => onPick("") }) : null;
    box.append(h("div", { class: "simsearch-row" }, input, clear), sug);
    draw();                                       // drawn again while typing: the suggestions stay
    box._input = input;
    return box;
  }

  // 2.104, user 2026-12-19 (a voice call): "stocks that fall or succeed in the simulator - the exact date of the fall,
  // date and hour". The hour comes from that day's minute candles (looked up once, about 55 days back at most).
  function simExitWhen(it) {
    if (!it.exit_date || ["waiting", "open", "unfilled"].includes(it.status)) return null;
    const what = { stop: "הגיעה לסטופ לוס", target: "הגיעה לטייק פרופיט", ma: "נמכרה בפתיחה", expired: "נסגרה בסגירת המסחר", closed: "נסגרה ידנית" }[it.status] || "נסגרה";
    const timed = ["stop", "target", "ma"].includes(it.status);
    let when = weekday(it.exit_date) + ", " + fmtDate(it.exit_date), note = "";
    if (timed && it.exit_time) {
      const d = new Date(it.exit_time);
      if (!isNaN(d)) {
        const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
        when = weekday(day) + ", " + fmtDate(day) + " בשעה " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
      }
    } else if (timed && it.exit_time === "") {
      const old = (Date.now() - Date.parse(String(it.exit_date).slice(0, 10) + "T12:00:00Z")) / 86400000 > 55;
      note = old ? " (השעה המדויקת לא ידועה: נרות הדקה נשמרים רק כ-55 יום)" : " (השעה המדויקת לא נמצאה בנרות הדקה)";
    }
    else if (timed) note = " (השעה תתווסף בעדכון הבא של הסימולטור)";
    return helpOn(h("div", { class: "sim-when small" + (it.result_pct > 0 ? " up" : it.result_pct < 0 ? " neg" : ""), text: "📅 " + what + ": " + when + note }), "sim-when",
      "מתי העסקה של " + it.symbol + " נסגרה: " + when + note + ". השעה לפי שעון הטלפון, מתוך נרות הדקה של אותו יום: הדקה הראשונה שבה המחיר נגע ברמה.");
  }

  async function renderPortfolio(month) {
    const root = $("#tab-portfolio");
    S.portMonth = month || null;
    let data;
    try { data = await api("/api/portfolio" + (month ? "?month=" + month : "")); } catch (e) { S.portNext = Date.now() + 120000; root.replaceChildren(h("div", { class: "banner error" }, h("span", { text: "טעינת התיק נכשלה: " + e.message }))); return; }
    // 2.52: the open positions' current prices, again every minute while this screen is shown and their market
    // is open (every half hour while it is not); never while the user is typing here
    const mo = data.markets_open || {};
    S.portNext = Date.now() + ((data.open || []).some((it) => mo[it.market || marketOf(it.symbol)]) ? 60000 : 1800000);
    const field = (label, ph, w) => { const i = h("input", { type: "text", placeholder: ph, inputmode: "decimal", style: "direction:ltr;width:" + (w || 110) + "px" }); return [i, h("label", { class: "small" }, label + " ", i)]; };
    const [sym, symL] = field("סימול", "AAPL", 110), [ent, entL] = field("כניסה", "0.00"), [qty, qtyL] = field("כמות", "מניות", 90),
          [stop, stopL] = field("סטופ", "0.00"), [tgt, tgtL] = field("יעד", "0.00");
    // 2.70: how the trade is closed - at a target, or the evening it closes above its 5-day average (sold at the next open)
    const how = h("select", { "aria-label": "יציאה" }, h("option", { value: "", text: "ביעד" }), h("option", { value: "ma5", text: "ממוצע 5 ימים" }));
    const howL = h("label", { class: "small", "data-help": "port-exit" }, "יציאה ", how);
    const syncHow = () => { tgtL.hidden = how.value === "ma5"; };
    how.addEventListener("change", syncHow);
    if (S.prefill) { const p = S.prefill, pl = p.plan || {}; sym.value = p.symbol; ent.value = pl.entry || ""; stop.value = pl.stop || ""; tgt.value = pl.target || ""; how.value = pl.exit_ma ? "ma5" : ""; S.prefill = null; }
    syncHow();
    const addBtn = h("button", { class: "btn primary", text: "הוסף עסקה" });
    addBtn.addEventListener("click", async () => {
      const r = await api("/api/portfolio/add", { symbol: sym.value, entry: ent.value, qty: qty.value, stop: stop.value, target: how.value ? "" : tgt.value, exit_rule: how.value || null });
      if (!r.ok) { toast(r.message, true); return; }
      toast("העסקה נוספה."); renderPortfolio();
    });
    const form = h("div", { class: "card" }, h("h2", { text: "התיק שלי" }),
      h("p", { class: "hint", text: "תעד כאן את העסקאות האמיתיות שלך. התוכנה תראה רווח והפסד נוכחי, תזהיר כשהמחיר קרוב לסטופ או הגיע ליעד (גם בסריקה האוטומטית, בהודעה לטלפון), תתריע על ריכוז בענף אחד, ותפיק דוח חודשי. במניות תל אביב המחירים באגורות, כמו בכל התוכנה (למשל 1,533 ולא 15.33)." }),
      h("div", { class: "actions" }, symL, entL, qtyL, stopL, howL, tgtL, addBtn),
      h("p", { class: "muted small", text: "יציאה בממוצע 5 ימים: אין יעד. בערב הראשון שבו המניה נסגרת מעל הממוצע של 5 ימי המסחר האחרונים, תקבל הודעה \"למכור מחר בפתיחה\"." }));
    const parts = [form];
    const ex = data.exposure || {};
    for (const w of ex.warnings || []) parts.push(h("div", { class: "banner" }, h("span", { text: w })));
    for (const w of data.problems || []) parts.push(h("div", { class: "banner" }, h("span", { text: "מחירים עדכניים: " + w })));
    if ((data.open || []).length) {
      const T = selTools("portfolio", data.open.map((it) => it.id), { verb: "מחק את המסומנות",
        ask: (n) => many(n, "למחוק את הרשומה המסומנת?", "למחוק N רשומות?") + " רשומה שנמחקת לא נחשבת כעסקה סגורה, ואי אפשר לבטל את זה.",
        run: (ids) => api("/api/portfolio/delete", { ids }), done: (n) => many(n, "הרשומה נמחקה.", "נמחקו N רשומות."), after: () => renderPortfolio() });
      parts.push(T.bar);
      const table = h("table", { class: "plain" }, h("thead", {}, h("tr", {}, ["סימול", "כניסה", "מחיר עכשיו", "רווח/הפסד", "R", "עד הסטופ", "עד היעד", "ענף", ""].map((c) => h("th", { scope: "col", text: c })))));
      const body = h("tbody", {});
      for (const it of data.open) {
        const near = it.to_stop_pct != null && it.to_stop_pct <= (ex.limits || {}).stop_alert_pct;
        const closeBtn = h("button", { class: "btn small", text: "סגור" });
        closeBtn.addEventListener("click", async () => {
          const v = prompt("באיזה מחיר סגרת את " + it.symbol + "?", it.price || "");
          if (!v) return;
          const r = await api("/api/portfolio/close", { id: it.id, exit: v });
          if (!r.ok) toast(r.message, true); else renderPortfolio();
        });
        const delBtn = h("button", { class: "btn small", text: "מחק", title: "מוחק את הרשומה, לא נחשב כעסקה סגורה" });
        delBtn.addEventListener("click", async () => { if (confirm("למחוק את הרשומה של " + it.symbol + "?")) { await api("/api/portfolio/delete", { id: it.id }); renderPortfolio(); } });
        body.append(h("tr", { class: near ? "pick" : "", "data-stock": stockKey(it) },
          h("td", {}, selBox("portfolio", it.id, it.symbol), h("b", { class: "num", text: it.symbol }), stockMeta(it, "block"), it.note ? h("div", { class: "muted small", text: it.note }) : null),
          h("td", {}, num(fmtNum(it.entry, 2))), h("td", {}, it.price != null ? num(fmtNum(it.price, 2)) : "–"),
          h("td", {}, it.pl_pct != null ? h("b", { class: it.pl_pct >= 0 ? "up" : "down" }, num(fmtSigned(it.pl_pct, 1))) : "–"),
          h("td", {}, it.r != null ? num(sgn(it.r, 2)) : "–"),
          h("td", {}, it.to_stop_pct != null ? num(fmtNum(it.to_stop_pct, 1) + "%") : "–"),
          h("td", {}, it.exit_rule ? (it.ma_due ? helpOn(h("b", { class: "neg small", text: "למכור בפתיחה" }), "port-exit", it.symbol + " נסגרה מעל ממוצע 5 ימים ב-" + fmtDate(it.ma_due) + ". לפי היציאה שבחרת: מכירה בפתיחה שאחרי.")
                                     : helpOn(h("span", { class: "muted small", text: "ממוצע 5" }), "port-exit"))
            : it.to_target_pct != null ? num(fmtNum(it.to_target_pct, 1) + "%") : "–"),
          h("td", { class: "small", text: it.sector_label && it.sector_label !== "לא ידוע" ? it.sector_label : (it.sector || "") }), h("td", {}, closeBtn, " ", delBtn)));
      }
      table.append(body);
      parts.push(h("div", { class: "card" }, h("h2", { text: "פוזיציות פתוחות (" + data.open.length + ")" }),
        data.at ? h("p", { class: "muted small", text: "המחירים עודכנו ב-" + String(data.at).slice(11, 19) + (S.portNext - Date.now() <= 60000 ? " · השוק פתוח: מתעדכן כל דקה כל עוד המסך הזה פתוח" : "") }) : null,
        h("div", { class: "selhead" }, T.head), data.open.length > 3 ? stockSearch("portfolio", table, "חיפוש מניה בתיק") : null, table));
    } else parts.push(h("div", { class: "emptystate" }, h("p", { text: "אין פוזיציות פתוחות. הוסף עסקה כדי להתחיל לעקוב." })));
    const rep = data.report || {};
    const months = (data.months || []).slice();
    if (!months.includes(rep.month)) months.unshift(rep.month);
    const sel = h("select", {}, months.map((m) => h("option", { value: m, text: m, selected: m === rep.month })));
    sel.addEventListener("change", () => renderPortfolio(sel.value));
    const stat = (label, val) => h("div", {}, h("div", { class: "muted small", text: label }), h("div", { class: "big2" }, val == null ? "–" : val));
    parts.push(h("div", { class: "card" }, h("h2", { text: "דוח חודשי" }), h("div", { class: "actions" }, h("label", {}, "חודש: ", sel)),
      rep.closed ? h("div", { class: "stats-row" }, stat("עסקאות שנסגרו", String(rep.closed)), stat("אחוז הצלחה", rep.win_rate + "%"),
        stat("רווח ממוצע", rep.avg_win_pct != null ? num("+" + rep.avg_win_pct + "%") : null), stat("הפסד ממוצע", rep.avg_loss_pct != null ? num(rep.avg_loss_pct + "%") : null),
        stat("R ממוצע", rep.avg_r != null ? num(sgn(rep.avg_r, 2)) : null), stat("סך הכול", rep.money != null ? num(sgn(rep.money, 0)) : null))
        : h("p", { class: "muted", text: "אין עסקאות שנסגרו בחודש הזה." })));
    if (data.vs_plan) parts.push(vsPlanCard(data.vs_plan));
    const lim = ex.limits || {};
    const maxOpen = h("input", { type: "number", min: 1, value: lim.max_open, style: "width:80px" }), maxSec = h("input", { type: "number", min: 1, value: lim.max_per_sector, style: "width:80px" }),
          stopPct = h("input", { type: "number", min: 0.2, step: 0.1, value: lim.stop_alert_pct, style: "width:80px" });
    const saveRisk = h("button", { class: "btn", text: "שמור מגבלות" });
    saveRisk.addEventListener("click", async () => { await api("/api/settings", { settings: { risk: { max_open: +maxOpen.value, max_per_sector: +maxSec.value, stop_alert_pct: +stopPct.value } } }); toast("המגבלות נשמרו."); renderPortfolio(); });
    parts.push(h("div", { class: "card" }, h("h2", { text: "מגבלות סיכון" }),
      h("div", { class: "actions" }, h("label", {}, "מקסימום פוזיציות פתוחות ", maxOpen), h("label", {}, "מקסימום באותו ענף ", maxSec), h("label", {}, "התראה כשהמחיר קרוב לסטופ ב-% ", stopPct), saveRisk)));
    root.replaceChildren(...parts);
    markFields(root);
  }

  // 2.40: each real trade next to the scan's plan for the same signal (from the forward tracking)
  const PLAN_STATUS = { target: "הגיעה ליעד", stop: "נסגרה בסטופ", expired: "נסגרה בתום הזמן", unfilled: "לא בוצעה", open: "עדיין פתוחה", waiting: "ממתינה לכניסה", ma: "נסגרה בממוצע 5 ימים" };
  function vsPlanCard(v) {
    const card = h("div", { class: "card" }, h("h2", { text: "התוכנית מול הביצוע" }),
      h("p", { class: "hint", text: "ליד כל עסקה אמיתית: מה התוכנית של הסריקה הייתה עושה באותה מניה ובאותו איתות. כך רואים לבד פער בקנייה, בסטופ או במכירה. ההשוואה מוצאת את האיתות במעקב קדימה (עד 7 ימים לפני יום הכניסה). התוצאות אחרי עלויות." }));
    const sm = v.summary;
    if (sm) card.append(h("p", {}, "ב-", num(String(sm.n)), " עסקאות שנסגרו: הביצוע שלך ", h("b", { class: (sm.mine > 0 ? "up" : "neg") + " num", text: rSigned(sm.mine) }),
      " לעסקה, התוכנית ", h("b", { class: (sm.plan > 0 ? "up" : "neg") + " num", text: rSigned(sm.plan) }), " לעסקה."));
    const rows = (v.trades || []).filter((t) => t.plan);
    if (!rows.length) { card.append(h("p", { class: "muted", text: "עוד אין עסקה שאפשר להשוות לתוכנית. עסקה שנפתחת מתוך הסריקה (\"הוסף לתיק שלי\") תופיע כאן, כשהאיתות שלה נמצא במעקב קדימה." })); return card; }
    for (const t of rows) {
      const p = t.plan;
      const planRes = p.final && p.r !== null && p.r !== undefined ? [PLAN_STATUS[p.status] || p.status, ", ", h("b", { class: (p.r > 0 ? "up" : "neg") + " num", text: rSigned(p.r) })] : (PLAN_STATUS[p.status] || "עדיין פתוחה");
      const mine = t.closed ? (t.r !== null && t.r !== undefined ? ["נסגרה, ", h("b", { class: (t.r > 0 ? "up" : "neg") + " num", text: rSigned(t.r) })] : "נסגרה") : "פתוחה";
      card.append(h("div", { class: "fcard" },
        h("div", { class: "fd-title" }, h("span", { class: "num", text: t.symbol }), h("span", { class: "muted small" }, " · נפתחה ", num(fmtDate(t.opened)), " · איתות ", num(fmtDate(p.date)))),
        h("div", { class: "fd-line" }, h("span", { class: "muted", text: "התוכנית: " }), "לימיט ", num(fmtNum(p.limit, 2)), ", סטופ ", num(fmtNum(p.stop, 2)), p.target ? [", יעד ", num(fmtNum(p.target, 2))] : ", יציאה בממוצע 5 ימים", " · ", planRes),
        h("div", { class: "fd-line" }, h("span", { class: "muted", text: "בפועל: " }), "כניסה ", num(fmtNum(t.entry, 2)), t.stop ? [", סטופ ", num(fmtNum(t.stop, 2))] : "", t.target ? [", יעד ", num(fmtNum(t.target, 2))] : t.exit_rule ? ", יציאה בממוצע 5 ימים" : "",
          t.exit ? [", יציאה ", num(fmtNum(t.exit, 2))] : "", " · ", mine),
        (t.why || []).length ? h("div", { class: "fd-line small" }, h("span", { class: "muted", text: "שונה מהתוכנית: " }), t.why.join(" · ")) : h("div", { class: "fd-line small muted", text: "לפי התוכנית." })));
    }
    return card;
  }

  // --------------------------------------------------------------- watch list
  function miniScores(scores) {
    if (!scores || scores.length < 2) return h("span", { class: "muted small", text: "–" });
    const w = 110, hgt = 28, lo = Math.min(...scores), hi = Math.max(...scores), span = hi - lo || 1;
    const x = (i) => 2 + (i / (scores.length - 1)) * (w - 4), y = (v) => 3 + (1 - (v - lo) / span) * (hgt - 6);
    const svg = s("svg", { width: w, height: hgt, viewBox: "0 0 " + w + " " + hgt, class: "spark", "aria-hidden": "true" });
    svg.append(s("path", { d: scores.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(v).toFixed(1)).join(""), fill: "none", stroke: "#ECE6D8", "stroke-width": 1.5, "stroke-linejoin": "round" }));
    svg.append(s("circle", { cx: x(scores.length - 1), cy: y(scores[scores.length - 1]), r: 3, fill: "#EBD299", stroke: "#0E1116", "stroke-width": 1.5 }));
    return svg;
  }
  // 2.85, user 2026-12-17: "when I set an alert by hand, let me choose whether it comes with a sound on the phone, or
  // only as a message, as until now". One button: 🔕 a quiet message (the default) or 🔔 with a sound.
  function soundToggle(get, set, what) {
    const b = h("button", { type: "button", class: "btn small sndtog", "data-help": "alert-sound" });
    const show = () => {
      const on = !!get();
      b.textContent = on ? "🔔 צליל" : "🔕 שקט";
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", on ? "true" : "false");
      b.setAttribute("aria-label", "צליל להתראה" + (what ? " " + what : "") + ": " + (on ? "עם צליל" : "רק הודעה, בלי צליל"));
      b.setAttribute("data-say", on ? "ההתראה תבוא עם צליל. לחיצה: רק הודעה שקטה." : "ההתראה תבוא כהודעה שקטה, כמו עד עכשיו. לחיצה: עם צליל.");
    };
    b.addEventListener("click", (ev) => { ev.stopPropagation(); const on = !get(); set(on); show(); if (on && window.ytRing) window.ytRing(); });
    b.show = show;
    show();
    return b;
  }
  // A notification when a followed stock goes above or below a price (checked hourly while its market is open).
  // Each level fires once and is then cleared.
  function priceAlertCell(it, apply) {
    const inp = (v, ph) => h("input", { type: "number", min: 0, step: "any", value: v || "", placeholder: ph, style: "direction:ltr;width:82px" });
    const up = inp(it.above, "מעל"), down = inp(it.below, "מתחת");
    // 2.85: per level, a sound on the phone or a quiet message only (as until now, the default)
    const snd = { above: !!(it.sound || {}).above, below: !!(it.sound || {}).below };
    const sndBtn = (side) => soundToggle(() => snd[side], (on) => { snd[side] = on; }, side === "above" ? "מעל" : "מתחת");
    const save = h("button", { class: "btn small", text: "שמור", onclick: async () => {
      const res = await api("/api/watch/levels", { symbol: it.symbol, above: up.value, below: down.value, sound: snd });
      if (!res.ok) { toast(res.message, true); return; }
      const say = (v, side, word) => v ? word + v + (snd[side] ? " (עם צליל)" : "") : "";
      toast(up.value || down.value ? "תקבל התראה כש-" + it.symbol + " " + [say(up.value, "above", "עולה מעל "), say(down.value, "below", "יורדת מתחת ל-")].filter(Boolean).join(" או ") + "." : "התראות המחיר של " + it.symbol + " בוטלו.");
      apply(res);
    } });
    const last = (it.fired || [])[it.fired ? it.fired.length - 1 : 0];
    return h("div", {}, h("div", { class: "inline", style: "gap:4px;flex-wrap:wrap" }, h("span", { class: "small", text: "מעל" }), up, sndBtn("above"), h("span", { class: "small", text: "מתחת ל-" }), down, sndBtn("below"), save),
      last ? h("div", { class: "muted small", text: "הופעלה " + fmtDate(last.on, true) + ": " + (last.side === "above" ? "מעל " : "מתחת ל-") + last.level } ) : null);
  }
  async function renderWatch() {
    const root = $("#tab-watch");
    let items = S.watch;
    if (!items) { try { items = (await api("/api/watch")).items; } catch (e) { items = []; } S.watch = items; }
    const input = h("input", { type: "text", placeholder: "AAPL  NVDA  TEVA.TA", style: "direction:ltr;max-width:340px", autocomplete: "off" });
    const apply = (res) => { S.watch = res.items || []; renderWatch(); };
    const add = async () => {
      if (!input.value.trim()) return;
      const res = await api("/api/watch/add", { symbols: input.value });
      if (res.rejected && res.rejected.length) toast("לא נקלטו: " + res.rejected.join(", "), true);
      else toast(res.added.length ? "נוספו " + res.added.length + " מניות. הציון שלהן יתעדכן בסריקה הבאה או עם \"עדכן ציונים\"." : "המניות כבר ברשימה.");
      apply(res);
    };
    input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") add(); });
    const refreshBtn = h("button", { class: "btn", text: "עדכן ציונים עכשיו" });
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true; refreshBtn.textContent = "בודק...";
      try { const res = await api("/api/watch/refresh", {}); apply(res); const n = Object.keys(res.problems || {}).length; toast(n ? "עודכנו, אבל " + n + " מניות לא נבדקו." : "הציונים עודכנו.", !!n); }
      catch (e) { toast("העדכון נכשל: " + e.message, true); refreshBtn.disabled = false; refreshBtn.textContent = "עדכן ציונים עכשיו"; }
    });
    const head = h("div", { class: "card" }, h("h2", { text: "רשימת מעקב" }),
      h("p", { class: "hint", text: pbMode()
        ? "מניות במעקב, גם אם לא עלו בתוצאות. בכל סריקה, כולל הסריקה האוטומטית, כל מניה ברשימה נבדקת כמו ב\"בדוק מניה\": לפי המנועים שהסריקה מפעילה. הציון הוא הציון הכולל הגבוה שלה, ובעמודה \"עסקה היום\" מופיעים המנועים שמצאו בה עסקה. כשנמצאת עסקה חדשה נשלחת הודעה."
        : "מניות במעקב, גם אם לא עלו בתוצאות. בכל סריקה, כולל הסריקה האוטומטית שרצה בלי לפתוח את התוכנה, כל מניה ברשימה מקבלת ציון לפי אותם מסננים. כשמניה מהרשימה נכנסת לרמה נשלחת הודעה." }),
      h("div", { class: "actions" }, input, h("button", { class: "btn primary", text: "הוסף", onclick: add }), refreshBtn));
    const pw = priceWatchCard();
    if (!items.length) { root.replaceChildren(head, pw, h("div", { class: "emptystate" }, h("p", { text: "הרשימה ריקה. הוסף סימולים כדי להתחיל לעקוב." }))); return; }
    const T = selTools("watch", items.map((it) => it.symbol), { verb: "הסר את המסומנות",
      ask: (n) => many(n, "להסיר את המניה המסומנת מרשימת המעקב?", "להסיר N מניות מרשימת המעקב?"),
      run: (symbols) => api("/api/watch/remove", { symbols }), done: (n) => many(n, "המניה הוסרה.", "הוסרו N מניות."), after: (res) => apply(res) });
    const table = h("table", { class: "plain" }, h("thead", {}, h("tr", {}, ["סימול", pbMode() ? "ציון כולל" : "ציון", "שינוי", pbMode() ? "עסקה היום" : "רמה", "מצב", "30 ימים", "התראת מחיר", ""].map((c) => h("th", { scope: "col", text: c })))));
    const body = h("tbody", {});
    for (const it of items) {
      const status = it.score === undefined ? "עוד לא נבדקה" : it.by_engines ? it.verdict : it.close_to_breakout ? "קרובה לפריצה: חסרה רק הפריצה" : (it.failed_required && it.failed_required.length ? "חסר: " + it.failed_required.join(", ") : it.verdict);
      const del = h("button", { class: "btn small", text: "הסר", onclick: async () => { const res = await api("/api/watch/remove", { symbol: it.symbol }); apply(res); } });
      body.append(h("tr", { class: it.close_to_breakout ? "pick" : "", "data-stock": stockKey(it) },
        h("td", {}, selBox("watch", it.symbol, it.symbol), h("b", { class: "num", text: it.symbol }), stockMeta(it, "block"), it.note ? h("div", { class: "muted small", text: it.note }) : null),
        h("td", {}, it.score === undefined ? "–" : num(it.by_engines ? String(Math.round(it.score)) : shownScore(it.score) + "%")),
        h("td", {}, it.change == null ? "–" : h("span", { class: it.change >= 0 ? "up" : "down" }, num(sgn(it.change, 1) + " נק׳"))),
        h("td", { text: it.tier ? it.tier_name : "–" }),
        h("td", { class: "small", text: status }),
        h("td", {}, miniScores(it.scores)),
        h("td", {}, priceAlertCell(it, apply)),
        h("td", {}, del)));
    }
    table.append(body);
    root.replaceChildren(head, pw, h("div", { class: "card" }, h("div", { class: "selhead" }, T.head),
      items.length > 3 ? stockSearch("watch", table, "חיפוש מניה ברשימת המעקב") : null, table), T.bar);
  }

  // 2.58, user: "an alert when a stock's price rises or falls - many of mine are in a range. It has to run in the
  // background, with the most saving of battery and data: only the stocks I set". The levels are the table's
  // "התראת מחיר" column; this card turns their light background check on and shows what it is doing.
  // 2.58: a stock in a range - one tap puts it on the watch list with an alert at the range's top and bottom
  function rangeAlertButton(r) {
    const b = r.pb || {};
    if (r.group !== "base" || !(b.high > 0) || !(b.low > 0)) return null;
    const btn = h("button", { class: "btn small", type: "button", text: "התראה ביציאה מהדשדוש",
      title: "מוסיף את המניה לרשימת המעקב עם התראה מעל שיא הדשדוש ומתחת לתחתית שלו" });
    btn.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      btn.disabled = true;
      try {
        await api("/api/watch/add", { symbols: r.symbol });
        const res = await api("/api/watch/levels", { symbol: r.symbol, above: b.high, below: b.low });
        if (!res.ok) throw new Error(res.message || "");
        S.watch = res.items || null;
        const on = ((S.state.settings || {}).price_watch || {}).enabled;
        toast(r.symbol + ": התראה מעל " + fmtPrice(b.high, r.market) + " ומתחת ל-" + fmtPrice(b.low, r.market) + "." +
          (on ? "" : " כדי שזה ירוץ ברקע, הפעל \"התראות מחיר ברקע\" בלשונית רשימת מעקב."));
        btn.textContent = "✓ ההתראה נקבעה";
      } catch (e) { toast("לא הצלחתי לקבוע התראה: " + e.message, true); btn.disabled = false; }
    });
    return h("div", { class: "actions" }, btn,
      h("span", { class: "muted small", text: " מעל " + fmtPrice(b.high, r.market) + " או מתחת ל-" + fmtPrice(b.low, r.market) }));
  }
  function priceWatchCard() {
    const box = h("div", { class: "card pw-card" }, h("h2", { text: "התראות מחיר ברקע" }), h("p", { class: "muted small", text: "טוען..." }));
    (async () => {
      let st;
      try { st = await api("/api/pricewatch"); } catch (e) { box.lastChild.textContent = "לא הצלחתי לקרוא את המצב: " + e.message; return; }
      const save = async (part) => {
        try {
          const res = await api("/api/settings", { settings: { price_watch: part } });
          S.state.settings = res.settings || S.state.settings;
          toast(part.enabled === false ? "התראות המחיר ברקע כובו." : "נשמר.");
        } catch (e) { toast("השמירה נכשלה: " + e.message, true); }
        box.replaceWith(priceWatchCard());
      };
      const on = h("input", { type: "checkbox", checked: !!st.enabled, onchange: () => save({ enabled: on.checked }) });
      const every = h("select", { onchange: () => save({ every_minutes: Number(every.value) }) },
        st.choices.map((m) => h("option", { value: m, selected: m === st.every_minutes, text: m < 60 ? m + " דקות" : (m === 60 ? "שעה" : m / 60 + " שעות") })));
      const near = h("input", { type: "number", min: 0.5, max: 10, step: 0.5, value: st.near_pct, style: "width:5em",
        onchange: () => save({ near_pct: Number(near.value) }) });
      const clock2 = (iso) => iso ? String(iso).replace("T", " ").slice(11, 16) : "";
      const local = (iso) => { try { return new Date(iso).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" }); } catch (e) { return clock2(iso); } };
      const rows = st.stocks.map((t) => h("li", {},
        h("b", { class: "num", text: t.symbol }), " ",
        h("span", { class: "muted small" },
          [t.above ? "מעל " + fmtPrice(t.above, t.market) : null, t.below ? "מתחת ל-" + fmtPrice(t.below, t.market) : null].filter(Boolean).join(" · "),
          t.price ? " · עכשיו " + fmtPrice(t.price, t.market) + (t.gap !== null && t.gap !== undefined ? " (" + fmtNum(t.gap, 1) + "% מהרמה)" : "") : "",
          !t.open ? " · השוק סגור" : t.next && st.enabled ? " · בדיקה הבאה בערך ב-" + local(t.next) : "")));
      const now = h("button", { class: "btn small", text: "בדוק עכשיו" });
      now.addEventListener("click", async () => {
        now.disabled = true; now.textContent = "בודק...";
        try {
          const res = await api("/api/pricewatch/check", {});
          toast((res.fired || []).length ? res.fired.join("\n") : "נבדק. אף מניה עוד לא הגיעה לרמה שלה.");
          S.watch = null; renderWatch();
        } catch (e) { toast("הבדיקה נכשלה: " + e.message, true); now.disabled = false; now.textContent = "בדוק עכשיו"; }
      });
      box.replaceChildren(h("h2", { text: "התראות מחיר ברקע" }),
        h("label", { class: "pw-on" }, on, " פעיל: לבדוק ברקע את המניות שקבעת להן רמה, ולקפוץ התראה ברגע שהן מגיעות אליה"),
        h("div", { class: "fields" },
          h("label", {}, "לבדוק כל ", every),
          h("label", {}, "מניה שקרובה לרמה שלה פחות מ- ", near, "% נבדקת כל 15 דקות")),
        st.stocks.length ? h("ul", { class: "pw-list" }, rows)
          : h("p", { class: "muted small", text: "עוד אין מניה עם רמה. קבע רמה בעמודה \"התראת מחיר\" בטבלה למטה, או בכפתור \"התראה ביציאה מהדשדוש\" במניה בדשדוש." }),
        h("div", { class: "actions" }, st.stocks.length ? now : null),
        h("details", { class: "more" }, h("summary", { text: "איך זה חוסך בסוללה ובנתונים" }),
          h("ul", { class: "small" },
            h("li", { text: "נבדקות רק המניות שקבעת להן רמה, ורק כשהבורסה שלהן פתוחה. אין סריקה, אין חדשות, ואין הורדה של שאר המניות." }),
            h("li", { text: "מניה רחוקה מהרמה שלה נבדקת לעתים רחוקות יותר, עד פי 4 מהזמן שבחרת. מניה שמתקרבת לרמה נבדקת בכל 15 דקות." }),
            h("li", { text: "כל בדיקה מורידה כמה קילובייט לכל מניה. כשאין אף רמה, או שהאפשרות כבויה, הטלפון לא מתעורר בשבילה בכלל." }),
            h("li", { text: "אנדרואיד מעיר אפליקציות ברקע לכל היותר כל 15 דקות, וכשהטלפון בשינה עמוקה הוא יכול לדחות את זה עוד. לכן זה לא מיידי לגמרי, אבל לא צריך התראה קבועה בשורת ההודעות." }),
            h("li", { text: "כל רמה קופצת פעם אחת, ואחר כך נמחקת. כדי לקבל עוד התראה, קבע רמה חדשה." }),
            h("li", { text: "זה עובד באפליקציה בטלפון. במחשב אפשר ללחוץ \"בדוק עכשיו\"." }))));
    })();
    return box;
  }

  // --------------------------------------------------------------- good news (2.26)
  async function renderNews(fresh) {
    const root = $("#tab-news");
    if (!S.news || fresh === "load") await loadNews();
    const N = S.news || { stocks: [] };
    S.nf = S.nf || { earnings: true, analysts: true, deals: true, inResults: false };
    const inRun = new Set(((S.run || {}).results || []).map((r) => r.symbol));
    const names = Object.fromEntries(((S.run || {}).results || []).map((r) => [r.symbol, r.name]));
    const btn = h("button", { class: "btn primary", text: "עדכן חדשות עכשיו" });
    btn.addEventListener("click", async () => {
      btn.disabled = true; btn.textContent = "קורא כותרות...";
      try { const res = await api("/api/news/refresh", {}); S.news = res; S.newsMap = Object.fromEntries((res.stocks || []).map((x) => [x.symbol, x])); toast(res.message, !res.ok); }
      catch (e) { toast("העדכון נכשל: " + e.message, true); }
      renderNews();
    });
    const chk = (key, label) => h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!S.nf[key], onchange: (ev) => { S.nf[key] = ev.target.checked; renderNews(); } }), label);
    const head = h("div", { class: "card" }, h("h2", { text: "חדשות טובות" }),
      h("p", { class: "hint", text: "מניות ארה״ב שקיבלו ב-" + (N.days || 7) + " הימים האחרונים חדשות שיכולות לתת צפי לעלייה: דוח שעבר את התחזיות או העלה תחזית, שדרוג של אנליסט או העלאת מחיר יעד, עסקה, הסכם, חוזה, אישור FDA, רכישה עצמית של מניות. המקור: כותרות Benzinga דרך Alpaca. ההחלטה מה \"טוב\" נעשית לפי מילים בכותרת, וכותרת שיש בה גם מילה שלילית (הורדת דירוג, החטאה, תביעה, הנפקה, ירידה) לא נחשבת טובה. כל כותרת מוצגת עם קישור, כדי שתבדוק בעצמך. זה מידע, לא המלצה." }),
      h("div", { class: "actions" }, btn, h("span", { class: "muted small", text: N.updated_at ? "עודכן " + fmtStamp(N.updated_at) : "עוד לא עודכן" })),
      h("div", { class: "actions" }, chk("earnings", "דוחות טובים"), chk("analysts", "אנליסטים"), chk("deals", "עסקאות והסכמים"), chk("inResults", "רק מניות שגם בתוצאות הסורק")));
    if (!N.has_keys) { root.replaceChildren(head, h("div", { class: "banner warn" }, h("span", { text: "כדי לקבל חדשות צריך מפתחות Alpaca: הגדרות ← מקורות נתונים ← Alpaca. החשבון והמפתחות חינמיים." }))); return; }
    if (!N.enabled) { root.replaceChildren(head, h("div", { class: "banner warn" }, h("span", { text: "החדשות כבויות בהגדרות (חדשות טובות)." }))); return; }
    const shown = (N.stocks || []).filter((x) => x.cats.some((c) => S.nf[c]) && (!S.nf.inResults || inRun.has(x.symbol)));
    if (!shown.length) { root.replaceChildren(head, h("div", { class: "emptystate" }, h("p", { text: N.updated_at ? "אין כרגע מניות שעונות על מה שבחרת." : "לחץ \"עדכן חדשות עכשיו\". מעכשיו החדשות יתעדכנו גם בכל סריקה ובכל בדיקה שעתית." }))); return; }
    const list = h("div", { class: "newslist" });
    for (const x of shown) {
      const r = stockRef(x.symbol, names[x.symbol]);
      const goods = x.good.filter((it) => S.nf[it.cat]);
      list.append(h("div", { class: "newsitem" },
        h("div", { class: "newshead" }, h("b", { class: "ltr", text: x.symbol }),
          x.earnings_recent ? h("span", { class: "tag goodnews", text: "📈 דוח טוב" }) : null,
          inRun.has(x.symbol) ? h("span", { class: "tag new", text: "גם בתוצאות" }) : null,
          r.name ? h("span", { class: "name muted small", text: r.name }) : null),
        h("ul", { class: "flist" }, goods.slice(0, 4).map((it) => headlineItem(it, true))),
        x.bad.length ? h("div", { class: "muted small neg", text: "גם " + x.bad.length + " כותרות שליליות, האחרונה: " + x.bad[0].headline }) : null,
        h("div", { class: "actions" },
          h("a", { class: "btn primary", href: tvLink(r), target: "_blank", rel: "noopener", text: "TradingView" }), ...researchButtons(r),
          h("button", { class: "btn", text: "הוסף למעקב", onclick: async () => { const res = await api("/api/watch/add", { symbols: x.symbol }); S.watch = res.items; toast(res.added.length ? x.symbol + " נוספה לרשימת המעקב." : "המניה כבר ברשימת המעקב."); } }))));
    }
    root.replaceChildren(head, h("div", { class: "card" }, h("p", { class: "muted small", text: shown.length + " מניות, מהחדשה לישנה." }), list));
  }

  // --------------------------------------------------------------- scoreboard
  function evaluateCard(ev, tierName) {
    if (!ev || !ev.enabled || !ev.tiers.length) return null;
    const rows = h("div", { class: "board-tiers" });
    let anyFindings = false;
    for (const t of ev.tiers) {
      const w5 = t.window5;
      const bar = w5.hit_rate === null ? null : h("div", { class: "evalbar" },
        h("i", { style: "width:" + Math.max(2, w5.hit_rate) + "%; background:" + (t.needs_attention ? "var(--bad)" : "var(--up)") }));
      const box = h("div", { class: "bt" + (t.needs_attention ? " attn" : ""), "data-tier": String(t.id) },
        h("h3", { text: t.name }),
        h("div", { class: "big" }, w5.hit_rate === null ? "–" : num(fmtNum(w5.hit_rate, 0) + "%")),
        h("div", { class: "muted", text: w5.sample ? "מתוך " + w5.sample + " איתותים זזו " + ev.target_pct + "% או יותר תוך 5 ימי מסחר" : "אין עדיין מספיק איתותים" }),
        bar,
        w5.avg !== null ? h("div", { class: "muted", text: "תנועה ממוצעת תוך 5 ימים: " + fmtSigned(w5.avg, 1) + "%" }) : null,
        t.window10.avg !== null ? h("div", { class: "muted", text: "תוך 10 ימים: " + fmtSigned(t.window10.avg, 1) + "%" }) : null);
      if (t.findings && t.findings.length) {
        anyFindings = true;
        const ul = h("ul", {}, t.findings.map((f) => h("li", { text: f.text })));
        box.append(h("div", { class: "caution-box" }, h("b", { text: "מה מבדיל בין אלה שזזו לאלה שלא" }), ul));
      } else if (t.needs_attention) {
        box.append(h("p", { class: "hint", text: "פחות מ-" + ev.min_hit_rate_pct + "% מהאיתותים זזו מספיק. עוד אין מסנן בודד שמסביר את זה בבירור." }));
      }
      rows.append(box);
    }
    return h("div", { class: "card" },
      h("h2", { text: "תחזית קדימה: האם המניות שנבחרו באמת זזו" }),
      h("p", { class: "hint", text: "בדיקה נפרדת מלוח התוצאות: גם איתות שנעצר בסטופ נבדק האם בכל זאת עלה " + ev.target_pct + "% בשבועיים הראשונים. זה בודק את המסננים עצמם, בלי קשר לתוכנית המסחר." }),
      rows,
      anyFindings ? h("p", { class: "hint", text: "ההצעות כאן הן כיוון למסננים, לא שינוי אוטומטי. כל שינוי במשקל או בסף נעשה במסך המסננים." }) : null);
  }

  // 2.79, user 2026-12-15: "a board that gives an overall score to every stock the scanner found, split so that
  // stocks with the same make-up are in the same section". The latest scan's stocks, each with its overall score
  // (0-100: the monthly trend, the signal today, how many engines found it, your filters, the risk, the size, the
  // liquidity), in sections by side and by the set of engines that found it.
  function overallCard() {
    const run = S.run;
    const rows = ((run || {}).results || []).filter((r) => r.overall && r.group !== "formula");
    if (!rows.length) return null;
    const best = new Map();
    for (const r of rows) {
      const k = r.symbol + ":" + r.group;
      if (!best.has(k) || (r.overall.score || 0) > (best.get(k).overall.score || 0)) best.set(k, r);
    }
    const secs = new Map();
    for (const r of best.values()) {
      const g = r.group;
      const engs = g === "base" ? ["base"] : [...new Set((r.overall.engines || [engineOf(r)]))].sort((a, b) => engineRank(a, g) - engineRank(b, g));
      const key = g + "|" + engs.join("+");
      if (!secs.has(key)) secs.set(key, { g, engs, rows: [] });
      secs.get(key).rows.push(r);
    }
    const order = (x) => (x.g === "long" ? 0 : x.g === "short" ? 1 : 2) * 100 - x.engs.length * 10 + engineRank(x.engs[0], x.g);
    const list = [...secs.values()].sort((a, b) => order(a) - order(b));
    const card = h("div", { class: "card", "data-help": "board-overall" }, h("h2", { text: "ציון כללי לכל המניות של הסריקה האחרונה" }),
      h("p", { class: "hint", text: "הציון מ-0 עד 100: מגמה " + (runWeek() ? "שבועית" : "חודשית") + ", איתות היום, כמה מנועים מצאו את המניה, המסננים שלך, הסיכון, גודל החברה והמחזור. מניות שאותם מנועים מצאו נמצאות באותה חלוקה. סריקה של " + fmtDate(((run.summary || {}).as_of) || run.finished) + "." }));
    const groups = h("div", {});                 // 2.111: each engine's list a group of the search
    for (const x of list) {
      const title = x.g === "base" ? "דשדוש" : (x.g === "short" ? "שורט: " : "לונג: ") + x.engs.map((e) => (ENGINE_NAME[x.g] || {})[e] || e).join(" + ");
      x.rows.sort((a, b) => (b.overall.score || 0) - (a.overall.score || 0));
      groups.append(h("div", { "data-stock-group": "1" }, h("h3", { class: "enghead", "data-help": "board-overall", "data-say": title + ": " + x.rows.length + " מניות. " + (x.engs.length > 1 ? "כל המנועים האלה מצאו כל אחת מהן, ולכן הן מקבלות בונוס בציון." : x.g === "base" ? "מניות בדשדוש, לפי הציון של דשדוש." : "רק המנוע הזה מצא אותן.") + " הסדר: מהציון הגבוה לנמוך." }, title, " ", h("span", { class: "hint", text: "(" + x.rows.length + ")" })),
        h("div", { class: "statlist" }, x.rows.slice(0, 30).map((r) => h("div", { class: "statrow", "data-stock": stockKey(r), style: "cursor:pointer", onclick: () => openStock(r.symbol), "data-help": "board-overall", "data-say": scoreSay(r) + " נגיעה בשורה (בלי העוזר) פותחת את המניה." },
          h("div", { class: "st-name" }, h("b", { class: "tick", dir: "ltr", text: shownSymbol(r) }), " ", h("span", { class: "muted small", text: r.name || "" })),
          h("div", { class: "st-nums" }, overallBadge(r), " ", h("span", { class: "muted small", text: (r.overall.parts || []).filter((p) => p[1] !== 0).map((p) => p[1] < 0 ? p[0] + " (" + p[1] + ")" : p[0] + (p[1] < p[2] ? " (" + p[1] + "/" + p[2] + ")" : "")).join(" · ") })))))));
    }
    card.append(rows.length > 6 ? stockSearch("board", groups, "חיפוש מניה בלוח") : null, groups);
    return card;
  }
  // 2.79: each new engine's own record, from the day it started (kept apart from the correction strategy's numbers)
  function engCard(b) {
    if (!(b.engines || []).length) return null;
    return h("div", { class: "card", "data-help": "board-engines" }, h("h2", { text: "המנועים החדשים: מה קרה לאיתותים שלהם" }),
      h("p", { class: "hint", text: "כל מנוע נספר לחוד, לונג ושורט בנפרד, והגרף השבועי והיומי בנפרד, מהיום שבו התחיל לרוץ. האיתותים שלו לא נכנסים למספרים של \"תיקון וחזרה\". תוצאה באחוזים אחרי עלויות." }),
      h("div", { class: "statlist" }, b.engines.map((x) => h("div", { class: "statrow", "data-help": "board-engines", "data-say": x.label + (x.side === "short" ? " (שורט)" : " (לונג)") + (x.engine === "spike" ? "" : ", איתותים מהגרף ה" + (x.frame === "week" ? "שבועי" : "יומי")) + ": " + (!x.n ? "עוד לא נרשם אף איתות של המנוע הזה." : x.n + " איתותים מאז " + fmtDate(x.first) + ". " + x.open + " עדיין פתוחים, " + x.closed + " נסגרו" + (x.closed ? ", מהם " + x.won + " ברווח, ובממוצע " + dsPct(x.avg_pct) + " לעסקה אחרי עלויות." : ".") + (x.closed < 30 ? " פחות מ-30 עסקאות שנסגרו: עוד מוקדם לשפוט את המנוע." : "")) },
        h("div", { class: "st-name" }, h("span", { class: "sidebadge " + (x.side === "short" ? "short" : "long"), text: x.side === "short" ? "שורט ↓" : "לונג ↑" }), " ", x.label,
          x.engine === "spike" ? null : h("span", { class: "muted small", text: x.frame === "week" ? " · שבועי" : " · יומי" })),
        !x.n ? h("div", { class: "st-nums muted", text: "עוד לא נרשם איתות" })
          : h("div", { class: "st-nums" }, num(String(x.n)), " איתותים מ-", num(fmtDate(x.first)), " · ", num(String(x.open)), " פתוחות · ", num(String(x.closed)), " נסגרו",
            x.closed ? [" · ", num(String(x.won)), " ברווח · ", h("b", { class: (x.avg_pct > 0 ? "up" : "neg") + " num", text: dsPct(x.avg_pct) }), " לעסקה"] : "",
            x.closed < 30 ? h("span", { class: "muted small", text: " · עוד מוקדם לשפוט" }) : "")))));
  }
  async function renderScoreboard() {
    const root = $("#tab-board");
    root.replaceChildren(h("p", { class: "muted", text: "טוען..." }));
    const [b, ev] = await Promise.all([api("/api/scoreboard"), api("/api/evaluate").catch(() => null)]);
    const o = b.overall;
    // 2.71: the discovery engine's formulas, each followed on its own from the day it was turned on
    const fmCard = () => !(b.formulas || []).length ? null : h("div", { class: "card", "data-help": "fm-board" },
      h("h2", { text: "הנוסחאות של מנוע הגילוי: מה קרה מאז שהופעלו" }),
      h("p", { class: "hint", text: "כל נוסחה נספרת לחוד, רק על איתותים מהיום שבו הופעלה בסריקה: אלה ימים שאף בדיקה לא ראתה. תוצאה באחוזים אחרי עלויות (לנוסחה שמחזיקה כמה ימים אין סטופ, ולכן אין R)." }),
      h("div", { class: "statlist" }, b.formulas.map((x) => h("div", { class: "statrow" },
        h("div", { class: "st-name" }, (x.side === "short" ? "שורט: " : "לונג: ") + x.label, h("span", { class: "muted small", text: " · " + (x.exit_label || "") + (x.active ? x.wait ? " · ממתינה: קוראת גרף יומי" : "" : " · כבויה עכשיו") })),
        !x.n ? h("div", { class: "st-nums muted" }, "פעילה מ-", num(fmtDate(x.active_since)), " · עדיין לא נרשם איתות" + (((S.state || {}).settings || {}).demo_mode ? " (סריקה במצב הדגמה לא נרשמת בלוח)" : ""))
          : h("div", { class: "st-nums" }, num(String(x.n)), " איתותים מ-", num(fmtDate(x.first)), " · ", num(String(x.open)), " פתוחות · ", num(String(x.closed)), " נסגרו",
          x.closed ? [" · ", num(String(x.won)), " ברווח · ", h("b", { class: (x.avg_pct > 0 ? "up" : "neg") + " num", text: dsPct(x.avg_pct) }), " לעסקה"] : "",
          x.closed < 30 ? h("span", { class: "muted small", text: " · עוד מוקדם לשפוט (פחות מ-30 עסקאות שנסגרו)" }) : "")))));
    const fwCard = () => {       // 2.38, the correction strategy: one verdict in the whole program - forward tracking's
      const fw = b.forward;
      return h("div", { class: "card fwdstrip " + (fw.light || "none") },
        h("h2", { text: "האם המסננים שלך עובדים בימים החדשים" }),
        h("div", { class: "fwd-row" }, h("span", { class: "fwd-dot", "aria-hidden": "true", text: LIGHT[fw.light] || "⚪" }),
          h("div", { class: "fwd-text" }, ...richText(fw.text), fw.auto_off ? h("div", { class: "muted small", text: "הסריקה היומית האוטומטית כבויה: המעקב מתעדכן רק כשאתה סורק." }) : null),
          h("button", { type: "button", class: "btn small", text: "פרטים", onclick: () => { S.simTool = "finder"; showTab("sim"); } })),
        h("p", { class: "muted small", text: "זו אותה תשובה שבראש הסימולטור (\"מעקב קדימה\"): כל נוסחה נבדקת על ימים שאחרי שנבחרה, וצריך לפחות 50 עסקאות כדי לשפוט." }),
        exportButton("board", "לוח התוצאות וכל האיתותים"));
    };
    if (!o.total && !((b.shorts || {}).total)) {
      root.replaceChildren(...[overallCard()].filter(Boolean), ...(b.forward ? [fwCard()] : []), ...[fmCard(), engCard(b)].filter(Boolean), h("div", { class: "emptystate" }, h("h2", { text: "לוח התוצאות עדיין ריק" }),
        h("p", { text: "כל מניה שהתוכנה ממליצה עליה נרשמת כאן עם כניסה, סטופ ויעד, והתוכנה עוקבת אחריה בסריקות הבאות. אחרי כמה שבועות תראה כמה מההמלצות באמת הצליחו." })));
      if (b.other_strategy) root.append(h("p", { class: "muted small", text: b.other_strategy + " המלצות קודמות נרשמו מאסטרטגיית " + (b.strategy === "pullback" ? "הפריצות" : "התיקון") + ", שלא פעילה עכשיו. הן שמורות, אבל לא נספרות בלוח הזה." }));
      return;
    }
    const pct = (v) => (v === null || v === undefined ? "–" : fmtSigned(v, 1));
    const sg2 = (v) => (v > 0 ? "+" : "") + Number(v).toFixed(2);
    // 2.64, user: "the board has old stocks, checked with old filters that did not work" (his choice, option 2): the
    // board counts only the recommendations of the settings in force now; the earlier ones are folded below.
    const N = b.now || { overall: o, tiers: b.tiers, recent: b.recent, since: null };
    const old = b.older || { total: 0, periods: [], recent: [] };
    const tierCards = (tiers) => {
      const cards = h("div", { class: "board-tiers" });
      for (const t of tiers) {
        cards.append(h("div", { class: "bt", "data-tier": String(t.tier) },
          h("h3", { text: t.name }),
          h("div", { class: "big" }, t.win_rate === null ? "–" : num(fmtNum(t.win_rate, 0) + "%")),
          h("div", { class: "muted", text: t.closed ? "הצליחו מתוך " + t.closed + " עסקאות שנסגרו" : "אין עדיין עסקאות שנסגרו" }),
          h("div", { class: "bt-rows" },
            h("div", {}, h("span", { class: "muted", text: "ממוצע לעסקה" }), h("b", {}, num(pct(t.avg_result)))),
            h("div", {}, h("span", { class: "muted", text: "הגיעו ליעד" }), h("b", {}, num(String(t.hit_target)))),
            h("div", {}, h("span", { class: "muted", text: "נעצרו בסטופ" }), h("b", {}, num(String(t.hit_stop)))),
            h("div", {}, h("span", { class: "muted", text: "פגו בלי הכרעה" }), h("b", {}, num(String(t.expired)))),
            h("div", {}, h("span", { class: "muted", text: "עדיין פתוחות" }), h("b", {}, num(t.open + (t.open_avg === null ? "" : " (" + pct(t.open_avg) + ")")))))));
      }
      return cards;
    };
    const statusText = { open: "פתוחה", waiting: "ממתינה לכניסה", unfilled: "הפקודה לא בוצעה", target: "הגיעה ליעד", stop: "נעצרה בסטופ", expired: "פגה", ma: "יצאה בממוצע 5" };
    const tierName = Object.fromEntries(b.tiers.map((t) => [t.tier, t.name]));
    const tradesTable = (list) => {
      const table = h("table", { class: "plain" }, h("thead", {}, h("tr", {},
        ["מניה", "רמה", "תאריך איתות", "כניסה", "סטופ", "יעד", "מצב", "תוצאה", "ימים"].map((t) => h("th", { scope: "col", text: t })))));
      const body = h("tbody", {});
      for (const t of list) {
        const sign = t.side === "short" ? -1 : 1;                 // an open short gains when the price falls (2.65)
        const now = t.status === "open" && t.last_close ? sign * (t.last_close / (t.fill_price || t.entry) - 1) * 100 : null;
        const res = t.result_pct !== null && t.result_pct !== undefined ? t.result_pct : now;
        body.append(h("tr", {},
          h("td", {}, h("b", { text: t.market === "TA" ? t.symbol.replace(/\.TA$/, "") : t.symbol }), stockMeta(t, "block")),
          h("td", { text: t.side === "short" ? "שורט" : tierName[t.tier] || String(t.tier) }),
          h("td", {}, num(fmtDate(t.signal_date))),
          h("td", {}, num(fmtNum(t.entry, 2))), h("td", {}, num(fmtNum(t.stop, 2))), h("td", {}, t.target ? num(fmtNum(t.target, 2)) : h("span", { class: "muted small", text: "ממוצע " + (t.exit_ma || 5) })),
          h("td", { class: t.status === "stop" ? "neg" : "", text: statusText[t.status] || t.status }),
          h("td", {}, res === null || res === undefined ? "–" : num(pct(res), res < 0 ? "neg" : "")),
          h("td", {}, num(String(t.days || 0)))));
      }
      table.append(body);
      return h("div", { class: "tablewrap" }, table);
    };
    const nowO = N.overall || { total: 0, closed: 0 };
    const few = nowO.closed < 20;
    const head = h("div", { class: "card" },
      h("h2", { text: "לוח תוצאות: מה קרה להמלצות של ההגדרות הנוכחיות" }),
      h("p", { class: "hint", text: "מוצגות כאן רק המלצות שנוצרו עם המסננים, התוכנית והשיפורים שפעילים עכשיו" +
        (N.since ? " (הראשונה מהן ב-" + fmtDate(N.since) + ")" : "") + ". כל שינוי בהגדרות מתחיל ספירה חדשה, וההמלצות מהגדרות קודמות מקופלות למטה ולא נספרות כאן. " +
        "כל המלצה נרשמת ביום האיתות עם הפקודות שהמסך נתן: קנייה בלימיט, סטופ ויעד, ויציאה בזמן, ונבדקת מול המחירים בסריקות הבאות. יום שנוגע גם בסטופ וגם ביעד נחשב כסטופ. האחוזים כאן בלי עמלות; " +
        (b.strategy === "pullback" ? "המעקב קדימה למעלה מוריד אותן." : "מבחן המציאות למעלה מוריד אותן.") }));
    if (!nowO.total) {
      head.append(h("div", { class: "emptystate" }, h("h3", { text: "עוד אין המלצות מההגדרות הנוכחיות" }),
        h("p", { text: "מאז השינוי האחרון במסננים, בתוכנית או בשיפורים הסריקה עוד לא המליצה על מניה. ההמלצות הבאות יירשמו כאן." })));
    } else {
      if (few) head.append(h("div", { class: "banner" }, h("span", { text: "נסגרו רק " + nowO.closed + " עסקאות מההגדרות הנוכחיות. עד שיהיו לפחות 20-30, המספרים מראים כיוון בלבד ולא הוכחה." })));
      head.append(tierCards(N.tiers || []));
    }
    head.append(h("p", { class: "hint", text: b.log_ok ? "יומן ההמלצות תקין: " + b.log_count + " רשומות, ואי אפשר לשנות אחת מהן בלי שהבדיקה תיכשל." : "אזהרה: יומן ההמלצות שונה ידנית ברשומה " + b.log_bad + ". אין לסמוך על הנתונים." }));
    const parts = [head];
    if (nowO.total) parts.push(h("div", { class: "card" }, h("h2", { text: "העסקאות האחרונות של ההגדרות הנוכחיות" }), tradesTable(N.recent || [])));
    // 2.65, user: "why don't the short trades go into the board?" - his choice: yes, apart from the longs
    const SH = b.shorts;
    if (SH && (SH.total || b.strategy === "pullback")) {
      const sn = SH.now || {}, so = SH.older || {};
      const card = h("div", { class: "card" },
        h("h2", { text: "שורט: מה קרה לאותות השורט (בנפרד מהלונג)" }),
        h("p", { class: "hint", text: "אות שורט נרשם כשיש את התמונה של הקנייה בתיקון, הפוכה: מגמה " + (scanWeek() ? "שבועית" : "חודשית") + " יורדת, תיקון למעלה, נר אדום " + (scanWeek() ? "השבוע" : "היום") + ", ומניה סחירה. " +
          "הוא נבדק בפקודות של שורט: מכירה בלימיט, סטופ קנייה מעל שיא התיקון, יעד באותו מרחק מתחת (1:1), ויציאה בזמן. " +
          "אותות השורט נרשמים מגרסה 2.65, ולא נכנסים לאף מספר של הלונג. ההצעות המוקדמות (לפני הנר האדום) לא נרשמות." +
          (SH.since ? " ההגדרות הנוכחיות: מ-" + fmtDate(SH.since) + "." : "") }));
      if (!sn.total) card.append(h("p", { class: "muted", text: "עוד לא נרשם אות שורט מההגדרות הנוכחיות. הוא יירשם בסריקה הבאה שתמצא אחד." }));
      else {
        if (sn.closed < 20) card.append(h("div", { class: "banner" }, h("span", { text: "נסגרו רק " + sn.closed + " עסקאות שורט. עד שיהיו לפחות 20-30, המספרים מראים כיוון בלבד." })));
        card.append(tierCards([Object.assign({}, sn, { tier: "short", name: "שורט" })]), tradesTable(SH.recent || []));
      }
      if (so.total) card.append(h("p", { class: "muted small", text: "מהגדרות קודמות: " + so.total + " אותות שורט" +
        (so.closed ? ", הצליחו " + fmtNum(so.win_rate, 0) + "% מתוך " + so.closed + " שנסגרו." : ", עוד אף אחד לא נסגר.") }));
      parts.push(card);
    }
    if (old.total) {
      const per = (old.periods || []).map((pp) => [
        pp.fp ? num(fmtDate(pp.first) + (pp.last !== pp.first ? " – " + fmtDate(pp.last) : "")) : h("span", { text: "לפני שנרשמו ההגדרות (" + fmtDate(pp.first) + " – " + fmtDate(pp.last) + ")" }),
        num(String(pp.total)), num(String(pp.closed)), pp.win_rate === null ? "–" : num(fmtNum(pp.win_rate, 0) + "%"), num(pct(pp.avg_result))]);
      parts.push(h("details", { class: "card fold" },
        h("summary", {}, h("b", { text: "המלצות מהגדרות קודמות (" + old.total + ")" }), h("span", { class: "muted small", text: "  לא נספרות למעלה. שמורות כהיסטוריה." })),
        h("p", { class: "hint", text: "כל שורה היא תקופה שבה עבדו הגדרות אחרות (מסננים, תוכנית או שיפורים). כך אפשר להשוות בין גרסאות של המסננים." }),
        tbl(["תקופה (מהאיתות הראשון עד האחרון)", "המלצות", "נסגרו", "הצליחו", "ממוצע לעסקה"], per),
        h("h3", { text: "העסקאות האחרונות מהגדרות קודמות" }), tradesTable(old.recent || [])));
    }
    const fc = fmCard();
    if (fc) parts.push(fc);
    const ec = engCard(b);
    if (ec) parts.push(ec);
    const oc = overallCard();
    if (oc) parts.unshift(oc);
    root.replaceChildren(...parts);
    if (b.forward) root.prepend(fwCard());
    if (b.other_strategy) root.append(h("p", { class: "muted small", text: b.other_strategy + " המלצות קודמות נרשמו מאסטרטגיית " + (b.strategy === "pullback" ? "הפריצות" : "התיקון") + ", שלא פעילה עכשיו. הן שמורות, אבל לא נספרות בלוח הזה." }));
    const rl = b.reality;
    if (rl) {
      const verdict = rl.verdict ? h("b", { class: rl.verdict === "עבר" ? "up" : "neg", text: rl.verdict })
        : h("span", { class: "muted", text: "עוד לא: " + (rl.closed || 0) + " מתוך " + rl.min + " עסקאות שנסגרו" });
      root.prepend(h("div", { class: "card" },
        h("h2", { text: "מבחן המציאות" }),
        h("p", { class: "hint", text: "המבחן של ההגדרות הנוכחיות על מה שקורה מעכשיו והלאה. נספרת כל המלצה מהיום שבו ההגדרות האלה נקבעו, לפי הפקודות האמיתיות (לימיט, סטופ, יעד, זמן) ואחרי עלויות. עובר כשיש לפחות " + rl.min + " עסקאות שנסגרו, הממוצע שלהן חיובי ו-z של " + rl.bar + " ומעלה. שינוי במסנן, במשקל, ברמה או בתוכנית מתחיל מבחן חדש מאותו יום." }),
        tbl(["מה נמדד", "תוצאה"], [
          ["ההגדרות נבדקות מ", rl.since ? num(fmtDate(rl.since)) : "עוד אין איתות"],
          ["המלצות שנרשמו", num(String(rl.signals))],
          ["ממתינות לכניסה / פתוחות", num(String(rl.waiting || 0))],
          ["הפקודה לא בוצעה", num(String(rl.unfilled || 0))],
          ["נסגרו", num(String(rl.closed || 0))],
          ["ממוצע לעסקה, נטו", rl.r_net === undefined ? "–" : num(sg2(rl.r_net) + " R (z=" + rl.z + ", " + rl.win + "% ברווח)")],
          ["מה המעבדה צפתה", rl.lab_r_net === undefined || rl.lab_r_net === null ? "–" : num(sg2(rl.lab_r_net) + " R")],
          ["תוצאה", verdict]]),
        rl.older ? h("p", { class: "muted small", text: rl.older + " המלצות קודמות נוצרו בהגדרות אחרות ולא נספרות במבחן הזה." }) : null));
    }
    const evalBox = evaluateCard(ev);
    if (evalBox) root.append(evalBox);
  }
  // Drop the least important columns until the table fits the width it actually has, instead of guessing from
  // the window size. Whatever still does not fit stays reachable by scrolling, and then the hint below says so.
  const FIT_STEPS = 5;      // f1 the sparkline, f2 the two prices, f3 the fall, f4 the base, f5 the score bar
  function fitColumns(box, table, hint) {
    const measure = () => {
      if (!box.isConnected) return;
      for (let k = 1; k <= FIT_STEPS; k++) table.classList.remove("f" + k);
      let step = 0;
      while (step < FIT_STEPS && table.scrollWidth > box.clientWidth + 1) table.classList.add("f" + ++step);
      const over = table.scrollWidth > box.clientWidth + 1;
      hint.hidden = !over;
      box.classList.toggle("scrolls", over);
    };
    measure();
    if (window.ResizeObserver) {
      const ro = new ResizeObserver(measure);
      ro.observe(box);
      requestAnimationFrame(measure);         // fonts and the sparkline settle a frame later
    } else {
      window.addEventListener("resize", measure);
    }
  }

  function tierSection(tier, rows, rule, emptyText) {
    const sec = h("section", { class: "tier", "data-tier": String(tier.id), id: "tier-" + tier.id },
      h("header", {}, h("h2", { text: tier.name }), h("span", { class: "rule", text: rule }),
        h("span", { class: "rule" }, num(String(rows.length)), rows.length === 1 ? " מניה" : " מניות")));
    if (!rows.length) { sec.append(h("div", { class: "empty", text: emptyText })); return sec; }
    const heads = [["סימול", ""], ["ציון התאמה", ""], ["יום הפריצה", ""], ["סגירה בפריצה", "c-close"], ["התנגדות", "c-res"],
      ["עכשיו מול ההתנגדות", ""], ["ווליום בפריצה", ""], ["ירידה מהשיא", "c-drop"], ["דשדוש", "c-base"], ["60 ימים", "c-spark"]];
    const table = h("table", { class: "rows" },
      h("thead", {}, h("tr", {}, heads.map(([t, c]) => h("th", { class: c, scope: "col", text: t })))));
    const body = h("tbody", {});
    for (const r of rows) body.append(...row(r, heads.length));
    table.append(body);
    const hint = h("p", { class: "scrollhint", hidden: true, text: "אפשר לגלול את הטבלה הצידה כדי לראות את שאר העמודות ←" });
    sec.append(table, hint);
    fitColumns(sec, table, hint);
    return sec;
  }
  // ------------------------------------------------- the user's own scan (2.16, groups from 2.18)
  // Three groups, each with its filters. Every filter works on rows the scan already holds: no new scan.
  const PB_MONTH = { long: [["any", "לפי אחת משלוש הקריאות"], ["green", "3 נרות ירוקים ברצף"], ["closes", "3 סגירות עולות"], ["hhhl", "שיאים ושפלים עולים"], ["off", "בלי תנאי חודשי"]],
    short: [["any", "לפי אחת משלוש הקריאות"], ["green", "3 נרות אדומים ברצף"], ["closes", "3 סגירות יורדות"], ["hhhl", "שיאים ושפלים יורדים"], ["off", "בלי תנאי חודשי"]] };
  const PB_REBOUND = { long: { big: "נר ירוק עם גוף גדול", engulf: "נר ירוק בולע", two_small: "שני נרות ירוקים" },
    short: { big: "נר אדום עם גוף גדול", engulf: "נר אדום בולע", two_small: "שני נרות אדומים" } };
  // 2.117, user 2026-12-22: "a big candle that swallows the red one before it, or two small ones that swallow it
  // together, and of course the red one before has a volume worth swallowing ... the reverse for a short"
  const PB_SWALLOW = { long: "בליעה עם נפח: נר גדול או שני נרות שבולעים את הנר האדום", short: "בליעה עם נפח: נר גדול או שני נרות שבולעים את הנר הירוק" };
  const SWALLOW_VOLS = [[1, "פי 1 (ממוצע ומעלה)"], [1.2, "פי 1.2"], [1.5, "פי 1.5"], [2, "פי 2"]];
  function returnText(b, g) {
    const out = (b.rebound || []).map((k) => PB_REBOUND[g][k]);
    // 2.119: any candle (or two together) that swallowed the last one of the correction, and that one's volume
    const vol = b.cover ? b.cover_vol : b.swallow;
    if (vol) out.push((b.cover === "two" ? "ביחד בלעו את הנר שלפניהם" : "בליעה") + ", נפח הנר שנבלע פי " + fmtNum(vol, 1));
    else if (vol === 0) out.push("בליעה, בלי נתוני נפח");
    return out.join(", ") || "–";
  }
  const PB_MONTH_SHORT = { long: { green: "ירוקים", closes: "סגירות עולות", hhhl: "שיאים ושפלים" }, short: { green: "אדומים", closes: "סגירות יורדות", hhhl: "שיאים ושפלים יורדים" } };
  const PB_GROUPS = [["long", "לונג: כל המנועים"], ["short", "שורט: כל המנועים"], ["base", "דשדוש"]];
  // 2.79: several filter engines side by side (scanner/engines.py), each long engine with its short mirror
  const ENGINE_ORDER = ["pullback", "breakout", "bounce", "retest"];
  // 2.126: an engine of the short side alone (scanner/engines.py SHORT_ONLY)
  const enginesOf = (side) => (side === "short" ? ENGINE_ORDER.concat(["spike"]) : ENGINE_ORDER);
  const engineRank = (e, side) => { const k = enginesOf(side).indexOf(e); return k < 0 ? 9 : k; };
  const ENGINE_NAME = { long: { pullback: "תיקון וחזרה", breakout: "פריצת התנגדות", bounce: "היתקלות בתמיכה וחזרה למעלה", retest: "פריצה, חזרה לקו ואחיזה" },
    short: { pullback: "תיקון וחזרה (שורט)", breakout: "שבירת תמיכה", bounce: "היתקלות בהתנגדות וחזרה למטה", retest: "שבירה, חזרה לקו ודחייה", spike: "זינוק במניה חלשה" } };
  const ENGINE_HINT = { long: { pullback: "מגמת עלייה בגרף החודשי, תיקון ביומי{fib}, וחזרה לעלייה היום.",
      breakout: "סגירה מעל קו התנגדות שנבדק כמה פעמים, ומאז המחיר נשאר מעליו. יום אחד: עסקה קצרה. יומיים: אישור.",
      bounce: "המחיר ירד עד קו התמיכה וחזר לעלות היום בנר ירוק.",
      retest: "המחיר פרץ התנגדות, חזר אליה כתמיכה חדשה, החזיק שם ועלה היום." },
    short: { pullback: "מגמת ירידה בגרף החודשי, תיקון כלפי מעלה{fib}, וחזרה לירידה היום.",
      breakout: "סגירה מתחת לקו תמיכה שנבדק כמה פעמים, ומאז המחיר נשאר מתחתיו. סביר שימשיך לרדת.",
      bounce: "המחיר עלה עד קו ההתנגדות וחזר לרדת היום בנר אדום.",
      retest: "המחיר שבר תמיכה, חזר אליה כהתנגדות חדשה, נדחה שם וירד היום.",
      spike: "מניה חלשה, הרחק מתחת לממוצע 200, שעלתה כמה ימים ברצף, ביום שבו הרבה מניות כאלה זינקו יחד. מוכרים רק גבוה יותר, וביום המסחר הבא בלבד." } };
  // 2.126: the same engines when the scan reads the weekly chart
  const ENGINE_HINT_WEEK = { long: { pullback: "מגמת עלייה בגרף השבועי, תיקון{fib}, וחזרה לעלייה השבוע.",
      breakout: "סגירה מעל קו התנגדות של השנה האחרונה שנבדק כמה פעמים. שבוע אחד: פריצה של השבוע. שבועיים: היא כבר החזיקה.",
      bounce: "המחיר ירד עד קו התמיכה וחזר לעלות השבוע בנר שבועי ירוק.",
      retest: "המחיר פרץ התנגדות לפני כמה שבועות, חזר אליה כתמיכה חדשה, החזיק שם ועלה השבוע." },
    short: { pullback: "מגמת ירידה בגרף השבועי, תיקון כלפי מעלה{fib}, וחזרה לירידה השבוע.",
      breakout: "סגירה מתחת לקו תמיכה של השנה האחרונה שנבדק כמה פעמים. שבוע אחד: שבירה של השבוע. שבועיים: היא כבר החזיקה.",
      bounce: "המחיר עלה עד קו ההתנגדות וחזר לרדת השבוע בנר שבועי אדום.",
      retest: "המחיר שבר תמיכה לפני כמה שבועות, חזר אליה כהתנגדות חדשה, נדחה שם וירד השבוע.",
      spike: ENGINE_HINT.short.spike + " המנוע הזה קורא נרות יומיים גם כשהסריקה שבועית: כך הוא נבדק, ועל נרות שבועיים הוא חלש." } };
  // 2.127: the correction's limit, when his condition of it is on (``before``: over the list of a scan from before it)
  const engineHint = (side, e, week, before) => (((week ? ENGINE_HINT_WEEK : ENGINE_HINT)[side] || {})[e] || "")
    .replace("{fib}", !before && myRules(side).some((r) => r.id === "fib" && r.active !== false) ? " בתוך הטווח של פיבונאצ'י" : "");
  // 2.82, user 2026-12-17: "the little helper - every line, detailed and specific, not general". What each engine
  // setting does to the scan: what it measures, and what a higher or a lower number changes. The 🙋 shows it with the
  // row's current value and its default.
  const PARAM_MORE = {
    stop_atr: "הסטופ יושב מעבר לקו: בלונג מתחת לנקודה הנמוכה מאז הקו, בשורט מעל הגבוהה, ועוד המרווח הזה. ATR היא התנודה היומית הממוצעת של המניה. מספר גבוה יותר = סטופ רחוק יותר: פחות עסקאות נעצרות ברעש של יום רגיל, אבל המרחק לסטופ גדל, ולכן קונים פחות מניות על אותו סיכון בכסף. 0 = הסטופ בדיוק על הנקודה.",
    reward_r: "היעד נמדד ביחידות של הסיכון (R = המרחק מהכניסה לסטופ). 2 = אם הסיכון הוא 3 דולר למניה, היעד 6 דולר מעבר לכניסה. גבוה יותר = רווח גדול יותר כשמגיעים, אבל פחות עסקאות מגיעות ליעד. נמוך יותר = יותר עסקאות מגיעות, ברווח קטן יותר.",
    max_risk_pct: "המרחק מהכניסה לסטופ, באחוזים ממחיר המניה. מניה שהסטופ שלה רחוק יותר מזה לא מקבלת תוכנית ולא מופיעה ברשימה של המנוע. נמוך יותר = רק עסקאות צמודות לקו. גבוה יותר = גם מניות שכבר התרחקו ממנו.",
    "breakout.lookback": "הקו הוא השיא הגבוה ביותר בתקופה הזו (בשורט: השפל הנמוך ביותר, שהוא קו התמיכה). תקופה ארוכה = קו משמעותי יותר ופחות פריצות. קצרה = יותר פריצות, חלקן של קווים קטנים.",
    "breakout.line_age": "השיא צריך להיות ישן לפחות כמספר הזה של ימי מסחר לפני יום הפריצה. כך לא נחשבת \"פריצה\" מעל שיא של יומיים קודם. גבוה יותר = רק קווים ותיקים.",
    "breakout.min_touches": "כמה פעמים המחיר הגיע לקו ונדחה ממנו לפני הפריצה. נגיעות נספרות כנפרדות רק אם יש ביניהן יותר מ-3 ימים, ושני הימים שלפני הפריצה לא נספרים (הם העלייה אל הקו). 1 = כל שיא. 2 = התנגדות שנבדקה פעמיים. גבוה יותר = פחות פריצות, של קווים חזקים יותר.",
    "breakout.touch_pct": "כמה קרוב לקו צריך להגיע השיא של יום כדי שייחשב נגיעה. 1.5% = בקו של 100, יום עם שיא של 98.6 ומעלה נספר כנגיעה. גבוה יותר = יותר ימים נספרים כנגיעות, ויותר מניות עוברות את \"כמה נגיעות\".",
    "breakout.breakout_days": "כמה ימי מסחר מותר שהמחיר כבר סוגר מעבר לקו. 1 = רק מניות שפרצו היום (עסקה קצרה). 2 עד 3 = פריצה שכבר החזיקה יום או יומיים (אישור). בכרטיס של כל מניה כתוב כמה ימים היא כבר מעבר לקו.",
    "breakout.min_beyond_pct": "הסגירה צריכה להיות לפחות כך מעל הקו (בשורט: מתחתיו). 0.5% מסנן \"פריצות\" של כמה סנטים שחוזרות מיד. 0 = כל סגירה מעבר לקו. גבוה יותר = רק פריצות ברורות.",
    "breakout.max_beyond_pct": "אם המחיר רחוק מהקו יותר מזה, ביום הפריצה או היום, המניה לא נכנסת: המהלך כבר קרה, והסטופ (מעבר לקו) רחוק מדי.",
    "breakout.volume_x": "המחזור ביום הפריצה חלקי הממוצע של 20 הימים שלפניו. 1.2 = לפחות 20% יותר מהרגיל. 1 = בלי דרישה. גבוה יותר = רק פריצות עם הרבה קונים (בשורט: מוכרים), ופחות תוצאות. זה הכלל שמוריד הכי הרבה פריצות: אם יש מעט מדי תוצאות, כדאי לנסות 1 או 1.1.",
    "bounce.lookback": "קו התמיכה הוא השפל הנמוך ביותר בתקופה הזו (בשורט: השיא, שהוא קו ההתנגדות). ארוכה = קו משמעותי יותר. קצרה = יותר מניות, על קווים קטנים.",
    "bounce.min_touches": "כמה פעמים המחיר כבר ירד לקו וחזר לעלות (בשורט: עלה לקו וחזר לרדת). נגיעות נספרות כנפרדות רק אם יש ביניהן יותר מ-3 ימים. 2 = תמיכה שהחזיקה פעמיים. גבוה יותר = פחות מניות, על תמיכות חזקות יותר.",
    "bounce.touch_pct": "כמה קרוב לקו צריך לרדת השפל של יום כדי שייחשב נגיעה (בשורט: לעלות השיא). 2% = בקו של 100, שפל של 102 ומטה נספר. גבוה יותר = יותר ימים נספרים כנגיעות.",
    "bounce.max_away_pct": "כמה המחיר כבר התרחק מהקו עד הסגירה של היום. מעבר לזה המניה לא נכנסת: הסטופ, שיושב מעבר לקו, רחוק מדי, ומאוחר להיכנס.",
    "retest.lookback": "הקו הוא השיא של התקופה שלפני הפריצה (בשורט: השפל שלפני השבירה). ארוכה = קו משמעותי יותר.",
    "retest.line_age": "השיא צריך להיות ישן לפחות כמספר הזה של ימי מסחר לפני הפריצה, כדי שזה יהיה קו אמיתי.",
    "retest.retest_from": "הפריצה עצמה הייתה לפחות כך הרבה ימי מסחר לפני היום. כך יש למחיר זמן להתרחק מהקו ולחזור אליו. נמוך יותר = גם חזרות מהירות מאוד.",
    "retest.retest_to": "פריצה ישנה יותר מזה לא נחשבת: הקו כבר לא רלוונטי. המספר הזה תמיד לפחות כמו \"לפחות\" שמעליו.",
    "retest.touch_pct": "כמה קרוב לקו צריך לרדת השפל כדי שייחשב חזרה לקו (בשורט: לעלות השיא). אם המחיר סגר מעבר לקו, בכיוון ההפוך, ביותר מזה, הפריצה נכשלה והמניה לא נכנסת.",
    "retest.away_pct": "אחרי הפריצה המחיר צריך להתרחק לפחות כך מהקו לפני שחזר אליו. בלי זה זו לא \"פריצה וחזרה\", אלא מחיר שמדשדש על הקו.",
    "retest.max_away_pct": "כמה המחיר כבר התרחק מהקו עד הסגירה של היום. מעבר לזה מאוחר להיכנס: הסטופ רחוק מדי.",
  };
  // 2.126: the same rows on weekly candles, and the rows of the engine that sells a jump
  const PARAM_MORE_WEEK = {
    stop_atr: "הסטופ יושב מעבר לקו: בלונג מתחת לנקודה הנמוכה מאז הקו, בשורט מעל הגבוהה, ועוד המרווח הזה. ATR כאן הוא התנודה השבועית הממוצעת של המניה, בערך פי שניים מהיומית. מספר גבוה יותר = סטופ רחוק יותר: פחות עסקאות נעצרות ברעש של שבוע רגיל, אבל קונים פחות מניות על אותו סיכון בכסף. 0 = הסטופ בדיוק על הנקודה.",
    "breakout.lookback": "הקו הוא השיא הגבוה ביותר בתקופה הזו (בשורט: השפל הנמוך ביותר, שהוא קו התמיכה). 52 שבועות = שנה. בבדיקה על 17 שנה, קווים של 12 עד 60 שבועות נתנו בערך אותה תוצאה.",
    "breakout.line_age": "השיא צריך להיות ישן לפחות כמספר הזה של שבועות לפני הפריצה. כך לא נחשבת \"פריצה\" מעל שיא של השבוע שעבר. גבוה יותר = רק קווים ותיקים.",
    "breakout.min_touches": "כמה פעמים המחיר הגיע לקו ונדחה ממנו לפני הפריצה. נגיעות נספרות כנפרדות רק אם יש ביניהן יותר משבוע, והשבוע שלפני הפריצה לא נספר (הוא העלייה אל הקו). 1 = כל שיא. 2 = התנגדות שנבדקה פעמיים. גבוה יותר = פחות פריצות, של קווים חזקים יותר.",
    "breakout.touch_pct": "כמה קרוב לקו צריך להגיע השיא של שבוע כדי שייחשב נגיעה. 3% = בקו של 100, שבוע עם שיא של 97 ומעלה נספר. גבוה יותר = יותר שבועות נספרים כנגיעות, ויותר מניות עוברות את \"כמה נגיעות\".",
    "breakout.breakout_days": "כמה שבועות מותר שהמחיר כבר סוגר מעבר לקו. 1 = רק מניות שפרצו השבוע. 2 = גם פריצה של השבוע שעבר שעדיין מחזיקה. בכרטיס של כל מניה כתוב כמה שבועות היא כבר מעבר לקו.",
    "breakout.min_beyond_pct": "הסגירה צריכה להיות לפחות כך מעל הקו (בשורט: מתחתיו). 0 = כל סגירה מעבר לקו. גבוה יותר = רק פריצות ברורות.",
    "breakout.volume_x": "המחזור בשבוע הפריצה חלקי הממוצע של 20 השבועות שלפניו. שבוע שעוד לא נגמר נמדד לפי הקצב שלו עד עכשיו. 1.2 = לפחות 20% יותר מהרגיל. 1 = בלי דרישה. גבוה יותר = רק פריצות עם הרבה קונים (בשורט: מוכרים), ופחות תוצאות.",
    "bounce.lookback": "קו התמיכה הוא השפל הנמוך ביותר בתקופה הזו (בשורט: השיא, שהוא קו ההתנגדות). 12 שבועות = כ-3 חודשים. ארוכה = קו משמעותי יותר. קצרה = יותר מניות, על קווים קטנים.",
    "bounce.min_touches": "כמה פעמים המחיר כבר ירד לקו וחזר לעלות (בשורט: עלה לקו וחזר לרדת). נגיעות נספרות כנפרדות רק אם יש ביניהן יותר משבוע. 2 = תמיכה שהחזיקה פעמיים. גבוה יותר = פחות מניות, על תמיכות חזקות יותר.",
    "bounce.touch_pct": "כמה קרוב לקו צריך לרדת השפל של שבוע כדי שייחשב נגיעה (בשורט: לעלות השיא). 4% = בקו של 100, שפל של 104 ומטה נספר. גבוה יותר = יותר שבועות נספרים כנגיעות.",
    "bounce.max_away_pct": "כמה המחיר כבר התרחק מהקו עד הסגירה האחרונה. מעבר לזה המניה לא נכנסת: הסטופ, שיושב מעבר לקו, רחוק מדי, ומאוחר להיכנס.",
    "retest.line_age": "השיא צריך להיות ישן לפחות כמספר הזה של שבועות לפני הפריצה, כדי שזה יהיה קו אמיתי.",
    "retest.retest_from": "הפריצה עצמה הייתה לפחות כך הרבה שבועות לפני השבוע הזה. כך יש למחיר זמן להתרחק מהקו ולחזור אליו. נמוך יותר = גם חזרות מהירות מאוד.",
    "retest.max_away_pct": "כמה המחיר כבר התרחק מהקו עד הסגירה האחרונה. מעבר לזה מאוחר להיכנס: הסטופ רחוק מדי.",
  };
  const PARAM_MORE_SPIKE = {
    up_days: "כמה סגירות ברצף, כל אחת גבוהה מזו שלפניה. זה הזינוק עצמו. בבדיקה על 17 שנה: יום או יומיים לא נתנו כלום, 3 נתנו מעט, ו-4 ומעלה עבדו. גבוה יותר = פחות מניות.",
    under200_pct: "כמה אחוזים הסגירה מתחת לממוצע של 200 ימים. זה מה שהופך את המניה לחלשה: היא זינקה, אבל עדיין הרחק מתחת לממוצע הארוך. 0 = כל מניה שמתחת לממוצע. גבוה יותר = רק מניות חלשות מאוד.",
    min_atr_pct: "התנודה היומית הרגילה של המניה (ATR של 14 ימים), באחוזים מהמחיר. מניה שכמעט לא זזה לא מגיעה למחיר המכירה, והרווח בה קטן מהעלויות.",
    min_turn_musd: "כמה כסף מחליף ידיים במניה ביום, בממוצע של 20 ימים. מניה שנסחרת הרבה קל יותר להשאיל ולמכור בחסר, והמחיר בפועל קרוב יותר למחיר שכתוב.",
    min_share_pct: "החלק החשוב ביותר: כמה מהמניות הסחירות בארה״ב עומדות היום בכל התנאים שלמעלה. רק כשהרבה מניות חלשות מזנקות יחד יש עסקאות באותו יום. בבדיקה, אותן פקודות בימים אחרים נתנו בערך אפס. היו 14 ימים כאלה ב-2025 ו-30 ב-2026. 0 = כל יום.",
    limit_atr: "כמה מעל הסגירה שמים את פקודת המכירה, ביחידות של התנודה היומית הרגילה. 0.75 = שלושה רבעים ממנה. גבוה יותר = מחיר טוב יותר, ופחות עסקאות: ב-0.75 בערך אחת מכל שש מניות מגיעה לשם. הפקודה תקפה ליום המסחר הבא בלבד.",
    stop_atr: "כמה מעל מחיר המכירה שמים את הסטופ, ביחידות של התנודה היומית הרגילה. 1.5 = פעם וחצי. נמוך יותר = יותר עסקאות נעצרות לפני שהמניה חוזרת לרדת.",
    exit_ma: "אין יעד במנוע הזה. בערב הראשון שבו המניה נסגרת מתחת לממוצע של כך הרבה ימים, קונים בחזרה בפתיחה של מחר. 5 = יציאה מהירה, בממוצע אחרי 4 עד 5 ימים.",
    max_days: "אם המניה לא נסגרה מתחת לממוצע עד אז, קונים בחזרה בסגירה של היום האחרון.",
    max_risk_pct: "המרחק ממחיר המכירה לסטופ, באחוזים. מניה שהסטופ שלה רחוק יותר מזה לא מקבלת תוכנית.",
  };
  // the engine that sells a jump has words of its own: nothing to turn over for the short side
  const engLabel = (e, text, side) => (e === "spike" ? text : sideLabel(text, side));
  function paramSay(e, p, val, side, week) {
    side = side === "short" ? "short" : "long";
    const more = (e === "spike" ? PARAM_MORE_SPIKE[p.key] : (week && (PARAM_MORE_WEEK[e + "." + p.key] || PARAM_MORE_WEEK[p.key])) || PARAM_MORE[e + "." + p.key] || PARAM_MORE[p.key]) || p.help || "";
    const def = Number(val) === Number(p.default);
    return engLabel(e, p.label, side) + ": " + more + " עכשיו: " + val + (def ? " (ברירת המחדל)." : " (ברירת המחדל " + p.default + ").") +
      " טווח אפשרי: " + p.min + " עד " + p.max + ". " + (ENGINE_NAME[side][e] ? "המנוע: " + ENGINE_NAME[side][e] + "." + (e === "spike" ? "" : " המספר הזה חל רק עליו, לא על המנוע המקביל ב" + (side === "long" ? "שורט" : "לונג") + "." +
        (week === undefined ? "" : " הוא שייך לגרף ה" + (week ? "שבועי" : "יומי") + ": לגרף השני יש מספרים משלו.")) : "");
  }
  // 2.84: an engine's line on the short side reads the short way (the code has one wording, written for the long)
  const SHORT_WORDS = [["קו ההתנגדות שנפרץ", "קו התמיכה שנשבר"], ["קו ההתנגדות", "קו התמיכה"], ["קו התמיכה", "קו ההתנגדות"],
    ["גובה הפריצה", "עומק השבירה"], ["% מעל הקו", "% מתחת לקו"], ["סגירה מתחת לקו", "סגירה מעל הקו"], ["מעל הקו", "מתחת לקו"],
    ["ביום הפריצה", "ביום השבירה"], ["לפני הפריצה", "לפני השבירה"], ["אחרי הפריצה", "אחרי השבירה"], ["הפריצה הייתה", "השבירה הייתה"],
    ["פריצות", "שבירות"], ["פריצה", "שבירה"], ["שפל שהגיע", "שיא שהגיע"], ["שפל שירד", "שיא שעלה"], ["השיא", "השפל"], ["השפל", "השיא"],
    ["שיא", "שפל"], ["שפל", "שיא"], ["כבר עלתה", "כבר ירדה"], ["בתמיכה", "בהתנגדות"],
    ["התנגדות שנבדקה", "תמיכה שנבדקה"], ["תמיכה שהוכיחה", "התנגדות שהוכיחה"]];
  function sideLabel(text, side) {
    if (side !== "short" || !text) return text;
    let out = String(text);
    const marks = [];
    SHORT_WORDS.forEach(([a, b], i) => { out = out.split(a).join("\u0000" + i + "\u0000"); marks[i] = b; });
    return out.replace(/\u0000(\d+)\u0000/g, (_m, i) => marks[Number(i)]);
  }
  // 2.83: a part of the overall score; the rule near the line is a penalty (a minus, out of nothing)
  const partSay = (x) => x[1] < 0 ? "עונש: " + x[0] + " " + x[1] + " נקודות" : x[0] + " " + x[1] + " מתוך " + x[2];
  const partTitle = (x) => x[1] < 0 ? x[0] + ": " + x[1] : x[0] + ": " + x[1] + "/" + x[2];
  // the rows the person's own filters hide: anything they fail, except the rule near the line in "flag" mode,
  // which keeps the row in the list, marked, with a low score (2.83, the user: "it marks it and drops its score")
  function hardFails(b) {
    const near = b && b.near_line && b.near_line.mode !== "drop" ? b.near_line.label : null;
    return ((b || {}).rules_failed || []).filter((x) => x !== near);
  }
  function nearTag(r) {
    const n = (r.pb || {}).near_line;
    if (!n) return null;
    const up = r.group !== "short";
    return h("span", { class: "tag near-chip", "data-help": "eng-guard",
      "data-say": (up ? "קרובה להתנגדות: " : "קרובה לתמיכה: ") + "המחיר סגר " + fmtNum(n.gap_pct, 1) + "% " + (up ? "מתחת לשיא" : "מעל לשפל") + " של התקופה (" + fmtPrice(n.level, r.market) + "), בלי " + (up ? "פריצה" : "שבירה") + ". " + (up ? "לונג" : "שורט") + " כאן עלול להיעצר בקו ולחזור. לכן הציון הכולל שלה ירד, לא נשלחת עליה התראה, והסימולטור לא פותח עליה עסקה. את הכלל משנים בלשונית מסננים, במנוע " + ENGINE_NAME[up ? "long" : "short"].pullback + ".",
      text: n.word + " " + fmtNum(n.gap_pct, 1) + "%" });
  }
  // 2.128, user 2026-12-24: "maybe also a warning when it collides with the trend of the market or the sector, as then it may be a false
  // correction". The scan writes beside every trade where its market's index stands against its 200-day average (pb.mkt) and how
  // its sector moved in three months (pb.sec). The mark is only for a correction of a long while the index is under it, the one
  // place where the past showed a difference (rules.market_against). It marks: the list, the score and the alerts are the same
  function mktAgainst(r) {
    const m = ((r || {}).pb || {}).mkt;
    return m && m.under && r.group === "long" && engineOf(r) === "pullback" ? m : null;
  }
  const mktNear = (m) => Math.abs(m.gap) < 0.1;                   // on the average itself: "0.0% under" would say nothing
  const mktWhere = (m) => "המדד " + m.name + " סגר " + (mktNear(m) ? "ממש מתחת" : fmtNum(Math.abs(m.gap), 1) + "% מתחת") + " לממוצע 200 הימים שלו";
  const MKT_PAST = "תיקוני לונג במצב כזה הצליחו פחות מאז 2021 (במניות ארה״ב: 32% לעומת 46%), אבל לא בשנים 2010 עד 2020.";
  const MKT_ONLY = "זה סימון בלבד: הציון, הסטופ והיעד לא השתנו.";
  function mktTag(r) {
    const m = r.plan ? mktAgainst(r) : null;
    return m ? h("span", { class: "tag earn mkt-chip", "data-help": "mkt-against", "data-say": "השוק נגד: " + mktWhere(m) + ". " + MKT_PAST + " " + MKT_ONLY, text: "⚠ השוק נגד" }) : null;
  }
  // said once above the marked stocks of a list
  function mktCard(rows) {
    const by = new Map();
    for (const r of rows) { const m = r.plan ? mktAgainst(r) : null; if (m) by.set(m.name, m); }
    if (!by.size) return null;
    return h("div", { class: "caution-box mkt-card", "data-help": "mkt-against" }, h("b", { text: "⚠ השוק נגד: " }), ...richText([...by.values()].map(mktWhere).join(", ו") + ". תיקוני לונג במצב כזה הצליחו פחות מאז 2021 (במניות ארה״ב: 32% לעומת 46%). המניות מסומנות, והציון שלהן לא ירד."));
  }
  function mktNote(r) {
    const m = r.plan ? mktAgainst(r) : null;
    return m ? h("div", { class: "caution-box mkt-card", "data-help": "mkt-against" }, h("b", { text: "⚠ השוק נגד. " }), ...richText(mktWhere(m) + ". " + MKT_PAST + " " + MKT_ONLY)) : null;
  }
  // what the market and the sector are doing, beside the facts of an opened stock (information only)
  function aroundFacts(r, fact) {
    const b = r.pb || {}, m = b.mkt, sec = b.sec;
    return [m ? helpOn(fact(m.name + " מול ממוצע 200", mktNear(m) ? "ממש " + (m.under ? "מתחתיו" : "מעליו") : [m.under ? "מתחת ב-" : "מעל ב-", num(fmtNum(Math.abs(m.gap), 1) + "%")]), "mkt-against")
        : m === null && !(((S.state || {}).settings) || {}).demo_mode ? helpOn(fact("המדד מול ממוצע 200", "לא ידוע"), "mkt-against", "המדד מול ממוצע 200: בסריקה הזו לא היו נתונים של המדד, ולכן לא יודעים אם השוק נגד העסקה.") : null,
      sec && SECTOR_LABEL[sec.id] ? helpOn(fact("הענף ב-3 חודשים", [num(fmtSigned(sec.pct, 1), sec.pct < 0 ? "neg" : "up"), h("span", { class: "muted small", text: " (" + sec.n + " מניות)" })]), "mkt-sector",
        "הענף ב-3 חודשים: " + SECTOR_LABEL[sec.id] + ". המניה האמצעית מתוך " + sec.n + " מניות של הענף שנסרקו " + (sec.pct < 0 ? "ירדה " : "עלתה ") + fmtNum(Math.abs(sec.pct), 1) + "% ב-63 ימי המסחר האחרונים. מידע בלבד: בבדיקה על העבר, ענף יורד לבדו לא הרע את התוצאות.") : null];
  }
  // what the overall score of one stock is made of, part by part, in words
  function scoreSay(r) {
    const o = r.overall || {};
    const parts = (o.parts || []).map(partSay).join("; ");
    const engs = (o.engines || []).map((e) => (ENGINE_NAME[r.group] || ENGINE_NAME.long)[e] || e);
    return "ציון כולל " + o.score + " מתוך 100 ל-" + shownSymbol(r) + ". " + (parts ? "ממה הוא בנוי: " + parts + ". " : "") +
      (engs.length ? (engs.length > 1 ? engs.length + " מנועים מצאו אותה: " : "מנוע אחד מצא אותה: ") + engs.join(", ") + ". " : "") +
      (o.score >= 80 ? "80 ומעלה: עיגול ירוק." : o.score >= 60 ? "60 עד 79: עיגול צהוב, עסקה טובה." : "מתחת ל-60: עיגול אפור, עסקה חלשה יותר.") +
      (r.hot ? " זו עסקה חמה (🔥), ועליה נשלחת התראה עם צלצול." : r.plan && r.group !== "base" ? " היא לא עסקה חמה: הסף לעסקה חמה הוא ציון " + hotMin() + ", או העסקה הכי טובה של תיקון וחזרה, בלי כלל שחוסם אותה." : "");
  }
  function hotMin() {
    const v = ((((S.state || {}).settings) || {}).sound || {}).min_overall;
    return v === undefined || v === null || v === "" ? 80 : +v;
  }
  function chipSay(r, g, text) {
    const b = r.pb || {}, e = engineOf(r);
    const name = (ENGINE_NAME[g] || {})[e] || e;
    const week = isWeek(r), now = week ? "השבוע" : "היום";
    const running = week ? " הנר של השבוע עוד לא נסגר עד סוף השבוע, ולכן האיתות יכול להשתנות עד אז." : "";
    if (g === "base") return text + ": המניה זזה הצידה בטווח מחירים כבר " + (b.days || "") + " " + unitsOf(week) + ". זו רשימת מעקב, בלי עסקה.";
    if (e === "spike") return text + ": המנוע " + name + " מצא אותה. היא עלתה " + b.up_days + " ימים ברצף (" + fmtSigned(b.up_pct) + "), ועדיין " + fmtNum(b.under200_pct, 1) + "% מתחת לממוצע של 200 ימים. היום הרבה מניות חלשות כאלה זינקו יחד. מוכרים בחסר רק אם המחיר עולה עוד, למחיר המכירה שבתוכנית, וביום המסחר הבא בלבד.";
    if (e === "pullback") return text + ": " + (b.state === "rebound" ? "התיקון נגמר ו" + (week ? "השבוע" : "היום") + " המחיר חזר בכיוון המגמה, ולכן יש תוכנית עסקה." + running : "המניה עדיין בתיקון. עוד אין עסקה; היא תהיה כשהמחיר יחזור בכיוון המגמה.") + " המנוע: " + name + ".";
    const line = b.level !== undefined && b.level !== null ? " הקו: " + fmtPrice(b.level, r.market) + "." : "";
    if (e === "breakout") return text + ": המנוע " + name + " מצא אותה. " + (g === "long" ? "המחיר סגר מעל קו ההתנגדות" : "המחיר סגר מתחת לקו התמיכה") + (b.days_above ? " וזה " + (week ? "השבוע" : "היום") + " ה-" + b.days_above + " מעבר לקו" : "") + "." + line + (b.beyond_pct !== undefined && b.beyond_pct !== null ? " הסגירה רחוקה מהקו " + fmtNum(b.beyond_pct, 1) + "%." : "") + (week ? running : " יום אחד = עסקה קצרה, יומיים ומעלה = פריצה עם אישור.");
    if (e === "bounce") return text + ": המנוע " + name + " מצא אותה. " + (g === "long" ? "המחיר ירד עד קו התמיכה וחזר לעלות " + now + "." : "המחיר עלה עד קו ההתנגדות וחזר לרדת " + now + ".") + line + running;
    return text + ": המנוע " + name + " מצא אותה. " + (g === "long" ? "המחיר פרץ התנגדות" : "המחיר שבר תמיכה") + (b.break_date ? " ב-" + fmtDate(b.break_date) : "") + ", חזר לקו, " + (g === "long" ? "החזיק מעליו ועלה " + now + "." : "נדחה ממנו וירד " + now + ".") + line + running;
  }
  function planSay(r, g, which) {
    const p = r.plan || {}, m = r.market, sh = g === "short";
    if (sellsHigher(p) && which === "entry") return "מכירה בחסר ב-" + fmtPrice(p.limit, m) + " או יותר, " + fmtNum(p.over_pct, 1) + "% מעל הסגירה האחרונה (" + fmtPrice(p.entry, m) + "). הפקודה תקפה ליום המסחר הבא בלבד. אם המחיר לא מגיע לשם, אין עסקה.";
    if (sellsHigher(p) && which === "stop") return "סטופ: " + fmtPrice(p.stop, m) + ", " + fmtNum(p.risk_pct, 1) + "% מעל מחיר המכירה. אם המחיר עולה לשם, קונים בחזרה בהפסד של בערך 1R.";
    if (which === "entry") return (sh ? "מכירה בחסר: " : "כניסה: ") + fmtPrice(p.entry, m) + ". זה מחיר הסגירה האחרון. הפקודה: " + (sh ? "מכירה בחסר בלימיט, לא מתחת ל-" : "קנייה בלימיט, לא מעל ") + fmtPrice(p.limit || p.entry, m) + (p.valid_days ? ", תקפה " + p.valid_days + " ימי מסחר. אם המחיר לא מגיע אליה, העסקה לא מתבצעת." : ".");
    if (which === "stop") return "סטופ: " + fmtPrice(p.stop, m) + ". אם המחיר " + (sh ? "עולה" : "יורד") + " לשם, יוצאים בהפסד של בערך 1R." + (engineOf(r) !== "pullback" ? " במנוע הזה הסטופ יושב מעבר לקו, במרחק שנקבע ב\"מרווח הסטופ\" בהגדרות המנוע." : "");
    if (which === "target") return p.exit_ma ? "יציאה: אין יעד קבוע. יוצאים בפתיחה שאחרי סגירה " + (sh ? "מתחת לממוצע" : "מעל הממוצע") + " של " + p.exit_ma + " ימים." : "יעד: " + fmtPrice(p.target, m) + ". אם המחיר " + (sh ? "יורד" : "עולה") + " לשם, יוצאים ברווח" + (p.reward_r ? " של פי " + p.reward_r + " מהסיכון (" + p.reward_r + "R)" : "") + "." + (p.reward_pct !== undefined && p.reward_pct !== null ? " זה " + fmtNum(p.reward_pct, 1) + "% מהכניסה." : "");
    return "סיכון: " + fmtNum(p.risk_pct, 1) + "% = המרחק " + (sellsHigher(p) ? "ממחיר המכירה" : "מהכניסה") + " לסטופ, באחוזים ממחיר המניה." + (p.size_pct !== undefined && p.size_pct !== null ? " לפי הסיכון לעסקה שבהגדרות שלך, העסקה הזו היא בערך " + fmtNum(p.size_pct, 0) + "% מהחשבון." : "") + " עסקה שבה הסיכון גבוה מ\"סיכון מקסימלי לעסקה\" לא מופיעה בכלל.";
  }
  const BASE_PARTS = [["top", "דשדוש ליד התקרה (עד 5% מהשיא)"], ["mid", "דשדוש באמצע הטווח"], ["floor", "דשדוש ליד הרצפה (עד 5% מהשפל)"]];
  const engineOf = (r) => r.engine || "pullback";
  // 2.89: the scan's mode, as saved in the filters (the correction mode runs the engines)
  const pbMode = () => ((((S.state || {}).filters) || {}).strategy) === "pullback";
  function basePart(r) {
    const b = r.pb || {}, c = r.last_close;
    if (b.to_top_pct !== null && b.to_top_pct !== undefined && b.to_top_pct <= 5) return "top";
    if (b.low && c && c <= b.low * 1.05) return "floor";
    return "mid";
  }
  function engineFloor(market) {
    const e = ((S.state || {}).settings || {}).engines || {};
    return market === "TA" ? (e.min_cap_ta_mils === undefined ? 1000 : e.min_cap_ta_mils) * 1e6 : (e.min_cap_us_musd === undefined ? 2000 : e.min_cap_us_musd) * 1e6;
  }
  function daysWord(n, week) { return !n ? "" : (n === 1 ? (week ? "שבוע אחד" : "יום אחד") : n + " " + unitsOf(week)) + " מעבר לקו"; }
  function engineDays(r) {
    const b = r.pb || {};
    if (engineOf(r) === "breakout" && isWeek(r)) return h("div", { class: "small" + (b.days_above === 1 ? " up" : "") }, daysWord(b.days_above, true));
    if (engineOf(r) === "breakout") return h("div", { class: "small" + (b.days_above === 1 ? " up" : "") }, daysWord(b.days_above), b.days_above === 1 ? " (עסקה קצרה)" : b.days_above === 2 ? " (אישור)" : "");
    if (engineOf(r) === "spike") return h("div", { class: "small" }, num(fmtSigned(b.up_pct)), " ב-" + b.up_days + " ימים");
    if (engineOf(r) === "retest" && b.break_date) return h("div", { class: "muted small" }, (r.group === "short" ? "נשבר ב-" : "נפרץ ב-"), num(fmtDate(b.break_date, true)));
    return null;
  }
  // 2.89: the 🔥 mark on a result, by the alert's own test (the scan sets r.hot with alerts.is_hot)
  function hotChip(r) {
    return r && r.hot ? h("span", { class: "chip hotchip", "data-help": "eng-sound", "data-say": "עסקה חמה: " + shownSymbol(r) + ". זה אותו מבחן כמו ההתראה עם הצלצול, ולכן על עסקה כזו נשלחה או תישלח התראה חמה.", text: "🔥 חמה" }) : null;
  }
  function overallBadge(r) {
    const o = r.overall;
    if (!o || o.score === undefined || o.score === null) return null;
    const cls = o.score >= 80 ? "up" : o.score >= 60 ? "" : "muted";
    return h("span", { class: "tag score " + cls, "data-help": "res-score", "data-say": scoreSay(r), title: (o.parts || []).map(partTitle).join("\n"), text: "ציון " + o.score + ((o.engines || []).length > 1 ? " · " + o.engines.length + " מנועים" : "") });
  }
  // 2.81: the overall score as a round mark at the top of a card, colored by how strong it is
  function scoreDot(r) {
    const o = r.overall;
    if (!o || o.score === undefined || o.score === null) return null;
    const n = (o.engines || []).length;
    return h("span", { class: "scoredot " + (o.score >= 80 ? "hi" : o.score >= 60 ? "mid" : "lo"), "data-help": "res-score", "data-say": scoreSay(r),
      title: (o.parts || []).map(partTitle).join("\n") },
      h("b", { class: "num", text: String(o.score) }), h("span", { text: n > 1 ? n + " מנועים" : "ציון" }));
  }
  // 2.81: the results as tidy cards (the default) or as the table, on a wide screen
  function resView() { try { return localStorage.getItem("yt_res_view") || "cards"; } catch (e) { return "cards"; } }
  function setResView(v) { try { localStorage.setItem("yt_res_view", v); } catch (e) { /* this window only */ } }
  function pbState() {
    const side = () => ({ state: "rebound", month: "any", rebound: { big: true, engulf: true, two_small: true, swallow: false }, swallowVol: 1, doji: false, minDays: 2, maxDepth: 0, kept: false });      // 2.127: no limit in percent
    // 2.75: the filters he left last time (they were forgotten on every reload before)
    if (!S.pf) { const kept = ((S.state && S.state.settings && S.state.settings.ui) || {}).pb_screen; S.pf = kept ? JSON.parse(JSON.stringify(kept)) : {}; S.pfSaved = kept ? JSON.stringify(S.pf) : null; }
    S.pf = S.pf || {};
    const P = S.pf;
    if (!P.long || P.long.state === undefined) P.long = side();
    if (!P.short) P.short = side();
    if (!P.base) P.base = { minDays: 21, maxDepth: 0 };
    if (P.group === undefined) P.group = "long";
    if (P.liquid === undefined) P.liquid = true;
    if (P.newsOnly === undefined) P.newsOnly = false;
    if (P.ruleFails === undefined) P.ruleFails = false;
    if (P.capMin === undefined) P.capMin = 0;
    // 2.79: which engines to show together (a search by several filters at once), a big companies' floor, and a
    // breakout's days above its line
    if (!P.engines) P.engines = { pullback: true, breakout: true, bounce: true, retest: true };
    for (const e of enginesOf("short")) if (P.engines[e] === undefined) P.engines[e] = true;
    if (P.bigOnly === undefined) P.bigOnly = true;
    if (P.daysAbove === undefined) P.daysAbove = 3;
    return P;
  }
  function pbCommonPass(r, P) {
    const b = r.pb || {};
    if (P.liquid && !b.liquid) return false;
    if (P.bigOnly && !r.origin_check && (r.market_cap === null || r.market_cap === undefined || r.market_cap < engineFloor(r.market))) return false;
    if (P.newsOnly && !(S.newsMap || {})[r.symbol]) return false;
    if (P.capMin > 0) {
      const cap = r.market_cap, cur = r.market === "TA" ? P.capMin * 3.6 : P.capMin;       // the box is in $ millions
      if (cap === null || cap === undefined || cap < cur * 1e6) return false;
    }
    return true;
  }
  // 2.126: a row of the weekly chart carries its own trend; the choice between the three monthly readings is of the daily scan
  const trendPass = (r, Q, minMonths) => (isWeek(r) ? Q.month === "off" || !!(r.pb || {}).trend : monthPass(Q, (r.pb || {}).monthly || {}, minMonths));
  // the screen keeps the length of a sideways stretch in days (21, 42, 63, 126): in the candles of the row
  const spanOf = (r, days) => (isWeek(r) ? Math.max(1, Math.round(days * 52 / 252)) : days);
  function monthPass(Q, mo, minMonths) {
    if (Q.month === "any") return ["green", "closes", "hhhl"].some((k) => (mo[k] || 0) >= minMonths);
    if (Q.month !== "off" && (mo[Q.month] || 0) < minMonths) return false;
    return true;
  }
  // 2.127: a scan of before held every correction to 10%: its list stays as it was, until the next scan
  const heldTo10 = (r) => { const info = ((S.run || {}).summary || {}).pullback; return !!info && !info.fib && !r.origin_check; };
  function pbPass(r, P, minMonths) {
    if (!pbCommonPass(r, P)) return false;
    const b = r.pb || {};
    if (r.group === "base") {
      const Q = P.base;
      if ((b.days || 0) < spanOf(r, Q.minDays)) return false;
      if (Q.maxDepth && (b.depth_pct === null || b.depth_pct === undefined || b.depth_pct > Q.maxDepth)) return false;
      return true;
    }
    if (!P.engines[engineOf(r)]) return false;
    if (engineOf(r) === "spike") return true;     // 2.126: measured with its own rules alone
    if (engineOf(r) !== "pullback") {             // 2.79: the other engines have their own reading
      if (engineOf(r) === "breakout" && (b.days_above || 0) > P.daysAbove) return false;
      if (r.group === "short" && !trendPass(r, P.short, minMonths)) return false;   // 2.96: a short of any engine, on a monthly downtrend (2.126: a weekly one)
      if (!P.ruleFails && hardFails(b).length) return false;
      return true;
    }
    const Q = P[r.group || "long"] || P.long;      // rows of 2.16-2.17 have no group: long
    if (Q.state === "rebound" && b.state !== "rebound") return false;
    if (Q.state === "correcting" && b.state !== "correcting") return false;
    if (Q.state === "early" && !(b.state === "correcting" && b.early)) return false;
    if (!trendPass(r, Q, minMonths)) return false;
    if (b.state === "rebound" && !(b.rebound || []).some((k) => Q.rebound[k])
      && !(Q.rebound.swallow && (b.swallow || 0) >= (Q.swallowVol || 1))) return false;
    if (Q.doji && !b.doji) return false;
    if (Q.minDays > 1 && (b.down_days || 0) < Q.minDays) return false;
    const deepest = Q.maxDepth || (heldTo10(r) ? 10 : 0);
    if (deepest && (b.depth_pct === null || b.depth_pct === undefined || b.depth_pct > deepest)) return false;
    if (Q.kept && !(b.erased_pct !== null && b.erased_pct !== undefined && b.erased_pct < 100)) return false;
    if (!P.ruleFails && hardFails(b).length) return false;     // misses one of the person's improvements
    return true;
  }
  function capText(r) {
    if (r.market_cap === null || r.market_cap === undefined) return "–";
    return (r.market === "TA" ? "₪" : "$") + fmtBig(r.market_cap);
  }
  // 2.75: the screen's filters are kept (a few seconds after the last change), and with them the combination in force
  function pbKeep(minMonths) {
    const now = JSON.stringify(S.pf);
    if (now === S.pfSaved) return;
    clearTimeout(S.pfTimer);
    S.pfTimer = setTimeout(() => { S.pfSaved = JSON.stringify(S.pf); api("/api/screen", { screen: S.pf, minMonths }).catch(() => { S.pfSaved = null; }); }, 2500);
  }
  function pbResults(rows, sum) {
    const info = sum.pullback || {}, minMonths = info.months || 3;
    const week = sum.frame === "week";                  // 2.126: the chart this scan read
    const P = pbState();
    pbKeep(minMonths);
    let g = P.group;
    const box = (checked, text, on) => { const i = h("input", { type: "checkbox", checked: checked }); i.addEventListener("change", () => { on(i.checked); renderResults(); }); return h("label", { class: "small" }, i, " " + text); };
    const sel = (opts, value, on) => { const e = h("select", {}, opts.map(([v, l]) => h("option", { value: v, text: l, selected: String(v) === String(value) }))); e.addEventListener("change", () => { on(e.value); renderResults(); }); return e; };
    const lq = info.liquidity || {};
    const fmOff = week && weeklyScan() && !S.viewing;    // 2.128: a weekly scan of a version before still carried the formulas' daily signals
    const fmRows = fmOff ? [] : rows.filter((r) => r.group === "formula");
    const groupsHere = PB_GROUPS.concat(!fmOff && (fmRows.length || (sum.formulas || []).length) ? [["formula", "איתותי הנוסחאות של מנוע הגילוי"]] : []);
    if (g === "formula" && groupsHere.length === PB_GROUPS.length) { P.group = "long"; g = "long"; }
    const counts = Object.fromEntries(groupsHere.map(([k]) => [k, k === "formula" ? fmRows.length : rows.filter((r) => (r.group || "long") === k && pbPass(r, P, minMonths)).length]));
    const SHORT_NAMES = { long: "קנייה", short: "שורט", base: "דשדוש", formula: "נוסחאות" };
    const tabs = h("div", { class: "gseg", role: "tablist" }, groupsHere.map(([k, label]) => {
      const a = h("button", { type: "button", role: "tab", title: label, class: g === k ? "on" : "", "aria-selected": g === k ? "true" : "false" },
        h("span", { text: SHORT_NAMES[k] }), h("span", { class: "n num", text: String(counts[k]) }));
      a.addEventListener("click", () => { P.group = k; renderResults(); });
      return a;
    }));
    // the formulas' signals have no filters of the correction: every signal of an active formula is shown
    if (g === "formula") return { tabs, panel: h("div", { class: "pbfilters" }, h("p", { class: "hint", text: "לאיתותי הנוסחאות אין סינון כאן: כל איתות של נוסחה פעילה מוצג." })),
      sec: fmSection(fmRows), active: 0 };
    const capIn = h("input", { type: "number", min: 0, step: 100, value: P.capMin || "", placeholder: "בלי", style: "width:110px" });
    capIn.addEventListener("change", () => { P.capMin = Math.max(0, Number(capIn.value) || 0); renderResults(); });
    const floorUs = engineFloor("US") / 1e6, floorTa = engineFloor("TA") / 1e6;
    const common = h("div", { class: "actions" },
      box(P.bigOnly, "רק חברות גדולות: שווי שוק מעל $" + fmtBig(floorUs * 1e6) + " בארה״ב / ₪" + fmtBig(floorTa * 1e6) + " בת״א (משנים בהגדרות)", (v) => { P.bigOnly = v; }),
      h("label", { class: "small" }, "שווי שוק מעל ", capIn, " מיליון $"),
      box(P.newsOnly, "רק מניות עם חדשות טובות ב-" + ((S.news || {}).days || 7) + " הימים האחרונים (ארה״ב)", (v) => { P.newsOnly = v; }),
      allActiveRules().length ? box(P.ruleFails, "הצג גם מניות שלא עוברות את האסטרטגיה והמסננים שלי", (v) => { P.ruleFails = v; }) : null,
      box(P.liquid, "נזילות: מחזור יומי של $" + fmtBig(lq.min_turnover_us || 4000000) + " בארה״ב / ₪" + fmtBig(lq.min_turnover_ta || 400000) + " בת״א לפחות", (v) => { P.liquid = v; }),
      h("label", { class: "small" }, "גרפים: ", modeSwitch(chartMode(), (m) => { setChartMode(m); renderResults(); })));
    let groupBox;
    if (g === "base") {
      const Q = P.base;
      groupBox = h("div", {},
        h("p", { class: "hint", text: "מניות שזזות הצידה יותר מחודש: השיא הגבוה ביותר של השנה האחרונה נקבע לפני חודש לפחות ושום " + unitsOf(week, true) + " לא עבר אותו מאז, והשפל הנמוך ביותר מאז היה בחצי הראשון של התקופה, כלומר בחצי השני המניה לא עשתה שפל חדש ולא ממשיכה לרדת. בלי הגבלת עומק. רק מניות נזילות נשמרות בקבוצה הזו." }),
        h("div", { class: "fields" },
          h("label", {}, "אורך הדשדוש, לפחות: ", sel([[21, "חודש"], [42, "חודשיים"], [63, "3 חודשים"], [126, "חצי שנה"]], Q.minDays, (v) => { Q.minDays = +v; })),
          h("label", {}, "עומק, עד: ", sel([[0, "בלי הגבלה"], [10, "10%"], [20, "20%"], [30, "30%"], [50, "50%"]], Q.maxDepth, (v) => { Q.maxDepth = +v; }))));
    } else {
      const Q = P[g], up = g === "long";
      const engBox = h("div", { class: "engpick" },
        h("p", { class: "small" }, h("b", { text: "מנועים להצגה ביחד: " }), h("span", { class: "muted", text: "אפשר לסמן כמה מנועים, והתוצאות יחולקו לפי המנוע שמצא כל מניה." })),
        h("div", { class: "actions" }, ...enginesOf(g).filter((e) => e !== "spike" || sum.spike).map((e) => box(P.engines[e], ENGINE_NAME[g][e], (v) => { P.engines[e] = v; }))),
        P.engines.breakout ? h("label", { class: "small" }, (up ? "פריצה: " : "שבירה: ") + unitsOf(week) + " מעבר לקו, עד ",
          sel(week ? [[1, "שבוע אחד"], [2, "שבועיים"], [3, "3 שבועות"]] : [[1, "יום אחד (עסקה קצרה)"], [2, "יומיים (אישור)"], [3, "3 ימים"]], P.daysAbove, (v) => { P.daysAbove = +v; })) : null);
      groupBox = h("div", {}, engBox,
        h("h4", { class: "small", text: "המסננים של המנוע \"תיקון וחזרה\"" }),
        // 2.119: what his strategy already asks of a stock before this screen's filters
        myRules(g).some((r) => r.active !== false && r.kind !== "exit") && !P.ruleFails
          ? h("div", { class: "small" }, h("b", { text: "האסטרטגיה שלך כבר דורשת:" }), h("ul", { class: "truth" }, ...myRules(g).filter((r) => r.active !== false && r.kind !== "exit").map((r) => h("li", { text: r.label }))),
            h("span", { class: "muted", text: "משנים ב\"מסננים\", במנוע תיקון וחזרה. החלון הזה מסנן רק את התצוגה." })) : null,
        h("p", { class: "hint", text: (up
          ? (week ? "מגמת עלייה בגרף השבועי, תיקון כלפי מטה של שבועות, וחזרה לעלייה השבוע." : "מגמת עלייה בגרף החודשי, תיקון כלפי מטה בגרף היומי, וחזרה לעלייה היום.")
          : "ההפך המדויק: " + (week ? "מגמת ירידה בגרף השבועי, תיקון כלפי מעלה של שבועות, והשבוע" : "מגמת ירידה בגרף החודשי, תיקון כלפי מעלה בגרף היומי, והיום") +
            " חזרה למטה בנר אדום חזק, בנר אדום בולע או בשני נרות אדומים. עסקת שורט: מכירה בחסר, סטופ מעל שיא התיקון, יעד 1:1. בשורט ההפסד יכול לגדול גם מעבר לסטופ בפער פתיחה, וצריך חשבון שמאפשר מכירה בחסר.") }),
        h("div", { class: "fields" },
          week ? h("label", {}, "1. " + (up ? "מגמת עלייה" : "מגמת ירידה") + " בגרף השבועי: ", sel([["any", "חובה"], ["off", "בלי תנאי"]], Q.month === "off" ? "off" : "any", (v) => { Q.month = v; }))
            : h("label", {}, "1. " + (up ? "מגמת עלייה" : "מגמת ירידה") + " בגרף החודשי: ", sel(PB_MONTH[g], Q.month, (v) => { Q.month = v; })),
          h("label", {}, "2. מצב: ", sel([["rebound", (up ? "חזרה לעלייה " : "חזרה לירידה ") + (week ? "השבוע" : "היום") + (up ? " (קנייה)" : " (שורט)")], ["early", "בתחילת תיקון: התחיל ב" + (week ? "שבועיים" : "יומיים") + " האחרונים"], ["correcting", "באמצע תיקון (כל אורך)"], ["all", "הכל"]], Q.state, (v) => { Q.state = v; })),
          h("label", {}, (week ? "שבועות" : "ימי") + " תיקון, לפחות: ", sel([1, 2, 3, 4, 5].map((n) => [n, String(n)]), Q.minDays, (v) => { Q.minDays = +v; })),
          h("label", {}, "עומק באחוזים, עד: ", sel([[0, "בלי הגבלה"], [5, "5%"], [7, "7%"], [10, "10%"], [15, "15%"]], Q.maxDepth, (v) => { Q.maxDepth = +v; }))),
        Q.maxDepth ? h("p", { class: "hint", text: "הבחירה כאן מסתירה מהתצוגה תיקונים של יותר מ-" + Q.maxDepth + "%. את הגבול של התיקון עצמו קובע פיבונאצ'י, במסך \"מסננים\"." }) : null,
        h("div", { class: "actions" }, h("span", { class: "small", text: "4. נר החזרה: " }),
          ...Object.keys(PB_REBOUND[g]).map((k) => box(Q.rebound[k], PB_REBOUND[g][k], (v) => { Q.rebound[k] = v; }))),
        h("div", { class: "actions" },
          box(!!Q.rebound.swallow, PB_SWALLOW[g], (v) => { Q.rebound.swallow = v; }),
          Q.rebound.swallow ? h("label", { class: "small" }, "נפח הנר שנבלע, לפחות: ", sel(SWALLOW_VOLS, Q.swallowVol || 1, (v) => { Q.swallowVol = +v; }), h("span", { class: "muted", text: " מהממוצע של 20 ה" + unitsOf(week) + " שלפניו" })) : null),
        Q.rebound.swallow && ["big", "engulf", "two_small"].some((k) => Q.rebound[k])
          ? h("p", { class: "hint", text: "מוצגות גם מניות עם סוגי הנרות האחרים שסימנת. כדי לראות רק בליעה עם נפח, הסר את הסימון מהשלושה שמעל." }) : null,
        h("div", { class: "actions" },
          box(Q.doji, "3. רק תיקון שהתחיל אחרי נר דוג'י", (v) => { Q.doji = v; }),
          box(Q.kept, up ? "רק תיקון שלא מחק את כל העלייה של 3 החודשים" : "רק תיקון שלא מחק את כל הירידה של 3 החודשים", (v) => { Q.kept = v; })));
    }
    const panel = h("div", { class: "pbfilters" }, common, groupBox,
      h("details", { class: "more" }, h("summary", { text: "מה המונחים אומרים?" }), h("p", { class: "muted small", text: (week ? "כל נר כאן הוא שבוע שלם, והשבוע הנוכחי נספר כמו שהוא עד הסגירה האחרונה. " : "") + "נר עם גוף גדול: גוף פי 1.5 לפחות מהממוצע של 20 ה" + unitsOf(week) + " הקודמים, וסגירה ברבע הקיצוני של הנר. נר בולע: הגוף שלו מכסה את הנר ההפוך שלפניו. שני נרות: הראשון עם גוף קטן מהממוצע. בליעה עם נפח: נר עם גוף גדול שהגוף שלו מכסה את הנר ההפוך שלפניו, או שני נרות שביחד מכסים אותו, כשבנר שנבלע נסחרו לפחות פי X מהממוצע של 20 ה" + unitsOf(week) + " שלפניו. דוג'י: גוף של 10% מהטווח או פחות. " + (week ? "" : "חודש נספר רק כשהוא הסתיים. ") + "שווי שוק: בת״א המספר בשקלים (המסנן ממיר לפי 3.6 ש״ח לדולר); מניה בלי נתון שווי לא עוברת את המסנן." })));
    const shown = rows.filter((r) => (r.group || "long") === g && pbPass(r, P, minMonths));
    const rank = (r) => { const b = r.pb || {}; return b.state === "rebound" || b.state === "signal" ? 0 : b.early ? 1 : 2; };
    const sc = (r) => (r.overall || {}).score || 0;
    // 2.99, user 2026-12-17 (voice): "always order the stocks by quality: a stock with a high score whose price is
    // moving right now the trade's way at the top of its group, long in long, short in short; stocks with warnings at
    // the end, so the first ones are always the best and it goes down to the worst". Ordering only, nothing is hidden.
    // Each long or short group is sorted by: the live state (moving the trade's way; no live reading yet or no trade;
    // only one sign against; against; past the stop; off the list after two days, when shown), then the score, then
    // how far today's price moved the trade's way. The list is drawn again with each price refresh (every half
    // minute while the market trades), so the order follows the price.
    const q = g === "base" ? null : liveOrder(g);
    shown.sort((a, b) => g === "base" ? (sc(b) - sc(a) || b.pb.days - a.pb.days)
      : (q.tier(a) - q.tier(b) || sc(b) - sc(a) || q.move(b) - q.move(a) || rank(a) - rank(b) || (b.turnover || 0) - (a.turnover || 0)));
    const last60 = "60 " + unitsOf(week);
    const heads = g === "base" ? ["סימול", "אורך הדשדוש", "עומק", "עד השיא", "שווי שוק", last60]
      : ["סימול", "מצב", week ? "מגמה בגרף השבועי" : "גרף חודשי (חודשים ברצף)", "תיקון", "דוג'י", "נר החזרה", g === "long" ? "כניסה / סטופ / יעד" : "מכירה / סטופ / יעד", "שווי שוק", last60];
    // 2.126: the trend cell: the weekly trend of a weekly row, the three monthly readings of a daily one
    const trendCell = (r) => { const b = r.pb || {}, mo = b.monthly || {}, names = PB_MONTH_SHORT[g];
      if (engineOf(r) === "spike") return h("div", { class: "small" }, num("−" + fmtNum(b.under200_pct, 1) + "%"), " מממוצע 200");
      if (isWeek(r)) return h("div", { class: "small " + (b.trend ? "" : "muted"), text: b.trend ? (g === "long" ? "עולה" : "יורדת") : "לא ברורה" });
      return ["green", "closes", "hhhl"].map((k) => h("div", { class: "small " + ((mo[k] || 0) >= minMonths ? "" : "muted") }, names[k] + ": ", num(String(mo[k] || 0)))); };
    const tableOf = (rowsIn) => {
    const jump = rowsIn.length && rowsIn.every((r) => engineOf(r) === "spike");       // 2.126: read on days in a scan of weeks too
    const names = !jump ? heads : heads.map((t) => (t === "60 שבועות" ? "60 ימים" : t.startsWith("מגמה בגרף") || t.startsWith("גרף חודשי") ? "מתחת לממוצע 200" : t === "מכירה / סטופ / יעד" ? "מכירה / סטופ / יציאה" : t));
    const table = h("table", { class: "rows" }, h("thead", {}, h("tr", {}, names.map((t) => h("th", { scope: "col", text: t })))));
    const body = h("tbody", {});
    for (const r of rowsIn) {
      const b = r.pb || {}, p = r.plan, key = r.symbol + ":" + g + ":" + engineOf(r);
      const symCell = h("td", { class: "sym" }, selBox("res", r.symbol, r.symbol), h("span", { class: "tick ltr", text: shownSymbol(r) }),
        r.market === "TA" ? h("span", { class: "tag", text: "ת״א" }) : null,
        ...(r.indices || []).map((id) => h("span", { class: "tag idx idx-" + id, text: INDEX_LABELS[id] || id })),
        r.is_new ? h("span", { class: "tag new", text: "חדש" }) : null,
        g === "short" ? h("span", { class: "tag earn", text: "שורט" }) : null,
        overallBadge(r),
        hotChip(r),
        g !== "base" ? nearTag(r) : null,
        mktTag(r),
        ...newsTags(r),
        r.name ? h("span", { class: "name", text: r.name }) : null, stockMeta(r, "block"),
        g === "base" || S.open.has(key) ? null : warnEl(r));
      let cells;
      if (g === "base") {
        cells = [symCell, h("td", {}, num(String(b.days)), (isWeek(r) ? " שבועות" : " ימי מסחר") + (b.capped ? " ויותר" : ""), h("div", { class: "muted small", text: "מאז " + fmtDate(b.top_date, true) })),
          h("td", {}, num(fmtNum(b.depth_pct, 1) + "%")),
          h("td", {}, num("+" + fmtNum(b.to_top_pct, 1) + "%"), h("div", { class: "muted small" }, num(fmtPrice(b.high, r.market)))),
          h("td", {}, num(capText(r))), h("td", { class: "c-spark" }, sparkOf(r))];
      } else if (engineOf(r) !== "pullback") {
        const jump = engineOf(r) === "spike";
        cells = [symCell, h("td", {}, h("div", { text: ENGINE_NAME[g][engineOf(r)] }), engineDays(r)), h("td", {}, trendCell(r)),
          jump ? h("td", { text: "–" }) : h("td", {}, h("span", { class: "muted small", text: g === "long" ? (engineOf(r) === "bounce" ? "קו תמיכה " : "קו התנגדות ") : (engineOf(r) === "bounce" ? "קו התנגדות " : "קו תמיכה ") }), num(fmtPrice(b.level, r.market)),
            b.beyond_pct !== null && b.beyond_pct !== undefined ? h("div", { class: "muted small" }, "מרחק מהקו ", num(fmtNum(Math.abs(b.beyond_pct), 1) + "%")) : null),
          h("td", { text: "–" }), h("td", { text: "–" }),
          h("td", { class: "c-plan" }, p ? [num(fmtPrice(jump ? p.limit : p.entry, r.market)), " / ", h("span", { class: "neg num", text: fmtPrice(p.stop, r.market) }), " / ", p.exit_ma ? h("span", { class: "small", text: "ממוצע " + p.exit_ma }) : num(fmtPrice(p.target, r.market)),
            h("div", { class: "muted small", text: (jump ? "רק גבוה ב-" + fmtNum(p.over_pct, 1) + "%, רק למחרת · " : "") + "סיכון " + fmtNum(p.risk_pct, 1) + "%" })] : h("span", { class: "muted", text: "עוד אין עסקה" })),
          h("td", {}, num(capText(r))), h("td", { class: "c-spark" }, sparkOf(r))];
      } else {
        const state = b.state === "rebound" ? (g === "long" ? "חזרה לעלייה" : "חזרה לירידה") + (b.confirmed ? " + אישור" : "")
          : b.rebound_wait ? "ממתינה לנר אישור" : b.early ? "בתחילת תיקון" : "באמצע תיקון";
        cells = [symCell, h("td", { text: state }), h("td", {}, trendCell(r)),
          h("td", {}, num(String(b.down_days)), (isWeek(r) ? " שבועות " : " ימי ") + (g === "long" ? "ירידה" : "עלייה"), h("div", { class: "muted small" }, "עומק ", num(fmtNum(b.depth_pct, 1) + "%")),
            fibOf(r) && fibRead(b.fib, g).tag ? h("div", { class: "small" }, fibShort(b.fib, g))
              : b.erased_pct !== null && b.erased_pct !== undefined ? h("div", { class: "muted small" + (b.erased_pct >= 100 ? " neg" : "") }, "מחק ", num(fmtNum(b.erased_pct, 0) + "%"), g === "long" ? " מהעלייה" : " מהירידה") : null),
          h("td", { text: b.doji ? "כן" : "–" }),
          h("td", { text: returnText(b, g) }),
          h("td", { class: "c-plan" }, p ? [num(fmtPrice(p.entry, r.market)), " / ", h("span", { class: "neg num", text: fmtPrice(p.stop, r.market) }), " / ", p.exit_ma ? h("span", { class: "small", text: "ממוצע " + p.exit_ma }) : num(fmtPrice(p.target, r.market)),
            h("div", { class: "muted small", text: "סיכון " + fmtNum(p.risk_pct, 1) + "%" })] : h("span", { class: "muted", text: "עוד אין עסקה" })),
          h("td", {}, num(capText(r))), h("td", { class: "c-spark" }, sparkOf(r))];
      }
      const tr = h("tr", { class: "row" + (S.open.has(key) ? " open" : ""), tabindex: "0" }, ...cells);
      const toggle = () => { if (S.open.has(key)) S.open.delete(key); else S.open.add(key); renderResults(); };
      tr.addEventListener("click", toggle);
      tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(); } });
      body.append(tr);
      if (S.open.has(key)) body.append(h("tr", { class: "detail" }, h("td", { colspan: String(heads.length) }, pbDetail(r))));
    }
    table.append(body);
    return table;
    };
    const all = rows.filter((r) => (r.group || "long") === g).length;
    // 2.79: the results split by the engine that found each stock (in sideways: by where it stands in its range)
    const parts = g === "base" ? BASE_PARTS.map(([k, label]) => [label, shown.filter((r) => basePart(r) === k), ""])
      : enginesOf(g).filter((e) => P.engines[e]).map((e) => [ENGINE_NAME[g][e], shown.filter((r) => engineOf(r) === e), engineHint(g, e, week, !info.fib), e]);
    const list = h("div", { class: "engparts" }, parts.filter(([, rs]) => rs.length).map(([label, rs, hint, eng]) => h("div", { class: "engpart", "data-eng": eng || null },
      h("h3", { class: "enghead", "data-help": "res-engines", "data-say": label + ": " + rs.length + " מניות שהמנוע הזה מצא" + (hint ? ". " + hint : ".") + " כל מנוע מביא רשימה משלו, ומניה שכמה מנועים מצאו מופיעה בכל אחד מהם, עם ציון כולל גבוה יותר." }, label, " ", h("span", { class: "n num", text: String(rs.length) })),
      hint ? h("p", { class: "muted small", text: hint }) : null,
      mktCard(rs),
      window.innerWidth <= 640 || resView() === "cards" ? pbCards(rs, g, minMonths) : tableOf(rs))));
    const RT = resultsSel(S.run, shown);
    const sec = h("section", { class: "tier pblist", "data-tier": g === "long" ? "1" : g === "short" ? "3" : "2" },
      h("div", { class: "listhead muted small" }, shown.length ? [RT.head, " · "] : "", num(String(shown.length)), " מתוך ", num(String(all)), " מניות בקבוצה",
        g !== "base" && shown.length > 1 ? h("span", { "data-help": "res-order", text: " · מסודרות מהטובה לחלשה: מחיר בכיוון העסקה וציון גבוה קודם, אזהרות בסוף" }) : null), RT.bar,
      g === "short" ? spikeCard(sum, shown.some((r) => engineOf(r) === "spike")) : null,
      shown.length ? list : h("div", { class: "empty", text: "אין מניות שעונות על כל המסננים שבחרת. פתח \"סינון\" ונסה להוריד אחד מהם." +
        (S.goneN && !S.showGone ? (week ? " חלק מהעסקאות ירדו מהרשימה כי המניה הולכת נגדן, או שהזמן שלהן עבר (השורה שמעל)." : " חלק מהעסקאות ירדו מהרשימה כי המניה הולכת נגדן כבר יומיים (השורה שמעל).") : "") }));
    return { tabs, panel, sec, active: pbActiveCount(P, g) };
  }
  // 2.126: what the engine that sells a jump saw in this scan - how broad today's jump of the weak stocks is, and why there
  // are no trades on most days. Only when the engine is on (the scan then writes it in its summary).
  function spikeCard(sum, listed) {
    const s = sum.spike;
    if (!s) return null;
    const pct = (v) => fmtNum(v, v % 1 ? 1 : 0) + "%", n = s.trades || 0;
    const seen = [num(fmtNum(s.share, 1) + "%"), " מהמניות הסחירות בארה״ב (", num(String(s.found)), " מתוך ", num(fmtNum(s.traded, 0)), ") הן מניות חלשות שזינקו. צריך לפחות ", num(pct(s.need)), "."];
    const text = !s.known ? ["המנוע הזה צריך סריקה רחבה של מניות ארה״ב כדי לדעת כמה הזינוק רחב. נסרקו רק ", num(String(s.traded)), " מניות סחירות."]
      : s.open ? [h("b", { text: "היום יום זינוק רחב. " }), ...seen, n ? [" ", n === 1 ? "יש עסקה אחת" : ["יש ", num(String(n)), " עסקאות"], " ליום המסחר הבא. כל אחת נמכרת רק אם המחיר עולה עוד, בערך אחת מכל שש."] : " אין עסקה שעומדת בכל התנאים."]
      : [h("b", { text: "אין היום עסקאות. " }), ...seen, " ימים כאלה נדירים: 14 ב-2025 ו-30 ב-2026, ובימים אחרים אותן עסקאות נתנו בערך אפס."];
    const go = !listed ? null : h("button", { type: "button", class: "btn small", text: "לעסקאות האלה ↓", onclick: () => {
      const part = document.querySelector("#tab-results .engpart[data-eng=spike]");
      if (part) part.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" }); } });
    return h("div", { class: "spike-card" + (s.open ? " on" : ""), "data-help": "eng-spike" }, h("div", { class: "spike-t", text: ENGINE_NAME.short.spike }), h("p", {}, ...text.flat()), go);
  }
  // How many of the correction filters differ from their starting values (shown on the "filter" button).
  function pbActiveCount(P, g) {
    let n = (P.capMin > 0 ? 1 : 0) + (P.newsOnly ? 1 : 0) + (P.liquid ? 0 : 1) + (P.bigOnly ? 0 : 1) + enginesOf(g).filter((e) => !P.engines[e]).length;
    if (g === "base") return n + (P.base.minDays !== 21 ? 1 : 0) + (P.base.maxDepth ? 1 : 0);
    const Q = P[g];
    n += (runWeek() ? Q.month === "off" : Q.month !== "any") + (Q.state !== "rebound") + (Q.minDays !== 2) + (Q.maxDepth ? 1 : 0) + (Q.doji ? 1 : 0) + (Q.kept ? 1 : 0);
    n += ["big", "engulf", "two_small"].some((k) => !Q.rebound[k]) ? 1 : 0;       // 2.117: the swallow only adds stocks
    return n;
  }
  // 2.71: the signals of the discovery engine's formulas the person turned on (beside the strategy's own groups)
  function fmSection(rows) {
    const keyOf = (r) => r.symbol + ":fm:" + r.formula.id;
    const box = h("div", { class: "pcards" });
    for (const r of rows) {
      const p = r.plan, fm = r.formula, key = keyOf(r), open = S.open.has(key), short = fm.side === "short";
      const line = [h("span", {}, short ? "מכירה עד " : "קנייה עד ", num(fmtPrice(p.limit, r.market)))];
      if (p.exit_hold) line.push(h("span", { class: "up", text: (short ? "קנייה חזרה" : "מכירה") + " אחרי " + p.exit_hold + " ימים" }));
      else line.push(h("span", { class: "neg" }, "סטופ ", num(fmtPrice(p.stop, r.market))), h("span", { class: "up" }, "יעד ", num(fmtPrice(p.target, r.market))));
      const card = h("div", { class: "pcard" + (open ? " open" : "") },        // 2.110: the name is the button (WCAG: no control inside a control)
        h("div", { class: "pc-top" }, selBox("res", r.symbol, r.symbol),
          h("div", { class: "pc-name", tabindex: "0", role: "button", "aria-expanded": open ? "true" : "false" }, h("b", { class: "ltr pc-sym", text: shownSymbol(r) }), r.name ? h("span", { class: "muted", text: r.name }) : null, stockMeta(r)),
          h("span", { class: "chip go", text: short ? "שורט" : "קנייה" })),
        open ? null : warnEl(r),
        h("div", { class: "pc-line" }, ...line, r.chart ? h("span", { class: "pc-spark" }, sparkOf(r)) : null),
        h("div", { class: "pc-tags" }, h("span", { class: "tag", text: fm.label }), h("span", { class: "tag muted", text: fm.exit_label })));
      const toggle = (ev) => { if (ev.target.closest(".pc-body")) return; if (S.open.has(key)) S.open.delete(key); else S.open.add(key); renderResults(); };
      card.addEventListener("click", toggle);
      card.addEventListener("keydown", (ev) => { if ((ev.key === "Enter" || ev.key === " ") && ev.target.closest(".pc-name")) { ev.preventDefault(); toggle(ev); } });
      if (open) card.append(h("div", { class: "pc-body" }, fmDetail(r)));
      box.append(card);
    }
    const RT = resultsSel(S.run, rows);
    return h("section", { class: "tier pblist fmlist", "data-help": "fm-results" },
      h("div", { class: "listhead muted small" }, rows.length ? [RT.head, " · "] : "", num(String(rows.length)), " איתותים של הנוסחאות הפעילות היום"), RT.bar,
      rows.length ? box : h("div", { class: "empty", text: "אף נוסחה פעילה לא נתנה איתות היום. איתות הוא היום הראשון שבו כל התנאים של הנוסחה מתקיימים." }),
      h("p", { class: "muted small", text: "נוסחה מופעלת ומכובה במנוע הגילוי (בלשונית סימולטור). כל איתות נרשם בלוח התוצאות לחוד, לפי הנוסחה שנתנה אותו." }));
  }
  function fmDetail(r) {
    const fact = (label, value) => h("div", {}, h("span", { class: "muted", text: label }), h("b", {}, value));
    return h("div", { class: "pbdetail" },
      liveLine(r.symbol, r.market, { price: r.last_close, date: r.signal_date }, (tradeOf(r) || {}).side),
      warnEl(r),
      planBox(r),
      chartPanel(r, { compact: true }),
      h("div", { class: "tvbar" }, h("a", { class: "btn primary tvbtn", href: tvLink(r), target: "_blank", rel: "noopener", text: "TradingView" }), ...researchButtons(r)),
      h("div", { class: "facts-grid" },
        fact("מחזור יומי ממוצע", [num(fmtBig(r.turnover)), " ", r.market === "TA" ? "₪" : "$"]),
        r.sector_id ? fact("ענף", SECTOR_LABEL[r.sector_id] || r.sector_id) : null));
  }
  // The phone's list: one quiet card per stock - the name, where it stands, and the plan in one line.
  function pbCards(shown, g, minMonths) {
    const box = h("div", { class: "pcards" });
    for (const r of shown) {
      const b = r.pb || {}, p = r.plan, key = r.symbol + ":" + g + ":" + engineOf(r), open = S.open.has(key);
      const eng = g !== "base" && engineOf(r) !== "pullback";
      const higher = sellsHigher(p);
      const state = g === "base" ? "דשדוש " + b.days + " " + unitsOf(isWeek(r)) : eng ? (engineOf(r) === "breakout" ? (g === "long" ? "פרצה" : "נשברה") + " · " + daysWord(b.days_above, isWeek(r)) : engineOf(r) === "spike" ? "זינקה " + b.up_days + " ימים" : ENGINE_NAME[g][engineOf(r)])
        : b.state === "rebound" ? (g === "long" ? "חזרה לעלייה" : "חזרה לירידה") + (b.confirmed ? " + אישור" : "")
        : b.rebound_wait ? "ממתינה לנר אישור" : b.early ? "בתחילת תיקון" : "באמצע תיקון";
      const chipClass = g === "base" ? "" : (eng || b.state === "rebound") ? " go" : " wait";
      const tags = newsTags(r).slice(0, 2);
      if (hardFails(b).length) tags.unshift(h("span", { class: "tag earn", title: "לא עובר: " + hardFails(b).join(", "), text: "לא עובר מסנן" }));
      if (b.near_line && g !== "base") tags.unshift(nearTag(r));
      if (mktAgainst(r) && p) tags.unshift(mktTag(r));
      if (r.is_new) tags.unshift(h("span", { class: "tag new", text: "חדש" }));
      if (!p && r.plan_early && g === "short") tags.unshift(h("span", { class: "tag earn", text: "הצעת שורט 1:1" }));
      const fz = fibOf(r) && g !== "base" ? fibRead(b.fib, g) : null;
      if (fz && fz.tag) tags.push(h("span", { class: "tag fibtag " + fz.cls, "data-help": "fib", text: fz.tag }));
      const line = g === "base"
        ? [h("span", {}, "עומק ", num(fmtNum(b.depth_pct, 1) + "%")), h("span", {}, "עד השיא ", num("+" + fmtNum(b.to_top_pct, 1) + "%"))]
        : p ? [h("div", { class: "pc-plan" },
            h("div", { class: "pp", "data-help": "res-plan", "data-say": planSay(r, g, "entry") }, h("span", { class: "pp-l" }, ...(higher ? ["מכירה, ", num("+" + fmtNum(p.over_pct, 1) + "%")] : [g === "long" ? "כניסה" : "מכירה"])), h("b", { class: "num", text: fmtPrice(higher ? p.limit : p.entry, r.market) })),
            h("div", { class: "pp stop", "data-help": "res-plan", "data-say": planSay(r, g, "stop") }, h("span", { class: "pp-l", text: "סטופ" }), h("b", { class: "num", text: fmtPrice(p.stop, r.market) })),
            h("div", { class: "pp target", "data-help": "res-plan", "data-say": planSay(r, g, "target") }, h("span", { class: "pp-l", text: p.exit_ma ? "יציאה" : "יעד" }), h("b", { class: "num", text: p.exit_ma ? "ממוצע " + p.exit_ma : fmtPrice(p.target, r.market) })),
            p.risk_pct !== undefined && p.risk_pct !== null ? h("div", { class: "pp risk", "data-help": "res-plan", "data-say": planSay(r, g, "risk") }, h("span", { class: "pp-l", text: "סיכון" }), h("b", { class: "num", text: fmtNum(p.risk_pct, 1) + "%" })) : null)]
        : [h("span", {}, num(String(b.down_days)), (isWeek(r) ? " שבועות " : " ימי ") + (g === "long" ? "ירידה" : "עלייה")), h("span", {}, "עומק ", num(fmtNum(b.depth_pct, 1) + "%"))];
      const card = h("div", { class: "pcard" + (open ? " open" : "") },        // 2.110: the name is the button (WCAG: no control inside a control)
        h("div", { class: "pc-top" }, selBox("res", r.symbol, r.symbol),
          // 2.83, the user's phone: a long engine name squeezed the symbol under the tick box. The name now has the
          // whole row, and the engine's tag sits under it.
          // 2.105, user 2026-12-19: "in the results, shorten what can be, and keep what decides the trade open". A
          // closed card keeps the symbol, its state, hot, the score, the warning, the plan and the tags; the company's
          // name, its sector and its indexes come with the open card.
          h("div", { class: "pc-name", tabindex: "0", role: "button", "aria-expanded": open ? "true" : "false" }, h("b", { class: "ltr pc-sym", text: shownSymbol(r) }), open && r.name ? h("span", { class: "muted", text: r.name }) : null,
            h("span", { class: "chip pc-chip" + chipClass, text: state, "data-help": "res-chip", "data-say": chipSay(r, g, state) }), hotChip(r), open ? stockMeta(r) : null),
          scoreDot(r)),
        open || g === "base" ? null : warnEl(r),
        h("div", { class: "pc-line" }, ...line, r.chart ? h("span", { class: "pc-spark" }, sparkOf(r)) : null),
        tags.length ? h("div", { class: "pc-tags" }, ...tags) : null);
      const toggle = (ev) => { if (ev.target.closest(".pc-body")) return; if (S.open.has(key)) S.open.delete(key); else S.open.add(key); renderResults(); };
      card.addEventListener("click", toggle);
      card.addEventListener("keydown", (ev) => { if ((ev.key === "Enter" || ev.key === " ") && ev.target.closest(".pc-name")) { ev.preventDefault(); toggle(ev); } });
      if (open) card.append(h("div", { class: "pc-body" }, pbDetail(r)));
      box.append(card);
    }
    return box;
  }

  // ------------------------------------------------------- the one chart (2.19)
  // One chart per stock: hours, days, weeks, months or years; candles or a line; zoom with the wheel or the
  // range buttons, drag to move; every candle's exact numbers under the pointer; moving averages; the plan's
  // lines; lines the user draws (kept per stock in this browser). Candles are never smoothed or thinned: a
  // week, a month or a year is built from the daily candles exactly as a chart service builds it (first open,
  // highest high, lowest low, last close, total volume), and every candle on screen is one real period.
  const EX_FRAMES = [["hour", "שעתי"], ["day", "יומי"], ["week", "שבועי"], ["month", "חודשי"], ["year", "שנתי"]];
  const EX_RANGES = { hour: [["35", "שבוע"], ["140", "חודש"], ["420", "3 חודשים"], ["0", "הכל"]],
    day: [["22", "חודש"], ["66", "3 חודשים"], ["130", "חצי שנה"], ["252", "שנה"], ["756", "3 שנים"], ["0", "הכל"]],
    week: [["26", "חצי שנה"], ["52", "שנה"], ["156", "3 שנים"], ["260", "5 שנים"], ["0", "הכל"]],
    month: [["24", "שנתיים"], ["60", "5 שנים"], ["120", "10 שנים"], ["0", "הכל"]], year: [["0", "הכל"]] };
  const EX_DEFAULT = { hour: 140, day: 130, week: 104, month: 60, year: 0 };
  // 2.121, user 2026-12-22 ("make the chart exact and comfortable to review, in every aspect: price, candles"): on a phone
  // 1,600 daily candles stood on 280 points, six on each other. When a range holds more candles than can be told apart,
  // the same dates are shown in the next frame (weeks, months, years) - whole candles, built from the days; zooming in
  // brings the chosen frame back. The averages stay those of the chosen frame.
  const EX_CHAIN = { hour: ["hour"], day: ["day", "week", "month", "quarter", "year"], week: ["week", "month", "quarter", "year"], month: ["month", "quarter", "year"], year: ["year"] };
  const EX_PHONE = { hour: 70, day: 66, week: 104, month: 60, year: 0 };
  const EX_WORD = { hour: "שעתיים", day: "יומיים", week: "שבועיים", month: "חודשיים", quarter: "רבעוניים (שלושה חודשים לנר)", year: "שנתיים" };
  const EX_MONTHS = ["ינו׳", "פבר׳", "מרץ", "אפר׳", "מאי", "יוני", "יולי", "אוג׳", "ספט׳", "אוק׳", "נוב׳", "דצמ׳"];
  // 2.109, user 2026-12-19: "next to each average, the color of its line" - one color each, shared by the line, its
  // box and its value under the chart
  // 2.122, user 2026-12-22: "an average of 200, of 100, of 50 and of 20 for every stock on the chart, that can be marked and
  // unmarked, in different colors". The choice is kept, for every stock. The colors are the page's (--ma20...), and the longer
  // the average the thicker its line. The 5-day one belongs to the "back to the average" exit: it is there when asked for.
  const MA_DAYS = [20, 50, 100, 200];
  const maSwatch = (n) => h("span", { class: "ma-sw m" + n, "aria-hidden": "true" });
  function maChoice() {
    if (!S.chartMa) {
      let kept = null;
      try { kept = JSON.parse(localStorage.getItem("chartMa") || "null"); } catch (e) { kept = null; }
      S.chartMa = { 5: false, 20: true, 50: true, 100: true, 200: true };
      for (const n of [5].concat(MA_DAYS)) if (kept && typeof kept[n] === "boolean") S.chartMa[n] = kept[n];
    }
    return S.chartMa;
  }
  function setMaChoice(n, on) {
    maChoice()[n] = !!on;
    try { localStorage.setItem("chartMa", JSON.stringify(S.chartMa)); } catch (e) { /* lasts until the window closes */ }
  }
  const EX_DATA = {};                       // symbol + frame -> the server's answer, for this window's life
  const HELP_TOUCH = "התראת מחיר: \"🔔 הוסף התראה\", או לחיצה ארוכה על הגרף בגובה המחיר. גוררים את הקו מכל מקום בגרף (על ציר המחירים מימין: תזוזה עדינה), ושומרים בפס שלמטה (פותחים אותו למעלה ל-−/+ והקלדה). לשינוי או מחיקה: גע בקו ההתראה או גרור אותו. זום על המחיר: שתי אצבעות על המספרים מימין; נגיעה כפולה שם או \"⟲ אוטו\" מחזירה. אצבע אחת: הזזה לכל הכיוונים. שתי אצבעות: זום. נגיעה בנר: כל הנתונים שלו. לציור: פתח \"✎ ציור\", בחר כלי ולחץ על הגרף (קו מגמה: שתי לחיצות). \"⤢ מסך מלא\" משאיר רק את הגרף, ו\"⟳ לרוחב\" מסובב אותו גם כשהסיבוב בטלפון נעול. הכפתורים ‹ › שליד התאריך עוברים נר אחד אחורה או קדימה. פיבונאצ'י: התוכנה מודדת לבד מהשפל האחרון עד השיא האחרון (בירידה: מהשיא עד השפל). \"✎ עריכה\": נקודות, רמות, צבעים ומראה. אפשר גם לגעת באחת משתי הנקודות ואז לגרור אותה. \"⟲\" מחזיר את המדידה של התוכנה.";
  const HELP_MOUSE = "התראת מחיר: \"🔔 הוסף התראה\", או הצבע על המחיר ולחץ על ה-⊕ שליד הקו; אחר כך גוררים את הקו או מקלידים מחיר. לשינוי או מחיקה: לחץ על קו ההתראה או גרור אותו. גלגלת על המספרים מימין: זום על המחיר (לחיצה כפולה שם או \"⟲ אוטו\" מחזירה). גלגלת: זום. גרירה: הזזה. הצבע על נר כדי לראות את כל הנתונים שלו. לציור: פתח \"✎ ציור\", בחר כלי ולחץ על הגרף (קו מגמה: שתי לחיצות). ליד נר, הקו נצמד לפתיחה, לגבוה, לנמוך או לסגירה שלו. הקווים נשמרים לכל מניה ומופיעים בכל טווח זמן. הכפתורים ‹ › שליד התאריך עוברים נר אחד אחורה או קדימה. \"⤢ מסך מלא\" פורס את הגרף על כל המסך (Esc יוצא). פיבונאצ'י: התוכנה מודדת לבד מהשפל האחרון עד השיא האחרון (בירידה: מהשיא עד השפל). \"✎ עריכה\": נקודות, רמות, צבעים ומראה. אפשר גם לגרור אחת משתי הנקודות. \"⟲ אוטומטי\" מחזיר את המדידה של התוכנה.";
  function exGroup(rows, frame) {
    if (frame === "day" || frame === "hour") return rows.map((x) => ({ t: x[0], t2: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5], n: 1 }));
    // weeks run Sunday to Saturday: a US week (Mon-Fri) and a Tel Aviv week (Sun-Thu until 2026, Mon-Fri since)
    // each fall inside one of them
    const keyOf = (d) => {
      if (frame === "month") return d.slice(0, 7);
      if (frame === "quarter") return d.slice(0, 4) + "-" + Math.ceil(+d.slice(5, 7) / 3);
      if (frame === "year") return d.slice(0, 4);
      const dt = new Date(d + "T00:00:00Z");
      return new Date(dt.getTime() - dt.getUTCDay() * 86400000).toISOString().slice(0, 10);
    };
    const out = [];
    for (const x of rows) {
      const k = keyOf(x[0]), last = out[out.length - 1];
      if (last && last.k === k) { last.h = Math.max(last.h, x[2]); last.l = Math.min(last.l, x[3]); last.c = x[4]; last.v += x[5]; last.t2 = x[0]; last.n++; }
      else out.push({ k: k, t: x[0], t2: x[0], o: x[1], h: x[2], l: x[3], c: x[4], v: x[5], n: 1 });
    }
    return out;
  }
  function exLabel(b, frame) {
    if (frame === "hour") return fmtDate(b.t.slice(0, 10)) + " " + b.t.slice(11, 16);
    if (frame === "day") return fmtDate(b.t) + " (" + weekday(b.t) + ")";
    if (frame === "week") return "שבוע " + fmtDate(b.t, true) + " עד " + fmtDate(b.t2);
    if (frame === "month") return b.k.slice(5) + "/" + b.k.slice(0, 4);
    if (frame === "quarter") return "רבעון " + b.k.slice(5) + " של " + b.k.slice(0, 4);
    return b.k;
  }
  function loadDrawings(sym) { try { return JSON.parse(localStorage.getItem("draw:" + sym) || "[]"); } catch (e) { return (S.drawMem || {})[sym] || []; } }
  function saveDrawings(sym, list) {
    S.drawMem = S.drawMem || {}; S.drawMem[sym] = list;
    try { localStorage.setItem("draw:" + sym, JSON.stringify(list)); } catch (e) { /* kept until the window closes */ }
  }
  // 2.68, user 2026-12-14: Fibonacci "automatic, and can be moved". 2.122: on every stock. The two points start where the
  // program measured them (fibSet, in the chart); points set by hand are kept per stock.
  const fibAuto = (fb) => (fb && fb.from_date && fb.to_date ? { a: { t: fb.from_date, p: fb.from }, b: { t: fb.to_date, p: fb.to } } : null);
  const fibKey = (P) => P.a.t.slice(0, 10) + "|" + P.b.t.slice(0, 10);
  // 2.123: a ruler set by hand stays as it was set until "⟲" (before, the program's next measure took its place). The day's
  // open is kept with it: after a split the history is told in other prices, and the points go with it.
  function fibKept(sym) {
    try { return JSON.parse(localStorage.getItem("fibpts:" + sym) || "null"); } catch (e) { return (S.fibMem || {})[sym] || null; }
  }
  const openOf = (sym, t) => { const x = ((EX_DATA[sym + ":day"] || {}).rows || []).find((q) => q[0] === t.slice(0, 10)); return x ? x[1] : null; };
  function loadFibPts(sym, auto) {
    const kept = fibKept(sym);
    if (!kept || !kept.a || !kept.b || !(kept.a.p > 0) || !(kept.b.p > 0)) return null;
    if (kept.v !== 2) return auto && kept.auto === fibKey(auto) ? { a: kept.a, b: kept.b } : null;                 // dragged before 2.123
    const now = kept.o ? openOf(sym, kept.a.t) : null, k = now ? now / kept.o : 1, at = (q) => ({ t: q.t, p: Math.abs(k - 1) > 0.02 ? Math.round(q.p * k * 10000) / 10000 : q.p });
    return { a: at(kept.a), b: at(kept.b) };
  }
  function putFibPts(sym, v) {
    S.fibMem = S.fibMem || {}; S.fibMem[sym] = v;
    try { if (v) localStorage.setItem("fibpts:" + sym, JSON.stringify(v)); else localStorage.removeItem("fibpts:" + sym); } catch (e) { /* kept until the window closes */ }
  }
  const fibNotes = () => document.querySelectorAll(".fib-mine").forEach(fibMineSay);
  const saveFibPts = (sym, pts) => putFibPts(sym, pts ? { v: 2, a: pts.a, b: pts.b, o: openOf(sym, pts.a.t) } : null);
  // The bar a moment belongs to: the last bar that starts at or before it. Works across timeframes, so a line
  // drawn on days stands on the same dates in weeks or months.
  function barAt(bars, t) {
    let lo = 0, hi = bars.length - 1;
    if (!bars.length) return -1;
    if (t < bars[0].t) return 0;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (bars[mid].t <= t) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function chartPanel(r, opts) {
    opts = opts || {};
    const big = !!opts.big, mkId = marketOf(r.symbol);
    const foundOn = isWeek(r) ? "week" : "day";                  // the candles of the scan that found it: its row carries them
    const home = opensWeek(r) ? "week" : "day";                  // the chart that opens first (2.126; 2.128: weeks for every stock)
    const ma5on = !!(r.plan && r.plan.exit_ma === 5);
    const st = { frame: home, mode: chartMode(), ma: Object.assign({}, maChoice(), ma5on ? { 5: true } : {}, r.crossView ? { 50: true, 200: true } : {}), want: home, rows: [], by: {}, bars: [], i0: 0, i1: 0, n: 0, hover: -1, tool: null, pending: null, draw: loadDrawings(r.symbol), alerts: null, crossP: null, ed: null, yz: null };
    // 2.122: the ruler: its points as measured (fibAt), the ones in use (fibPts: those, or dragged by hand), and whether a tap
    // opened them to a finger (fibSel); fibSide: the trade it is asked for
    const fibSide = r.group === "long" || r.group === "short" ? r.group : r.plan ? (r.plan.side === "short" ? "short" : "long") : null;
    st.fibAt = st.fibPts = st.fibGone = null; st.fibSel = st.fibMine = false;
    let fibDrag = null, maKey = null;                            // maKey: the small chart's list of averages
    const maKeySay = () => { const on = MA_DAYS.concat(5).filter((n) => st.ma[n]).sort((a, b) => a - b); maKey.hidden = !on.length; maKey.replaceChildren("ממוצע ", ...on.map((n) => h("span", {}, maSwatch(n), num(String(n))))); };
    // 2.123: the chart on the whole screen (fs), turned sideways by the program (turn), the controls that are open there
    // (sheet), the ruler's editor (fibEd) and the points being marked on the chart (pick)
    st.fs = st.turn = false; st.sheet = st.fibEd = st.pick = null;
    // 2.124, user 2026-12-23 (a video: MIR, weeks): "there is a jump in the chart when I move it right and left, you see it mostly in
    // the price". Two things leapt: the price was fitted again, at once, with every candle that came in or went out, and the
    // chart moved a whole candle at a time. Now:
    // - the time on the screen is a place that may be inside a candle (v0) and a width in candles (vn); i0 to i1 are the
    //   candles that are seen, also in part. A finger holds a point of the chart (grab), and that point stays under it;
    // - what the drawing is measured by - the price's two ends, the volume's top, the width of the axis - is where the "camera"
    //   (cam) is. While the chart is moved it stays (held, holdRange), and wherever it has to go it glides (soft), never leaps
    st.v0 = st.vn = 0; st.grab = st.held = st.yzWas = null;
    const cam = {}, wordW = new Map();                           // wordW: how wide the words on the chart are, measured when it rests
    function win(v0, vn) {
      const N = st.bars.length, was = st.i0;
      st.vn = Math.min(N, vn); st.v0 = Math.max(0, Math.min(v0, N - st.vn));
      st.i0 = Math.floor(st.v0 + 1e-6); st.i1 = Math.min(N, Math.ceil(st.v0 + st.vn - 1e-6));
      if (st.hover >= 0) { st.hover += was - st.i0; if (st.hover < 0 || st.hover >= st.i1 - st.i0) st.hover = -1; }      // the chosen candle stays the chosen one
    }
    // the candle the numbers tell of: the chosen one, or the last one whose middle is on the screen
    const shownBar = () => (st.hover >= 0 && st.hover < st.n ? st.hover : Math.max(0, Math.min(st.n - 1, Math.floor(st.v0 + st.vn - 0.5 + 1e-6) - st.i0)));
    const hold = () => { if (cam.lo) st.held = { lo: cam.lo.v, hi: cam.hi.v, vol: cam.vol.v, r: cam.r.v }; };
    const grabAt = (px) => { hold(); st.grab = { at: st.v0 + (px - pad.l) / st.geo.slot, px: px }; };
    // the held point goes under the finger. At the end of the candles the finger slips on and holds the point it is on, so a finger
    // that turns back moves the chart at once
    function carry() {
      const g = st.grab, per = (W - pad.l - pad.r) / st.vn, v0 = g.at - (g.px - pad.l) / per;
      win(v0, st.vn);
      if (Math.abs(st.v0 - v0) > 1e-9) g.at = st.v0 + (g.px - pad.l) / per;
    }
    const letGo = () => { if (st.grab) { carry(); st.grab = null; soft(); } else if (owed) soft(); };
    let raf = 0, lastT = 0, fresh = false, owed = false;         // owed: a finger still holds the chart; when it leaves, everything is measured again
    // the next drawing is a frame of a movement (again: also what is written about the ruler may have changed)
    function soft(again) { fresh = fresh || !!again; if (!raf) raf = requestAnimationFrame(frameStep); }
    function frameStep(t) {
      raf = 0;
      if (!svg.isConnected) { lastT = 0; return; }
      const dt = lastT ? Math.min(0.05, Math.max(0.001, (t - lastT) / 1000)) : 1 / 60;
      lastT = t;
      if (paint(dt)) { soft(); return; }
      lastT = 0; owed = !!(st.grab || st.busy || fibDrag);
      if (!owed) paint(0);                                       // it came to rest
    }
    function draw() { if (raf) cancelAnimationFrame(raf); raf = lastT = 0; paint(0); }
    // the price as the exchange writes it: a US stock under a dollar in 4 digits, an agorot price with its fraction
    const f0 = priceFmt(r.market);
    const f = (v) => v === null || v === undefined || Number.isNaN(Number(v)) ? "–" : r.market === "TA"
      ? fmtNum(v, Math.abs(v - Math.round(v)) < 0.005 ? 0 : Math.abs(v * 10 - Math.round(v * 10)) < 0.05 ? 1 : 2) : Math.abs(v) < 1 ? fmtNum(v, 4) : f0(v);
    const info = h("div", { class: "ex-info" });
    const msg = h("div", { class: "muted small ex-msg" });
    const check = h("div", { class: "small ex-check" });
    // 2.121: the drawing has the real size of its place on the screen (a text of 12 is 12), measured, never assumed:
    // before, a row that stuck out of the screen made the page wider, and the chart was drawn for that width.
    const vw = () => document.documentElement.clientWidth || window.innerWidth;
    const phoneBig = big && vw() <= 900, touchy = vw() <= 900;
    let W = phoneBig ? Math.max(280, vw() - 12) : big ? Math.min(1160, Math.max(600, vw() - 90)) : Math.max(260, Math.min(1100, vw() - (touchy ? 48 : 120)));
    let H = big ? 460 : touchy ? 240 : 400;
    const pad = { l: 6, r: 62, t: 16 };
    let pb = 0, vt = 0, vb = 0;
    const lay = () => { vb = H - 24; vt = vb - Math.max(34, Math.round(H * (big ? 0.15 : 0.16))); pb = vt - 10; svg.setAttribute("viewBox", "0 0 " + W + " " + H); };
    const svg = s("svg", { class: "ex-svg", role: big ? "group" : "img", "aria-label": "גרף של " + shownSymbol(r) });
    lay();
    const place = h("div", { class: "ex-chart" }, svg);
    // the size of its place: the width it got, and (full screen) the height left under what stands above it
    function fitSize() {
      const w = Math.round(place.clientWidth);
      if (!(w > 0)) return;
      fitRanges(); fitMa(); fitFib();
      let hh = touchy ? Math.round(Math.min(280, Math.max(210, w * 0.68))) : Math.round(Math.min(440, w * 0.42));
      if (st.fs) {
        hh = place.clientHeight;
        if (hh < 40) return;                                    // no room yet (the keyboard is open, the sheet is being built)
      } else if (big) {
        const ov = place.closest(".ex-overlay"), top = place.getBoundingClientRect().top + (ov ? ov.scrollTop : 0) - (ov ? ov.getBoundingClientRect().top : 0);
        const side = window.innerWidth > window.innerHeight && window.innerHeight < 520;
        hh = side ? Math.max(200, window.innerHeight - 20) : Math.min(phoneBig ? 760 : 620, Math.max(phoneBig ? 320 : 360, window.innerHeight - top - (phoneBig ? 62 : 120)));      // 2.122: a phone's screen holds the chart with the buttons under it
      }
      hh = Math.round(hh);
      if (Math.abs(w - W) < 1 && Math.abs(hh - H) < (st.fs ? 1 : 3)) return;
      W = w; H = hh; lay(); refit(); draw();
    }
    const uid = Math.random().toString(36).slice(2, 9);
    const seg = (items, cur, on) => {
      const g = h("div", { class: "modeseg" }, items.map(([v, t]) => h("button", { type: "button", class: String(v) === String(cur) ? "on" : "", "data-v": v, text: t })));
      g.addEventListener("click", (ev) => { const v = ev.target.getAttribute && ev.target.getAttribute("data-v"); if (v === null || v === undefined) return;
        g.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === ev.target)); on(v); });
      return g;
    };
    const rangeBox = h("div", { class: "ex-ranges" });
    // how many candles can still be told apart
    const maxBars = () => Math.max(20, Math.floor((W - pad.l - pad.r) / (touchy ? 1.75 : 2)));
    // shows these dates, in the finest frame (from the chosen one up) whose candles can be told apart
    function view(t0, t1, keep) {
      const chain = EX_CHAIN[st.want], cap = maxBars() * (keep ? 0.85 : 1);
      let pick = null;
      for (const fr of chain) {
        const B = barsOf(fr);
        if (!B.length) continue;
        let i1 = B.length;
        while (i1 > 1 && B[i1 - 1].t > t1) i1--;
        let i0 = 0;
        while (i0 < i1 - 1 && B[i0].t2 < t0) i0++;
        pick = { fr: fr, B: B, i0: i0, i1: i1 };
        if (i1 - i0 <= (fr === st.frame ? maxBars() : cap)) break;
      }
      if (!pick) { win(0, 0); return; }
      if (keep && pick.fr === st.frame && st.vn <= maxBars()) return;      // the same candles: the window stays where it is
      if (pick.fr !== st.frame) { st.hover = -1; st.held = null; }
      st.frame = pick.fr; st.bars = pick.B;
      const wide = Math.min(pick.i1 - pick.i0, maxBars());                 // more than that only in the coarsest frame there is (hours)
      win(pick.i1 - wide, wide);
      const lit = frameSeg.querySelector('button[data-v="' + st.frame + '"]') ? st.frame : st.want;
      frameSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.getAttribute("data-v") === lit));
      autoNote.textContent = st.frame === st.want ? "" : "כדי שכל נר ייראה ברור, הטווח הזה מוצג בנרות " + EX_WORD[st.frame] + ". הממוצעים נשארים של נרות " + EX_WORD[st.want] + ". בזום פנימה חוזרים אליהם.";
      autoNote.hidden = st.frame === st.want;
    }
    function refit() {                                   // after a zoom or a new size: the same dates, in the right frame
      if (!st.bars.length || st.i1 <= st.i0) return false;
      const was = st.frame, a = st.bars[st.i0], z = st.bars[Math.min(st.bars.length, st.i1) - 1];
      const finer = EX_CHAIN[st.want].indexOf(st.frame) > 0;
      if (st.vn <= maxBars() && !finer) return false;
      view(a.t, z.t2, true);
      return was !== st.frame;
    }
    const barsOf = (fr) => (st.by[fr] = st.by[fr] || exGroup(st.rows, fr));
    const setRange = (n) => {
      const B = barsOf(st.want), N = B.length;
      st.yz = st.held = null; st.hover = -1;
      if (!N) { win(0, 0); draw(); return; }
      st.frame = st.want;
      view(B[n > 0 ? Math.max(0, N - n) : 0].t, B[N - 1].t2);
      draw();
    };
    const buildRanges = (cur) => { rangeBox.replaceChildren(seg(EX_RANGES[st.want].filter(([n]) => EX_CHAIN[st.want].length > 1 || st.want === "year" || (+n > 0 && +n <= maxBars())), String(cur), (v) => setRange(+v))); fitRanges(); };
    // a row of controls stays one row on a phone: its letters a little smaller when the phone's text is large, and only
    // when even that is not enough, its roomier form (class "two")
    function fitRow(el, least, over) {
      if (!phoneBig || !el || !el.clientWidth) return;
      const out = over || (() => el.scrollWidth > el.clientWidth + 0.5);
      el.classList.remove("two");
      let k = 1;
      do { el.style.setProperty("--fit", k.toFixed(2)); k -= 0.04; } while (out() && k >= least - 0.001);
      el.classList.toggle("two", out());
    }
    const fitRanges = () => fitRow(rangeBox.firstChild, 0.8);
    // 2.124: letters that became smaller for a long number stay so until the row has another width: they do not jump with every candle
    const fitMa = () => { st.maLong = Math.max(0, ...Object.keys(maChips).filter((n) => +n).map((n) => maChips[n].textContent.length)); fitRow(maBar, 0.8, () => [...maBar.children].some((c) => c.scrollWidth > c.clientWidth + 0.5)); };
    function fitFib() {
      fibEditBtn.textContent = "✎ עריכה"; fitRow(fibRow, 0.86);
      if (fibRow.classList.contains("two") && !fibEditBtn.hidden) { fibEditBtn.textContent = "✎"; fitRow(fibRow, 0.8); }
    }
    const autoNote = h("div", { class: "muted small ex-auto", hidden: true });
    // the averages and the ruler, right above the chart: a box to mark each, in its line's color, and its value at the
    // chosen candle (showInfo); the ruler's reading is of the correction now
    const maChips = {}, maBar = h("div", { class: "ma-bar", role: "group", "aria-label": "ממוצעים נעים על הגרף", "data-help": "chart-ma" });
    function buildMa() {
      for (const n in maChips) delete maChips[n];
      st.maLong = 0;                                             // other boxes: fitted anew
      const cap = h("span", { class: "ma-cap muted" }), list = (st.ma[5] || ma5on ? [5] : []).concat(MA_DAYS);
      maChips.cap = cap;
      maBar.style.setProperty("--n", list.length);
      maBar.replaceChildren(cap, ...list.map((n) => {
        const i = h("input", { type: "checkbox", checked: st.ma[n], "aria-label": "ממוצע " + n }), v = h("span", { class: "num ma-v", dir: "ltr" });
        i.addEventListener("change", () => { st.ma[n] = i.checked; setMaChoice(n, i.checked); if (n === 5) ma5tick.checked = i.checked; draw(); });
        maChips[n] = v;
        return h("label", { class: "ma-chip m" + n }, h("span", { class: "ma-top" }, i, h("b", { class: "num", text: String(n) })), v);
      }));
    }
    const ma5tick = h("input", { type: "checkbox", checked: st.ma[5] });
    ma5tick.addEventListener("change", () => { st.ma[5] = ma5tick.checked; setMaChoice(5, ma5tick.checked); buildMa(); draw(); });
    const ma5 = h("label", { class: "ma-chip m5 small", "data-help": "chart-ma" }, h("span", { class: "ma-top" }, ma5tick, h("span", { text: "ממוצע 5" })));
    const fibTick = h("input", { type: "checkbox", checked: fibLines() });
    fibTick.addEventListener("change", () => { setFibLines(fibTick.checked); st.fibSel = !!st.fibEd; stopPick(); if (fibTick.checked) fibInView(); draw(); });
    const fibReset = h("button", { type: "button", class: "btn sm fib-reset", text: "⟲ אוטומטי", hidden: true, title: "החזר את שתי הנקודות למדידה של התוכנה", "aria-label": "⟲ אוטומטי: שתי הנקודות חוזרות למדידה של התוכנה",
      onclick: () => { stopPick(); saveFibPts(r.symbol, null); if (!st.fibEd) st.fibSel = false; fibSet(); draw(); feChanged(); } });
    const fibEditBtn = h("button", { type: "button", class: "btn sm fib-edit", "data-help": "fib-edit", text: "✎ עריכה", title: "עריכת הפיבונאצ'י: נקודות, רמות, צבעים ומראה", "aria-label": "✎ עריכה של הפיבונאצ'י", onclick: () => openFib() });
    const fibSay = h("span", { class: "fib-say" });
    const fibRow = h("div", { class: "fib-row", "data-help": "fib" }, h("label", { class: "ma-chip fib" }, h("span", { class: "ma-top" }, fibTick, h("b", { text: "פיבונאצ'י" }))), fibSay, big ? fibEditBtn : null, fibReset);
    // 2.123, user 2026-12-23: "an option to open the chart on a full screen". Only the chart, on all of the screen: over it one
    // line of the stock and the buttons, and the numbers of the chosen candle, the averages and the ruler; under it (beside it,
    // when the screen is wide) one row of tools. A tool's controls are the same ones of the usual view, lent while it is open.
    const fsPrice = h("span", { class: "fs-price" }), fsNums = h("div", { class: "fs-row" }), fsMa = h("div", { class: "fs-row" }), fsFib = h("div", { class: "fs-row" });
    const turnBtn = h("button", { type: "button", class: "btn sm fs-turn", text: "⟳ לרוחב", onclick: () => setTurn(!st.turn) });
    const fsOne = h("div", { class: "fs-one" }, fsNums, fsFib);
    const fsTop = h("div", { class: "fs-top" }, h("div", { class: "fs-id" }, h("b", { class: "ltr", text: shownSymbol(r) }), fsPrice), h("div", { class: "fs-line" }, fsOne, fsMa),
      h("div", { class: "fs-btns" }, turnBtn, h("button", { type: "button", class: "btn sm fs-exit", text: "✕", title: "יציאה ממסך מלא", "aria-label": "יציאה ממסך מלא", onclick: () => setFs(false) })));
    const fsSheet = h("div", { class: "fs-sheet", hidden: true });
    const FS_TOOLS = [["time", "טווח"], ["ma", "ממוצעים"], ["fib", "פיבונאצ'י"], ["alert", "התראה"], ["draw", "ציור"]];
    const fsTools = h("div", { class: "fs-tools", role: "toolbar", "aria-label": "כלי הגרף" }, FS_TOOLS.map(([k, t]) => h("button", { type: "button", "data-k": k, text: t, onclick: () => (k === "alert" ? openEditor(st.crossP !== null ? st.crossP : nowPrice(), null) : k === "fib" ? openFib() : openTool(st.sheet === k ? null : k)) })));
    // 2.126: the server's rulers of this stock, measured on the candles of the scan that found it (weekly or daily)
    const rulers = () => { const F = (EX_DATA[r.symbol + ":day"] || {}).fib; return F && home === "week" && F.week ? F.week : F; };
    // where the ruler stands: on the move the scan measured for this trade, until a newer one corrects (or, for a stock
    // that was still correcting, until its correction ended in a new high or low); then, and for a stock without a trade,
    // on the chart's own last move (the server measures both the same way, pullback.ruler). While that move still runs,
    // its end goes on with the live price.
    function fibSet() {
      const all = rulers(), own = fibOf(r), pick = all && (fibSide ? all[fibSide] : all.any);
      const now = pick && pick.from_date ? pick : all && all.any && all.any.from_date ? all.any : null;
      let fb = now;
      if (own && own.from_date) {
        const x = st.want !== "hour" ? st.rows.find((q) => q[0] === own.to_date) : null;               // the same prices as the scan's (a split since is not)
        const same = st.want === "hour" || (x && Math.abs((own.up ? x[2] : x[3]) / own.to - 1) < 0.03), seen = String(r.signal_date || "");
        const over = (r.pb || {}).state !== "rebound" && st.rows.some((q) => String(q[0]).slice(0, 10) > seen && (own.up ? q[2] > own.to : q[3] < own.to));
        if (same && !over && !(now && now.to_date > seen && now.pct >= 23.6)) fb = own;
      }
      st.fibGone = !fb && pick && pick.gone ? pick : null;
      st.fibAt = fibAuto(fb);
      if (fb && fb !== own) {
        const P = st.fibAt, up = P.b.p > P.a.p;
        for (let i = fibFrom(P); i < st.rows.length; i++) { const x = st.rows[i]; if (up ? x[2] > P.b.p : x[3] < P.b.p) P.b = { t: String(x[0]), p: up ? x[2] : x[3] }; }
      }
      const mine = loadFibPts(r.symbol, st.fibAt);
      st.fibMine = !!mine;
      st.fibPts = mine || (st.fibAt ? JSON.parse(JSON.stringify(st.fibAt)) : null);
    }
    // the first candle after the move's end
    function fibFrom(P) {
      const hours = st.want === "hour" && P.b.t.length > 10, cut = (t) => (hours ? String(t) : String(t).slice(0, 10)), end = hours ? P.b.t : P.b.t.slice(0, 10);
      let i = st.rows.length;
      while (i > 0 && cut(st.rows[i - 1][0]) > end) i--;
      return i;
    }
    // how far back the correction since went, on the points in use: up to the candle that passed the move's end
    function fibNow() {
      const P = st.fibPts;
      if (!P || P.a.p === P.b.p) return null;
      const up = P.b.p > P.a.p;
      let x = null;
      for (let i = fibFrom(P); i < st.rows.length; i++) {
        const q = st.rows[i];
        x = x === null ? (up ? q[3] : q[2]) : up ? Math.min(x, q[3]) : Math.max(x, q[2]);
        if (up ? q[2] > P.b.p : q[3] < P.b.p) break;
      }
      return { up: up, pct: x === null ? null : Math.max(0, 100 * (P.b.p - x) / (P.b.p - P.a.p)) };
    }
    // the candle a point of the ruler stands on; on the hours, that day's lowest (highest) one
    function fibBar(pt, low) {
      const B = st.bars, k = barAt(B, pt.t);
      if (st.frame !== "hour" || pt.t.length > 10) return k;
      let best = -1;
      for (let i = Math.max(0, k); i < B.length && B[i].t.slice(0, 10) <= pt.t; i++) {
        if (B[i].t.slice(0, 10) === pt.t && (best < 0 || (low ? B[i].l < B[best].l : B[i].h > B[best].h))) best = i;
      }
      return best < 0 ? k : best;
    }
    // the ruler starts on the screen, both points: a wider range when it takes one, never so wide that the candles close up
    function fibInView() {
      if (!st.fibPts || !fibLines() || !st.bars.length) return;
      const P = st.fibPts, k = fibBar(P.a, P.b.p > P.a.p), i0 = Math.max(0, k - 3);
      if (k >= 0 && k < st.i0 && st.i1 - i0 <= maxBars()) { st.hover = -1; win(i0, st.v0 + st.vn - i0); offRange(); }
    }
    function showFib() {
      sayFib();
      if (st.fibEd && st.fibEd.sync) st.fibEd.sync();
      const now = fibSay.textContent + fibReset.hidden + fibEditBtn.hidden;                    // measured again only when its words changed (every move of a finger draws)
      if (now !== st.fibSaid && !fibDrag) { st.fibSaid = now; fitFib(); }
    }
    function sayFib() {
      const on = fibLines();
      fibTick.checked = on;
      fibReset.hidden = !(big && on && st.fibMine);
      fibReset.textContent = touchy && !st.fibEd ? "⟲" : "⟲ אוטומטי";
      fibEditBtn.hidden = !!st.fibEd;
      fsFib.replaceChildren();
      if (!on) { fibSay.replaceChildren(); return; }
      const fb = st.fibPts ? fibNow() : st.fibGone;
      if (!fb) { fibSay.replaceChildren(h("span", { class: "muted small", text: st.rows.length ? "אין כאן מהלך למדוד" : "" })); return; }
      if (st.fibSel && !st.fibEd) { fibSay.replaceChildren(h("span", { class: "small", text: "גרור את הנקודות" })); return; }
      const z = fibRead(fb, fibSide), good = z.ok || z.fits, P = st.fibPts, d = (t) => fmtDate(t.slice(0, 10), true);
      fibSay.replaceChildren(...[h("b", { class: z.cls === "wait" ? "muted" : good ? "up" : "warnc", text: z.cell }), fibAgainst(fb, fibSide) && !st.fibEd ? h("b", { class: "warnc", text: "נגד השורט" }) : null,
        P ? h("span", { class: "fib-from muted small" }, fb.up ? "מהשפל " : "מהשיא ", num(f(P.a.p)), " (" + d(P.a.t) + ")" + (fb.up ? " עד השיא " : " עד השפל "), num(f(P.b.p)), " (" + d(P.b.t) + ")", st.fibMine ? ", סומן ביד" : "") : null].filter(Boolean));
      if (st.fs && phoneBig && !st.fibEd) fsFib.replaceChildren(maSwatch("fib"), h("span", { class: "muted fs-long", text: "פיבונאצ'י" + (st.fibMine ? " (ידני)" : "") }), h("b", { class: "fs-long " + (z.cls === "wait" ? "" : good ? "up" : "warnc"), text: z.cell }),
        h("b", { class: "fs-short " + (z.cls === "wait" ? "" : good ? "up" : "warnc"), text: fb.gone ? "לא עובר" : fb.pct === null ? "אין תיקון" : (good ? "✓\u00a0" : "✗\u00a0") + fmtNum(fb.pct, 1) + "%" }));
    }
    // drawing tools
    const toolBtns = h("div", { class: "modeseg" },
      h("button", { type: "button", "data-t": "trend", text: "╱ קו מגמה" }), h("button", { type: "button", "data-t": "hline", text: "― קו אופקי" }));
    const alertBtn = big ? h("button", { class: "btn sm alert-btn", type: "button", text: "🔔 הוסף התראה",
      onclick: () => openEditor(st.crossP !== null ? st.crossP : nowPrice(), null) }) : null;
    const setTool = (t) => { st.tool = st.tool === t ? null : t; st.pending = null; toolBtns.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.getAttribute("data-t") === st.tool)); svg.classList.toggle("drawing", !!st.tool); draw(); };
    toolBtns.addEventListener("click", (ev) => { const t = ev.target.getAttribute && ev.target.getAttribute("data-t"); if (t) setTool(t); });
    const undoBtn = h("button", { class: "btn sm", type: "button", text: "בטל קו אחרון", onclick: () => { st.draw.pop(); saveDrawings(r.symbol, st.draw); draw(); } });
    const clearBtn = h("button", { class: "btn sm", type: "button", text: "מחק את כל הקווים", onclick: () => { if (st.draw.length && confirm("למחוק את כל הקווים שציירת על " + shownSymbol(r) + "?")) { st.draw = []; saveDrawings(r.symbol, st.draw); draw(); } } });

    // 2.59, user: "creating the alert for a stock should be possible on the chart, in a very accessible way" (as in
    // TradingView: a + by the price under the finger). The alerts are the watch list's levels (one above, one below)
    // that the background price check follows (pricewatch.py).
    async function loadAlerts() {
      try {
        const items = (await api("/api/watch")).items || [];
        const it = items.find((i) => i.symbol === r.symbol);
        st.alerts = { above: it ? it.above : null, below: it ? it.below : null, sound: Object.assign({}, it && it.sound) };
      } catch (e) { st.alerts = { above: null, below: null, sound: {} }; }
      draw();
    }
    const nowPrice = () => { const q = chartQuote() || (st.rows.length ? null : S.quotes[r.symbol]); return q && q.price ? q.price : (st.bars.length ? st.bars[st.bars.length - 1].c : null); };
    // 2.61, user: "putting alerts on the chart is not so convenient - improve the touch and the precision, so it is
    // easier with the fingers". An editor: a line to drag from anywhere on the chart (on the price axis: in fine
    // steps), that snaps to the plan's and the pattern's levels; and a panel at the bottom with big -/+ (hold to
    // repeat), the price to type, its distance from the price now, quick levels, save / cancel / delete.
    async function writeLevels(next) {
      await api("/api/watch/add", { symbols: r.symbol });
      const sound = Object.assign({}, next.sound || (st.alerts || {}).sound);
      const res = await api("/api/watch/levels", { symbol: r.symbol, above: next.above || null, below: next.below || null, sound: sound });
      if (!res.ok) throw new Error(res.message || "");
      S.watch = res.items || null;
      const it = (res.items || []).find((i) => i.symbol === r.symbol);
      st.alerts = { above: next.above || null, below: next.below || null, sound: Object.assign({}, it ? it.sound : sound) };
    }
    const sideOf = (v) => { const cur = nowPrice(); return cur && v < cur ? "below" : "above"; };
    async function saveEditor() {
      const ed = st.ed;
      if (!ed || !(ed.price > 0)) return;
      const v = Number(brokerNumber(ed.price, r.market)), side = sideOf(v);
      const keep = Object.assign({ above: null, below: null }, st.alerts || {}), next = Object.assign({}, keep);
      next.sound = Object.assign({}, keep.sound);
      if (ed.from && ed.from !== side) { next[ed.from] = null; next.sound[ed.from] = false; }
      next[side] = v;
      next.sound[side] = !!ed.sound;
      const was = ed.from === side ? keep[side] : keep[side] ? keep[side] : null;
      try {
        await writeLevels(next);
        closeEditor();
        const on = ((S.state.settings || {}).price_watch || {}).enabled;
        toast("🔔 " + shownSymbol(r) + (side === "above" ? ": התראה מעל " : ": התראה מתחת ל-") + f(v) + (ed.sound ? " עם צליל" : "") +
          (was && was !== v ? (ed.from === side ? " (עודכנה, הייתה " : " (במקום ") + f(was) + ")" : "") + "." +
          (on ? " תקפוץ לטלפון כשהמחיר יגיע." : " כדי שתקפוץ ברקע, הפעל \"התראות מחיר ברקע\" בלשונית רשימת מעקב."));
      } catch (e) { toast("לא הצלחתי לשמור את ההתראה: " + e.message, true); }
    }
    async function dropAlert(side) {
      const keep = Object.assign({ above: null, below: null }, st.alerts || {}), v = keep[side];
      if (!v) { closeEditor(); return; }
      try {
        await writeLevels(Object.assign({}, keep, { [side]: null }));
        closeEditor();
        toast("ההתראה " + (side === "above" ? "מעל " : "מתחת ל-") + f(v) + " נמחקה.");
      } catch (e) { toast("המחיקה נכשלה: " + e.message, true); }
    }
    // the step of the -/+ buttons: about a tenth of a percent, in the broker's units (305 -> 0.1, 35 -> 0.01)
    const stepOf = (p) => Math.max(r.market !== "TA" && p < 1 ? 0.0001 : 0.01, Math.pow(10, Math.floor(Math.log10(Math.max(p, 1e-6))) - 3));
    // a button that repeats while it is held: act(how many times so far). late (2.123): it acts when the finger leaves, or after
    // it was held - in a list that scrolls, a finger that starts to scroll on the button changes nothing
    function holdBtn(text, label, cls, act, late) {
      const b = h("button", { type: "button", class: cls, text: text, "aria-label": label, title: label });
      let timer = null, n = 0, held = false;
      const once = () => act(n++), stop = () => { clearTimeout(timer); timer = null; };
      const rep = () => { if (!b.isConnected) { stop(); return; } held = true; once(); timer = setTimeout(rep, 70); };
      b.addEventListener("pointerdown", (ev) => { if (ev.button > 0) return; ev.preventDefault(); n = 0; held = false; if (!late) once(); stop(); timer = setTimeout(rep, 380); });
      for (const e of ["pointerup", "pointerleave", "pointercancel"]) b.addEventListener(e, stop);
      b.addEventListener("click", (ev) => { if (late ? !held : ev.detail === 0) { n = 0; once(); } held = false; });    // the keyboard; late: a tap
      return b;
    }
    let sheet = null, sheetInput = null, sheetInfo = null, sheetSum = null, sheetGrab = null, edDrag = null, lp = null, quietClickUntil = 0;
    function openEditor(price, from, opts) {
      const cur = nowPrice();
      if (!(price > 0)) price = cur;
      if (!(price > 0) || !st.n) { toast("אין עדיין נתונים בגרף.", true); return; }
      if (st.sheet && !(opts && opts.drag)) openTool(null);      // one thing at a time at the bottom of the screen
      if (st.ed && st.ed.from === from && from) return;
      if (st.ed) closeEditor(true);
      st.ed = { price: price, from: from || null, snap: null, sound: !!(from && ((st.alerts || {}).sound || {})[from]) };
      placeCross(null);
      boxEl.classList.add("ed-open");
      sheet = buildSheet();
      boxEl.append(sheet);
      if (opts && opts.drag) sheet.classList.add("dragging");    // 2.62: the finger is still moving the line
      draw();
      updateSheet();
      if (!(opts && opts.drag)) requestAnimationFrame(() => keepInView(true));
    }
    function closeEditor(quiet) {
      st.ed = null; edDrag = null;
      if (sheet) sheet.remove();
      sheet = sheetInput = sheetInfo = sheetSum = sheetGrab = null;
      boxEl.classList.remove("ed-open");
      if (!quiet) draw();
    }
    // 2.62: the panel must not hide the line - looked at only when no finger is on the chart, one smooth scroll.
    // On opening (area): the whole price area above the panel when it fits; after a drag: only if the line is hidden.
    function keepInView(area) {
      const ov = svg.closest(".ex-overlay");
      if (!ov || !sheet || !st.ed || !st.geo || edDrag) return;
      const rc = svg.getBoundingClientRect(), k = rc.height / H, top = sheet.getBoundingClientRect().top;
      const ly = rc.top + st.geo.y(Math.min(st.geo.hi, Math.max(st.geo.lo, st.ed.price))) * k;
      let d = 0;
      if (area) {
        d = rc.top + pb * k - (top - 8);
        if (d > rc.top - 4) d = rc.top - 4;
        if (rc.top < 0) d = rc.top - 4;
        else if (d < 0) d = 0;
      }
      if (ly - d < 30 || ly - d > top - 30) d = ly - Math.max(40, top * 0.45);
      if (Math.abs(d) < 2) return;
      try { ov.scrollBy({ top: d, behavior: "smooth" }); } catch (e) { ov.scrollBy(0, d); }
    }
    // where the line may snap: the plan's and the pattern's levels, the user's lines, the high and low on screen
    function snapPoints() {
      const out = (st.lv || []).map(([v, , word]) => [v, word]);
      if (st.fibPts && fibLines()) for (const q of fibLevelsOf(st.fibPts, fibLook())) out.push([q.v, "פיבונאצ'י " + fibRatio(q.r)]);
      for (const d of st.draw) if (d.type === "hline") out.push([d.p, "הקו שלך"]);
      return out.filter(([v]) => v > 0);
    }
    function setDraft(price, snap, redraw, typed) {
      if (!st.ed || !(price > 0)) return;
      st.ed.price = price; st.ed.snap = snap || null;
      if (redraw) draw(); else placeDraft();
      updateSheet(typed);
    }
    function placeDraft() {
      const ed = st.ed, G = st.geo;
      if (!ed || !st.edLine || !G) return;
      const yy = ed.price >= G.lo && ed.price <= G.hi ? G.y(ed.price) : -60;
      st.edLine.setAttribute("y1", yy); st.edLine.setAttribute("y2", yy);
      st.edHandle.setAttribute("transform", "translate(0," + yy + ")");
      st.edHandleText.textContent = f(ed.price);
      st.edGrip.setAttribute("transform", "translate(" + ((pad.l + W - pad.r) / 2) + "," + yy + ")");
      st.edLine.classList.toggle("snapped", !!ed.snap);
    }
    function updateSheet(typed) {
      if (!sheet || !st.ed) return;
      const ed = st.ed, cur = nowPrice(), side = sideOf(ed.price), keep = st.alerts || {};
      if (!typed) sheetInput.value = brokerNumber(ed.price, r.market);        // what is typed is left as typed
      const pct = cur ? (ed.price / cur - 1) * 100 : null;
      const sideWord = () => h("b", { class: side === "above" ? "up" : "neg", text: side === "above" ? "▲ מעל" : "▼ מתחת" });
      const pctEl = () => pct === null ? null : h("b", { class: "num", dir: "ltr", text: fmtSigned(pct) });
      const snapEl = () => ed.snap ? h("span", { class: "muted", text: " · נצמד ל" + ed.snap }) : null;
      const note = keep[side] && ed.from !== side ? "⚠ יחליף את ההתראה הקיימת " + (side === "above" ? "מעל " : "מתחת ל-") + f(keep[side])
        : pct !== null && Math.abs(pct) < 0.3 ? "קרוב מאוד למחיר עכשיו: תקפוץ כמעט מיד" : "";
      sheetInfo.replaceChildren(
        h("div", { class: "ed-line" }, sideWord(), h("span", { text: " · עכשיו " }), h("span", { class: "num", dir: "ltr", text: f(cur) }),
          pct === null ? null : h("span", { text: " · " }), pctEl(), snapEl()),
        h("div", { class: "ed-note " + (note.startsWith("⚠") ? "neg" : "muted"), text: note || "\u00a0" }));
      const short = keep[side] && ed.from !== side ? "⚠ יחליף את " + (side === "above" ? "מעל " : "מתחת ל-") + f(keep[side])
        : pct !== null && Math.abs(pct) < 0.3 ? "⚠ צמוד למחיר עכשיו" : "";
      sheetSum.replaceChildren(h("b", { class: "num ed-sum-price", dir: "ltr", text: f(ed.price) }),
        h("div", { class: "ed-sum-line" }, sideWord(), pct === null ? null : h("span", { text: " " }), pctEl(),
          short ? h("span", { class: "neg", text: " · " + short }) : snapEl()));
    }
    // 2.63, user: "the alert's window opens at once with all the details - I want it folded at the bottom, and only if
    // I want, I open it: the alert is set by the dragging alone". Folded: the price, above/below, the distance and
    // save / cancel. Opened (a tap on the bar's handle, or a swipe up): −/+, typing, quick levels, delete.
    function setExpanded(on) {
      if (!sheet) return;
      sheet.classList.toggle("expanded", !!on);
      sheetGrab.setAttribute("aria-expanded", on ? "true" : "false");
      sheetGrab.lastChild.textContent = on ? "﹀ צמצם" : "︿ −/+, הקלדה ועוד";
      if (!on && sheetInput && document.activeElement === sheetInput) sheetInput.blur();
      if (on) requestAnimationFrame(() => keepInView(false));
    }
    function buildSheet() {
      const cur = nowPrice();
      const stepBtn = (sign) => holdBtn(sign > 0 ? "+" : "−", sign > 0 ? "העלה את המחיר" : "הורד את המחיר", "btn ed-step", (n) => {
        const p = st.ed ? st.ed.price : cur, k = stepOf(p) * (n > 14 ? 10 : 1);
        if (sheetInput) sheetInput.blur();
        setDraft(Math.max(k, Math.round((p + sign * k) / k) * k), null, true);
      });
      sheetInput = h("input", { type: "text", inputmode: "decimal", class: "ed-price num", dir: "ltr", "aria-label": "מחיר ההתראה", autocomplete: "off" });
      sheetInput.addEventListener("input", () => { const v = parseFloat(String(sheetInput.value).replace(",", ".")); if (v > 0) setDraft(v, null, true, true); });
      sheetInput.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); saveEditor(); }
        else if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); closeEditor(); }
        else if (ev.key === "ArrowUp" || ev.key === "ArrowDown") { ev.preventDefault(); const p = st.ed.price, k = stepOf(p); setDraft(Math.max(k, Math.round((p + (ev.key === "ArrowUp" ? k : -k)) / k) * k), null, true); sheetInput.value = brokerNumber(st.ed.price, r.market); }
      });
      sheetInput.addEventListener("blur", () => updateSheet());
      sheetInput.addEventListener("focus", () => sheetInput.select());
      sheetInfo = h("div", { class: "ed-info small" });
      sheetSum = h("div", { class: "ed-sum" });
      const chip = (label, v, word) => h("button", { type: "button", class: "ed-chip", text: label, onclick: () => setDraft(v, word || null, true) });
      const chips = [];
      for (const [v, word] of snapPoints()) chips.push(chip(word + " " + f(v), v, word));
      if (st.visHi) chips.push(chip("השיא במסך " + f(st.visHi), st.visHi, "השיא במסך"));
      if (st.visLo) chips.push(chip("השפל במסך " + f(st.visLo), st.visLo, "השפל במסך"));
      if (cur) for (const q of [3, 5, 10, -3, -5, -10]) chips.push(chip((q > 0 ? "+" : "−") + Math.abs(q) + "%", cur * (1 + q / 100)));
      const from = st.ed && st.ed.from;
      let swipedAt = 0;
      sheetGrab = h("button", { type: "button", class: "ed-grab", "aria-expanded": "false", "aria-label": "פתח או צמצם את חלון ההתראה",
        onclick: () => { if (Date.now() - swipedAt > 400) setExpanded(!sheet.classList.contains("expanded")); } },
        h("span", { class: "ed-pill" }), h("span", { class: "ed-grab-text", text: "︿ −/+, הקלדה ועוד" }));
      const sndBtns = [];
      const sndSet = (on) => { if (st.ed) st.ed.sound = on; for (const b of sndBtns) b.show(); };
      const sndBtn = () => { const b = soundToggle(() => st.ed && st.ed.sound, sndSet); b.classList.add("ed-snd"); sndBtns.push(b); return b; };
      const compact = h("div", { class: "ed-compact" }, sheetSum, sndBtn(),
        h("button", { type: "button", class: "btn primary", text: from ? "שמור" : "קבע", onclick: () => saveEditor() }),
        from ? h("button", { type: "button", class: "btn danger ed-icon", text: "🗑", title: "מחק התראה", "aria-label": "מחק התראה", onclick: () => dropAlert(from) }) : null,
        h("button", { type: "button", class: "btn ed-icon", text: "✕", title: "ביטול", "aria-label": "ביטול", onclick: () => closeEditor() }));
      const el = h("div", { class: "ed-sheet", role: "dialog", "aria-label": "התראת מחיר ל-" + shownSymbol(r) }, sheetGrab, compact, h("div", { class: "ed-full" },
        h("div", { class: "ed-head" }, h("b", { text: "🔔 " + (from ? "עריכת התראה" : "התראה חדשה") + " · " + shownSymbol(r) }),
          h("button", { type: "button", class: "btn sm", text: "✕", "aria-label": "סגור", onclick: () => closeEditor() })),
        h("div", { class: "ed-row ed-stepper" }, stepBtn(-1), sheetInput, stepBtn(1)),
        sheetInfo,
        h("div", { class: "ed-chips" }, ...chips),
        h("div", { class: "ed-row ed-sndrow" }, h("span", { class: "small muted", text: "בטלפון:" }), sndBtn(),
          h("span", { class: "small muted", text: "🔕 שקט = רק הודעה, כמו עד עכשיו. 🔔 צליל = התראה עם צליל." })),
        h("div", { class: "ed-row ed-actions" },
          h("button", { type: "button", class: "btn primary ed-save", text: from ? "שמור" : "קבע התראה", onclick: () => saveEditor() }),
          from ? h("button", { type: "button", class: "btn danger", text: "מחק התראה", onclick: () => dropAlert(from) }) : null,
          h("button", { type: "button", class: "btn", text: "ביטול", onclick: () => closeEditor() }))));
      // a swipe on the bar: up opens, down folds (not from a button or the price box)
      let sw = null;
      el.addEventListener("pointerdown", (ev) => { if (!ev.target.closest("button:not(.ed-grab), input, .ed-chips")) sw = { id: ev.pointerId, y: ev.clientY }; });
      el.addEventListener("pointerup", (ev) => {
        if (!sw || sw.id !== ev.pointerId) return;
        const dy = ev.clientY - sw.y; sw = null;
        if (dy < -24) { setExpanded(true); swipedAt = Date.now(); } else if (dy > 24) { setExpanded(false); swipedAt = Date.now(); }
      });
      el.addEventListener("pointercancel", () => { sw = null; });
      return el;
    }
    // the + by the price line: where the crosshair is, a tap there sets an alert at that price
    function placeCross(p) {
      st.crossP = p;
      const yy = p === null ? -40 : st.geo.y(p);
      st.crossY.setAttribute("y1", yy); st.crossY.setAttribute("y2", yy);
      st.crossVal.setAttribute("y", yy + 4.5 * (st.kk || 1)); st.crossVal.textContent = p === null ? "" : f(p); st.crossBox.setAttribute("y", yy - 8 * (st.kk || 1));
      // 2.123: no "+" while the ruler is edited or a line is drawn: on the last candles it took the click meant for them
      if (st.crossAdd) st.crossAdd.setAttribute("transform", "translate(" + (W - pad.r - (phoneBig ? 20 : 16)) + "," + (st.fibEd || st.tool ? -40 : yy) + ")");
    }

    async function load(frame) {
      st.want = frame;
      frameSeg.querySelectorAll("button").forEach((x) => x.classList.toggle("on", x.getAttribute("data-v") === frame));
      const need = frame === "hour" ? "hour" : "day", key = r.symbol + ":" + need, mk = S.qMarkets[mkId] || {};
      const kept = EX_DATA[key];
      // how long the candles that are here stay good: an hour when nothing trades, and for days whose last candle follows
      // the live price; else ten minutes, as long as the server itself keeps an answer
      const good = (mk.open === false || need === "day" && liveOn() ? 60 : 10) * 60000;
      if (!kept || !(kept.rows || []).length || Date.now() - (kept.got || 0) > good) {
        if (!kept) msg.textContent = "טוען נתונים...";
        try { EX_DATA[key] = Object.assign(await api("/api/chart?symbol=" + encodeURIComponent(r.symbol) + "&frame=" + need), { got: Date.now() }); }
        catch (e) { EX_DATA[key] = kept && (kept.rows || []).length ? kept : { rows: [], problem: e.message }; }
      }
      if (need === "day") { try { await ensureFull(r); } catch (e) { /* the comparison with the scan's days waits */ } }
      if (st.want !== frame) return;                                 // another frame was chosen while this one loaded
      let d = EX_DATA[key];
      if (!(d.rows || []).length && need === "day" && r.chart && Array.isArray(r.chart.open)) {
        // no answer from the chart sources: the 90 days the scan itself downloaded
        const c = r.chart;
        d = { rows: c.dates.map((t, i) => [t, c.open[i], c.high[i], c.low[i], c.closes[i], (c.volume || [])[i] || 0]), source: c.source, problem: (d.problem ? d.problem + ". " : "") + (foundOn === "week" ? "מוצגים רק השבועות שהסריקה קראה." : "מוצגים 90 הימים שהסריקה הורידה.") };
      }
      st.rows = (d.rows || []).map((x) => x.slice()); st.by = {}; st.frame = frame; st.held = st.infoKey = null;
      st.at = d.at ? d.at * 1000 : 0; st.open = !!EX_DATA[key].open;
      withQuote();
      const B = barsOf(frame);
      st.bars = B;
      msg.textContent = (B.length ? "מקור: " + (d.source || "") + ". " + fmtNum(B.length) + " נרות, מ-" + exLabel(B[0], frame) + " עד " + exLabel(B[B.length - 1], frame) + "." : "") +
        (frame === "hour" ? " נרות שעתיים: Yahoo, שנתיים אחרונות. השעות לפי שעון הבורסה." : "") +
        (B.length && lateBy() ? " בזמן המסחר המחיר כאן מאחר בכ-" + lateBy() + " דקות." : "") + (d.problem ? " " + d.problem : "");
      if (need === "day") compare(d.rows || []);
      fitSize();
      const def = (touchy ? EX_PHONE : EX_DEFAULT)[frame];
      buildRanges(def);
      fibSet();
      setRange(def);
      const was = st.i0;
      if (st.fibEd) fibAll(); else fibInView();
      if (st.i0 !== was) draw();
    }
    // 2.121: today's candle follows the live price: the same day's candle takes the price now, and the day's high, low
    // and volume so far; a new session adds its own candle. (Before, it stayed as it was when the chart was first opened.)
    // Returns whether anything changed.
    // only a price that came in the last minutes moves the candle: one kept from the morning never does
    function chartQuote() { const q = S.quotes[r.symbol]; return q && q.price && Date.now() - (q.got || 0) < 6 * 60000 ? q : null; }
    const liveOn = () => ((S.state && S.state.settings.ui) || {}).live_prices !== false;
    // does its market trade now: as the live prices say or, when they are off, as the server said with the candles
    const trading = () => { const m = liveOn() ? S.qMarkets[mkId] : null; return m && m.open !== undefined ? !!m.open : !!st.open; };
    const lateBy = () => (mkId === "TA" ? 20 : (S.qMarkets[mkId] || {}).delay || 0);         // minutes
    function withQuote() {
      const q = chartQuote(), L = st.rows[st.rows.length - 1];
      if (st.want === "hour" || !L || !q || !(q.price > 0) || !q.date) return false;
      const day = String(q.date).slice(0, 10), last = String(L[0]).slice(0, 10);
      // older; or a split the history does not have yet: the close before today is told in other units (a stock that
      // really jumped 60% today is not one)
      const ref = st.rows[st.rows.length - (day === last ? 2 : 1)], off = (a, b) => Math.abs(a / b - 1);
      if (day < last || (q.prev_close && ref ? off(q.prev_close, ref[4]) > 0.3 : off(q.price, L[4]) > 0.5)) return false;
      const hi = Math.max(q.price, q.high || 0), lo = Math.min(q.price, q.low || Infinity);
      if (day === last) {
        // a price older than the candles themselves (a source that is late) does not take them back
        const when = q.time ? q.time * 1000 : q.got - (q.delay || lateBy()) * 60000;
        if (when < st.at - (mkId === "TA" ? 22 : 1) * 60000) return false;
        const n = [L[0], L[1], Math.max(L[2], hi), Math.min(L[3], lo), q.price, Math.max(L[5] || 0, q.volume || 0)];
        if (n.every((v, i) => v === L[i])) return false;
        st.rows[st.rows.length - 1] = n;
      } else {
        const o = q.open > 0 ? q.open : q.price;
        st.rows.push([day, o, Math.max(hi, o), Math.min(lo, o), q.price, q.volume || 0]);
      }
      return true;
    }
    // the price now: the last candle's close; on the hours, whose candles do not follow it, the live price of today
    function priceNow() {
      const c = st.bars[st.bars.length - 1].c, q = st.want === "hour" && trading() ? chartQuote() : null;
      return q && q.date && isToday(q, mkId) && Math.abs(q.price / c - 1) <= 0.5 ? q.price : c;
    }
    // is this candle still changing: the last one, its market open, and the day (or the hour) is the one now
    function forming(b) {
      if (b !== st.bars[st.bars.length - 1] || !trading()) return false;
      const now = exNow(mkId);
      if (String(b.t2).slice(0, 10) !== now.slice(0, 10)) return false;
      const mins = (x) => +x.slice(11, 13) * 60 + +x.slice(14, 16);
      return st.want !== "hour" || mins(now) - mins(b.t2) < 60;
    }
    function onLive() {
      if (!svg.isConnected) { if (st.shown) LIVE_CHARTS.delete(onLive); return; }
      if (st.busy || edDrag || fibDrag || st.grab || st.pending || !st.rows.length) return;        // not under a moving finger
      const n0 = st.rows.length;
      if (!withQuote()) {
        if (st.want === "hour" && priceNow() !== st.nowV) soft(true);
        else if (trading() !== st.was) showInfo();                       // the market closed: the candle is final
        return;
      }
      const atEnd = st.v0 + st.vn >= st.bars.length - 1e-6;
      st.by = {}; st.bars = barsOf(st.frame);
      fibSet();
      win(atEnd && st.rows.length > n0 ? st.bars.length - st.vn : st.v0, st.vn);          // a new day: the chart goes on to it
      soft(true);
    }
    onLive.symbol = r.symbol; onLive.big = big; onLive.on = () => svg.getClientRects().length > 0;
    onLive.again = () => {
      if (!st.rows.length) return;
      Object.assign(st.ma, maChoice(), ma5on ? { 5: true } : {}); st.mode = chartMode(); st.draw = loadDrawings(r.symbol);
      if (maKey) maKeySay();
      fibSet(); draw();
    };
    LIVE_CHARTS.add(onLive);
    // the chart's days against the days the scan worked on (its own source): any difference is shown, not hidden
    function compare(rows) {
      const c = r.chart;
      if (!c || !c.dates || !rows.length) { check.replaceChildren(); return; }
      const wk = foundOn === "week";                              // the scan's candles are weeks: told by their last day
      const byDay = new Map(wk ? exGroup(rows, "week").map((b) => [b.t2, [b.t2, b.o, b.h, b.l, b.c]]) : rows.map((x) => [x[0], x]));
      let n = 0, worst = 0, worstDay = null;
      c.dates.forEach((t, i) => {
        const x = byDay.get(t); if (!x) return;
        n++;
        const gap = Math.abs(x[4] / c.closes[i] - 1) * 100;
        if (gap > worst) { worst = gap; worstDay = t; }
      });
      if (!n) { check.replaceChildren(h("span", { class: "muted", text: "אין " + unitsOf(wk) + " משותפים להשוואה עם נתוני הסריקה." })); return; }
      const same = worst < 0.05;
      check.replaceChildren(h("span", { class: same ? "up" : "neg", text: same
        ? "✓ הגרף תואם את נתוני הסריקה: " + n + (wk ? " שבועות" : " ימי מסחר") + " נבדקו, סגירה זהה בכולם."
        : "⚠ הבדל מול נתוני הסריקה (" + (c.source || "") + "): עד " + fmtNum(worst, 2) + "% בסגירה (" + fmtDate(worstDay) + "), ב-" + n + " " + unitsOf(wk) + " שנבדקו. הגרף מציג את המקור שלו, בלי תיקון." }));
    }
    // the average of the chosen frame's closes (n days, when the days are shown as weeks), as known at that candle's end
    function ma(n, k) {
      const B = barsOf(st.want);
      if (st.cumOf !== B) { let c = 0; st.cum = [0]; for (const b of B) st.cum.push(c += b.c); st.cumOf = B; }
      const e = st.frame === st.want ? k : barAt(B, st.bars[k].t2);
      return e + 1 < n ? null : (st.cum[e + 1] - st.cum[e + 1 - n]) / n;
    }
    // labels in a column: each as near its own height as it can be with none on another; when there is no room, the least
    // important one that was pushed too far is left out (its line stays)
    function spread(tags, gap, far, top, bottom) {
      let list = tags.slice().sort((p, q) => p.y - q.y);
      for (;;) {
        const groups = [];
        for (const t of list) {
          groups.push({ sum: t.y, n: 1, its: [t] });
          for (;;) {
            const g = groups[groups.length - 1], p = groups[groups.length - 2];
            const at = (x) => Math.min(Math.max(x.sum / x.n, top + (x.n - 1) * gap / 2), bottom - (x.n - 1) * gap / 2);
            if (!p || at(p) + (p.n - 1) * gap / 2 + gap <= at(g) - (g.n - 1) * gap / 2) break;
            groups.pop(); p.sum += g.sum; p.n += g.n; p.its.push(...g.its);
          }
        }
        for (const g of groups) {
          const c = Math.min(Math.max(g.sum / g.n, top + (g.n - 1) * gap / 2), bottom - (g.n - 1) * gap / 2);
          g.its.forEach((t, i) => { t.ly = c + (i - (g.n - 1) / 2) * gap; });
        }
        const off = list.filter((t) => Math.abs(t.ly - t.y) > (t.pri <= 2 ? far * 2.5 : far));
        if (!off.length) return list;
        // from the crowded groups holding a pushed label: the least important
        const crowd = groups.filter((g) => g.its.some((t) => off.includes(t))).flatMap((g) => g.its);
        const drop = crowd.reduce((w, t) => (t.pri > w.pri || (t.pri === w.pri && Math.abs(t.ly - t.y) > Math.abs(w.ly - w.y)) ? t : w));
        if (list.length < 2) return list;
        list = list.filter((t) => t !== drop);
      }
    }
    // the dates under the chart stand where a day, week, month or year begins
    function dateMarks(B, x, gap) {
      const day = (t) => t.slice(0, 10), wk = (t) => { const d = new Date(day(t) + "T00:00:00Z"); return new Date(d.getTime() - d.getUTCDay() * 864e5).toISOString().slice(0, 10); };
      const dm = (t) => t.slice(8, 10) + "/" + t.slice(5, 7);
      const month = (k) => (t) => { const m = +t.slice(5, 7) - 1; return t.slice(0, 4) + "-" + Math.floor(m / k); };
      const my = (t) => (t.slice(5, 7) === "01" ? t.slice(0, 4) : EX_MONTHS[+t.slice(5, 7) - 1]);      // a month by its name: "10/26" read as a day
      const year = (k) => (t) => String(Math.floor(+t.slice(0, 4) / k));
      const units = [[day, dm], [wk, dm], [month(1), my], [month(3), my], [month(6), my], [year(1), (t) => t.slice(0, 4)], [year(2), (t) => t.slice(0, 4)], [year(5), (t) => t.slice(0, 4)], [year(10), (t) => t.slice(0, 4)]];
      // 2.124: the same unit as long as the zoom is the same: a chart that is only moved keeps its dates (weeks do not turn into months)
      const zoom = [st.frame, Math.round(st.vn), W, Math.round(gap)].join(), kept = st.unit && st.unit.zoom === zoom && (st.grab || st.held) ? st.unit.i : -1, prev = st.i0 > 0 ? st.bars[st.i0 - 1] : null;
      let out = [];
      for (let u = Math.max(0, kept); u < units.length; u++) {
        const [key, word] = units[u];
        out = [];
        for (let i = 1; i < B.length; i++) if (key(B[i].t) !== key(B[i - 1].t)) out.push([i, word(B[i].t)]);
        st.unit = { zoom: zoom, i: u };
        let tight = false;
        for (let i = 1; i < out.length && u !== kept; i++) if (x(out[i][0]) - x(out[i - 1][0]) < gap * 0.72) { tight = true; break; }
        if (u === kept || (!tight && out.length * gap <= (W - pad.l - pad.r) * 1.25)) {
          // a unit that begins with the first candle: its word too, when there is room for it
          if (prev && key(B[0].t) !== key(prev.t) && (!out.length || x(out[0][0]) - Math.max(gap * 0.3, x(0)) >= gap * 0.72)) out.unshift([0, word(B[0].t)]);
          break;
        }
      }
      if (!out.length) { const i = st.v0 - st.i0 > 0.5 && B.length > 1 ? 1 : 0; out = [[i, st.frame === "year" ? B[i].k : B[i].t.slice(0, 10).split("-").reverse().join("/")]]; }
      return out;
    }
    // dt 0: the chart as it has to be, at once, everything on it measured. Else a frame of a movement, dt seconds after the one
    // before it: the camera goes some of its way, and nothing is measured again (that is what a frame would wait for). Returns
    // whether it still has a way to go
    function paint(dt) {
      if (st.grab) carry();
      while (svg.firstChild) svg.removeChild(svg.firstChild);
      const B = st.bars.slice(st.i0, st.i1), n = B.length;
      st.n = n;
      if (!n) { info.replaceChildren(); st.infoKey = null; return false; }
      const plan = r.plan, pbk = r.pb || {};
      let lo = Infinity, hi = -Infinity, topV = 1;
      for (const b of B) { if (b.l < lo) lo = b.l; if (b.h > hi) hi = b.h; if (b.v > topV) topV = b.v; }
      st.visHi = hi; st.visLo = lo;
      const levels = [];
      if (plan) { if (plan.target > 0) levels.push([plan.target, "target", "יעד"]); levels.push(sellsHigher(plan) ? [plan.limit, "entry", "מכירה"] : [plan.entry, "entry", "כניסה"]); if (plan.stop > 0) levels.push([plan.stop, "stop", "סטופ"]); }
      if (r.group !== "base" && pbk.low && pbk.high) levels.push(r.group === "short" ? [pbk.high, "res", "שיא התיקון"] : [pbk.low, "res", "תחתית התיקון"]);
      if (r.group === "base" && pbk.high) levels.push([pbk.high, "res", "שיא הדשדוש"]);
      for (let q = levels.length - 1; q > 0; q--) if (levels.slice(0, q).some(([v]) => Math.abs(v - levels[q][0]) < 1e-9)) levels.splice(q, 1);   // the stop is the correction's low: one line
      const near = (v) => v > lo * 0.85 && v < hi * 1.18, low0 = lo;
      if (st.i1 >= st.bars.length && near(priceNow())) { lo = Math.min(lo, priceNow()); hi = Math.max(hi, priceNow()); }
      for (const [v] of levels) if (near(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      for (const d of st.draw) for (const p of (d.type === "hline" ? [d.p] : [d.a.p, d.b.p])) if (near(p)) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
      for (const p of [(st.alerts || {}).above, (st.alerts || {}).below]) if (p && near(p)) { lo = Math.min(lo, p); hi = Math.max(hi, p); }
      const look = fibLook(), fibOn = !!(st.fibPts && fibLines()), fibLv = fibOn ? fibLevelsOf(st.fibPts, look) : [];
      const fibEndsIn = !fibOn ? [] : [[st.fibPts.a, st.fibPts.b.p > st.fibPts.a.p], [st.fibPts.b, st.fibPts.b.p < st.fibPts.a.p]].filter(([q, bottom]) => { const k = fibBar(q, bottom); return k >= st.i0 && k < st.i1; }).map(([q]) => q.p);
      for (const v of fibEndsIn.concat(fibLv.map((q) => q.v))) if (near(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      st.lv = levels;
      if (st.ed && st.ed.price > 0) { lo = Math.min(lo, st.ed.price); hi = Math.max(hi, st.ed.price); }
      const lo0 = lo, hi0 = hi, m = (hi - lo) * 0.05 || hi * 0.02; lo -= m; hi += m;
      if (lo < 0 && low0 > 0) lo = 0;                            // 2.121: a price is never under zero
      st.autoLo = lo; st.autoHi = hi;
      // the letters actually on this screen (the phone's text size)
      if (!dt || !st.chW) {
        const probe = s("text", { class: "pc-val" }); probe.textContent = "0000000000"; svg.append(probe);
        let len = 0; try { len = probe.getComputedTextLength() / 10; } catch (e) { len = 0; }
        probe.remove(); wordW.clear();
        st.chW = len > 0 ? len : 7.4;
      }
      const chW = st.chW, kk = Math.max(1, chW / 7.4);          // kk: how much larger than the usual text
      st.kk = kk;
      const wordOf = (t, guess) => {                             // a word's width; on the move, as it was measured
        let w = wordW.get(t.textContent) || 0;
        if (!w) { try { w = t.getComputedTextLength(); } catch (e) { w = 0; } if (w > 0) wordW.set(t.textContent, w); }
        return w > 0 ? w : guess;
      };
      // what the camera is asked to show: what fits the candles, or what was there before the chart was moved (holdRange); and the
      // axis is as wide as its longest price
      const long = (a, b, v) => Math.max(46, Math.ceil(Math.max(f(b).length, f(a).length, f(B[n - 1].c).length, ...levels.map(([q]) => (near(q) ? f(q).length : 0)), big ? shortVol(v).length : 0) * chW + 13));
      const T = { lo: lo, hi: hi, lo0: lo0, hi0: hi0, vol: topV, r: long(lo, hi, topV) }, to = fibDrag && st.held ? st.held : st.held ? (st.held = holdRange(st.held, T, !!st.grab)) : T;
      const want = { lo: to.lo, hi: to.hi, vol: to.vol, r: to.r };
      if (st.yz) {                                               // 2.63: the price zoomed by hand (two fingers on the axis)
        const z = holdY(st.yz), was = st.yzWas;
        if (dt && was && cam.lo) { cam.lo.v += st.yz.lo - was.lo; cam.hi.v += st.yz.hi - was.hi; }      // the finger's own way: at once
        if (!st.busy && !st.grab) st.yz = z;
        st.yzWas = st.yz; want.lo = z.lo; want.hi = z.hi; want.r = st.held ? Math.max(st.held.r, long(z.lo, z.hi, to.vol)) : long(z.lo, z.hi, to.vol);
      } else st.yzWas = null;
      let going = false;
      const per = { lo: (pb - pad.t) / (want.hi - want.lo), vol: (vb - vt) / want.vol, r: 1 };          // points of the screen for one unit
      per.hi = per.lo;
      if (dt && cam.lo && cam.hi.v > cam.lo.v) { glideRange(cam.lo, cam.hi, want.lo, want.hi, dt); glideScale(cam.vol, want.vol, dt); glideTo(cam.r, want.r, dt, GLIDE); }
      for (const k of ["lo", "hi", "vol", "r"]) {
        const c = cam[k];
        if (dt && c && (Math.abs(c.v - want[k]) * per[k] > 0.15 || Math.abs(c.d) * per[k] > 3)) going = true; else cam[k] = { v: want[k], d: 0 };
      }
      if (!(cam.hi.v > cam.lo.v)) { cam.lo = { v: want.lo, d: 0 }; cam.hi = { v: want.hi, d: 0 }; }
      lo = cam.lo.v; hi = cam.hi.v; pad.r = cam.r.v;
      const maxV = cam.vol.v;
      const slot = (W - pad.l - pad.r) / st.vn, x = (i) => pad.l + (st.i0 + i + 0.5 - st.v0) * slot, y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (pb - pad.t);
      st.geo = { slot: slot, x: x, y: y, lo: lo, hi: hi, price: (py) => lo + (1 - (py - pad.t) / (pb - pad.t)) * (hi - lo) };
      const dpr = window.devicePixelRatio || 1, half = Math.max(0, Math.round(Math.min(15, slot * 0.7) * dpr / 2 - 0.5));
      // a candle is an odd number of screen dots wide and stands on whole ones; all of them move together, so the gaps between
      // them stay the same when the chart moves
      const bw = (2 * half + 1) / dpr, off0 = Math.round((pad.l - st.v0 * slot) * dpr), px = (i) => (off0 + Math.floor((st.i0 + i + 0.5) * slot * dpr) + 0.5) / dpr;
      const vy = (v) => vb - (v / maxV) * (vb - vt);
      const inside = (v) => v >= lo && v <= hi;
      const barX = (t) => x(barAt(st.bars, t) - st.i0), endX = W - pad.r;
      // the ruler's levels at their heights: every level that was marked has its line, unless it falls on a more important one.
      // The words need room: when his range is only a few points high (years on the screen) its two ends have theirs, one
      // over the line and one under it, and the middle has none
      const fibY = (q) => y(st.fibPts.b.p - (st.fibPts.b.p - st.fibPts.a.p) * q), fibTall = fibOn ? Math.abs(fibY(0.618) - fibY(0.382)) : 0;
      const fibRank = (q) => (q === 0.382 || q === 0.618 ? 0 : q === 0 || q === 1 ? 1 : q === 0.5 ? 2 : 3), fibTwo = fibLv.filter((q) => !fibRank(q.r)).length === 2;
      const fibShow = [];
      for (const q of fibLv.filter((z) => inside(z.v)).sort((p, z) => fibRank(p.r) - fibRank(z.r))) if (!fibRank(q.r) || !fibShow.some((z) => Math.abs(y(z.v) - y(q.v)) < 4)) fibShow.push(q);
      const fibBands = !fibOn || look.fill === "none" ? [] : look.fill === "range" ? [[fibY(0.382), fibY(0.618), (fibLv.find((q) => inFibRange(q.r)) || { c: "violet" }).c]] : [];
      if (fibOn && look.fill === "all") for (let i = 1; i < fibLv.length; i++) {
        const c = fibLv[i].c, last = fibBands[fibBands.length - 1];
        if (last && last[2] === c) last[1] = y(fibLv[i].v); else fibBands.push([y(fibLv[i - 1].v), y(fibLv[i].v), c]);
      }
      const fibWords = () => {                                   // 0.382 (150.45): the price on the line itself
        const ends = fibShow.filter((q) => !fibRank(q.r)).map((q) => y(q.v)), slim = ends.length === 2 && fibTall < 14 * kk, low = Math.max(...ends);
        return fibShow.filter((q) => q.r !== 0.5 || !fibTwo || fibTall >= 29 * kk).map((q) => ({ y: y(q.v) + (slim && !fibRank(q.r) && y(q.v) === low ? 12 * kk : -4), pri: [3, 4, 6, 7][fibRank(q.r)], kind: "fib", hue: q.c, word: fibWord(q.r, look) + (look.price ? " (" + f(q.v) + ")" : "") }));
      };
      const shown = levels.filter(([v]) => inside(v));
      // its words stand before the move's first point, off the candles that are being looked at; the lines start with them
      const fibA = fibOn ? x(fibBar(st.fibPts.a, st.fibPts.b.p > st.fibPts.a.p) - st.i0) : 0, fibB = fibOn ? x(fibBar(st.fibPts.b, st.fibPts.b.p < st.fibPts.a.p) - st.i0) : 0;
      const fibW = Math.max(0, ...fibWords().map((q) => q.word.length * 6.4 * kk + 10)), fibX0 = Math.max(pad.l, Math.min(fibA, fibB, W - pad.r) - fibW);
      const ticks = niceTicks(lo, hi, big ? Math.max(5, Math.round((pb - pad.t) / (phoneBig ? 34 : 32))) : 5);
      const tstep = ticks.length > 1 ? ticks[1] - ticks[0] : 0;
      // the price now (the last candle's close), then the plan, the alerts, the user's lines, the ruler: one column of
      // labels on the axis, each at its own height or as near as there is room
      const lastBar = st.bars[st.bars.length - 1], before = st.want === "hour" ? (chartQuote() || {}).prev_close || null : st.rows.length > 1 ? st.rows[st.rows.length - 2][4] : null;
      st.dayRef = before;
      const nowV = st.nowV = priceNow(), nowDir = before === null ? "flat" : nowV > before ? "up" : nowV < before ? "down" : "flat";
      const PRI = { target: 2, entry: 2, stop: 2, res: 4 };
      const tags = [];
      if (inside(nowV)) tags.push({ v: nowV, y: y(nowV), pri: 1, kind: "now " + nowDir, fill: true });
      for (const [v, kind, word] of shown) {
        if (inside(nowV) && Math.abs(v - nowV) < 1e-9) { tags[0].also = kind; continue; }       // the same price: one label
        tags.push({ v: v, y: y(v), pri: PRI[kind] || 5, kind: kind, word: word, fill: kind === "target" || kind === "stop" || kind === "entry" });
      }
      for (const side of ["above", "below"]) { const v = (st.alerts || {})[side]; if (v && inside(v) && !(st.ed && st.ed.from === side)) tags.push({ v: v, y: y(v), pri: 3, kind: "alert" }); }
      for (const d of st.draw) if (d.type === "hline" && inside(d.p)) tags.push({ v: d.p, y: y(d.p), pri: 5, kind: "mine" });
      const placed = spread(tags, 17 * kk, 20 * kk, pad.t + 2, pb - 8);
      if (big && tstep) {
        const lead = Math.round(tstep / Math.pow(10, Math.floor(Math.log10(tstep) + 1e-9)));
        let parts = lead === 2 ? 4 : 5;
        if ((pb - pad.t) * (tstep / parts) / (hi - lo) < 4) parts = 2;
        const ms = tstep / parts;
        let d = "";
        for (let v = Math.ceil(lo / ms) * ms; v <= hi; v += ms) if (Math.abs(v / tstep - Math.round(v / tstep)) >= 1e-6) d += "M" + r3(endX) + " " + r3(y(v)) + "h3";
        if (d) svg.append(s("path", { class: "pc-axtick minor", d: d, fill: "none" }));
      }
      if (ticks.length) {
        svg.append(s("path", { class: "pc-grid", d: ticks.map((v) => "M" + pad.l + " " + r3(y(v)) + "H" + r3(endX)).join(""), fill: "none" }));
        if (big) svg.append(s("path", { class: "pc-axtick", d: ticks.map((v) => "M" + r3(endX) + " " + r3(y(v)) + "h5").join(""), fill: "none" }));
      }
      for (const v of ticks) {
        if (placed.some((t) => Math.abs(t.ly - y(v)) < 16 * kk)) continue;               // where a label really stands
        if (big && st.yz && y(v) > pb - 34) continue;          // the "auto" button sits there
        if (st.ed && Math.abs(y(st.ed.price) - y(v)) < 16) continue;
        const t = s("text", { class: "pc-ylab", x: W - pad.r + 8, y: y(v) + 4 }); t.textContent = f(v); svg.append(t);
      }
      const marks = dateMarks(B, x, (touchy ? 52 : 74) * kk).filter(([i]) => x(i) >= pad.l && x(i) <= endX);
      if (marks.length) svg.append(s("path", { class: "pc-grid v", d: marks.map(([i]) => "M" + r3(x(i)) + " " + pad.t + "V" + vb).join(""), fill: "none" }));
      for (const [i, word] of marks) {
        const half = word.length * 3.6 * kk;                   // never cut at the edge
        const t = s("text", { class: "pc-xlab" + (/^\d{4}$/.test(word) ? " year" : ""), x: r1(Math.min(W - half - 2, Math.max(half + 2, x(i)))), y: vb + 17, "text-anchor": "middle" });
        t.textContent = word; svg.append(t);
      }
      svg.append(s("line", { class: "pc-axis", x1: pad.l, x2: W - pad.r, y1: pb, y2: pb }));
      const clipId = "pc-clip-" + uid;
      const defs = s("defs"), cp = s("clipPath", { id: clipId });
      cp.append(s("rect", { x: 0, y: pad.t - 1, width: endX, height: pb - pad.t + 2 }));
      const cv = s("clipPath", { id: clipId + "v" }); cv.append(s("rect", { x: 0, y: vt - 1, width: endX, height: vb - vt + 1 }));
      defs.append(cp, cv); svg.append(defs);
      const clip = "url(#" + clipId + ")";
      const fibL = look.wide ? pad.l : fibX0;
      for (const [y0, y1, c] of fibBands) svg.append(s("rect", { class: "pc-fibzone fc-" + c, x: fibL, y: Math.min(y0, y1), width: Math.max(0, W - pad.r - fibL), height: Math.max(1, Math.abs(y1 - y0)), "clip-path": clip }));      // the range itself, a light band behind the candles
      const g = s("g", { "clip-path": clip }); svg.append(g);
      if (st.mode === "candles") drawOHLC(g, st.mode, { open: B.map((b) => b.o), high: B.map((b) => b.h), low: B.map((b) => b.l), close: B.map((b) => b.c) }, px, y, bw);
      else { const a = Math.max(0, st.i0 - 1); drawOHLC(g, st.mode, { close: st.bars.slice(a, st.i1 + 1).map((b) => b.c) }, (i) => x(a - st.i0 + i), y, bw); }      // on to the edges, also inside a candle
      for (const nn of [200, 100, 50, 20, 5]) {                    // the short ones on top
        if (!st.ma[nn]) continue;
        let d = "", pen = false;
        // from the candle before the first to the one after the last, so the line does not end inside the chart
        for (let i = st.i0 > 0 ? -1 : 0; i < n + 1 && st.i0 + i < st.bars.length; i++) { const v = ma(nn, st.i0 + i); if (v === null) { pen = false; continue; } d += (pen ? "L" : "M") + r1(x(i)) + " " + r1(y(v)); pen = true; }
        if (d) svg.append(s("path", { class: "pc-ma m" + nn, d: d, "clip-path": clip }));
      }
      const vols = { up: "", down: "" };
      for (let i = 0; i < n; i++) { const b = B[i], hv = Math.max(0.5, vb - vy(b.v)); if (hv > 0) vols[b.c >= b.o ? "up" : "down"] += "M" + r3(px(i) - bw / 2) + " " + vb + "v-" + r3(hv) + "h" + r3(bw) + "v" + r3(hv) + "z"; }
      for (const cls of ["up", "down"]) if (vols[cls]) svg.append(s("path", { class: "pc-vol " + cls, d: vols[cls], "clip-path": "url(#" + clipId + "v)" }));
      if (big) { const t = s("text", { class: "pc-ylab vol", x: W - pad.r + 6, y: vt + 9 }); t.textContent = shortVol(want.vol); svg.append(t); }      // the top of the volume's strip
      // the plan's and the pattern's levels: the line at the exact price, the words on the left, the price on the axis
      for (const [v, kind] of shown) svg.append(s("line", { class: "pc-" + kind, x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
      if (inside(nowV)) svg.append(s("line", { class: "pc-now " + nowDir, x1: pad.l, x2: W - pad.r, y1: y(nowV), y2: y(nowV) }));
      const words = shown.map(([v, kind, word]) => ({ y: y(v) - 5, pri: PRI[kind] || 5, kind: kind, word: word }));
      const bells = ["above", "below"].map((side) => (st.alerts || {})[side]).filter((v) => v && inside(v)).map((v) => y(v));      // an alert's button stands above its line
      const stood = [];                                          // where the plan's words really stand: the ruler's keep off them
      for (const w of spread(words, 14 * kk, 9 * kk, pad.t + 8, pb - 4)) {
        const under = bells.some((by) => w.ly > by - (phoneBig ? 30 : 23) && w.ly < by + 12);
        const t = s("text", { class: "pc-tag " + w.kind, x: pad.l + 4 + (under ? Math.round(150 * kk) : 0), y: w.ly }); t.textContent = w.word; svg.append(t);
        stood.push([w.ly, +t.getAttribute("x") + wordOf(t, w.word.length * 7 * kk)]);
      }
      for (const by of bells) stood.push([by - 8, pad.l + Math.round(150 * kk)]);
      for (const t of placed) {
        const gx = W - pad.r;
        if (Math.abs(t.ly - t.y) > 3) svg.append(s("line", { class: "pc-lead " + t.kind, x1: gx, y1: t.y, x2: gx + 5, y2: t.ly }));     // pushed aside: tied to its own height
        if (t.fill) svg.append(s("rect", { class: "pc-box " + t.kind + (t.also ? " also-" + t.also : ""), x: gx + 4, y: t.ly - 8 * kk, width: pad.r - 5, height: 16 * kk, rx: 3 }));
        const txt = s("text", { class: (t.kind === "mine" ? "ex-draw-val" : "pc-val " + t.kind) + (t.fill ? " on" : ""), x: gx + (t.fill ? 4 + (pad.r - 5) / 2 : 8), y: t.ly + 4.5 * kk, "text-anchor": t.fill ? "middle" : "start" });
        txt.textContent = f(t.v); svg.append(txt);
      }
      // the user's lines
      const xt = barX;
      // the ruler: a line from the move's start to its end, and from there to the right edge, over the correction of now, a
      // line a level. The two points can be dragged on the full screen: a mouse at once, a finger after a tap on one of them
      st.fibGeo = null;
      if (fibOn) {
        const P = st.fibPts;
        for (const q of fibShow) svg.append(s("line", { class: "pc-fib fc-" + q.c + " w" + look.w + " " + look.line, x1: fibL, x2: W - pad.r, y1: y(q.v), y2: y(q.v), "clip-path": clip }));
        for (const q of spread(fibWords(), 13 * kk, 9 * kk, pad.t + 6, pb - 2)) {
          const off = Math.max(0, ...stood.filter(([sy]) => Math.abs(sy - q.ly) < 13 * kk).map(([, sx]) => sx + 6));
          const w = s("text", { class: "pc-tag fib fc-" + q.hue, x: Math.min(W - pad.r - q.word.length * 6.4 * kk - 2, Math.max(off, fibX0 + 4)), y: q.ly }); w.textContent = q.word; svg.append(w);
        }
        if (look.diag || st.fibEd) svg.append(s("line", { class: "pc-fib diag", x1: fibA, y1: y(P.a.p), x2: fibB, y2: y(P.b.p), "clip-path": clip }));
        const open = big && (!touchy || st.fibSel), rr = st.fibEd ? (touchy ? 10 : 7) : open ? (touchy ? 9 : 6) : 3.5;
        for (const [k, cx] of [["a", fibA], ["b", fibB]]) {
          if (st.fibEd && touchy && !st.pick) svg.append(s("circle", { class: "fib-halo", cx: cx, cy: y(P[k].p), r: 21, "clip-path": clip }));
          svg.append(s("circle", { class: "fib-pt" + (open ? " grab" : "") + (fibDrag && fibDrag.which === k ? " on" : ""), cx: cx, cy: y(P[k].p), r: rr, "clip-path": clip }));
        }
        st.fibGeo = { a: [fibA, y(P.a.p)], b: [fibB, y(P.b.p)] };
        if (fibDrag && fibDrag.moved) {                          // what the finger hides: the day and the price under it, beside it
          const q = P[fibDrag.which], [cx, cy] = st.fibGeo[fibDrag.which], word = fmtDate(q.t, true) + "  " + f(q.p), bw2 = word.length * 7.2 * kk + 14, bh = 22 * kk;
          const bx = Math.min(W - pad.r - bw2 - 2, Math.max(pad.l + 2, cx - bw2 / 2)), by = cy - 34 - bh > pad.t ? cy - 34 - bh : Math.min(pb - bh, cy + 30);
          svg.append(s("rect", { class: "fib-read", x: bx, y: by, width: bw2, height: bh, rx: 5 }));
          const t = s("text", { class: "fib-readt", x: bx + bw2 / 2, y: by + 15.5 * kk, "text-anchor": "middle" }); t.textContent = word; svg.append(t);
        }
      }
      if (st.pick && st.pick.a) { const q = st.pick.a; svg.append(s("circle", { class: "fib-pt on", cx: x(barAt(st.bars, q.t) - st.i0), cy: y(q.p), r: touchy ? 10 : 7, "clip-path": clip })); }
      for (const d of st.draw) {
        if (d.type === "hline") {
          if (d.p < lo || d.p > hi) continue;
          svg.append(s("line", { class: "ex-draw", x1: pad.l, x2: W - pad.r, y1: y(d.p), y2: y(d.p) }));
        } else {
          svg.append(s("line", { class: "ex-draw", x1: xt(d.a.t), y1: y(d.a.p), x2: xt(d.b.t), y2: y(d.b.p), "clip-path": clip }));
          for (const p of [d.a, d.b]) svg.append(s("circle", { class: "ex-draw-pt", cx: xt(p.t), cy: y(p.p), r: 3, "clip-path": clip }));
        }
      }
      // the alerts (2.59): a dashed line with a bell; a tap on its label deletes it
      for (const side of ["above", "below"]) {
        const v = (st.alerts || {})[side];
        if (!v || v < lo || v > hi || (st.ed && st.ed.from === side)) continue;
        svg.append(s("line", { class: "pc-alert", x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
        const tag = s("g", { class: "pc-alert-tag", role: "button", tabindex: 0 });
        const word = "🔔 התראה " + (side === "above" ? "מעל" : "מתחת") + " ✎";
        const th = phoneBig ? 26 : 19;
        const box = s("rect", { x: pad.l + 2, y: y(v) - th - 2, width: 10, height: th, rx: 5 }); tag.append(box);
        const tt = s("text", { y: y(v) - (phoneBig ? 10 : 7), "text-anchor": "middle" }); tt.textContent = word; tag.append(tt);
        const tl = s("title"); tl.textContent = "לחץ או גרור כדי לשנות או למחוק את ההתראה"; tag.append(tl);
        svg.append(tag);
        const tw = wordOf(tt, word.length * (phoneBig ? 8 : 6.6));               // not on screen yet: an estimate
        const pw = phoneBig ? 22 : 14;
        box.setAttribute("width", tw + pw); tt.setAttribute("x", pad.l + 2 + (tw + pw) / 2);
        const edit = (ev) => { if (st.fibEd || st.tool) return; ev.stopPropagation(); ev.preventDefault(); openEditor(v, side); };
        tag.addEventListener("click", edit);
        tag.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") edit(ev); });
      }
      // the alert being made or changed: a solid line, a handle on the price axis, a grip in the middle
      st.edLine = null;
      if (st.ed) {
        st.edLine = s("line", { class: "pc-alert draft", x1: pad.l, x2: W - pad.r, y1: -60, y2: -60 }); svg.append(st.edLine);
        const hh = phoneBig ? 26 : 20;
        st.edHandle = s("g", { class: "pc-ed-handle" });
        st.edHandle.append(s("rect", { x: W - pad.r + 2, y: -hh / 2, width: pad.r - 4, height: hh, rx: 5 }));
        st.edHandleText = s("text", { x: W - pad.r / 2, y: phoneBig ? 5 : 4, "text-anchor": "middle" }); st.edHandle.append(st.edHandleText);
        svg.append(st.edHandle);
        st.edGrip = s("g", { class: "pc-ed-grip" });
        st.edGrip.append(s("circle", { r: phoneBig ? 15 : 11 }));
        const gt = s("text", { y: phoneBig ? 6 : 5, "text-anchor": "middle" }); gt.textContent = "⇕"; st.edGrip.append(gt);
        svg.append(st.edGrip);
        placeDraft();
      }
      if (big && st.yz) {
        const ab = s("g", { class: "pc-auto", role: "button", tabindex: 0 });
        const aw = Math.max(58, pad.r - 6);
        ab.append(s("rect", { x: W - aw - 2, y: pb - 28, width: aw, height: 25, rx: 5 }));
        const at = s("text", { x: W - 2 - aw / 2, y: pb - 11, "text-anchor": "middle" }); at.textContent = "⟲ אוטו"; ab.append(at);
        const tl = s("title"); tl.textContent = "החזר את ציר המחירים להתאמה אוטומטית"; ab.append(tl);
        const reset = (ev) => { ev.stopPropagation(); ev.preventDefault(); autoY(); };
        ab.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); });
        ab.addEventListener("click", reset);
        ab.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") reset(ev); });
        svg.append(ab);
      }
      st.preview = s("line", { class: "ex-draw preview", x1: -10, x2: -10, y1: -10, y2: -10 }); svg.append(st.preview);
      st.cross = s("line", { class: "pc-cross", x1: -10, x2: -10, y1: pad.t, y2: vb }); svg.append(st.cross);
      st.crossY = s("line", { class: "pc-cross", x1: pad.l, x2: W - pad.r, y1: -10, y2: -10 }); svg.append(st.crossY);
      st.crossBox = s("rect", { class: "pc-crossbox", x: W - pad.r + 4, y: -40, width: pad.r - 5, height: 16 * kk, rx: 3 }); svg.append(st.crossBox);
      st.crossVal = s("text", { class: "pc-crosstext", x: W - pad.r + 4 + (pad.r - 5) / 2, y: -10, "text-anchor": "middle" }); svg.append(st.crossVal);
      st.dateBox = s("rect", { class: "pc-crossbox", x: -200, y: vb + 4, width: 10, height: 17 * kk, rx: 3 }); svg.append(st.dateBox);
      st.dateVal = s("text", { class: "pc-crosstext", x: -200, y: vb + 17, "text-anchor": "middle" }); svg.append(st.dateVal);
      if (big) {
        const rad = phoneBig ? 13 : 10;
        st.crossAdd = s("g", { class: "pc-addalert", role: "button", tabindex: 0, transform: "translate(-40,-40)" });
        st.crossAdd.append(s("rect", { class: "hit", x: -rad - 8, y: -rad - 8, width: 2 * rad + 16, height: 2 * rad + 16 }));
        st.crossAdd.append(s("circle", { r: rad }));
        const plus = s("text", { y: phoneBig ? 5 : 4, "text-anchor": "middle" }); plus.textContent = "+"; st.crossAdd.append(plus);
        const tl = s("title"); tl.textContent = "התראה במחיר הזה"; st.crossAdd.append(tl);
        st.crossAdd.addEventListener("pointerdown", (ev) => ev.stopPropagation());            // not a long press, not a drag
        const add = (ev) => { ev.stopPropagation(); ev.preventDefault(); if (st.crossP !== null) openEditor(st.crossP, null); };
        st.crossAdd.addEventListener("click", add);
        st.crossAdd.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") add(ev); });
        st.crossAdd.addEventListener("mousemove", (ev) => ev.stopPropagation());       // the + stays put under the mouse
        svg.append(st.crossAdd);
        if (!st.ed && st.crossP !== null && st.crossP >= lo && st.crossP <= hi) placeCross(st.crossP); else st.crossP = null;
      }
      st.x = x;
      if (!dt || fresh) showFib();
      fresh = false;
      showInfo(dt);
      return going;
    }
    // the rows over the full screen of a phone: a candle's day, its four prices and its change; the averages at it
    function fsRow(b, p, chg, cls) {
      const cell = (w, v) => h("span", {}, h("span", { class: "muted", text: w + " " }), h("b", { class: "num", dir: "ltr", text: v }));
      const when = st.frame === "hour" ? b.t.slice(8, 10) + "/" + b.t.slice(5, 7) + " " + b.t.slice(11, 16) : st.frame === "day" ? fmtDate(b.t, true) : st.frame === "week" ? "שבוע " + fmtDate(b.t, true) : exLabel(b, st.frame);
      fsNums.replaceChildren(...[h("b", { text: when }), cell("פ", p[0]), cell("ג", p[1]), cell("נ", p[2]), cell("ס", p[3]), chg === null ? null : h("b", { class: "num " + cls, dir: "ltr", text: chg })].filter(Boolean));
    }
    const fsMaRow = (on, of) => fsMa.replaceChildren(...on.map((nn) => h("span", {}, maSwatch(nn), h("span", { class: "muted num", text: String(nn) }), h("b", { class: "num", dir: "ltr", text: of(nn) }))));
    // the numbers of the candle under the pointer (the last one when the pointer is away); no redraw
    function showInfo(dt) {
      const n = st.n || 0;
      if (!n) return;
      const k = shownBar(), b = st.bars[st.i0 + k], prev = st.i0 + k > 0 ? st.bars[st.i0 + k - 1] : null;
      const cx = st.hover >= 0 && st.hover < n ? Math.min(W - pad.r, Math.max(pad.l, st.x(k))) : -10;
      st.cross.setAttribute("x1", cx); st.cross.setAttribute("x2", cx);
      if (cx > 0) {                                            // the date under the crosshair
        const word = st.frame === "hour" ? b.t.slice(8, 10) + "/" + b.t.slice(5, 7) + " " + b.t.slice(11, 16) : st.frame === "year" ? b.k : st.frame === "quarter" ? "Q" + b.k.slice(5) + " " + b.k.slice(0, 4) : st.frame === "month" ? b.k.slice(5) + "/" + b.k.slice(0, 4) : fmtDate(b.t);
        const bw2 = word.length * 7 * (st.kk || 1) + 10, mx = Math.min(W - bw2 / 2 - 1, Math.max(bw2 / 2 + 1, cx));
        st.dateBox.setAttribute("x", mx - bw2 / 2); st.dateBox.setAttribute("width", bw2); st.dateVal.setAttribute("x", mx); st.dateVal.textContent = word;
      } else { st.dateBox.setAttribute("x", -200); st.dateVal.setAttribute("x", -200); }
      const live = forming(b), q = live && st.want !== "hour" ? chartQuote() : null, day = String(b.t2).slice(0, 10);
      const closeWord = !live ? "סגירה" : q && String(q.date).slice(0, 10) === day ? "עכשיו" : "אחרון";
      st.was = trading();
      // against the candle before it; when days are missing before today's candle, against the last session's close
      const base = !prev ? null : q && q.prev_close && st.frame === "day" && sessionsAfter(prev.t2, b.t, mkId) > 1 ? q.prev_close : prev.c;
      const chg = base ? (b.c / base - 1) * 100 : null, flat = chg !== null && Math.abs(chg) < 0.005;
      // written again only when something in it is new; on the full screen of a phone the usual rows are hidden, and wait for the rest
      const key = [st.frame, st.want, st.i0 + k, st.bars.length, b.t, b.t2, b.o, b.h, b.l, b.c, b.v, live, closeWord, chg].join("|"), onFs = st.fs && phoneBig;
      const cell = (label, value, cls) => h("span", { class: "ex-cell" }, h("span", { class: "muted", text: label + " " }), h("b", { class: "num " + (cls || ""), text: value }));
      const unit = st.want === "day" ? "" : st.want === "hour" ? " שעות" : st.want === "week" ? " שבועות" : st.want === "month" ? " חודשים" : " שנים";
      const step = (d, sign, word) => h("button", { type: "button", class: "ex-step", "aria-label": word, title: word, disabled: st.i0 + k + d < 0 || st.i0 + k + d >= st.bars.length, text: sign, onclick: () => stepTo(d) });
      if (key !== st.infoKey && !(dt && onFs)) { st.infoKey = key; info.replaceChildren(...[
        h("div", { class: "ex-when" }, big ? h("span", { class: "ex-steps" }, step(-1, "‹", "הנר הקודם"), step(1, "›", "הנר הבא")) : null,
          h("b", { text: exLabel(b, st.frame) }), live ? h("span", { class: "chip wait", text: "עוד נסחר" }) : null),
        h("div", { class: "ex-nums" },
          cell("פתיחה", f(b.o)), cell("גבוה", f(b.h)), cell("נמוך", f(b.l)), cell(closeWord, f(b.c)),
          chg === null ? cell("שינוי", "–") : cell("שינוי", flat ? "0.00%" : fmtSigned(chg, 2), flat ? "" : chg < 0 ? "neg" : "up"),
          cell("טווח", fmtNum((b.h / b.l - 1) * 100, 2) + "%"), cell("נפח", shortVol(b.v)), st.frame !== "day" && st.frame !== "hour" ? cell("ימי מסחר", String(b.n)) : null)].filter(Boolean)); }
      const before = st.dayRef, nowKey = [st.nowV, before].join("|"), maOn = [5].concat(MA_DAYS).filter((nn) => st.ma[nn]), fsKey = [key, nowKey, maOn].join("|");
      if (onFs && !dt) fitFs(b, maOn);
      if (onFs && (!dt || fsKey !== st.fsKey)) {
        fsRow(b, [b.o, b.h, b.l, b.c].map(f), chg === null ? null : flat ? "0.00%" : fmtSigned(chg, 2), flat ? "" : chg < 0 ? "neg" : "up");
        const day = before ? (st.nowV / before - 1) * 100 : null;
        if (nowKey !== st.nowKey) fsPrice.replaceChildren(...[h("b", { class: "num", dir: "ltr", text: f(st.nowV) }), day === null ? null : h("b", { class: "num small " + (Math.abs(day) < 0.005 ? "" : day < 0 ? "neg" : "up"), dir: "ltr", text: fmtSigned(day, 2) })].filter(Boolean));
        fsMaRow(maOn, (nn) => { const v = ma(nn, st.i0 + k); return v === null ? "–" : f(v); });
        st.nowKey = nowKey;
      }
      const other = fsKey !== st.fsKey;
      st.fsKey = fsKey;
      if (dt && !other) return;
      // each average at that candle; an arrow when its line is off the chart, over it or under it
      const span = st.want === "day" ? "ימים" : unit.trim();
      if (maChips.cap && maChips.cap.textContent !== "ממוצע" + span) maChips.cap.replaceChildren(h("span", { text: "ממוצע" }), h("span", { text: span }));
      let long = 0;
      for (const nn of [5].concat(MA_DAYS)) {
        const el = maChips[nn];
        if (!el) continue;
        const v = ma(nn, st.i0 + k), off = v === null || !st.geo ? "" : v > st.geo.hi ? "↑" : v < st.geo.lo ? "↓" : "";
        el.textContent = v === null ? "–" : off + f(v);
        el.title = v === null ? "אין מספיק נרות לממוצע הזה" : off ? "הקו " + (off === "↑" ? "מעל " : "מתחת ל") + "טווח המחירים שמוצג" : "";
        long = Math.max(long, el.textContent.length);
      }
      if (long > (st.maLong || 0)) fitMa();                               // a longer price: does it still fit in its box
    }
    const shortVol = (v) => { const a = Math.abs(v || 0); return a >= 1e9 ? fmtNum(v / 1e9, 2) + "B" : a >= 1e6 ? fmtNum(v / 1e6, 2) + "M" : a >= 1e4 ? fmtNum(v / 1e3, 0) + "K" : fmtNum(v || 0, 0); };
    // one candle back or forward (a finger covers several): the chart follows when the candle is off the screen
    function stepTo(d) {
      const at = st.i0 + shownBar() + d, x0 = at - st.v0, off = x0 < -1e-6 ? x0 : x0 + 1 > st.vn + 1e-6 ? x0 + 1 - st.vn : 0;
      if (at < 0 || at >= st.bars.length) return;
      if (off) { hold(); win(st.v0 + off, st.vn); }
      st.hover = at - st.i0;
      if (off) { st.n = st.i1 - st.i0; soft(); }
      if (!st.ed) placeCross(st.bars[at].c);
      showInfo();
      const again = info.querySelectorAll(".ex-step")[d < 0 ? 0 : 1];
      if (again) again.focus({ preventScroll: true });
    }
    // pointer -> chart: the bar under it, and the price; while drawing, the price snaps to the bar's open, high,
    // low or close when it is within 8 pixels of one, so a line can start exactly on a candle
    // 2.123: sideways, turned by the program: the chart's right is the screen's bottom, its bottom the screen's left
    const toXY = (ev) => { const rc = svg.getBoundingClientRect(); return st.turn ? { px: (ev.clientY - rc.top) * W / rc.height, py: (rc.right - ev.clientX) * H / rc.width } : { px: (ev.clientX - rc.left) * W / rc.width, py: (ev.clientY - rc.top) * H / rc.height }; };
    function pointAt(ev, off) {                                  // off: how far from the thing it holds the finger is
      const G = st.geo, q = toXY(ev), px = q.px - (off ? off.dx : 0), py = q.py - (off ? off.dy : 0);
      if (!G || !st.n) return null;
      const k = Math.max(0, Math.min(st.n - 1, Math.floor((px - pad.l) / G.slot + st.v0) - st.i0)), b = st.bars[st.i0 + k];
      let p = G.price(Math.min(pb, Math.max(pad.t, py)));
      let best = 8;
      for (const v of [b.o, b.h, b.l, b.c]) { const dpx = Math.abs(G.y(v) - py); if (dpx < best) { best = dpx; p = v; } }
      return { k: k, t: b.t, p: p, px: px, py: py };
    }
    // the alert editor's pointer (2.61): mouse and finger alike
    const grabGap = phoneBig ? 16 : 7;
    const alertNear = (py) => {
      if (!st.geo || st.ed) return null;
      let best = null, gap = grabGap;
      for (const side of ["above", "below"]) {
        const v = (st.alerts || {})[side];
        if (!v || v < st.geo.lo || v > st.geo.hi) continue;
        const dd = Math.abs(st.geo.y(v) - py);
        if (dd <= gap) { gap = dd; best = { side: side, v: v }; }
      }
      return best;
    };
    function dragTo(py) {
      const G = st.geo, ed = st.ed;
      if (!G || !ed || !edDrag) return;
      const perUnit = (G.hi - G.lo) / (pb - pad.t);
      let p = edDrag.price0 + (edDrag.py0 - py) * perUnit * (edDrag.fine ? 0.2 : 1), snap = null;
      p = Math.min(G.hi, Math.max(G.lo, p));
      if (!edDrag.fine) {
        let best = phoneBig ? 7 : 5;
        for (const [v, word] of snapPoints()) { const dd = Math.abs(G.y(v) - G.y(p)); if (dd < best) { best = dd; p = v; snap = word; } }
      }
      setDraft(p, snap, false);
    }
    // a point of the ruler under the pointer (a finger gets a wider circle)
    function fibNear(q) {
      if (!big || !st.fibGeo || st.tool) return null;
      const reach = phoneBig ? (st.fibEd ? 32 : 22) : 10;
      let best = null, gap = reach;
      for (const k of ["a", "b"]) { const [fx, fy] = st.fibGeo[k], dd = Math.hypot(fx - q.px, fy - q.py); if (dd <= gap) { gap = dd; best = k; } }
      return best;
    }
    function tapPrice(py) {
      const G = st.geo;
      let p = G.price(Math.min(pb, Math.max(pad.t, py))), snap = null, best = phoneBig ? 9 : 6;
      for (const [v, word] of snapPoints()) { const dd = Math.abs(G.y(v) - py); if (dd < best) { best = dd; p = v; snap = word; } }
      return { p: p, snap: snap };
    }
    if (big) {
      svg.addEventListener("pointerdown", (ev) => {
        if (ev.button > 0 || !st.n || st.tool) return;
        if (edDrag && edDrag.id !== ev.pointerId) {                // a second finger: a pinch, not a drag - undo the start
          const d = edDrag; edDrag = null;
          if (st.ed && d.moved) setDraft(d.price0, null, false);
          return;
        }
        if (ev.pointerType === "touch" && !ev.isPrimary) return;
        const q = toXY(ev);
        if (lp) { clearTimeout(lp.timer); lp = null; }                       // a second finger: a pinch, not a press
        // 2.122: a finger that starts to move the chart on one of the points must not move the point: it takes a tap first
        const fk = !st.ed && !st.pick && (ev.pointerType === "mouse" || st.fibSel) ? fibNear(q) : null;
        if (fk) {                                                            // 2.68: a point of the ruler
          ev.preventDefault();
          fibDrag = { id: ev.pointerId, which: fk, dx: q.px - st.fibGeo[fk][0], dy: q.py - st.fibGeo[fk][1], x0: q.px, y0: q.py, moved: false };
          hold();
          try { svg.setPointerCapture(ev.pointerId); } catch (e) { /* fine */ }
          draw();
          return;
        }
        if (st.ed) {
          ev.preventDefault();
          if (sheetInput && document.activeElement === sheetInput) sheetInput.blur();     // the chart takes over from the typing
          edDrag = { id: ev.pointerId, py0: q.py, px0: q.px, price0: st.ed.price, fine: q.px > W - pad.r - 4, moved: false };
          try { svg.setPointerCapture(ev.pointerId); } catch (e) { /* fine */ }
          return;
        }
        const grab = q.py <= pb && !st.fibEd ? alertNear(q.py) : null;
        if (grab) {
          ev.preventDefault();
          edDrag = { id: ev.pointerId, py0: q.py, px0: q.px, price0: grab.v, fine: false, moved: false, grab: grab };
          try { svg.setPointerCapture(ev.pointerId); } catch (e) { /* fine */ }
          return;
        }
        if (ev.pointerType === "touch" && ev.isPrimary && q.py <= pb && !st.fibEd) {
          lp = { id: ev.pointerId, px: q.px, py: q.py, timer: setTimeout(() => {
            if (!lp) return;
            const at = tapPrice(lp.py);
            openEditor(at.p, null, { drag: true });
            edDrag = { id: lp.id, py0: lp.py, px0: lp.px, price0: at.p, fine: false, moved: false };
            try { svg.setPointerCapture(lp.id); } catch (e) { /* fine */ }
            quietClickUntil = Date.now() + 900; lp = null;
          }, 480) };
        }
      });
      svg.addEventListener("pointermove", (ev) => {
        const q = toXY(ev);
        if (fibDrag && fibDrag.id === ev.pointerId) {
          ev.preventDefault();
          if (!fibDrag.moved && Math.hypot(q.px - fibDrag.x0, q.py - fibDrag.y0) < 4) return;
          fibDrag.moved = true;
          const at = pointAt(ev, fibDrag);
          if (at) { st.fibPts[fibDrag.which] = fibSpot(st.bars[st.i0 + at.k], at.p); st.fibMine = true; soft(true); }
          return;
        }
        if (lp && lp.id === ev.pointerId && Math.hypot(q.px - lp.px, q.py - lp.py) > 9) { clearTimeout(lp.timer); lp = null; }
        if (!edDrag || edDrag.id !== ev.pointerId) {
          if (!st.ed && ev.pointerType === "mouse") svg.style.cursor = fibNear(q) && !st.pick ? "move" : q.py <= pb && !st.fibEd && alertNear(q.py) ? "ns-resize" : "";
          return;
        }
        ev.preventDefault();
        if (!edDrag.moved && Math.abs(q.py - edDrag.py0) < 3) return;
        if (!edDrag.moved) {
          edDrag.moved = true;
          if (edDrag.grab) { const gb = edDrag.grab, keepDrag = edDrag; openEditor(gb.v, gb.side, { drag: true }); edDrag = keepDrag; edDrag.grab = null; }
          if (sheet) sheet.classList.add("dragging");
        }
        dragTo(q.py);
      });
      const endPointer = (ev) => {
        if (fibDrag && fibDrag.id === ev.pointerId) {
          const d = fibDrag, q = toXY(ev), went = d.moved || Math.hypot(q.px - d.x0, q.py - d.y0) >= 4;
          const at = went && ev.type === "pointerup" ? pointAt(ev, d) : null;              // where the finger left, also when it was quick
          if (at) st.fibPts[d.which] = fibSpot(st.bars[st.i0 + at.k], at.p);
          fibDrag = null; quietClickUntil = Date.now() + 450;
          if (went) fibKeep(); else draw();                                                  // a press that moved nothing is not a measure of his
          return;
        }
        if (lp && lp.id === ev.pointerId) { clearTimeout(lp.timer); lp = null; }
        if (!edDrag || edDrag.id !== ev.pointerId) return;
        const d = edDrag; edDrag = null;
        quietClickUntil = Date.now() + 450;
        if (d.grab && !d.moved) { if (ev.type !== "pointercancel") openEditor(d.grab.v, d.grab.side); return; }     // a tap on the line: edit it
        if (!d.moved && st.ed && d.py0 <= pb && ev.type !== "pointercancel") { const at = tapPrice(d.py0); setDraft(at.p, at.snap, false); }   // a tap: the line goes there
        if (sheet && sheet.classList.contains("dragging")) { sheet.classList.remove("dragging"); requestAnimationFrame(() => keepInView(false)); }  // the panel, now
      };
      svg.addEventListener("pointerup", endPointer);
      svg.addEventListener("pointercancel", endPointer);
    }
    // 2.63, user: "zoom also on the price, as in TradingView - down to agorot; by spreading and pinching with the
    // fingers only on the price's numbers on the right". The smallest range keeps a label per cent (agora), the
    // largest a few times the automatic one. Two taps on the numbers, or "⟲ אוטו", bring the automatic range back.
    // the range by hand stays on the candles: never under zero, and part of the candles is always on the screen
    function holdY(z) {
      const span = z.hi - z.lo, vis = Math.max(st.visHi - st.visLo, span * 0.02), keep = Math.min(span, vis) * 0.3;
      let lo = Math.min(Math.max(z.lo, st.visLo + keep - span), st.visHi - keep);
      if (lo < 0 && st.visLo > 0) lo = 0;
      return { lo: lo, hi: lo + span };
    }
    const onAxis = (q) => q.px >= W - pad.r - 2 && q.py <= pb + 4;
    function setPriceRange(pc, span, cy) {
      const mid = Math.abs(pc) || 1, dec = r.market === "TA" ? (mid >= 100 ? 0 : 1) : 2;
      const minSpan = Math.pow(10, -dec) * Math.max(6, Math.round((pb - pad.t) / (phoneBig ? 22 : 26)));
      const autoSpan = (st.autoHi - st.autoLo) || mid * 0.1;
      span = Math.min(Math.max(span, minSpan), autoSpan * 3);          // 2.121: three times the automatic range at most (it was 8: the candles became a flat strip)
      const frac = Math.min(1, Math.max(0, (cy - pad.t) / (pb - pad.t)));
      const lo = pc - (1 - frac) * span;
      st.yz = { lo: lo, hi: lo + span };
      if (st.busy) soft(); else draw();
    }
    const autoY = () => { st.yz = st.held = null; soft(); };     // back to the automatic range
    let lastAxisTap = 0;
    svg.addEventListener("dblclick", (ev) => { if (big && st.yz && onAxis(toXY(ev))) { ev.preventDefault(); autoY(); } });
    let dragFrom = null, fingerAt = 0;
    // the chart follows the pointer (from: where it was pressed, and the price's range then if it was set by hand)
    function moveTo(q0, from, free) {
      // 2.64, user: "at some point the chart no longer moves up and down, only sideways, until I zoom the price":
      // in the automatic range a finger moved only in time. Now a clearly vertical drag frees the price (as in
      // TradingView) from the range on screen, and "⟲ אוטו" brings the automatic range back.
      // 2.124: vertical against the farthest it went sideways: a finger that goes there and back drifts up or down on its way
      from.far = Math.max(from.far || 0, Math.abs(q0.px - from.x));
      if (!from.yz && Math.abs(q0.py - from.y) > free && Math.abs(q0.py - from.y) > 1.6 * from.far) { from.yz = { lo: st.geo.lo, hi: st.geo.hi }; from.y = q0.py; }
      st.grab.px = q0.px;
      if (from.yz) {                                           // the price set by hand: the drag moves it up and down too
        const dp = (q0.py - from.y) * (from.yz.hi - from.yz.lo) / (pb - pad.t);
        st.yz = { lo: from.yz.lo + dp, hi: from.yz.hi + dp };
      }
      soft();
    }
    // 2.122: after a tap the phone also sends a mouse's move to the same place. It drew the cross and its "+" under the
    // finger, and the tap that followed fell on the "+": on the last candles a tap opened an alert instead of the candle
    svg.addEventListener("pointerdown", (ev) => { fingerAt = ev.pointerType === "touch" ? Date.now() : 0; }, true);
    svg.addEventListener("mousemove", (ev) => {
      if (fibDrag || Date.now() - fingerAt < 1500) return;
      if (dragFrom && !st.tool) {
        const q0 = toXY(ev);
        if (!st.grab) { if (!st.geo || Math.hypot(q0.px - dragFrom.x, q0.py - dragFrom.y) < 3) return; grabAt(dragFrom.x); }
        moveTo(q0, dragFrom, 24);
        return;
      }
      const q = pointAt(ev);
      if (!q) return;
      if (q.k !== st.hover) { st.hover = q.k; showInfo(); }
      if (st.ed || edDrag) return;
      placeCross(q.p);
      if (st.tool === "trend" && st.pending) {
        const a = st.pending;
        st.preview.setAttribute("x1", st.x(barAt(st.bars, a.t) - st.i0)); st.preview.setAttribute("y1", st.geo.y(a.p));
        st.preview.setAttribute("x2", st.x(q.k)); st.preview.setAttribute("y2", st.geo.y(q.p));
      }
    });
    // a mouse that left the chart; a finger that was lifted is not one (2.121: the tapped candle's numbers vanished at once)
    svg.addEventListener("pointerleave", (ev) => { if (ev.pointerType !== "mouse") return; st.hover = -1; dragFrom = null; letGo(); if (st.crossY) placeCross(null); showInfo(); });
    svg.addEventListener("mousedown", (ev) => { if (!st.tool && !st.ed && !edDrag && !fibDrag) { const q0 = toXY(ev); dragFrom = { x: q0.px, y: q0.py, yz: st.yz ? Object.assign({}, st.yz) : null }; ev.preventDefault(); } });
    svg.addEventListener("mouseup", () => { dragFrom = null; if (st.grab) quietClickUntil = Date.now() + 300; letGo(); });      // the click that ends a drag marks nothing
    let touch = null, tapMoved = false;
    const topBars = () => (EX_CHAIN[st.want].indexOf(st.frame) < EX_CHAIN[st.want].length - 1 ? Infinity : maxBars());
    const offRange = () => rangeBox.querySelectorAll("button.on").forEach((x) => x.classList.remove("on"));      // zoomed by hand: no range button is right
    if (big) {
      const dist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), midOf = (t) => toXY({ clientX: (t[0].clientX + t[1].clientX) / 2, clientY: (t[0].clientY + t[1].clientY) / 2 }).px;
      // two fingers hold the point of the chart that is between them
      const pinchFrom = (t) => ({ pinch: dist(t[0], t[1]), span: st.vn, at: st.v0 + (midOf(t) - pad.l) / st.geo.slot });
      svg.addEventListener("touchstart", (ev) => {
        if (st.tool || !st.n) { touch = null; return; }
        const t = ev.touches;
        st.busy = true;                                        // the live price waits for the finger to leave
        if (t.length >= 2) {                                   // two fingers: on the price's numbers the price, elsewhere the time
          tapMoved = true; letGo();
          const a = toXY(t[0]), b2 = toXY(t[1]);
          touch = onAxis({ px: (a.px + b2.px) / 2, py: (a.py + b2.py) / 2 }) && st.geo
            ? { vz: Math.max(14, Math.abs(a.py - b2.py)), lo: st.geo.lo, hi: st.geo.hi, pc: st.geo.price((a.py + b2.py) / 2) }
            : pinchFrom(t);
          return;
        }
        if (st.ed || edDrag || fibDrag) { touch = null; return; }
        tapMoved = false;
        const q0 = toXY(t[0]);
        touch = { x: q0.px, y: q0.py, yz: st.yz ? Object.assign({}, st.yz) : null };
      }, { passive: true });
      svg.addEventListener("touchmove", (ev) => {
        if (!touch || st.tool) { if (st.ed || edDrag || fibDrag) ev.preventDefault(); return; }
        if (!touch.vz && !touch.pinch && (st.ed || edDrag)) { ev.preventDefault(); return; }
        ev.preventDefault();
        const t = ev.touches, N = st.bars.length;
        if (touch.vz && t.length >= 2) {
          const a = toXY(t[0]), b2 = toXY(t[1]);
          setPriceRange(touch.pc, (touch.hi - touch.lo) * touch.vz / Math.max(14, Math.abs(a.py - b2.py)), (a.py + b2.py) / 2);
        } else if (touch.pinch && t.length >= 2) {
          tapMoved = true;
          const want = Math.min(N, Math.max(10, Math.min(topBars(), touch.span * touch.pinch / Math.max(1, dist(t[0], t[1])))));
          st.hover = -1; st.held = null; offRange();
          win(touch.at - (midOf(t) - pad.l) * want / (W - pad.l - pad.r), want);
          if (refit()) { draw(); touch = pinchFrom(t); } else soft();              // another frame: go on from here
        } else if (!touch.pinch && !touch.vz && t.length === 1) {
          const q0 = toXY(t[0]);
          if (!st.grab) {                                      // a finger that rests on the chart always moves a little: up to 6 points it is a tap
            if (!st.geo || Math.hypot(q0.px - touch.x, q0.py - touch.y) <= 6) return;
            tapMoved = true; st.hover = -1; st.crossP = null;                       // the tapped candle moves away
            if (lp) { clearTimeout(lp.timer); lp = null; }                        // it moves the chart: not a long press
            grabAt(touch.x + Math.max(-6, Math.min(6, q0.px - touch.x)));             // and it goes on from there, without those 6 points
            touch.y += Math.max(-6, Math.min(6, q0.py - touch.y));
          }
          moveTo(q0, touch, 26);
        }
      }, { passive: false });
      svg.addEventListener("touchend", (ev) => {
        if (!ev.touches.length) { touch = null; st.busy = false; if (st.yz) st.yz = holdY(st.yz); letGo(); if (sheet && sheet.classList.contains("dragging") && !edDrag) sheet.classList.remove("dragging"); }
        else if (touch && (touch.vz || touch.pinch)) touch = null;   // one finger left after a pinch: no pan from there
      });
      svg.addEventListener("touchcancel", () => { touch = null; st.busy = false; letGo(); });
    }
    svg.addEventListener("click", (ev) => {
      if (Date.now() < quietClickUntil) return;                // the end of a drag
      if (!st.tool && !big) { openExplorer(r); return; }       // the small chart: a tap opens it on the whole screen
      if (st.ed) return;                                       // the alert editor has its own pointer
      if (!st.tool) {                                           // full screen: a tap shows that candle's numbers
        if (tapMoved) { tapMoved = false; return; }
        if (st.pick) { pickPoint(ev); return; }
        if (big && onAxis(toXY(ev))) {
          if (st.yz && Date.now() - lastAxisTap < 400) { lastAxisTap = 0; autoY(); return; }
          lastAxisTap = Date.now();
        }
        const q = pointAt(ev), sel = !!st.fibEd || touchy && big && !!fibNear(toXY(ev));
        if (sel !== st.fibSel) { st.fibSel = sel; draw(); }                 // the ruler's points open to the finger, or close
        if (q) { st.hover = q.k; showInfo(); placeCross(sel ? null : q.p); }       // the "+" of an alert would stand on the point
        return;
      }
      const q = pointAt(ev);
      if (!q) return;
      const p = Math.round(q.p * 10000) / 10000;
      if (st.tool === "hline") { st.draw.push({ type: "hline", p: p }); saveDrawings(r.symbol, st.draw); setTool("hline"); return; }
      if (!st.pending) { st.pending = { t: q.t, p: p }; return; }
      st.draw.push({ type: "trend", a: st.pending, b: { t: q.t, p: p } });
      saveDrawings(r.symbol, st.draw);
      setTool("trend");
    });
    svg.addEventListener("wheel", (ev) => {
      if (!st.n) return;
      ev.preventDefault();
      const qw = toXY(ev);
      if (big && st.geo && onAxis(qw)) { setPriceRange(st.geo.price(qw.py), (st.geo.hi - st.geo.lo) * (ev.deltaY > 0 ? 1.15 : 1 / 1.15), qw.py); return; }
      // what is under the pointer stays under it
      const want = Math.min(st.bars.length, Math.max(10, Math.min(topBars(), st.vn * (ev.deltaY > 0 ? 1.2 : 1 / 1.2)))), px = Math.min(W - pad.r, Math.max(pad.l, qw.px)) - pad.l;
      st.hover = -1; st.held = null; offRange();
      win(st.v0 + px / st.geo.slot - px * want / (W - pad.l - pad.r), want);
      if (refit()) draw(); else soft();
    }, { passive: false });
    const frameSeg = seg(EX_FRAMES, st.want, (v) => load(v)), modeSeg = seg([["candles", "נרות"], ["line", "קו"]], st.mode, (v) => { st.mode = v; setChartMode(v); draw(); });
    frameSeg.classList.add("wide");
    if (!big) svg.classList.add("tap-full");
    if (big) loadAlerts();
    // measured when it stands on the screen, and again when its width changes (the phone turned, the window resized)
    const settle = () => { if (!svg.isConnected) return; st.shown = true; fitSize(); };
    if (window.ResizeObserver) new ResizeObserver(settle).observe(place);
    requestAnimationFrame(settle);
    if (opts.compact && !big) {
      load(home);
      maKey = h("div", { class: "ma-key muted small" }); maKeySay();
      return h("div", { class: "chartbox ex-box ex-compact" }, place, maKey,
        h("div", { class: "ex-openrow" }, h("button", { type: "button", class: "btn sm", "data-help": "chart-full", text: "⤢ מסך מלא", onclick: (ev) => { ev.stopPropagation(); openExplorer(r, true); } }),
          h("span", { class: "muted small", text: (home === "week" ? "גרף שבועי · " : weeklyScan() ? "גרף יומי · " : "") + "נגיעה בגרף: כל הכלים" })), msg);
    }
    buildMa();
    const drawTools = h("div", { class: "ex-tools" }, toolBtns, undoBtn, clearBtn);
    // ---- the full screen (2.123)
    const lent = [];                                             // controls that moved to the sheet, and the way back of each
    function lend(node, to) {
      const mark = document.createComment(""), hid = node.hidden;
      node.replaceWith(mark); node.hidden = false; to.append(node);
      lent.push(() => { node.hidden = hid; mark.replaceWith(node); });
    }
    function openTool(name) {
      if (st.fibEd) { st.fibEd = null; st.fibSel = false; stopPick(); }
      if (st.tool) setTool(st.tool);                             // the drawing tool is put down with its controls
      while (lent.length) lent.pop()();
      fsSheet.replaceChildren(); fsSheet.hidden = !name; fsSheet.classList.toggle("fe", name === "fib"); fsSheet.parentElement.parentElement.classList.toggle("fe-open", name === "fib");
      st.sheet = name || null;
      if (name === "time") { const at = h("div", { class: "ex-tools ex-top" }); fsSheet.append(at); lend(frameSeg, at); lend(rangeBox, at); const hid = autoNote.hidden; lend(autoNote, fsSheet); autoNote.hidden = hid; }
      if (name === "ma") { const at = h("div", { class: "ex-tools ex-top" }); lend(maBar, fsSheet); fsSheet.append(at); lend(modeSeg, at); lend(ma5, at); }
      if (name === "draw") lend(drawTools, fsSheet);
      if (name === "fib") fsSheet.append(fibEditor());
      fsTools.querySelectorAll("button").forEach((b) => { const on = b.getAttribute("data-k") === name; b.classList.toggle("on", on); b.setAttribute("aria-pressed", on ? "true" : "false"); });
      fitSize(); draw();
    }
    // wide: the tools and the sheet stand beside the chart. The program turns the chart itself (many phones are locked upright);
    // when the phone was turned too, there is nothing left to turn
    function fsShape() {
      const ov = svg.closest(".ex-overlay"), flat = window.innerWidth > window.innerHeight;
      if (!ov) return;
      if (flat) st.turn = false;
      ov.classList.toggle("turn", st.fs && st.turn);
      ov.classList.toggle("wide", st.fs && (!phoneBig || flat || st.turn));
      turnBtn.hidden = flat; turnBtn.textContent = st.turn ? "⟲ לאורך" : "⟳ לרוחב";
    }
    function setTurn(on) { st.turn = !!on; fsShape(); fitSize(); draw(); }
    // each line in one row. 2.124: measured only when the chart rests, and for the longest numbers there are around - the letters
    // grew and shrank, and a second line came and went under the finger, with every candle that passed
    const fitFs = (b, maOn) => {
      const ov = svg.closest(".ex-overlay"), flat = ov && ov.classList.contains("wide");
      if (!ov || fibDrag || !st.n) return;
      let p = "", c = 0;
      for (let i = Math.max(0, Math.floor(st.v0 - st.vn)), z = Math.min(st.bars.length, Math.ceil(st.v0 + 2 * st.vn)); i < z; i++) {
        const q = st.bars[i], t = f(q.h); if (t.length > p.length) p = t;
        if (i > 0) c = Math.max(c, Math.abs(q.c / st.bars[i - 1].c - 1) * 100);
      }
      p = p.replace(/\d/g, "8"); let chg = "\u2212" + fmtNum(c, 2).replace(/\d/g, "8") + "%";
      const at = [flat, fsTop.clientWidth, st.frame, maOn].join(":"), was = st.fsLong;      // and never back to shorter ones: the rows do not change under a chart that is moved there and back
      if (was && was.at === at) { if (was.p.length > p.length) p = was.p; if (was.chg.length > chg.length) chg = was.chg; }
      st.fsLong = { at: at, p: p, chg: chg };
      if (flat) for (const el of [fsNums, fsFib]) { el.style.removeProperty("--fit"); el.classList.remove("two"); el._key = null; } else { fsOne.style.removeProperty("--fit"); fsOne._key = null; }
      const rows = flat ? [fsOne, fsMa] : [fsNums, fsFib, fsMa], keys = rows.map((el) => [el.clientWidth, st.frame, p.length, chg.length, maOn, fsFib.textContent.length].join(":"));
      if (rows.every((el, i) => el._key === keys[i])) return;
      fsRow(b, [p, p, p, p], chg, ""); fsMaRow(maOn, () => p);
      // a row that was one line stays one line when longer numbers come (its letters go smaller than usual): a second line would push the chart
      rows.forEach((el, i) => { fitRow(el, was && was.at === at && el._key && !el.classList.contains("two") ? 0.62 : 0.74); el._key = keys[i]; });
    };
    function setFs(on) {
      const ov = svg.closest(".ex-overlay");
      if (!ov || !!on === st.fs) return;
      if (st.ed) closeEditor(true);
      if (st.sheet) openTool(null);
      st.fs = !!on; st.fsFor = null;
      if (!on) st.turn = false;
      ov.classList.toggle("fs", st.fs); ov.scrollTop = 0;
      fsShape();
      if (opts.onFs) opts.onFs(st.fs);
      fitSize(); draw();
    }
    // ---- the ruler's editor (2.123), user 2026-12-23: "make an option for a full editing of the Fibonacci". Its points: dragged on
    // the chart, moved a candle or a price step at a time, by date, by typing, marked anew with two taps, or the last rise or
    // fall as the program measures it. Its levels and its look: fibLook, for every stock. Every change is on the chart at once
    // and kept; "↶" goes back to what was here when the editor was opened.
    // a point on a candle, on the very day of a week's or a month's low or high
    function fibSpot(b, p) {
      const v = Math.round(p * 10000) / 10000;
      if (!(b.n > 1)) return { t: b.t, p: v };
      const hit = st.rows.find((x) => x[0] >= b.t && x[0] <= b.t2 && (Math.abs(x[2] - v) < 1e-6 || Math.abs(x[3] - v) < 1e-6));
      return { t: hit ? hit[0] : Math.abs(b.c - v) < 1e-6 ? b.t2 : b.t, p: v };
    }
    // points that were moved by hand: the earlier one is the start; kept, and drawn
    function fibKeep() {
      const P = st.fibPts;
      if (P && P.a.t > P.b.t) st.fibPts = { a: P.b, b: P.a };
      st.fibMine = true; saveFibPts(r.symbol, st.fibPts); hold(); soft(true); feChanged();
    }
    function feChanged() { const E = st.fibEd; if (E) E.undo.disabled = JSON.stringify(fibKept(r.symbol)) === E.was && JSON.stringify(fibLook()) === E.look; }
    function stopPick() { if (!st.pick) return; st.pick = null; svg.classList.remove("drawing"); if (st.fibEd && st.fibEd.sync) st.fibEd.sync(); }
    // two taps: the candle where the move began, the one where it ended; on each the end nearer to the finger, its high or its low
    function pickPoint(ev) {
      const at = pointAt(ev), G = st.geo;
      if (!at) return;
      const b = st.bars[st.i0 + at.k], q = fibSpot(b, Math.abs(G.y(b.h) - at.py) <= Math.abs(G.y(b.l) - at.py) ? b.h : b.l);
      st.hover = at.k;
      if (!st.pick.a) { st.pick.a = q; draw(); return; }
      if (q.t === st.pick.a.t || q.p === st.pick.a.p) { toast("זה אותו נר. גע בנר אחר, שבו המהלך נגמר."); return; }
      st.fibPts = { a: st.pick.a, b: q };
      stopPick(); fibKeep();
    }
    function openFib() {
      if (!fibLines()) setFibLines(true);
      if (!st.fs) { setFs(true); st.fsFor = "fib"; }
      openTool("fib");
      fibAll();
    }
    function endFib() { const back = st.fsFor === "fib"; openTool(null); if (back) setFs(false); }
    // both points on the screen, with a little room before the first
    function fibAll() {
      const P = st.fibPts;
      if (!P || !st.bars.length) return;
      const up = P.b.p > P.a.p, i = Math.min(fibBar(P.a, up), fibBar(P.b, !up)), i0 = Math.max(0, i - Math.max(4, Math.round((st.bars.length - i) * 0.12)));
      if (i < 0 || (i >= st.i0 + Math.max(3, Math.round((st.i1 - st.i0) * 0.08)) && fibBar(P.b, !up) < st.i1) || st.bars.length - i0 > maxBars()) return;
      const from = Math.min(i0, st.v0);
      st.hover = -1; win(from, st.bars.length - from); offRange(); draw();
    }
    function fibEditor() {
      const E = st.fibEd = { was: JSON.stringify(fibKept(r.symbol)), look: JSON.stringify(fibLook()), sync: null };
      st.fibSel = true;
      if (!S.fibTab) S.fibTab = "pts";
      const head = h("div", { class: "fe-head" }), body = h("div", { class: "fe-body" }), tabs = { pts: fePoints, lv: feLevels, look: feLook };
      lend(fibRow, head);
      E.show = (t) => { if (t) S.fibTab = t; stopPick(); E.sync = null; body.replaceChildren(...[].concat(tabs[S.fibTab](E)).filter(Boolean)); body.scrollTop = 0; if (E.sync) E.sync(); feChanged(); };
      E.undo = h("button", { type: "button", class: "btn sm fe-undo", title: "ביטול השינויים: חזרה למה שהיה כשפתחת את העריכה", "aria-label": "↶ בטל את השינויים", disabled: true, onclick: () => {
        putFibPts(r.symbol, JSON.parse(E.was)); setFibLook(JSON.parse(E.look)); fibSet(); draw(); E.show(); } }, "↶", h("span", { text: " בטל" }));
      E.show();
      return h("div", { class: "fib-ed", role: "group", "aria-label": "עריכת פיבונאצ'י" }, head,
        h("div", { class: "fe-bar" }, seg([["pts", "נקודות"], ["lv", "רמות"], ["look", "מראה"]], S.fibTab, (t) => E.show(t)), E.undo, h("button", { type: "button", class: "btn sm primary fe-done", text: "✓ סיום", onclick: endFib })), body);
    }
    // the two points
    function fePoints(E) {
      const cells = {}, low = (k) => (k === "a") === (st.fibPts.b.p > st.fibPts.a.p);
      const put = (k, q) => { st.fibPts[k] = q; fibKeep(); const at = fibBar(q, low(k)); if (at >= 0 && (at < st.i0 || at >= st.i1)) { hold(); win(at - Math.round(st.vn / 4), st.vn); soft(); } };
      // a candle back or forward: to its low, or its high; the start stays before the end
      const step = (k, d) => {
        const P = st.fibPts, at = P && fibBar(P[k], low(k)) + d, other = P && fibBar(P[k === "a" ? "b" : "a"], !low(k));
        if (!P || at < 0 || at >= st.bars.length || (k === "a" ? at >= other : at <= other)) return;
        put(k, fibSpot(st.bars[at], low(k) ? st.bars[at].l : st.bars[at].h));
      };
      const days = () => (st.want === "hour" ? (EX_DATA[r.symbol + ":day"] || {}).rows || [] : st.rows);
      const line = (k) => {
        const c = cells[k] = { kind: h("span", { class: "muted small" }), day: h("b", { class: "num", dir: "ltr" }) };
        c.cal = h("input", { type: "date", class: "fe-cal", "aria-label": k === "a" ? "תאריך תחילת המהלך" : "תאריך סוף המהלך" });
        c.cal.addEventListener("click", () => { try { c.cal.showPicker(); } catch (e) { /* the browser opens it by itself */ } });
        c.cal.addEventListener("change", () => {
          const R = days(), x = R.filter((q) => q[0] <= c.cal.value).pop(), P = st.fibPts;
          if (x && P && c.cal.value >= R[0][0]) put(k, { t: x[0], p: low(k) ? x[3] : x[2] });
          E.sync();
        });
        c.price = h("input", { type: "text", inputmode: "decimal", class: "num fe-price", dir: "ltr", autocomplete: "off", "aria-label": k === "a" ? "מחיר תחילת המהלך" : "מחיר סוף המהלך" });
        c.price.addEventListener("input", () => { const v = readNum(c.price.value); if (v > 0 && st.fibPts) { st.fibPts[k] = { t: st.fibPts[k].t, p: Math.round(v * 10000) / 10000 }; fibKeep(); } });
        c.price.addEventListener("focus", () => c.price.select());
        c.price.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); c.price.blur(); } });
        c.price.addEventListener("blur", () => { if (st.fibEd === E && E.sync) E.sync(); });
        const nudge = (sign) => holdBtn(sign > 0 ? "+" : "−", sign > 0 ? "העלה את המחיר" : "הורד את המחיר", "btn fe-step", (n) => {
          const P = st.fibPts; if (!P) return;
          const d = stepOf(P[k].p) * (n > 14 ? 10 : 1), v = Math.max(d, Math.round((P[k].p + sign * d) / d) * d);
          c.price.blur(); P[k] = { t: P[k].t, p: Math.round(v * 10000) / 10000 }; fibKeep(); }, true);
        c.el = h("div", { class: "fe-pt" }, h("div", { class: "fe-name" }, h("b", { text: k === "a" ? "תחילת המהלך" : "סוף המהלך" }), " ", c.kind),
          h("div", { class: "fe-when" }, holdBtn("‹", "נר אחד אחורה", "btn fe-step", () => step(k, -1), true), h("label", { class: "fe-day" }, c.day, c.cal), holdBtn("›", "נר אחד קדימה", "btn fe-step", () => step(k, 1), true)),
          h("div", { class: "fe-at" }, nudge(-1), c.price, nudge(1)));
        return c.el;
      };
      const hint = h("p", { class: "small fe-hint", "aria-live": "polite" });
      const found = (k) => { const fb = (rulers() || {})[k]; return fb && fb.from_date ? fb : null; };
      const last = (text, k) => h("button", { type: "button", class: "ed-chip", text: text, "data-k": k, onclick: () => { stopPick(); st.fibPts = fibAuto(found(k)); fibKeep(); fibAll(); E.sync(); } });
      const rise = last("↗ העלייה האחרונה", "long"), fall = last("↘ הירידה האחרונה", "fall");
      const pick = h("button", { type: "button", class: "ed-chip fe-pick", text: "✛ סמן על הגרף", "aria-pressed": "false", onclick: () => { if (st.pick) stopPick(); else { st.pick = { a: null }; svg.classList.add("drawing"); } E.sync(); draw(); } });
      E.sync = () => {
        const P = st.fibPts;
        for (const k of ["a", "b"]) {
          const c = cells[k], q = P && P[k];
          c.el.hidden = !P;
          if (!q) continue;
          const put1 = (el, key, v) => { if (el[key] !== v) el[key] = v; };
          put1(c.kind, "textContent", P.a.p === P.b.p ? "" : low(k) ? "שפל" : "שיא");
          put1(c.day, "textContent", fmtDate(q.t, true) + "/" + q.t.slice(2, 4) + (q.t.length > 10 ? " " + q.t.slice(11, 16) : ""));
          if (document.activeElement !== c.cal) put1(c.cal, "value", q.t.slice(0, 10));
          if (document.activeElement !== c.price) put1(c.price, "value", brokerNumber(q.p, r.market));
        }
        pick.classList.toggle("on", !!st.pick); pick.setAttribute("aria-pressed", st.pick ? "true" : "false");
        const say = st.pick ? (st.pick.a ? "עכשיו גע בנר שבו המהלך נגמר." : "גע בגרף, בנר שבו המהלך התחיל.") : P ? "גרור את הנקודות על הגרף, או שנה כאן:" : "אין כאן מהלך שהתוכנה מדדה. סמן אותו בעצמך על הגרף.";
        if (hint.textContent !== say) hint.textContent = say;
        hint.classList.toggle("on", !!st.pick);
        for (const b of [rise, fall]) b.disabled = !found(b.getAttribute("data-k"));
      };
      return [hint, line("a"), line("b"), h("div", { class: "fe-chips" }, pick, rise, fall),
        h("p", { class: "muted small", text: "הנקודות נשמרות למניה הזאת בלבד. \"⟲ אוטומטי\" מחזיר את המדידה של התוכנה, שמתעדכנת לבד." })];
    }
    function readNum(text) { const t = String(text).trim().replace(/[\u2212\u2013]/g, "-"); return parseFloat(/,.*\./.test(t) ? t.replace(/,/g, "") : t.replace(",", ".")); }
    const lookSet = (fn) => { const next = JSON.parse(JSON.stringify(fibLook())); fn(next); setFibLook(next); draw(); feChanged(); };
    const hues = (cur, on, label) => h("div", { class: "fe-hues", role: "group", "aria-label": label }, FIB_HUES.map(([c, word]) => h("button", { type: "button", class: "fe-hue fc-" + c + (c === cur ? " on" : ""), "aria-label": word, title: word, "aria-pressed": c === cur ? "true" : "false", onclick: () => on(c) })));
    // which levels, each with its price now, in its color
    function feLevels(E) {
      const rows = [], only = (want) => { lookSet((n) => { for (const q of n.lv) q.on = want(q.r); }); E.show(); };
      for (const q of fibLook().lv.slice().sort((a, b) => (a.r < 0) - (b.r < 0) || Math.abs(a.r) - Math.abs(b.r))) {
        const name = fibRatio(q.r), tick = h("input", { type: "checkbox", checked: q.on, "aria-label": "רמה " + name }), price = h("span", { class: "num fe-lvp", dir: "ltr" });
        const mine = (n) => n.lv.find((z) => z.r === q.r);
        tick.addEventListener("change", () => lookSet((n) => { mine(n).on = tick.checked; }));
        const pal = h("div", { class: "fe-pal", hidden: true });
        const hue = h("button", { type: "button", class: "fe-hue fc-" + q.c, "aria-label": "הצבע של " + name, title: "הצבע של " + name, "aria-expanded": "false", onclick: () => {
          pal.hidden = !pal.hidden; hue.setAttribute("aria-expanded", pal.hidden ? "false" : "true");
          const fill = () => pal.replaceChildren(hues(mine(fibLook()).c, (c) => { lookSet((n) => { mine(n).c = c; }); hue.className = "fe-hue fc-" + c; fill(); }, "הצבע של " + name));
          if (!pal.hidden) { fill(); pal.scrollIntoView({ block: "nearest" }); } } });
        const del = FIB_ALL.includes(q.r) ? null : h("button", { type: "button", class: "btn sm fe-del", text: "✕", "aria-label": "מחק את הרמה " + name, title: "מחק את הרמה", onclick: () => { lookSet((n) => { n.lv = n.lv.filter((z) => z.r !== q.r); }); E.show(); } });
        rows.push({ r: q.r, price: price, el: h("div", { class: "fe-lv" }, h("label", { class: "fe-lvn" }, tick, h("b", { class: "num", dir: "ltr", text: name }), inFibRange(q.r) ? h("span", { class: "muted small", text: "בטווח" }) : null), price, hue, del, pal) });
      }
      const input = h("input", { type: "text", inputmode: "decimal", class: "num fe-new", dir: "ltr", placeholder: "0.886", "aria-label": "רמה חדשה", autocomplete: "off" });
      const add = () => {
        const v = Math.round(readNum(input.value) * 10000) / 10000;
        if (!Number.isFinite(v) || v < -5 || v > 10) { toast("כתוב רמה כמספר, למשל 0.886.", true); return; }
        if (fibLook().lv.length >= 30 && !fibLook().lv.some((z) => z.r === v)) { toast("אפשר עד 30 רמות. מחק אחת כדי להוסיף.", true); return; }
        lookSet((n) => { const q = n.lv.find((z) => z.r === v); if (q) q.on = true; else n.lv.push({ r: v, on: true, c: "blue" }); });
        E.show();
      };
      input.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); add(); } });
      E.sync = () => { const P = st.fibPts; for (const x of rows) { const v = P ? P.b.p - (P.b.p - P.a.p) * x.r : 0; x.price.textContent = v > 0 ? f(v) : "–"; } };
      return [h("div", { class: "fe-chips" }, h("button", { type: "button", class: "ed-chip", text: "רק הטווח", onclick: () => only(inFibRange) }), h("button", { type: "button", class: "ed-chip", text: "0 עד 1", onclick: () => only((x) => x >= 0 && x <= 1) }), h("button", { type: "button", class: "ed-chip", text: "גם יעדים", onclick: () => only((x) => x <= 1) })),
        h("div", { class: "fe-lvs" + (fibLook().lv.some((q) => !FIB_ALL.includes(q.r)) ? " own" : "") }, rows.map((x) => x.el)),
        h("div", { class: "fe-add" }, input, h("button", { type: "button", class: "btn sm", text: "+ הוסף רמה", onclick: add })),
        h("p", { class: "muted small", text: "0 = סוף המהלך, 1 = תחילתו. מתחת ל-0: יעד מעבר לסוף המהלך. הרמות והצבעים נשמרים לכל המניות. הקריאה \"תיקון תקין\" נשארת לפי הטווח 0.382 עד 0.618, גם בסריקה." })];
    }
    // how it is drawn
    function feLook(E) {
      const L = fibLook(), row = (word, el) => h("div", { class: "fe-look" }, h("span", { text: word }), el);
      const pick = (key, items, num2) => seg(items, L[key], (v) => lookSet((n) => { n[key] = num2 ? +v : v; }));
      const yes = (key, word) => { const i = h("input", { type: "checkbox", checked: L[key] }); i.addEventListener("change", () => lookSet((n) => { n[key] = i.checked; })); return h("label", { class: "fe-yes" }, i, h("span", { text: word })); };
      const one = L.lv.every((q) => q.c === L.lv[0].c) ? L.lv[0].c : null;
      return [row("צבע אחד לכולן", hues(one, (c) => { lookSet((n) => { for (const q of n.lv) q.c = c; }); E.show(); }, "צבע אחד לכל הרמות")),
        row("עובי", pick("w", [[1, "דק"], [2, "רגיל"], [3, "עבה"]], true)),
        row("סוג הקו", pick("line", [["dash", "מקווקו"], ["solid", "רציף"], ["dot", "נקודות"]])),
        row("אורך", seg([["", "מהמהלך והלאה"], ["1", "כל הרוחב"]], L.wide ? "1" : "", (v) => lookSet((n) => { n.wide = v === "1"; }))),
        row("רקע", pick("fill", [["none", "בלי"], ["range", "רק הטווח"], ["all", "בין כל הרמות"]])),
        row("כיתוב", pick("word", [["ratio", "0.618"], ["pct", "61.8%"]])),
        yes("price", "מחיר ליד כל רמה"), yes("diag", "קו בין שתי הנקודות"),
        h("button", { type: "button", class: "btn sm fe-fresh", text: "⟲ החזר רמות ומראה לברירת המחדל", onclick: () => { setFibLook(null); draw(); E.show(); } }),
        h("p", { class: "muted small", text: "המראה נשמר לכל המניות." })];
    }
    // 2.121: the chart comes first. What is needed at every look is above it (the frame, the range, the candle's numbers);
    // the rest is one tap away under it.
    const fold = (label, body) => {
      body.hidden = true;
      const btn = h("button", { class: "btn sm ex-foldbtn", type: "button", "aria-expanded": "false", text: label, onclick: () => {
        const open = body.hidden;
        for (const x of folds) { x.body.hidden = x.body !== body || !open; x.btn.setAttribute("aria-expanded", x.body.hidden ? "false" : "true"); x.btn.classList.toggle("on", !x.body.hidden); }
        if (open) body.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } });
      folds.push({ body: body, btn: btn });
      return btn;
    };
    const folds = [];
    const how = h("div", { class: "muted small ex-how", text: big && touchy
        ? HELP_TOUCH
        : big ? HELP_MOUSE
        : "לחיצה על הגרף פותחת אותו גדול, עם כל האפשרויות. \"⤢ מסך מלא\": רק הגרף, על כל המסך." });
    const boxEl = h("div", { class: "chartbox ex-box" + (phoneBig ? " ex-phone" : "") }, phoneBig ? fsTop : null,
      h("div", { class: "ex-tools ex-top" }, frameSeg, rangeBox, phoneBig ? null : modeSeg, phoneBig ? null : ma5),
      autoNote, info, h("div", { class: "ex-legend" }, maBar, fibRow), h("div", { class: "ex-mid" }, place, big ? fsSheet : null, phoneBig ? fsTools : null),
      h("div", { class: "ex-tools ex-under" }, alertBtn, phoneBig ? fold("נרות / קו", h("div", { class: "ex-fold ex-tools" }, modeSeg, ma5)) : null,
        fold("✎ ציור", drawTools), big ? fold("? איך משתמשים", how) : null,
        big ? null : h("button", { class: "btn sm", type: "button", text: "⤢ מסך מלא", onclick: () => openExplorer(r, true) })),
      ...folds.map((x) => x.body), big ? null : how, check, msg);
    boxEl._fit = () => { if (st.fs) fsShape(); fitSize(); };
    boxEl._fs = (on) => (on === undefined ? st.fs : setFs(on));
    boxEl._edit = openFib;
    boxEl._back = () => {                                         // the back button (Esc): one step at a time
      if (st.ed) { closeEditor(); return true; }
      if (st.pick) { stopPick(); draw(); return true; }
      if (st.sheet === "fib") { endFib(); return true; }
      if (st.sheet) { openTool(null); return true; }
      if (st.fs) { setFs(false); return true; }
      return false;
    };
    load(home);
    if (big) setTimeout(liveTick, 60);
    return boxEl;
  }
  // whole (2.123): straight to the full screen ("fib": with the ruler's editor), and leaving it closes the chart - back to the
  // place it was opened from
  function openExplorer(r, whole) {
    let resizing = 0;
    // 2.90, user 2026-12-17 (a voice call): closing the chart (also with the phone's back button) went back to the top
    // of the list. The list is drawn again (lines and price alerts may have changed), at the same place.
    const y0 = window.scrollY, width = () => document.documentElement.clientWidth, box = () => overlay.querySelector(".chartbox");
    // a turned phone or a resized window: the same chart takes its new size, so what was chosen, zoomed or typed stays
    // (2.123; before, a turned phone built it again from the start). Only a window that crossed from a phone's width to a
    // computer's is built again: the buttons stand elsewhere there
    let lastW = width(), native = false, left = 0;
    const onResize = () => { clearTimeout(resizing); resizing = setTimeout(() => {
      const old = box(), w = width(), el = document.activeElement, typing = el && el.tagName === "INPUT" && el.type === "text";
      if (!old) return;
      if ((w <= 900) !== (lastW <= 900)) {
        const on = old._fs(), next = panel();
        overlay.classList.remove("fs", "turn", "wide"); old.replaceWith(next);
        if (on) next._fs(true);
      } else if (Math.abs(w - lastW) >= 2 || !typing) old._fit();
      lastW = w;
    }, 250); };
    const fsBtn = h("button", { class: "btn sm ex-fs", type: "button", "data-help": "chart-full", text: "⤢ מסך מלא", onclick: () => { const on = !box()._fs(); box()._fs(on); if (on) wholeWindow(); } });
    const panel = () => chartPanel(r, { big: true, onFs: (on) => {
      fsBtn.textContent = on ? "⤡ יציאה ממסך מלא" : "⤢ מסך מלא";
      if (on) return;
      if (native && document.fullscreenElement) { native = false; document.exitFullscreen().catch(() => {}); }
      if (whole) close();
    } });
    // on a computer (and in a phone's browser) the browser's own bars go too; the app on the phone has none
    const wholeWindow = () => {
      const el = document.documentElement;
      if ((S.state || {}).android || !document.fullscreenEnabled || !el.requestFullscreen || document.fullscreenElement) return;
      el.requestFullscreen().then(() => { native = true; }, () => { /* refused: the window as it is */ });
    };
    const onNative = () => { if (document.fullscreenElement || !native) return; native = false; left = Date.now(); const b = box(); if (b && b._fs()) b._fs(false); };
    const close = () => {
      if (native && document.fullscreenElement) document.exitFullscreen().catch(() => {});
      native = false; overlay.remove(); document.removeEventListener("keydown", onKey); document.removeEventListener("fullscreenchange", onNative); window.removeEventListener("resize", onResize); document.body.classList.remove("ex-open"); render(y0);
      fibNotes(); for (const c of [...LIVE_CHARTS]) if (!c.big && c.symbol === r.symbol && c.on()) c.again();
    };
    // Esc and the phone's back button: what is open on the chart first (2.123), then the full screen, then the chart
    const onKey = (ev) => { if (ev.key !== "Escape" || Date.now() - left < 400) return; const b = box(); if (!(b && b._back && b._back())) close(); };
    document.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onNative);
    window.addEventListener("resize", onResize);
    document.body.classList.add("ex-open");
    const overlay = h("div", { class: "ex-overlay", role: "dialog", "aria-modal": "true", "aria-label": "גרף מלא של " + shownSymbol(r) },
      h("div", { class: "ex-panel" },
        h("div", { class: "ex-head" },
          h("h2", {}, h("span", { class: "ltr", text: shownSymbol(r) }), r.name ? h("span", { class: "muted small ex-name", dir: "auto", text: r.name }) : null),
          h("div", { class: "ex-headbtns" }, fsBtn, h("button", { class: "btn sm", type: "button", text: "סגור ✕", onclick: close }))),
        panel()));
    overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
    document.body.append(overlay);
    if (whole) { box()._fs(true); wholeWindow(); if (whole === "fib") box()._edit(); }
  }
  function explorerButton(r) {
    return h("button", { class: "btn", type: "button", text: "⤢ גרף במסך מלא", onclick: (ev) => { ev.stopPropagation(); openExplorer(r, true); } });
  }

  function pbDetail(r0) {
    // 2.50: a short still bouncing up shows its early 1:1 proposal (and can open it in the simulator)
    const early = !r0.plan && r0.plan_early && r0.group === "short";
    const r = early ? Object.assign({}, r0, { plan: r0.plan_early }) : r0;
    const b = r.pb || {}, g = r.group || "long";
    const fact = (label, value) => h("div", {}, h("span", { class: "muted", text: label }), h("b", {}, value));
    const eng = engineOf(r), sh = g === "short";
    const facts = eng === "spike"
      ? [fact("הזינוק", [num(fmtSigned(b.up_pct)), " ב-" + b.up_days + " ימים ברצף"]),
         fact("מתחת לממוצע 200", num(fmtNum(b.under200_pct, 1) + "%")), fact("תנודה יומית רגילה (ATR)", num(fmtNum(b.atr_pct, 1) + "%"))]
      : eng !== "pullback" && g !== "base" && g !== "formula"
      ? [fact(eng === "bounce" ? (sh ? "קו ההתנגדות" : "קו התמיכה") : (sh ? "קו התמיכה" : "קו ההתנגדות"), num(fmtPrice(b.level, r.market) + (b.level_date ? " (" + fmtDate(b.level_date, true) + ")" : ""))),
         eng === "bounce" ? fact("מרחק מהקו", num(fmtNum(b.beyond_pct, 1) + "%"))
           : fact(sh ? "נשבר ב-" : "נפרץ ב-", num(b.break_date ? fmtDate(b.break_date, true) : "–")),
         eng === "breakout" ? fact(unitsOf(isWeek(r)) + (sh ? " מתחת לקו" : " מעל הקו"), num(String(b.days_above || 1))) : eng === "retest" ? fact("חזר לקו", "ובדק אותו מהצד השני") : null,
         r.overall ? fact("ציון כללי", [num(String(r.overall.score)), " ", h("span", { class: "muted small", text: "/100" })]) : null]
      : g === "base"
      ? [fact("שיא הדשדוש", num(fmtPrice(b.high, r.market) + " (" + fmtDate(b.top_date, true) + ")")),
         fact("שפל הדשדוש", num(fmtPrice(b.low, r.market) + " (" + fmtDate(b.low_date, true) + ")"))]
      : g === "long"
      ? [fact("שיא לפני התיקון", num(fmtPrice(b.high, r.market) + " (" + fmtDate(b.top_date, true) + ")")),
         fact("תחתית התיקון", num(fmtPrice(b.low, r.market) + " (" + fmtDate(b.low_date, true) + ")"))]
      : [fact("שפל לפני התיקון", num(fmtPrice(b.low, r.market) + " (" + fmtDate(b.low_date, true) + ")")),
         fact("שיא התיקון", num(fmtPrice(b.high, r.market) + " (" + fmtDate(b.top_date, true) + ")"))];
    const why = early ? h("div", { class: "banner warn" }, h("span", { text: "הצעה מוקדמת: העלייה של התיקון עוד לא נגמרה, ועוד לא היה נר חזרה לירידה. העסקה בנויה כמו עסקת שורט רגילה, 1:1: מכירה בחסר בסגירה האחרונה, סטופ בשיא העלייה עד עכשיו, ויעד באותו מרחק מתחת. אם העלייה תימשך, הסטופ ייפגע. כניסה לפני נר החזרה לא נבדקה על נתוני עבר." }))
      : r.plan ? null : h("div", { class: "banner info" }, h("span", { text: g === "base"
      ? "דשדוש: מעקב בלבד. אין כאן תוכנית עסקה, ולכן אין מה לפתוח אוטומטית בסימולטור."
      : b.state === "correcting"
      ? "המניה עדיין בתיקון: עוד לא היה נר חזרה. בלי נר חזרה אין כניסה, סטופ ויעד, ולכן אין עדיין מה לפתוח אוטומטית בסימולטור. כשיופיע נר חזרה, בסריקה הבאה תופיע כאן תוכנית עסקה עם הכפתור \"פתח את העסקה הזו בסימולטור\". אפשר כבר עכשיו לפתוח עסקה ידנית עם מחירים משלך."
      : "אין למניה הזו תוכנית עסקה, ולכן אין מה לפתוח אוטומטית בסימולטור. אפשר לפתוח עסקה ידנית." }));
    return h("div", { class: "pbdetail" },
      liveLine(r.symbol, r.market, { price: r.last_close, date: r.signal_date }, g),
      g === "base" ? null : warnEl(r0),
      rangeAlertButton(r),
      why,
      mktNote(r),
      planBox(r),
      chartPanel(r, { compact: true }),
      eng === "spike" ? null : fibBox(r),
      h("div", { class: "tvbar" }, h("a", { class: "btn primary tvbtn", href: tvLink(r), target: "_blank", rel: "noopener", text: "TradingView" }), ...researchButtons(r)),
      newsBox(r),
      (() => { const holder = h("div", {}); const b2 = h("button", { class: "btn small", type: "button", text: "עסקה ידנית בסימולטור", onclick: (ev) => { ev.stopPropagation();
        holder.replaceChildren(manualForm({ symbol: r.symbol, name: r.name, market: r.market, close: r.last_close, date: r.signal_date, side: g === "short" ? "short" : "long" },
          () => holder.replaceChildren(h("p", { class: "hint", text: "העסקה נפתחה. אפשר לעקוב אחריה בלשונית סימולטור." })))); } });
        holder.append(b2); return holder; })(),
      h("div", { class: "facts-grid" }, ...facts,
        fact("מחזור יומי ממוצע", [num(fmtBig(r.turnover)), " ", r.market === "TA" ? "₪" : "$"]),
        fact("שווי שוק", num(capText(r))),
        r.sector_label || r.sector ? fact("ענף", r.sector_label && r.sector_label !== "לא ידוע" ? r.sector_label : r.sector || "לא ידוע") : null,
        r.group_label ? fact("קבוצת מניות", r.group_label) : null, ...(g === "base" ? [] : aroundFacts(r, fact))));
  }
  function statsBlock(sum) {
    const c = sum.counts || {};
    const item = (label, value) => h("div", {}, h("b", { class: "num", text: fmtNum(value || 0) }), h("span", { class: "muted", text: label }));
    if (sum.strategy === "pullback") {      // the breakout filters did not run: no table of them
      return h("section", { class: "stats" }, h("h2", { text: "מה קרה בסריקה" }),
        h("div", { class: "funnel" },
          item("מניות ברשימות", c.universe), c.checked === undefined ? item("התקבלו נתונים", c.with_data) : item("נבדקו", c.checked), item("עשו תיקון של " + (sum.frame === "week" ? "שבועיים" : "2 ימים") + " לפחות", c.candidates),
          item("ללא נתונים", c.no_data), c.stale ? item("בלי נתון ליום המסחר האחרון", c.stale) : null,
          c.checked !== undefined && c.short_history ? item("היסטוריה קצרה מדי", c.short_history) : null,
          c.late_filled ? item("הנתון של היום האחרון הגיע באיחור והושלם עכשיו", c.late_filled) : null,
          c.suspect_data ? item("נתונים שגויים במקור", c.suspect_data) : null));
    }
    const box = h("section", { class: "stats" }, h("h2", { text: "מה קרה בסריקה" }),
      h("div", { class: "funnel" },
        item("מניות ברשימות", c.universe), item("התקבלו נתונים", c.with_data), item("עברו את סף הנזילות", c.liquid),
        item("עברו את תנאי החובה", c.candidates), item("ללא נתונים", c.no_data),
        c.checked !== undefined && c.stale ? item("בלי נתון ליום המסחר האחרון", c.stale) : null,
        c.checked !== undefined && c.short_history ? item("היסטוריה קצרה מדי", c.short_history) : null,
        c.late_filled ? item("הנתון של היום האחרון הגיע באיחור והושלם עכשיו", c.late_filled) : null,
        c.suspect_data ? item("נתונים שגויים במקור", c.suspect_data) : null));
    const table = h("table", { class: "plain" }, h("thead", {}, h("tr", {},
      ["מסנן", "משקל", "עברו", "כמעט", "לא עברו", "אין נתון"].map((t) => h("th", { scope: "col", text: t })))));
    const body = h("tbody", {});
    for (const f of sum.filter_stats || []) {
      body.append(h("tr", {}, h("td", { text: f.name }), h("td", {}, f.required && !f.weight ? "חובה" : num(fmtNum(f.weight, f.weight % 1 ? 1 : 0))),
        h("td", {}, num(fmtNum(f.pass))), h("td", {}, num(fmtNum(f.near))), h("td", {}, num(fmtNum(f.fail))), h("td", {}, num(fmtNum(f.na)))));
    }
    table.append(body);
    box.append(h("p", { class: "muted small", text: "הטבלה סופרת את המניות שעברו את תנאי החובה, לפי הקריאה הטובה ביותר של הגרף של כל אחת." }), table);
    if ((sum.no_data || []).length) {
      box.append(h("p", { class: "muted small", style: "margin-top:10px" }, "לא התקבלו נתונים עבור: ", h("span", { class: "ltr", text: sum.no_data.join(", ") })));
    }
    if ((sum.suspect_data || []).length) {
      box.append(h("p", { class: "muted small", style: "margin-top:10px" }, "לא נבדקו כי נתוני המחיר מהמקור נראים שגויים (אפשר לראות את הסיבה ב\"בדוק מניה\"): ", h("span", { class: "ltr", text: sum.suspect_data.join(", ") })));
    }
    return box;
  }
  // 2.79, user 2026-12-15: "export the scan's results to share". 2.86, user 2026-12-17 (a voice call): "I don't want
  // to share all the data the scan brought me - only the stock's name and which trade it is suggested for, and with a
  // choice of several". A picker of the stocks on the screen now (long and short, by engine); the text holds each
  // chosen stock's symbol, its name and its trade (side and engine), nothing else. The full table stays "export".
  function shareRows(run, pass) {
    const sum = run.summary || {};
    const minMonths = ((sum.pullback || {}).months) || 3;
    const P0 = pbState();
    const out = [];
    for (const g of ["long", "short"]) {
      const rows = (run.results || []).filter((r) => r.group === g && (!pass || pass(r)) && pbPass(r, Object.assign({}, P0, { group: g }), minMonths))
        .sort((x, y) => ((y.overall || {}).score || 0) - ((x.overall || {}).score || 0));
      for (const eng of enginesOf(g)) for (const r of rows) if (engineOf(r) === eng) out.push(r);
    }
    return out;
  }
  function shareTrade(r) {
    const g = r.group === "short" ? "short" : "long";
    return (g === "short" ? "שורט" : "לונג") + " · " + String((ENGINE_NAME[g] || {})[engineOf(r)] || engineOf(r)).replace(/ \(שורט\)$/, "");
  }
  // 2.125, user 2026-12-23: "when I choose stocks in the results and mark them, let me also export the names with a very short
  // summary of why the filter chose them, to share as text with a friend, on the platforms". So: what the engine looks for and
  // what it found in this stock, in a few words. No price, no score, no plan (2.86: only what is needed)
  const shareDays = (n, week) => n === 1 ? (week ? "שבוע אחד" : "יום אחד") : n === 2 ? (week ? "שבועיים" : "יומיים") : n + " " + unitsOf(week);
  const sharePct = (v) => fmtNum(Math.abs(v), Math.abs(v) < 10 ? 1 : 0).replace(/\.0$/, "") + "%";
  // again: a second engine that found the same stock (the trend was already said)
  function shareWhy(r, months, again) {
    const b = r.pb || {}, sh = r.group === "short", e = engineOf(r), is = (v) => v !== null && v !== undefined;
    const say = (...x) => x.filter(Boolean).join(", "), misses = hardFails(b).length ? "לא עברה את כל המסנן" : "";
    if (r.group === "formula") return "איתות של הנוסחה \"" + ((r.formula || {}).label || "") + "\"";
    const week = isWeek(r);
    if (r.group === "base") return say("דשדוש של " + b.days + (week ? " שבועות" : " ימי מסחר") + (b.capped ? " ויותר" : ""), { top: "ליד התקרה", mid: "באמצע הטווח", floor: "ליד הרצפה" }[basePart(r)]);
    if (r.group !== "long" && !sh) {                             // the breakout scan (its lists by score)
      return say("פרצה התנגדות" + (r.breakout_date ? " ב-" + fmtDate(r.breakout_date, true) : "") + (is(r.vol_ratio) ? " במחזור פי " + fmtNum(r.vol_ratio, 1).replace(/\.0$/, "") : ""),
        r.base_days ? "אחרי דשדוש של " + r.base_days + " ימי מסחר" : "");
    }
    if (e === "spike") return say("מניה חלשה שזינקה " + b.up_days + " ימים ברצף (" + sharePct(b.up_pct) + ")", "עדיין " + sharePct(b.under200_pct) + " מתחת לממוצע 200", "למכירה רק אם תעלה עוד, ורק ביום המסחר הבא");
    const trend = !again && (week ? b.trend : Object.values(b.monthly || {}).some((n) => n >= months)) ? (sh ? "מגמת ירידה" : "מגמת עלייה") : "";
    const off = is(b.beyond_pct) ? " (" + sharePct(b.beyond_pct) + ")" : "";
    if (e === "breakout") return say(trend, sh ? "שברה תמיכה" : "פרצה התנגדות", (b.days_above > 1 ? shareDays(b.days_above, week) : week ? "שבוע ראשון" : "יום ראשון") + (sh ? " מתחת לקו" : " מעל הקו") + off, misses);
    if (e === "bounce") return say(trend, (sh ? "עלתה לקו התנגדות וחזרה לרדת" : "ירדה לקו תמיכה וחזרה לעלות") + (off ? off.replace(")", " מהקו)") : ""), misses);
    if (e === "retest") return say(trend, (sh ? "שברה תמיכה" : "פרצה התנגדות") + (b.break_date ? " ב-" + fmtDate(b.break_date, true) : ""), sh ? "חזרה לקו ונדחתה ממנו" : "חזרה לקו והחזיקה מעליו", misses);
    const up = sh ? " למעלה" : "", fb = fibOf(r), fib = fb && fibRead(fb, r.group).ok ? "פיבונאצ'י " + fmtNum(fb.pct, 1).replace(/\.0$/, "") + "%" : is(b.depth_pct) ? sharePct(b.depth_pct) : "";
    const size = say(b.down_days ? shareDays(b.down_days, week) : "", fib);
    if (b.state !== "rebound") {
      return say(trend, (b.early && !b.rebound_wait ? "בתחילת תיקון" : "באמצע תיקון") + up + (size ? " (" + size + ")" : ""), b.rebound_wait ? "מחכה לנר אישור" : "עוד בלי נר חזרה", misses);
    }
    const k = b.rebound || [], color = sh ? "אדום" : "ירוק", two = sh ? "אדומים" : "ירוקים";
    const candle = b.cover === "two" ? "שני נרות " + two + " בולעים" : b.cover || k.includes("engulf") ? "נר " + color + " בולע" : k.includes("big") ? "נר " + color + " גדול" : k.length ? "שני נרות " + two : "נר חזרה";
    return say(trend, "תיקון" + up + " של " + shareDays(b.down_days || 1, week) + (fib ? " (" + fib + ")" : "") + " ו" + candle + (b.confirmed ? " עם אישור" : ""), misses);
  }
  // the company's name without the letters of its registration ("Western Digital Corporation")
  function shareName(r) {
    let n = String(r.name || "").trim(), was = "";
    while (was !== n) { was = n; n = n.replace(/[\s,]+(?:(?:&|and)\s+(?:Co|Company)|Inc|Incorporated|Corp|Corporation|Ltd|Limited|Co|PLC|N\.?\s?V|S\.?\s?A|L\.?\s?P|LLC|AG|SE|בע["״]מ)\.?$/i, "").trim(); }
    if (n.length > 44) n = n.slice(0, 42).replace(/[\s,&-]+\S*$/, "") + "…";       // a fund's name can be longer than its reason
    return n && n.toUpperCase() !== shownSymbol(r).toUpperCase() ? n : "";
  }
  // each line begins with a mark of a right-to-left line: a line that begins with a symbol was laid out from the left in WhatsApp
  // and in the mail, and its Hebrew came out in the wrong order
  const RTL = "\u200f", LTR = "\u200e";
  const shareHead = (r) => { const n = shareName(r); return shownSymbol(r) + (n ? " (" + n + ")" : "") + LTR; };
  const shareSide = (r) => r.group === "formula" ? ((r.formula || {}).side === "short" ? "short" : "long") : r.group === "short" || r.group === "base" ? r.group : "long";
  const SHARE_SIDES = { long: "לונג ↑ (קנייה)", short: "שורט ↓ (מכירה בחסר)", base: "דשדוש (מעקב, בלי עסקה)" };
  function shareWhen(run, rows) {
    const day = {}, sum = run.summary || {};
    for (const r of rows) if (r.signal_date && !(day[r.market] >= r.signal_date)) day[r.market] = r.signal_date;
    const all = [...new Set(Object.values(day))];
    return all.length > 1 ? Object.keys(day).map((m) => marketLabel(m) + " " + fmtDate(day[m], true)).join(", ") : fmtDate(all[0] || sum.as_of || run.finished || run.started);
  }
  function shareText(run, rows, why) {
    const months = (((run.summary || {}).pullback || {}).months) || 3;
    const lines = [RTL + "YAIR TRADE" + LTR + " · לפי הסגירה של " + shareWhen(run, rows) + ((run.summary || {}).frame === "week" ? " · גרף שבועי" : "")];
    if (!why) { lines.push(""); for (const r of rows) lines.push(RTL + shareHead(r) + " · " + shareTrade(r)); }
    else for (const g of ["long", "short", "base"]) {
      const of = new Map();
      for (const r of rows) if (shareSide(r) === g) of.set(r.symbol, (of.get(r.symbol) || []).concat(r));
      if (of.size) lines.push("", RTL + SHARE_SIDES[g]);
      for (const x of of.values()) lines.push(RTL + "• " + shareHead(x[0]) + ": " + x.map((r, i) => shareWhy(r, months, i > 0)).join(". גם "));
    }
    lines.push("", RTL + "זו הצעת חישוב ולא ייעוץ השקעות.");
    return lines.join("\n");
  }
  // a window of apps to send to: the phone's (the app asks Android for it, 2.125: until now it could only copy), or the browser's
  const shareCan = () => !!((S.state || {}).android || window.ytNativeShare || navigator.share);
  // to: "" - that window; "whatsapp"; "copy"
  async function shareSend(text, to) {
    if (to !== "copy") {
      try {
        if (window.ytNativeShare) { await window.ytNativeShare("yair-trade.txt", "text/plain", text); return true; }
        if ((S.state || {}).android) { const r = await api("/api/share", { text, to: to || "" }); if (r && r.ok) return true; throw new Error((r && r.message) || ""); }
        // a link carries a few thousand letters; a longer list is copied, and WhatsApp opens for it
        if (to === "whatsapp") {
          const link = "https://wa.me/?text=" + encodeURIComponent(text), fits = link.length < 6000;
          if (!fits && !await toClipboard(text)) { toast("הרשימה ארוכה מדי לקישור, וההעתקה נחסמה כאן. אפשר לסמן את הטקסט בחלון ולהעתיק.", true); return false; }
          if (!fits) toast("הרשימה ארוכה, אז היא הועתקה. בוואטסאפ: פותחים שיחה ומדביקים.");
          window.open(fits ? link : "https://web.whatsapp.com/", "_blank", "noopener");
          return true;
        }
        if (navigator.share) { await navigator.share({ title: "YAIR TRADE", text }); return true; }
      } catch (e) { if (e && e.name === "AbortError") return false; }
    }
    const ok = await toClipboard(text);
    if (!ok) toast("ההעתקה נחסמה כאן. אפשר לסמן את הטקסט בחלון ולהעתיק.", true);
    else toast(to === "copy" || !shareCan() ? "הטקסט הועתק. אפשר להדביק אותו בכל מקום." : "חלון השיתוף לא נפתח, אז הטקסט הועתק. אפשר להדביק אותו בוואטסאפ או במייל.");
    return ok;
  }
  function shareWhyOn() { try { return localStorage.getItem("shareWhy") !== "0"; } catch (e) { return S.shareWhy !== false; } }
  // marked (2.125): the stocks that were marked in the results; without it, a list to choose from
  function shareResults(run, pass, marked) {
    const old = $("#share-pick");
    if (old) old.remove();
    const rows = marked || shareRows(run, pass);
    const keyOf = (r) => r.symbol + "|" + r.group + "|" + engineOf(r);
    const chosen = new Set(marked ? rows.map(keyOf) : S.shareSel && S.shareSel.run === run.id ? S.shareSel.keys : []);
    const from = document.activeElement;
    const close = () => {
      if (!marked) S.shareSel = { run: run.id, keys: [...chosen] };
      box.remove(); document.removeEventListener("keydown", onKey);
      if (from && from.isConnected && from.focus) from.focus({ preventScroll: true });
    };
    const onKey = (ev) => { if (ev.key === "Escape") close(); };
    const picked = () => rows.filter((r) => chosen.has(keyOf(r)));
    const text = () => shareText(run, picked(), why.checked);
    const preview = h("pre", { class: "share-preview small" + (marked ? " whole" : ""), "data-help": "share-pick", tabindex: "0", "aria-label": "הטקסט שיישלח" });
    const why = h("input", { type: "checkbox", checked: shareWhyOn() });
    why.addEventListener("change", () => { S.shareWhy = why.checked; try { localStorage.setItem("shareWhy", why.checked ? "1" : "0"); } catch (e) { /* lasts until the window closes */ } refresh(); });
    let busy = false;                                            // two quick taps: one window of apps
    const send = async (to) => {
      if (busy) return;
      busy = true;
      try { if (await shareSend(text(), to) && to !== "copy" && shareCan()) close(); } finally { busy = false; }
    };
    const go = h("button", { type: "button", class: "btn primary", "data-help": "share-pick", onclick: () => send("") });
    const wa = h("button", { type: "button", class: "btn", "data-help": "share-pick", text: "וואטסאפ", onclick: () => send("whatsapp") });
    const cp = h("button", { type: "button", class: "btn", "data-help": "share-pick", text: "העתק טקסט", onclick: () => send("copy") });
    const boxes = [];
    const refresh = () => {
      const n = new Set(picked().map((r) => r.symbol + "|" + r.group)).size;
      go.textContent = n ? "📤 שתף " + (n === 1 ? "מניה אחת" : n + " מניות") : "📤 שתף";
      go.disabled = wa.disabled = cp.disabled = !n;
      preview.textContent = n ? text() : "בחר מניה אחת או יותר. כאן תראה בדיוק מה יישלח.";
      for (const [b, r] of boxes) b.checked = chosen.has(keyOf(r));
      count.textContent = picked().length + " מתוך " + rows.length + " נבחרו";
    };
    const count = h("span", { class: "muted small" });
    const list = h("div", { class: "share-list" });
    let lastG = null, lastE = null;
    for (const r of marked ? [] : rows) {
      const g = r.group, e = engineOf(r);
      if (g !== lastG) { list.append(h("h3", { class: "share-side " + g, text: g === "short" ? "שורט ↓ (מכירה בחסר)" : "לונג ↑ (קנייה)" })); lastG = g; lastE = null; }
      if (e !== lastE) { list.append(h("div", { class: "share-eng muted small", text: String((ENGINE_NAME[g] || {})[e] || e).replace(/ \(שורט\)$/, "") })); lastE = e; }
      const cb = h("input", { type: "checkbox", checked: chosen.has(keyOf(r)) });
      cb.addEventListener("change", () => { if (cb.checked) chosen.add(keyOf(r)); else chosen.delete(keyOf(r)); refresh(); });
      boxes.push([cb, r]);
      list.append(h("label", { class: "chk share-row" }, cb, h("b", { class: "ltr", text: shownSymbol(r) }),
        r.name ? h("span", { class: "muted small share-name", dir: "auto", text: r.name }) : null));
    }
    const allBtn = h("button", { type: "button", class: "btn small", text: "בחר הכל", onclick: () => { for (const r of rows) chosen.add(keyOf(r)); refresh(); } });
    const noneBtn = h("button", { type: "button", class: "btn small", text: "נקה", onclick: () => { chosen.clear(); refresh(); } });
    const box = h("div", { id: "share-pick", class: "tvt-back", role: "dialog", "aria-modal": "true", "aria-label": "שיתוף מניות" },
      h("div", { class: "tvt-card card", tabindex: "-1" },
        h("div", { class: "tvt-head" }, helpOn(h("h2", { text: "📤 שיתוף מניות" }), "share-pick"),
          h("button", { class: "btn small", type: "button", text: "סגור", onclick: close })),
        h("p", { class: "muted small", text: marked ? "כך זה ייראה אצל מי שיקבל. בלי מחירים, ציונים ותוכנית."
          : "סמן מניה אחת או כמה. בשיתוף יופיעו שם המניה, לונג או שורט, ובקצרה למה המסנן בחר אותה. בלי מחירים, ציונים ותוכנית." }),
        rows.length && !marked ? h("div", { class: "actions" }, allBtn, noneBtn, count) : null,
        rows.length ? (marked ? null : list) : h("p", { class: "muted", text: "אין עכשיו מניות לונג או שורט במסך. אפשר לשנות את הסינון ולנסות שוב." }),
        rows.length ? h("div", { class: "share-foot" }, h("label", { class: "chk small", "data-help": "share-pick" }, why, " עם סיבה קצרה: למה המסנן בחר כל מניה"), preview,
          shareCan() ? h("div", { class: "actions share-go" }, go) : null, h("div", { class: "actions share-to" }, wa, cp)) : null));
    box.addEventListener("click", (ev) => { if (ev.target === box) close(); });
    document.addEventListener("keydown", onKey);
    document.body.append(box);
    refresh();
    box.firstChild.focus({ preventScroll: true });
  }
  // user 2026-12-22: "find the stocks that made a golden cross or a death cross today", frozen by him the same day until it is
  // planned (crosses.ON in crosses.py): a scan carries no crosses, so there is no card
  function crossesCard(cr, sum) {
    if (!cr) return null;
    const of = (kind) => cr.rows.filter((x) => x.kind === kind);
    const list = (kind, word, cls) => h("div", { class: "cross-list" }, h("h2", { class: cls, text: word + " (" + of(kind).length + ")" }),
      of(kind).length ? of(kind).map((x) => h("button", { type: "button", class: "cross-row", onclick: () => openExplorer({ symbol: x.symbol, market: x.market, name: x.name, crossView: true }) },
        h("b", { class: "ltr", text: shownSymbol(x) }), h("span", { class: "muted small cross-name", text: x.name }),
        h("span", { class: "num", dir: "ltr", text: fmtPrice(x.close, x.market) }),
        x.change === null ? null : h("b", { class: "num " + (x.change < 0 ? "neg" : "up"), dir: "ltr", text: fmtSigned(x.change, 2) })))
        : h("p", { class: "muted small", text: "לא היה ביום הזה." }));
    const days = Object.entries(sum.as_of_by_market || {}).map(([m, d]) => marketLabel(m) + " " + fmtDate(d)).join(", ");
    const box = h("details", { class: "card crosses", open: !!S.crossOpen },
      h("summary", {}, h("b", { text: "✚ חיתוך זהב: " + of("golden").length + " · צלב מוות: " + of("death").length })),
      h("p", { class: "muted small", text: "ממוצע 50 ימים חצה את ממוצע 200 ביום המסחר האחרון שנסגר (" + days + "). מעלה = חיתוך זהב, מטה = צלב מוות. נבדקו " +
        fmtNum(cr.checked) + " מניות עם 201 ימי מסחר לפחות, בלי קשר למסננים. זה איתות איטי, ואינו המלצה. לחיצה על מניה פותחת את הגרף עם שני הממוצעים." }),
      list("golden", "חיתוך זהב", "up"), list("death", "צלב מוות", "neg"));
    box.addEventListener("toggle", () => { S.crossOpen = box.open; });
    return box;
  }
  // the newest scan read the other chart than the one chosen now (not a scan opened from the history)
  const oldChart = (run) => !!run && !S.viewing && (run.summary || {}).strategy === "pullback" && pbMode() && runWeek() !== scanWeek();
  function renderResults() {
    const root = $("#tab-results");
    const st = S.state, run = S.run;
    const out = [];
    if (S.gone) out.push(h("div", { class: "banner error" }, "התוכנה נסגרה ברקע. סגור את החלון ופתח אותה מחדש מקיצור הדרך."));
    if (st.settings.demo_mode) {
      out.push(h("div", { class: "banner" }, "מצב הדגמה פעיל: המניות והמחירים מומצאים, ואינם נתוני שוק.",
        h("button", { class: "btn sm", onclick: () => setDemo(false), text: "כבה מצב הדגמה" })));
    }
    if (st.health) out.push(h("div", { class: "banner error", text: st.health.message }));
    for (const e of st.plugin_errors || []) {
      out.push(h("div", { class: "banner error", text: "התוסף " + e.file + " לא נטען: " + e.error }));
    }
    const lr = st.scan && st.scan.last_result;
    if (lr && lr.status === "cancelled" && !S.scanning) {
      out.push(h("div", { class: "banner info", text: "הסריקה האחרונה בוטלה. מוצגות התוצאות של הסריקה שלפניה." }));
    }
    if (lr && lr.status === "failed" && !S.scanning) {
      out.push(h("div", { class: "banner error", text: "הסריקה האחרונה נכשלה. " + (lr.error || "") }));
    }
    if (S.viewing) {
      out.push(h("div", { class: "banner info" }, "מוצגת סריקה קודמת מההיסטוריה.",
        h("button", { class: "btn sm", onclick: () => viewRun(null), text: "חזור לסריקה האחרונה" })));
    } else if (oldChart(run)) {
      // 2.126: after the switch between the weekly and the daily chart, say which one the results on the screen are of.
      // 2.128: a list of the other chart is not today's list: it is folded until the scan of the chosen chart replaces it
      const was = runWeek() ? "שבועי" : "יומי", now = scanWeek() ? "שבועי" : "יומי", shown = S.oldShown === run.id;
      const fold = h("button", { type: "button", class: "btn" + (shown ? " sm" : ""), "data-help": "scan-frame", "aria-expanded": shown ? "true" : "false", "aria-label": shown ? "הסתר את הרשימה הישנה" : null, text: shown ? "הסתר" : "הצג את הרשימה הישנה (גרף " + was + ")",
        onclick: () => { S.oldShown = shown ? null : run.id; renderResults(); } });
      const go = S.scanning ? null : h("button", { type: "button", class: "btn primary" + (shown ? " sm" : ""), onclick: () => startScan("manual"), text: "סרוק עכשיו" });
      if (shown) out.push(h("div", { class: "banner info" }, "זו רשימה ישנה, מהגרף ה" + was + ". הסריקה קוראת עכשיו רק את הגרף ה" + now + ".", go, fold));
      else {
        out.push(h("div", { class: "emptystate", "data-help": "scan-frame" }, h("h2", { text: S.scanning ? "סורק עכשיו את הגרף ה" + now : "צריך סריקה חדשה, של הגרף ה" + now }),
          h("p", { text: (S.scanning ? "המניות יופיעו כאן בסוף הסריקה. " : "") + "הרשימה האחרונה" + (run.summary.as_of ? " (" + fmtDate(run.summary.as_of) + ")" : "") + " נמצאה על הגרף ה" + was + ", ולכן היא לא מוצגת כאן כרשימה של היום." }),
          h("div", { class: "actions center" }, go, fold)));
        root.replaceChildren(...out);
        return;
      }
    } else if (st.needs_scan && run && !S.scanning) {
      out.push(h("div", { class: "banner info" }, "יש יום מסחר חדש או שינוי בהגדרות מאז הסריקה האחרונה.",
        h("button", { class: "btn sm primary", onclick: () => startScan("manual"), text: "סרוק עכשיו" })));
    }
    if (!run) {
      out.push(h("div", { class: "emptystate" }, h("h2", { text: "עדיין אין תוצאות" }),
        h("p", { text: S.scanning ? "הסריקה הראשונה רצה עכשיו. היא לוקחת כמה דקות, והתוצאות יופיעו כאן בסיומה." : "לחץ על \"סרוק עכשיו\" כדי להריץ את הסריקה הראשונה. היא לוקחת כמה דקות." })));
      root.replaceChildren(...out);
      return;
    }
    const sum = run.summary || {};
    const tiers = sum.tiers || st.filters.tiers;
    const byMarket = sum.as_of_by_market || {};
    const markets = Object.keys(byMarket);
    const sameDay = markets.every((m) => byMarket[m] === sum.as_of);
    const facts = h("div", { class: "facts" });
    if (!sameDay) facts.append(...markets.map((m) => h("span", {}, marketLabel(m) + " ", num(fmtDate(byMarket[m], true)), "  ")));
    const sources = Object.values(sum.sources || {}).filter((v, i, a) => a.indexOf(v) === i).join(", ");
    const cn = sum.counts || {};
    if (cn.checked === undefined) {            // a scan from before 2.117
      facts.append(h("span", {}, "נסרקו ", num(fmtNum(cn.with_data || 0)), " מניות", sources ? ", מקור הנתונים " + sources : "", "."));
    } else {
      // 2.117, user 2026-12-22: "make sure it really scans all the stocks, as they are now": how many were checked on
      // the last finished day, out of the lists, and why a scan was quick when it had nothing to download
      facts.append(h("span", {}, "נבדקו ", num(fmtNum(cn.checked)), " מתוך ", num(fmtNum(cn.universe || 0)), " מניות, לפי הסגירה של יום המסחר האחרון", sources ? ". מקור הנתונים " + sources : "", "."));
      if ((cn.universe || 0) - cn.checked > 0) facts.append(h("span", { class: "muted", text: " " + fmtNum(cn.universe - cn.checked) + " לא נבדקו (הפירוט ב\"מה קרה בסריקה\" למטה)." }));
    }
    const reusedAt = Object.values(sum.reused_at || {}).filter(Boolean).sort().pop();
    if ((sum.reused_prices || []).length) facts.append(h("span", { class: "muted", text: markets.length && sum.reused_prices.length < markets.length
      ? " המחירים של " + sum.reused_prices.map(marketLabel).join(", ") + " נלקחו מההורדה הקודמת, כי לא הסתיים שם יום מסחר חדש מאז."
      : " הסריקה הייתה מהירה כי לא היה מה להוריד: מאז ההורדה הקודמת" + (reusedAt ? " (" + fmtDate(reusedAt, true) + " " + reusedAt.slice(11, 16) + ")" : "") + " לא הסתיים יום מסחר חדש, והמחירים לא יכלו להשתנות." }));
    if (sum.formulas_wait) {       // 2.128: they are of daily candles, and the scan reads the weekly chart
      facts.append(h("span", { class: "muted", "data-help": "fm-wait", text: sum.formulas_wait === 1 ? " נוסחה פעילה אחת של מנוע הגילוי ממתינה: היא קוראת גרף יומי." : " " + sum.formulas_wait + " נוסחאות פעילות של מנוע הגילוי ממתינות: הן קוראות גרף יומי." }));
    }
    if (sum.slim) {        // 2.117: an old scan keeps what it found, with its charts as a line (tidy.py)
      facts.append(h("span", { class: "muted", text: " סריקה ישנה: נשמרו רק " + fmtNum(sum.slim.kept) + " המניות שהיא מצאה, והגרפים שלהן מוצגים כקו." }));
    }
    out.push(h("div", { class: "daybar" },
      h("h1", {}, "יום המסחר ", num(fmtDate(sum.as_of)), sum.as_of ? " (" + weekday(sum.as_of) + ")" : ""),
      sum.strategy !== "pullback" ? null : h("span", { class: "chip frame-chip", "data-help": "scan-frame", text: sum.frame === "week" ? "גרף שבועי" : "גרף יומי",
        "data-say": sum.frame === "week" ? "הסריקה הזו קראה את כל המסננים, לונג ושורט, על הגרף השבועי. השבוע שעוד לא נגמר נספר כמו שהוא עד הסגירה האחרונה, ולכן יש קריאה חדשה בכל יום, ואיתות של אמצע השבוע יכול להיעלם עד סופו. משנים ליומי ובחזרה בלשונית מסננים." : "הסריקה הזו קראה את המסננים על הגרף היומי. משנים לשבועי ובחזרה בלשונית מסננים." }), facts));
    if (S.live && S.liveFor === run.id && S.live.at) {
      const open = Object.values(S.live.markets || {}).filter((m) => m.open).map((m) => m.label);
      const at = String(S.live.at).slice(11, 16);
      out.push(h("div", { class: "livebox" }, h("span", { class: "dot" + (open.length ? " on" : "") }),
        open.length ? "מחירים חיים בזמן המסחר (" + open.join(", ") + "). עודכנו ב-" : "המסחר סגור כרגע. המחירים האחרונים נטענו ב-", num(at),
        (() => {                                   // 2.117: where the US prices come from, and how old they are
          const us = open.length ? (S.live.markets || {}).US : null;
          return us && us.open && us.source ? h("span", { class: "muted small", text: us.delay ? " · ארה״ב: " + us.source + ", באיחור של כ-" + us.delay + " דקות" : " · ארה״ב: " + us.source + ", כמעט בזמן אמת" }) : null;
        })(),
        h("button", { class: "btn link", onclick: () => { S.liveNext = 0; refreshLive(); }, text: "רענן מחירים" }),
        (S.live.problems || []).length ? h("span", { class: "neg", text: " " + S.live.problems.join(" ") }) : null));
    }
    if ((sum.warnings || []).length) {
      out.push(h("details", { class: "banner notes" }, h("summary", { text: "⚠ " + sum.warnings.length + (sum.warnings.length === 1 ? " הערה מהסריקה" : " הערות מהסריקה") }),
        h("ul", {}, sum.warnings.map((w) => h("li", { text: w })))));
    }
    const cross = crossesCard(sum.crosses, sum);
    if (cross) out.push(cross);
    const F = S.rf = S.rf || { q: "", market: "", sector: "", fresh: false };
    const hid = new Set(run.hidden || []);
    let goneN = run.results.filter((r) => !hid.has(r.symbol) && goneOf(r)).length;
    if (sum.strategy === "pullback") {         // 2.96: the count of the group on the screen, by its filters (it counted every group)
      const P0 = pbState(), mm = (sum.pullback || {}).months || 3;
      goneN = run.results.filter((r) => !hid.has(r.symbol) && (r.group || "long") === P0.group && pbPass(r, P0, mm) && goneOf(r)).length;
    }
    S.goneN = goneN;
    const pass = (r) => !hid.has(r.symbol) && (S.showGone || !goneOf(r)) && (!F.q || (r.symbol + " " + (r.name || "")).toLowerCase().includes(F.q.toLowerCase()))
      && (!F.market || r.market === F.market) && (!F.sector || (r.sector_label || r.sector) === F.sector) && (!F.fresh || r.is_new);
    const sectors = [...new Set(run.results.map((r) => r.sector_label || r.sector).filter(Boolean))].sort();
    const q = h("input", { type: "search", placeholder: "חיפוש מניה", value: F.q, style: "max-width:170px" });
    q.addEventListener("input", () => { F.q = q.value; clearTimeout(S.rfT); S.rfT = setTimeout(() => { renderResults(); const el = $("#tab-results input[type=search]"); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 250); });
    const mk = h("select", { "aria-label": "שוק" }, [["", "כל השווקים"], ...markets.map((m) => [m, marketLabel(m)])].map(([v, l]) => h("option", { value: v, text: l, selected: v === F.market })));
    mk.addEventListener("change", () => { F.market = mk.value; renderResults(); });
    const sc = h("select", { "aria-label": "ענף" }, [["", "כל הענפים"], ...sectors.map((x) => [x, x])].map(([v, l]) => h("option", { value: v, text: l, selected: v === F.sector })));
    sc.addEventListener("change", () => { F.sector = sc.value; renderResults(); });
    const fresh = h("label", { class: "small" }, h("input", { type: "checkbox", checked: F.fresh }), " רק חדשות");
    fresh.querySelector("input").addEventListener("change", (ev) => { F.fresh = ev.target.checked; renderResults(); });
    const resultsLink = h("span", { class: "actions" }, exportLink("/api/export.csv?run=" + run.id, "yair-trade-" + (sum.as_of || "results") + ".csv", "ייצוא לאקסל"),
      h("button", { type: "button", class: "btn small", text: "📤 שיתוף", "data-help": "share-pick", onclick: () => shareResults(run, pass) }));
    if (sum.strategy === "pullback") {
      const pr = pbResults(run.results.filter(pass), sum);
      const active = pr.active + (F.market ? 1 : 0) + (F.sector ? 1 : 0) + (F.fresh ? 1 : 0);
      const actR = allActiveRules();
      const drawer = h("div", { class: "card drawer", hidden: !S.rfOpen },
        h("p", { class: "muted small", text: "הסינון כאן משנה רק מה רואים במסך. ההמלצות, ההתראות ולוח התוצאות עובדים לפי מסך \"מסננים\"" + (actR.length ? " (פעילים עכשיו: " + actR.map((r) => r.label).join(", ") + ")." : ", ושם כרגע אין מסננים נוספים פעילים.") }),
        h("div", { class: "actions" }, mk, sc, fresh, resultsLink), pr.panel,
        h("button", { type: "button", class: "btn primary", style: "width:100%;margin-top:8px", text: "הצג את התוצאות", onclick: () => { S.rfOpen = false; renderResults(); window.scrollTo(0, 0); } }));
      const fbtn = h("button", { type: "button", class: "btn small" + (S.rfOpen ? " on" : ""), "aria-expanded": S.rfOpen ? "true" : "false",
        text: "⚙ סינון" + (active ? " (" + active + ")" : ""), onclick: () => { S.rfOpen = !S.rfOpen; renderResults(); } });
      const vbtn = window.innerWidth > 640 ? h("button", { type: "button", class: "btn small viewbtn", title: "החלפת תצוגה", "data-help": "res-view",
        "data-say": resView() === "cards" ? "עכשיו התוצאות מוצגות ככרטיסים. הכפתור מחליף לטבלה: שורה לכל מניה עם כל העמודות, נוח להשוואה במסך רחב. הבחירה נשמרת במחשב הזה." : "עכשיו התוצאות מוצגות כטבלה. הכפתור מחליף לכרטיסים: כרטיס לכל מניה עם הציון, התגית והתוכנית, קל יותר לקריאה. הבחירה נשמרת במחשב הזה.",
        text: resView() === "cards" ? "☰ טבלה" : "▦ כרטיסים", onclick: () => { setResView(resView() === "cards" ? "table" : "cards"); renderResults(); } }) : null;
      const shbtn = h("button", { type: "button", class: "btn small", text: "📤 שיתוף", title: "שיתוף מניות", "data-help": "share-pick", onclick: () => shareResults(run, pass) });
      out.push(h("div", { class: "toolbar" }, pr.tabs, h("div", { class: "toolbar-row" }, q, fbtn, shbtn, vbtn)), drawer, ...[hiddenLine(run), goneLine(goneN)].filter(Boolean), pr.sec);
      out.push(h("details", { class: "more stats-fold" }, h("summary", { text: "מה קרה בסריקה" }), statsBlock(sum)));
      root.replaceChildren(...out);
      return;
    }
    out.push(h("div", { class: "filterbar actions" }, q, mk, sc, fresh, resultsLink));
    const fmRowsB = run.results.filter((r) => r.group === "formula" && pass(r));
    if (fmRowsB.length || (sum.formulas || []).length) out.push(h("h2", { text: "איתותי הנוסחאות של מנוע הגילוי" }), fmSection(fmRowsB));
    const listed = run.results.filter((r) => r.tier > 0 && pass(r));
    const RT = resultsSel(run, listed.concat(run.results.filter((r) => r.tier === 0 && r.group !== "formula" && pass(r))));
    out.push(...[hiddenLine(run), goneLine(goneN)].filter(Boolean), h("div", { class: "selhead" }, RT.head), RT.bar);
    out.push(h("div", { class: "tiersum" }, tiers.map((t) => h("a", { href: "#tier-" + t.id, "data-tier": String(t.id) },
      h("div", { class: "n num", text: String(listed.filter((r) => r.tier === t.id).length) }),
      h("div", {}, h("div", { class: "lbl", text: t.name }), h("div", { class: "rule", text: tierRule(tiers, t) }))))));
    for (const t of tiers) {
      out.push(tierSection(t, listed.filter((r) => r.tier === t.id), tierRule(tiers, t), "אין מניות ברמה הזאת בסריקה הזאת."));
    }
    const below = run.results.filter((r) => r.tier === 0 && r.group !== "formula" && pass(r));
    if (below.length) {
      const floor = Math.min(...tiers.map((t) => t.min_score));
      out.push(tierSection({ id: 0, name: "מתחת לסף" }, below, "ציון מתחת ל-" + floor + ", מוצגות הקרובות ביותר", ""));
    }
    out.push(statsBlock(sum));
    root.replaceChildren(...out);
  }

  // 2.43: the results' own "several at once" - off this scan's list (only the screen: the scan, the record and the
  // forward tracking keep them), and back
  function resultsSel(run, rows) {
    const bySym = new Map(rows.map((r) => [r.symbol, r]));
    return selTools("res", rows.map((r) => r.symbol), { actions: [
      // 2.49 (user 2026-12-08: "with several chosen in the results, let me put them in the simulator as chosen")
      { verb: "פתח בסימולטור", danger: false,
        run: (syms) => api("/api/sim/open", { rows: syms.map((x) => simRow(bySym.get(x))) }),
        done: (n, res) => {
          const opened = (res.opened || []).length, skipped = res.skipped || [];
          return (opened ? many(opened, "עסקה אחת נפתחה בסימולטור.", "נפתחו N עסקאות בסימולטור.") : "לא נפתחה אף עסקה.") +
            (skipped.length ? " לא נפתחו: " + skipped.map((x) => x.symbol + " (" + x.why + ")").join(", ") + "." : "") +
            (opened ? " " + (res.warn || "אפשר לעקוב בלשונית סימולטור.") : "");
        } },
      // 2.125, user 2026-12-23: the names, each with a very short reason, as text for a friend
      { verb: "📤 שתף", danger: "plain", keep: true, run: (syms) => { shareResults(run, null, rows.filter((r) => syms.includes(r.symbol))); return null; } },
      // 2.108, user 2026-12-19: "from the results list, not only to the simulator - to the watch list too"
      { verb: "העבר לרשימת המעקב", danger: "plain",
        run: (syms) => api("/api/watch/add", { symbols: syms.join(" ") }),
        done: (n, res) => {
          const added = (res.added || []).length, had = n - added - (res.rejected || []).length;
          S.watch = res.items || S.watch;
          return (added ? many(added, "מניה אחת נוספה לרשימת המעקב.", "נוספו N מניות לרשימת המעקב.") : "לא נוספה מניה חדשה.") +
            (had > 0 ? " " + many(had, "מניה אחת כבר הייתה ברשימה.", "N כבר היו ברשימה.") : "") +
            ((res.rejected || []).length ? " לא נוספו: " + res.rejected.join(", ") + " (הרשימה מלאה או סימול לא תקין)." : "");
        } },
      { verb: "הסר מהרשימה", danger: "plain",
        run: (syms) => api("/api/results/hide", { run_id: run.id, symbols: syms, hide: true }),
        done: (n) => many(n, "המניה הוסרה מהרשימה של הסריקה הזאת.", "הוסרו N מניות מהרשימה של הסריקה הזאת.") + " אפשר להחזיר אותן מהשורה שמעל הרשימה.",
        after: (res) => { run.hidden = res.hidden || []; renderResults(); } }] });
  }
  function hiddenLine(run) {
    const n = (run.hidden || []).length;
    if (!n) return null;
    const back = h("button", { type: "button", class: "btn link", text: n === 1 ? "החזר אותה" : "החזר את כולן" });
    back.addEventListener("click", async () => {
      const res = await api("/api/results/hide", { run_id: run.id, symbols: run.hidden, hide: false });
      if (res && res.ok) { run.hidden = res.hidden || []; renderResults(); }
    });
    const names = run.hidden.slice(0, 8).join(", ") + (n > 8 ? " ועוד " + (n - 8) : "");
    return h("p", { class: "muted small hiddenline" }, many(n, "מניה אחת הוסרה", "N מניות הוסרו") + " מהרשימה של הסריקה הזאת (", h("span", { class: "ltr", text: names }), "). ", back);
  }

  // ------------------------------------------------------------------ history
  async function renderHistory() {
    const root = $("#tab-history");
    root.replaceChildren(h("p", { class: "muted", text: "טוען..." }));
    const data = await api("/api/runs");
    S.runs = data.runs || [];
    const tiers = S.state.filters.tiers;
    if (!S.runs.length) {
      root.replaceChildren(h("div", { class: "emptystate" }, h("h2", { text: "אין עדיין היסטוריה" }), h("p", { text: "כל סריקה שתרוץ תישמר כאן, ואפשר יהיה לחזור אליה." })));
      return;
    }
    const trig = { manual: "ידנית", scheduled: "יומית אוטומטית", auto: "בפתיחת התוכנה" };
    const keep = (S.runs.find((r) => r.status === "ok" || r.status === "partial") || {}).id;    // what the results screen shows
    const T = selTools("runs", S.runs.filter((r) => r.id !== keep).map((r) => r.id), { verb: "מחק את המסומנות",
      ask: (n) => many(n, "למחוק את הסריקה המסומנת מההיסטוריה? התוצאות שלה יימחקו", "למחוק N סריקות מההיסטוריה? התוצאות שלהן יימחקו") + ", ואי אפשר לבטל את זה. לוח התוצאות, המעקב קדימה והסימולטור לא משתנים.",
      run: (ids) => api("/api/runs/delete", { ids }), done: (n) => many(n, "הסריקה נמחקה.", "נמחקו N סריקות."),
      after: async (res) => {
        if (S.viewing && (res.deleted || []).includes(S.viewing)) { S.viewing = null; try { S.run = (await api("/api/run")).run; } catch (e) { /* the screen loads it */ } }
        renderHistory();
      } });
    const table = h("table", { class: "plain runs" }, h("thead", {}, h("tr", {},
      ["יום המסחר", "מתי נסרק", "סוג", ...tiers.map((t) => t.name), "מצב"].map((t) => h("th", { scope: "col", text: t })))));
    const body = h("tbody", {});
    for (const r of S.runs) {
      const ok = r.status === "ok" || r.status === "partial";
      const tr = h("tr", { class: ok ? "pick" : "", tabindex: ok ? "0" : null },
        h("td", {}, r.id === keep ? h("span", { class: "selwrap", title: "הסריקה האחרונה לא נמחקת: אלה התוצאות שמוצגות עכשיו" }) : selBox("runs", r.id, fmtDate(r.as_of)),
          r.as_of ? [num(fmtDate(r.as_of)), " ", h("span", { class: "muted", text: weekday(r.as_of) })] : "–"),
        h("td", {}, num(fmtStamp(r.started_at))),
        h("td", { text: (trig[r.trigger] || r.trigger || "") + (r.demo ? " (הדגמה)" : "") }),
        tiers.map((t) => h("td", {}, ok ? num(String((r.tiers || {})[String(t.id)] || 0)) : "–")),
        h("td", { class: r.status === "failed" ? "neg" : "", text: r.status === "ok" ? "הושלמה" : r.status === "partial" ? "חלקית" : String(r.error || "").startsWith("הסריקה בוטלה") ? "בוטלה" : "נכשלה" + (r.error ? ": " + r.error : "") }));
      if (ok) {
        const go = () => viewRun(r.id);
        tr.addEventListener("click", go);
        tr.addEventListener("keydown", (ev) => { if (ev.key === "Enter") go(); });
      }
      body.append(tr);
    }
    table.append(body);
    root.replaceChildren(h("div", { class: "card" }, h("h2", { text: "סריקות קודמות" }),
      h("p", { class: "hint", text: "לחץ על שורה כדי לראות את התוצאות של אותה סריקה. כדי למחוק כמה סריקות בבת אחת, סמן אותן בתיבה שבתחילת השורה. הסריקה האחרונה לא נמחקת, כי אלה התוצאות שמוצגות עכשיו." }),
      h("div", { class: "selhead" }, T.head), table), T.bar);
  }
  async function viewRun(id) {
    const data = await api("/api/run" + (id ? "?id=" + id : ""));
    S.run = data.run;
    const latest = await api("/api/run");
    S.viewing = id && latest.run && latest.run.id !== id ? id : null;
    S.open.clear();
    showTab("results");
    S.liveNext = 0;
    refreshLive();
  }

  // ------------------------------------------------------------------ filters
  function field(label, input, hint) {
    return h("label", { class: "f" }, h("span", { text: label }), input, hint ? h("span", { class: "muted small", text: hint }) : null);
  }
  // 2.110 (the audit, WCAG 1.3.1 / 4.1.2): a field in a settings row without a name of its own gets the row's label
  function labelRows(root) {
    root.querySelectorAll(".engrow, .setrow, .frow").forEach((row) => {
      const lab = row.querySelector(".englabel, .setlabel, .flabel, label");
      const name = lab ? lab.textContent.trim() : "";
      if (!name) return;
      row.querySelectorAll("input, select, textarea").forEach((x) => {
        if (!x.getAttribute("aria-label") && !x.closest("label") && !x.id) x.setAttribute("aria-label", name);
      });
    });
  }
  function numInput(obj, key, opts) {
    opts = opts || {};
    return h("input", { type: "number", class: opts.cls || "", value: obj[key] === undefined || obj[key] === null ? "" : obj[key],
      min: opts.min, max: opts.max, step: opts.step === undefined ? "any" : opts.step,
      oninput: (ev) => { const v = ev.target.value; obj[key] = v === "" ? null : Number(v); if (opts.after) opts.after(); } });
  }
  function typeMeta(type) { return (S.state.filter_types || []).find((t) => t.type === type) || { label: type, description: "", params: [] }; }

  function renderFilters() {
    const root = $("#tab-filters");
    const st = S.state;
    if (!S.fdraft) S.fdraft = clone(st.filters);
    if (!S.edraft) S.edraft = clone({ engines: (st.settings || {}).engines || {}, entry_guard: (st.settings || {}).entry_guard || {}, entry_guard_short: (st.settings || {}).entry_guard_short || null });
    const engs = engineCards(S.edraft, () => { S.edraft = null; renderFilters(); }, () => renderFilters());   // the chart's switch keeps unsaved numbers
    const d = S.fdraft;
    const out = [];
    out.push(h("div", { id: "filter-errors" }));
    // tiers
    const tierCard = h("div", { class: "card" }, h("h2", { text: "שלוש הרמות" }),
      h("p", { class: "hint", text: "כל מניה מקבלת ציון התאמה מ-0 עד 100, והרמה נקבעת לפי הציון. כאן קובעים את השם ואת הציון המינימלי של כל רמה." }));
    const tgrid = h("div", { class: "fields" });
    d.tiers.forEach((t, k) => {
      tgrid.append(h("div", { class: "inline" },
        field("שם רמה " + (k + 1), h("input", { type: "text", value: t.name, oninput: (ev) => { t.name = ev.target.value; } })),
        field("מציון", numInput(t, "min_score", { min: 0, max: 100, step: 1, cls: "w-s" }))));
    });
    tierCard.append(tgrid);
    out.push(tierCard);

    // the filters
    const fcard = h("div", { class: "card" }, h("h2", { text: "המסננים" }),
      h("p", { class: "hint", text: "מסנן שמסומן כחובה הוא תנאי סף: מניה שלא עוברת אותו לא מופיעה בכלל. לשאר המסננים יש משקל, והציון הוא חלק המשקל שהמניה צברה. מי שהחמיצה מסנן במעט מקבלת חלק מהנקודות. הסימון בצד מפעיל ומכבה מסנן. לחיצה על השם פותחת את הערכים שלו." }));
    const shares = [];
    const updateShares = () => {
      const total = d.filters.reduce((a, f) => a + (f.enabled !== false && Number(f.weight) > 0 ? Number(f.weight) : 0), 0);
      for (const [f, el, brief] of shares) {
        const w = f.enabled !== false ? Number(f.weight) || 0 : 0;
        const part = w > 0 && total > 0 ? fmtNum((w / total) * 100, 0) + "% מהציון" : "לא משפיע על הציון";
        el.textContent = part;
        if (brief) brief.textContent = f.enabled === false ? "כבוי" : (f.required ? "חובה" + (w > 0 ? ", " : "") : "") + (w > 0 || !f.required ? part : "");
      }
    };
    d.filters.forEach((f, idx) => {
      const meta = typeMeta(f.type);
      const builtin = (st.builtin_ids || []).includes(f.id);
      f.params = f.params || {};
      S.fOpen = S.fOpen || new Set();
      const rowEl = h("details", { class: "fitem" + (f.enabled === false ? " off" : "") });
      if (S.fOpen.has(f.id)) rowEl.open = true;
      rowEl.addEventListener("toggle", () => { if (rowEl.open) S.fOpen.add(f.id); else S.fOpen.delete(f.id); });
      const share = h("div", { class: "share" });
      const brief = h("span", { class: "fbrief muted small" });
      shares.push([f, share, brief]);
      const params = h("div", { class: "params" });
      for (const p of meta.params || []) {
        if (p.kind === "text") {
          const msg = h("div", { class: "msg" });
          const input = h("input", { type: "text", class: "expr", value: f.params[p.key] || "", placeholder: "close > sma(50) and rsi(14) < 70",
            oninput: (ev) => { f.params[p.key] = ev.target.value; msg.textContent = ""; },
            onblur: async () => {
              if (!f.params[p.key]) return;
              const res = await api("/api/formula/check", { expr: f.params[p.key] });
              msg.className = "msg " + (res.ok ? "ok" : "err");
              msg.textContent = res.message + (res.ok && res.needs_fundamentals ? " משתמשת בנתוני החברה." : "");
            } });
          params.append(h("label", { class: "f", style: "flex: 1 1 100%" }, h("span", { text: p.label }), input, msg));
        } else {
          if (f.params[p.key] === undefined) f.params[p.key] = p.default;
          params.append(field(p.label + (p.unit ? " (" + p.unit + ")" : ""), numInput(f.params, p.key, { min: p.min, max: p.max, step: p.step })));
        }
      }
      if (f.type === "tight_base") params.append(h("span", { class: "muted small", text: "הגובה המותר נקבע לכל אורך דשדוש בכרטיס \"מבנה התבנית\" למטה." }));
      const title = h("span", { class: "ftitle", text: f.name || meta.label });
      const onSwitch = h("input", { type: "checkbox", class: "fswitch", checked: f.enabled !== false, "aria-label": "מסנן פעיל: " + (f.name || meta.label), title: "מסנן פעיל",
        onclick: (ev) => ev.stopPropagation(),
        onchange: (ev) => { f.enabled = ev.target.checked; rowEl.classList.toggle("off", !f.enabled); updateShares(); } });
      rowEl.append(
        h("summary", {}, onSwitch, title, brief),
        h("div", { class: "fbody" },
          h("p", { class: "desc", text: meta.description }),
          builtin ? null : field("שם המסנן", h("input", { type: "text", value: f.name || meta.label, oninput: (ev) => { f.name = ev.target.value; title.textContent = ev.target.value; } })),
          h("div", { class: "fline" },
            h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!f.required, onchange: (ev) => { f.required = ev.target.checked; updateShares(); } }), "תנאי חובה"),
            h("label", { class: "f fweight" }, h("span", { text: "משקל" }), numInput(f, "weight", { min: 0, max: 1000, step: 1, cls: "w-s", after: updateShares }), share)),
          (meta.params || []).length || f.type === "tight_base" ? params : null,
          builtin ? null : h("div", { class: "actions" }, h("button", { class: "btn sm danger", text: "מחק את המסנן",
            onclick: () => { d.filters.splice(idx, 1); renderFilters(); } }))));
      fcard.append(rowEl);
    });
    const addFormula = () => {
      d.filters.push({ id: "f" + Date.now().toString(36), type: "formula", name: "מסנן חדש", enabled: true, required: false, weight: 10, params: { expr: "" } });
      renderFilters();
    };
    const adders = [h("button", { class: "btn", onclick: addFormula, text: "הוסף מסנן נוסחה" })];
    for (const t of (st.filter_types || []).filter((t) => !t.builtin)) {
      adders.push(h("button", { class: "btn", text: "הוסף: " + t.label, onclick: () => {
        d.filters.push({ id: t.type + "_" + Date.now().toString(36), type: t.type, name: t.label, enabled: true, required: false, weight: 10, params: {} });
        renderFilters();
      } }));
    }
    fcard.append(h("div", { class: "actions" }, adders));
    const help = st.formula_help || {};
    const helpItems = (items) => h("div", { class: "helpgrid" }, (items || []).map((v) => h("div", {}, h("code", { text: v.name }), " ", v.label + (v.unit ? " (" + v.unit + ")" : ""))));
    fcard.append(h("details", { class: "help" }, h("summary", { text: "איך כותבים נוסחה, ואילו נתונים אפשר להשתמש בהם" }),
      h("p", { style: "margin-top:8px" }, "נוסחה היא תנאי אחד, למשל ", h("code", { class: "ltr", text: "close > sma(200) and rsi(14) < 70" }), ". אפשר להשתמש ב-and, or, not, בסוגריים, בחשבון ובהשוואות."),
      h("h3", { text: "נתוני הגרף והתבנית" }), helpItems(help.variables),
      h("h3", { style: "margin-top:10px", text: "פונקציות" }), helpItems(help.functions),
      h("h3", { style: "margin-top:10px", text: "נתוני החברה (פונדמנטלי)" }), helpItems(help.fundamentals)));
    out.push(fcard);

    // pattern
    const setup = d.setup, measure = d.measure;
    const pcard = h("div", { class: "card" }, h("h2", { text: "מבנה התבנית" }),
      h("p", { class: "hint", text: "ההגדרות שלפיהן הסורק קורא את הגרף: איזה ימים נחשבים פריצה טרייה, כמה זמן נמשך הדשדוש, ואיך נמדדים הווליום והירידה." }));
    const pg = h("div", { class: "fields" },
      field("פריצה בתוך כמה ימי מסחר אחרונים", numInput(setup, "breakout_within_days", { min: 1, max: 10, step: 1 })),
      field("ווליום רגיל: ממוצע של כמה ימים", numInput(measure, "volume_avg_days", { min: 5, max: 250, step: 1 })),
      field("הירידה נמדדת מהשיא של כמה ימי מסחר", numInput(measure, "decline_lookback_days", { min: 5, max: 500, step: 1 }), "63 ימי מסחר הם כשלושה חודשים"),
      field("בדיקת התנגדות: מרחק מהשיא עד (%)", numInput(measure, "touch_tolerance_pct", { min: 0, max: 20, step: 0.5 })),
      field("\"כמעט\": החמצה של עד (%) מהסף", numInput(d, "near_tolerance_pct", { min: 0, max: 90, step: 1 })),
      field("חלק הנקודות על \"כמעט\" (0 עד 1)", numInput(d, "near_credit", { min: 0, max: 1, step: 0.05 })),
      field("סימון \"דוחות\": דוח עד כמה ימים לפני הפריצה", numInput(d, "earnings_window_days", { min: 0, max: 30, step: 1 })),
      field("היסטוריה מינימלית למניה (ימי מסחר)", numInput(measure, "min_history_bars", { min: 20, max: 2000, step: 1 })));
    const modeSel = h("select", { onchange: (ev) => { setup.mode = ev.target.value; renderFilters(); } },
      h("option", { value: "fixed", text: "אורכים קבועים מהרשימה (מומלץ: 5, 10, 15 ימים)" }),
      h("option", { value: "true", text: "לפי האורך האמיתי של הדשדוש (ניסיוני)" }));
    modeSel.value = setup.mode === "true" ? "true" : "fixed";
    const trueMode = modeSel.value === "true";
    pcard.append(pg, h("h3", { style: "margin-top:14px", text: "איך נמדד הדשדוש" }),
      h("div", { class: "fields" }, field("שיטה", modeSel),
        trueMode ? field("עומק מרבי של דשדוש (%)", numInput(setup, "max_depth_pct", { min: 5, max: 60, step: 1 }), "מעבר לזה זו כבר הירידה עצמה, לא דשדוש") : null),
      h("p", { class: "hint", text: trueMode
        ? "ניסיוני: כל מניה נמדדת פעם אחת, על הדשדוש שהיה לה בפועל. בבדיקה על 15 שנה זה נתן +0.11R לעסקה והרמה העליונה הפסיקה להיות טובה מהשאר, ולכן זו לא ברירת המחדל. האורך הקצר והארוך ברשימה הם הגבולות."
        : "כל אורך ברשימה נמדד בנפרד, והקריאה עם הציון הגבוה ביותר נבחרת. 5, 10 ו-15 ימים ניצחו בבדיקה על 15 שנה (+0.15R לעסקה). הוספת אורכים נותנת לכל מניה יותר הזדמנויות להיראות טוב: עם 7 אורכים הרווח לעסקה ירד ל-+0.08R." }),
      h("h3", { style: "margin-top:14px", text: trueMode ? "טווח האורכים וגובה מותר לכל אורך" : "אורכי דשדוש מותרים" }));
    const bl = h("div", { class: "fields" });
    setup.bases.forEach((b, k) => {
      bl.append(h("div", { class: "inline" },
        field("ימי מסחר", numInput(b, "days", { min: 2, max: 120, step: 1, cls: "w-s" })),
        field("גובה מותר עד (%)", numInput(b, "max_height_pct", { min: 0.1, max: 100, step: 0.5, cls: "w-s" })),
        setup.bases.length > 1 ? h("button", { class: "btn sm danger", style: "align-self:end", text: "הסר", onclick: () => { setup.bases.splice(k, 1); renderFilters(); } }) : null));
    });
    pcard.append(bl, h("div", { class: "actions" }, h("button", { class: "btn sm", text: "הוסף אורך דשדוש",
      onclick: () => { setup.bases.push({ days: 20, max_height_pct: 18 }); renderFilters(); } })));
    out.push(pcard);

    out.push(h("div", { class: "actions sticky-actions" },
      h("button", { class: "btn primary", text: "שמור מסננים", onclick: saveFilters }),
      h("button", { class: "btn", text: "בטל שינויים", onclick: () => { S.fdraft = null; renderFilters(); } }),
      h("button", { class: "btn danger", text: "החזר לברירת המחדל", onclick: resetFilters }),
      h("span", { class: "muted small", text: "השינויים נכנסים לתוקף בסריקה הבאה." })));
    if (d.strategy === "pullback") {
      const errs = out.shift();                 // the breakout filters' error slot travels with them
      const bo = h("details", { class: "card bo-wrap" },
        h("summary", {}, h("span", { class: "st-title", text: "מסנני אסטרטגיית הפריצות" }), h("span", { class: "st-brief muted small", text: "כבויה: לא משפיעה עכשיו" })),
        h("p", { class: "muted small", text: "אסטרטגיה אחרת, שלא פעילה עכשיו. המסננים שלה שמורים כאן כמו שהם, ושינוי בהם לא משנה שום המלצה, התראה או בדיקה. חוץ מדבר אחד: המחיר המינימלי ומחזור המסחר המינימלי שבמסנן \"נזילות\" כאן קובעים איזו מניה נחשבת נזילה בכל המנועים הפעילים." }),
        errs, ...out.map((el) => foldCard(el, filtersBrief(d))));
      bo.open = !!S.boOpen;
      bo.addEventListener("toggle", () => { S.boOpen = bo.open; });
      root.replaceChildren(...engs, bo, filtersTransfer());
      if (S.frameFocus) { S.frameFocus = false; const b = root.querySelector(".frame-opt.on"); if (b) b.focus({ preventScroll: true }); }
      updateShares();
      return;
    }
    root.replaceChildren(...engs, ...out.map((el) => foldCard(el, filtersBrief(d))), filtersTransfer());
    updateShares();
  }
  // 2.68, user 2026-12-14: "make sure the program has the same filters as the app, that it does not lean on the old
  // filters" - "yes, add it, and make it cover all the filter settings". One device's filter settings become a text
  // (filtercode.py); the other device shows what would change, part by part, and changes only what is ticked.
  function filtersTransfer() {
    const isPhone = !!(S.state || {}).android;
    const here = isPhone ? "הטלפון" : "המחשב", there = isPhone ? "המחשב" : "הטלפון";
    const toThere = isPhone ? "למחשב" : "לטלפון", inThere = isPhone ? "במחשב" : "בטלפון", toHere = isPhone ? "לטלפון" : "למחשב", inHere = isPhone ? "בטלפון" : "במחשב";
    const card = h("details", { class: "card ftransfer" },
      h("summary", {}, h("span", { class: "st-title", text: "העברת המסננים בין הטלפון למחשב" }),
        h("span", { class: "st-brief muted small", text: "כדי שבשניהם יהיו אותם מסננים" })));
    card.open = !!S.ftOpen;
    card.addEventListener("toggle", () => { S.ftOpen = card.open; });
    card.append(h("p", { class: "hint", text: "הטלפון והמחשב שומרים כל אחד מסננים משלו, ושום דבר מהם לא עובר ביניהם לבד. כאן מעתיקים את כל הגדרות המסננים ממכשיר אחד לשני: מסנני הסריקה (האסטרטגיה, הנזילות וכל התנאים), המסננים שלך בלונג ובשורט, ותוכנית העסקה שקובעת את האיתות. מפתחות, טוקנים, גודל החשבון והעמלות לא עוברים." }));
    // 1. this device's filters, as a code
    const codeBox = h("div", {});
    const copyBtn = h("button", { type: "button", class: "btn", text: "העתק את המסננים של " + here, onclick: async () => {
      let res;
      try { res = await api("/api/filters/code"); } catch (e) { toast("יצירת הקוד נכשלה: " + e.message, true); return; }
      const ta = h("textarea", { readonly: true, rows: 4, dir: "ltr", class: "fcode", "aria-label": "קוד המסננים" });
      ta.value = res.code;
      ta.addEventListener("focus", () => ta.select());
      const again = h("button", { type: "button", class: "btn sm", text: "העתק שוב", onclick: () => copyPlain(res.code, again) });
      const ok = await copyPlain(res.code, copyBtn);
      codeBox.replaceChildren(h("p", { class: "small", text: (ok ? "הקוד הועתק. " : "סמן את הקוד שלמטה והעתק אותו. ") + "שלח אותו לעצמך (למשל בוואטסאפ או במייל), ופתח אותו " + inThere + ": מסך \"מסננים\" ← \"העברת המסננים בין הטלפון למחשב\" ← הדבק ← \"בדוק מה ישתנה\"." }), ta, h("div", { class: "actions" }, again));
    } });
    card.append(h("h3", { text: "1. מכאן " + toThere }), h("div", { class: "actions" }, copyBtn), codeBox);
    // 2. a code from the other device: what would change, then only what is ticked
    const area = h("textarea", { rows: 3, dir: "ltr", class: "fcode", placeholder: "YTF1.…", "aria-label": "הדבק כאן את קוד המסננים" });
    const preview = h("div", {});
    const show = (rep) => {
      if (!rep.ok) { preview.replaceChildren(h("div", { class: "banner error" }, h("span", { text: rep.message || "הקוד לא נקרא." }))); return; }
      const from = rep.from || {};
      const head = h("p", { class: "small" }, "הקוד נוצר ב" + (from.device || "מכשיר אחר") + (from.version ? " (גרסה " + from.version + ")" : "") + (from.at ? ", " + fmtDate(from.at) : "") + ".");
      if (rep.same) { preview.replaceChildren(head, h("div", { class: "banner info" }, h("span", { text: "✓ כל המסננים כאן כבר זהים לקוד. אין מה לשנות." }))); return; }
      const ticks = {};
      const parts = [head];
      for (const g of rep.groups) {
        if (g.same) { parts.push(h("p", { class: "small muted", text: "✓ זהה כבר: " + g.title })); continue; }
        const bad = (g.errors || []).length > 0;
        const box = h("input", { type: "checkbox", checked: !bad, disabled: bad });
        ticks[g.id] = box;
        const tbl = h("table", { class: "plain ftable" },
          h("thead", {}, h("tr", {}, ["מה", "עכשיו כאן", "אחרי ההעתקה"].map((t) => h("th", { scope: "col", text: t })))),
          h("tbody", {}, ...g.changes.map((c) => h("tr", {}, h("td", { text: c.label }), ...[c.now, c.new].map((v) => h("td", { class: /^[-\d.,:%—]+$/.test(v) ? "num" : "", text: v }))))));
        parts.push(h("div", { class: "fgroup" }, h("label", { class: "fgroup-head" }, box, " ", h("b", { text: g.title }), " (" + (g.changes.length === 1 ? "שינוי אחד" : g.changes.length + " שינויים") + ")"),
          bad ? h("p", { class: "neg small", text: "אי אפשר להעתיק את החלק הזה: " + g.errors.join("; ") }) : null,
          (g.unknown || []).length ? h("p", { class: "muted small", text: "בקוד יש מסננים שהגרסה כאן לא מכירה, והם יידלגו: " + g.unknown.join(", ") + ". כדאי לעדכן את התוכנה." }) : null,
          h("div", { class: "tablewrap" }, tbl)));
      }
      const go = h("button", { type: "button", class: "btn primary", text: "העתק את המסומנים " + toHere, onclick: async () => {
        const chosen = Object.keys(ticks).filter((k) => ticks[k].checked);
        if (!chosen.length) { toast("לא סומן שום חלק.", true); return; }
        if (!confirm("להחליף " + inHere + " את מה שסומן? מה שמופיע בטבלה תחת \"עכשיו כאן\" יוחלף.")) return;
        let res;
        try { res = await api("/api/filters/code/apply", { code: area.value, parts: chosen }); } catch (e) { toast("ההעתקה נכשלה: " + e.message, true); return; }
        if (!res.ok) { toast(res.message || "ההעתקה נכשלה.", true); return; }
        toast(res.message);
        area.value = "";
        S.fdraft = null; S.edraft = null; S.sdraft = null;
        await reloadState();
        renderFilters();
      } });
      parts.push(h("p", { class: "muted small", text: "שינוי במסננים מתחיל בלוח התוצאות של " + here + " תקופה חדשה מהיום, כמו כל שינוי מסננים. שום דבר לא משתנה בלי הלחיצה שלך." }),
        h("div", { class: "actions" }, go));
      preview.replaceChildren(...parts);
    };
    const checkBtn = h("button", { type: "button", class: "btn", text: "בדוק מה ישתנה", onclick: async () => {
      if (!area.value.trim()) { toast("הדבק קודם את הקוד.", true); return; }
      try { show(await api("/api/filters/code/check", { code: area.value })); } catch (e) { toast("הבדיקה נכשלה: " + e.message, true); }
    } });
    card.append(h("h3", { text: "2. מ" + there + " לכאן" }),
      h("p", { class: "small", text: "הדבק כאן את הקוד שהעתקת " + inThere + ". קודם רואים בדיוק מה ישתנה, ומעתיקים רק את מה שמסמנים." }),
      area, h("div", { class: "actions" }, checkBtn), preview);
    return card;
  }
  // ------------------------------------------------ the correction strategy's filters, all in one place (2.39)
  // Every condition with its switch, the exit, the base conditions, and next to each what the last tests measured.
  // A switch saves at once (the server keeps them as the person's rules); a recommendation waits for the person's tap.
  function correctionFilters(fixed) {
    const box = h("div", { class: "cfwrap" }, h("div", { class: "card" }, h("p", { class: "muted", text: "טוען את המסננים..." })));
    // 2.84: inside an engine's tab the list is that tab's side only (long or short), whatever side another screen shows
    if (fixed) box.addEventListener("click", () => { S.side = fixed; }, true);
    const evLine = (ev, withOther) => {
      if (!ev || !ev.n) return null;
      return h("span", { class: "cf-ev muted small" }, "בבדיקת העבר: ", h("b", { class: (ev.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(ev.avg_r) }),
        withOther && ev.other_avg_r !== null && ev.other_avg_r !== undefined ? [" מול ", num(rSigned(ev.other_avg_r)), " בלעדיו"] : "",
        " · ", num(String(ev.n)), " עסקאות", ev.z !== null && ev.z !== undefined ? [" · ", zWord(ev.z, ev.n)] : "",
        ev.twice === "holds" ? [" · ", h("span", { class: "up", text: "✓ חזר בשנים האחרונות" })] : ev.twice === "no" ? [" · ", h("span", { class: "neg", text: "✗ לא חזר" })] : "");
    };
    const badge = (adv) => adv === "recommended" ? h("span", { class: "cf-badge rec", text: "מומלץ" })
      : adv === "hurts" ? h("span", { class: "cf-badge hurt", text: "⚠ בבדיקה הוא פגע" }) : null;
    const draw = async () => {
      if (fixed) S.side = fixed;
      let o;
      try { o = await api("/api/conditions?side=" + sideNow()); } catch (e) { box.replaceChildren(h("div", { class: "banner error" }, h("span", { text: "המסננים לא נטענו: " + e.message }))); return; }
      const T = o.test || null;
      const short = o.side === "short";
      const yours = short ? "מסנני השורט שלך" : "המסננים שלך";
      const setOn = async (it, on, el) => {
        el.disabled = true;
        const ev = it.evidence || {};
        await rulesCall("/api/rules/set", { id: it.id, on, source: on && ev.n ? { n: ev.n, avg_r: ev.avg_r, other_avg_r: ev.other_avg_r, z: ev.z, report_at: T && T.at } : {} },
          (on ? "המסנן הופעל: " : "המסנן כובה: ") + it.label + ".");
        draw();
      };
      const core = o.groups.find((g) => g.id === "mine") || { items: [] }, others = o.groups.filter((g) => g.id !== "mine");
      const onCount = others.reduce((a, g) => a + g.items.filter((i) => i.on).length, 0);
      const coreOff = core.items.some((i) => !i.on && i.id !== "cover_vol");
      // 2.119: what the 17-year test of 2,849 US stocks said of a condition
      const rsLine = (r) => r ? h("span", { class: "cf-ev muted small" }, "ב-17 שנה: ", h("b", { class: (r.avg_r > 0 ? "up" : r.avg_r < 0 ? "neg" : "") + " num", text: rSigned(r.avg_r) }),
        " לעסקה, מול ", num(rSigned(r.other_avg_r)), " בלי התנאי · ", num(String(r.n)), " עסקאות · ", Math.abs(r.z) < 2 ? "אין הבדל ברור" : r.z > 0 ? "עזר, אבל לא בוודאות" : "הזיק, אבל לא בוודאות") : null;
      const ex = o.exits.find((e) => e.on) || o.exits[0];
      const parts = [h("h2", { text: short ? "המסננים של הסריקה: שורט" : "המסננים של הסריקה" }),
        fixed ? null : sideSwitch(draw, "לכל צד רשימה משלו: מסנן שמופעל כאן חל רק על " + (short ? "השורט." : "הלונג.")),
        h("p", { class: "hint", text: short
          ? "כאן כל מה שקובע אילו מניות מקבלות איתות שורט (מכירה בחסר), רישום בלוח התוצאות ובמעקב קדימה. אלה אותם מסננים של הלונג, הפוכים: נר אדום במקום ירוק, שוק מתחת לממוצע במקום מעליו. ✓ = המסנן פעיל: איתות שורט חייב לעבור אותו. כל שינוי נשמר מיד, ונכנס לתוקף בסריקה הבאה."
          : "כאן כל מה שקובע אילו מניות מקבלות המלצת קנייה, התראה לטלפון, ורישום בלוח התוצאות ובמעקב קדימה. ✓ = המסנן פעיל: מניה חייבת לעבור אותו. כל שינוי נשמר מיד, ונכנס לתוקף בסריקה הבאה. \"⚙ סינון\" במסך התוצאות רק מסתיר מניות מהתצוגה." }),
        h("p", { class: "small" }, h("b", { text: "פעילים עכשיו: " }), onCount ? onCount + (onCount === 1 ? " מסנן נוסף" : " מסננים נוספים") : "בלי מסננים נוספים", ", יציאה: ", ex.label + ".")];
      if (o.forward) parts.push(h("div", { class: "fwd-row cf-fwd" }, h("span", { class: "fwd-dot", "aria-hidden": "true", text: LIGHT[o.forward.light] || "⚪" }),
        h("div", { class: "fwd-text small" }, h("b", { text: "מה עובד עכשיו: " }), ...richText(o.forward.text)),
        h("button", { type: "button", class: "btn small", text: "פרטים", onclick: () => { S.simTool = "finder"; showTab("sim"); } })));
      box.replaceChildren(h("div", { class: "card cf-main" }, ...parts));
      // what the tests recommend: lands here, switched on by the person's tap
      if ((o.recommend || []).length) {
        const rec = h("div", { class: "card cf-rec" }, h("h3", { text: "מומלץ לפי הבדיקות" }),
          h("p", { class: "muted small", text: "הבדיקות מצאו כאן הבדל ברור שחזר גם בשנים האחרונות. שום דבר לא מופעל לבד: הלחיצה שלך מפעילה. כל מסנן כאן נבדק לבד, ולא ביחד עם האחרים: עדיף להפעיל אחד, להריץ שוב את בדיקת העבר, ולראות ב\"" + yours + " ביחד\" אם הוא עדיין עוזר. שילוב שנבדק ביחד מגיע ממנוע האסטרטגיות." }));
        for (const r of o.recommend) {
          const holder = h("div", { class: "actions" });
          const go = async () => {
            if (r.kind === "combo") await rulesCall("/api/rules/apply_set", { ids: r.ids, source: { finder: true } }, short ? "השילוב נכנס למסנני השורט." : "השילוב נכנס למסננים.");
            else if (r.kind === "exit") await rulesCall("/api/rules/exit", { id: r.ids[0] }, "היציאה נקבעה: " + r.label + ".");
            else await rulesCall("/api/rules/set", { id: r.ids[0], on: true }, "המסנן הופעל: " + r.label + ".");
            draw();
          };
          const btn = h("button", { type: "button", class: "btn small primary", text: r.kind === "combo" ? "הכנס את השילוב" : "הפעל", onclick: () => {
            if (r.kind !== "combo") return go();
            holder.replaceChildren(h("span", { class: "small", text: "המסננים הנוספים שפעילים עכשיו ייכבו, והשילוב הזה יתווסף לתנאים של האסטרטגיה שלך (הוא נמדד בלעדיהם). להמשיך? " }),
              h("button", { type: "button", class: "btn small primary", text: "כן", onclick: go }), " ",
              h("button", { type: "button", class: "btn small", text: "לא", onclick: () => holder.replaceChildren(btn) }));
          } });
          holder.append(btn);
          rec.append(h("div", { class: "cf-recitem" }, h("b", { text: r.label }), h("div", { class: "muted small" }, ...richText(r.why)), holder));
        }
        if (o.recommend_more) rec.append(h("p", { class: "muted small", text: "ועוד " + o.recommend_more + " מסננים מסומנים \"מומלץ\" ברשימה למטה." }));
        box.append(rec);
      }
      // 2.119, user 2026-12-22: the strategy as he defined it, on a card of its own - what always holds, and its switches
      const mine = h("div", { class: "card cf-list", "data-help": "my-strategy" }, h("h3", { text: "האסטרטגיה שלך" }),
        h("ul", { class: "truth" }, ...o.base.map((t) => h("li", { text: t })), h("li", { text: o.guard.text })),
        h("p", { class: "muted small", text: "ועוד, לפי ההגדרה שלך. כל תנאי אפשר לכבות:" }));
      for (const it of core.items) {
        const sw = h("input", { type: "checkbox", checked: it.on, "aria-label": it.label, onchange: (ev) => setOn(it, ev.target.checked, ev.target) });
        mine.append(h("label", { class: "cf-row" + (it.on ? " on" : "") }, sw,
          h("span", { class: "cf-text" }, h("span", { class: "cf-label" }, it.label, " ", badge(it.advice)), evLine(it.evidence, true), rsLine(it.research),
            it.id === "cover_vol" ? h("span", { class: "muted small", text: "כשהוא פעיל נשארות מעט מאוד מניות: ברוב הימים אף אחת. כשהוא כבוי, נפח ממוצע ומעלה מעלה את הציון." }) : null)));
      }
      mine.append(h("p", { class: "muted small", text: o.research_note }));
      box.append(mine);
      // the additional conditions, by group
      const cards = h("div", { class: "card cf-list" }, h("h3", { text: "מסננים נוספים" }),
        h("p", { class: "muted small", text: "כל מסנן שתסמן מצמצם את ההמלצות למניות שעומדות בו. כמה מסננים ביחד משאירים מעט מניות, ובבדיקות גם מעט עסקאות לשפוט לפיהן." }));
      for (const g of others) {
        if (!g.items.length) continue;                     // 2.127: conditions of before that nobody has on
        cards.append(h("div", { class: "cf-group", text: g.title }));
        for (const it of g.items) {
          const sw = h("input", { type: "checkbox", checked: it.on, "aria-label": it.label, onchange: (ev) => setOn(it, ev.target.checked, ev.target) });
          cards.append(h("label", { class: "cf-row" + (it.on ? " on" : "") }, sw,
            h("span", { class: "cf-text" }, h("span", { class: "cf-label" }, it.label, " ", badge(it.advice)), evLine(it.evidence, true), rsLine(it.research))));
        }
      }
      box.append(cards);
      // the exit: one of four
      const exits = h("div", { class: "card cf-list" }, h("h3", { text: "יציאה: יעד וסטופ" }),
        h("p", { class: "muted small", text: "איפה הסטופ ואיפה היעד בכל תוכנית עסקה, בסימולטור ובהוראות לברוקר. ביציאה בממוצע " + (o.frame === "week" ? "5 שבועות" : "5 ימים") + " אין יעד: בערב שהמניה נסגרת מעבר לממוצע מגיעה הודעה \"למכור מחר בפתיחה\" (בסימולטור, ובתיק שלי בעסקה שבחרת לה את היציאה הזו)." }));
      for (const e of o.exits) {
        const rb = h("input", { type: "radio", name: "cf-exit", checked: e.on, onchange: async (ev) => {
          ev.target.disabled = true;
          await rulesCall("/api/rules/exit", { id: e.id }, "היציאה נקבעה: " + e.label + ".");
          draw();
        } });
        exits.append(h("label", { class: "cf-row" + (e.on ? " on" : "") }, rb,
          h("span", { class: "cf-text" }, h("span", { class: "cf-label" }, e.label, " ", badge(e.advice)), evLine(e.evidence, false))));
      }
      box.append(exits);
      // the filters together, the base, and the way back to the plain strategy
      const tail = h("div", { class: "card cf-list" }, h("h3", { text: yours + " ביחד" }));
      const m = o.mine;
      if (!T) tail.append(h("p", { class: "small", text: o.other_chart_test ? "בדיקת העבר האחרונה שלך קראה את הגרף ה" + (o.frame === "week" ? "יומי" : "שבועי") + ", ולכן המספרים שלה לא מוצגים כאן. כדאי להריץ אותה שוב: היא תקרא את הגרף ה" + (o.frame === "week" ? "שבועי." : "יומי.")
        : o.old_limit_test ? "בדיקת העבר האחרונה שלך נעשתה כשכל תיקון הוגבל ל-10%, ולכן המספרים שלה לא מוצגים כאן. כדאי להריץ אותה שוב: עכשיו הגבול הוא לפי פיבונאצ'י בלבד." : "עוד לא הרצת בדיקת עבר, אז אין כאן מספרים ליד המסננים." }),
        h("div", { class: "actions" }, h("button", { type: "button", class: "btn small", text: "להרצת בדיקת עבר", onclick: () => { S.simTool = "past"; showTab("sim"); } })));
      else if (!T.fresh) tail.append(h("p", { class: "small", text: "בדיקת העבר האחרונה נוצרה בגרסה קודמת. כדאי להריץ אותה שוב, כדי שיופיעו כאן מספרים ליד כל מסנן." }),
        h("div", { class: "actions" }, h("button", { type: "button", class: "btn small", text: "להרצת בדיקת עבר", onclick: () => { S.simTool = "past"; showTab("sim"); } })));
      else {
        if (m && m.same) tail.append(h("p", { class: "small" }, "בבדיקת העבר (", num(fmtDate(T.at)), "): " + (short ? "איתותי השורט שעוברים את כל מסנני השורט שלך הרוויחו " : "המניות שעוברות את כל המסננים שלך הרוויחו "), h("b", { class: (m.avg_r > 0 ? "up" : "neg") + " num", text: rSigned(m.avg_r) }),
          " לעסקה, מול ", num(rSigned(m.other_avg_r || 0)), " בלעדיהם, על ", num(String(m.n)), " עסקאות · ", zWord(m.z, m.n), "."));
        else if (onCount) tail.append(h("p", { class: "small", text: "המסננים השתנו מאז בדיקת העבר האחרונה (" + fmtDate(T.at) + "), אז היא לא מודדת אותם ביחד. כדאי להריץ אותה שוב." }));
        else tail.append(h("p", { class: "small", text: short ? "אין מסנני שורט נוספים פעילים: כל איתות שורט שעומד באסטרטגיה שלך נרשם." : "אין מסננים נוספים פעילים: הסריקה ממליצה על כל תיקון שעומד באסטרטגיה שלך." }));
        tail.append(h("p", { class: "muted small", text: "המספרים ליד המסננים: מבדיקת העבר מ-" + fmtDate(T.at) + (T.stocks ? ", " + T.stocks + " מניות" : "") + ". להרצה חדשה: סימולטור ← בדיקת עבר." }));
      }
      const resetBox = h("div", { class: "actions" });
      const resetBtn = h("button", { type: "button", class: "btn danger small", text: "חזור לאסטרטגיה שלי" + (short ? " (שורט)" : ""), onclick: () => resetBox.replaceChildren(
        h("span", { class: "small", text: (short ? "לכבות את כל מסנני השורט הנוספים, להחזיר יעד 1:1 בשורט" : "לכבות את כל המסננים הנוספים, להחזיר יעד 1:1") + " ולהפעיל את התנאים של האסטרטגיה שלך" + (short ? "? (הלונג לא משתנה) " : "? ") }),
        h("button", { type: "button", class: "btn small danger", text: "כן", onclick: async () => { await rulesCall("/api/rules/reset", {}, "חזרת לאסטרטגיה שלך" + (short ? " בשורט." : ".")); draw(); } }), " ",
        h("button", { type: "button", class: "btn small", text: "לא", onclick: () => resetBox.replaceChildren(resetBtn) })) });
      if (onCount || coreOff || ex.id !== "base") { resetBox.append(resetBtn); tail.append(resetBox); }
      box.append(tail);
    };
    draw();
    return box;
  }
  function filtersBrief(d) {
    const on = (d.filters || []).filter((f) => f.enabled !== false);
    const st = d.setup || {};
    return {
      "שלוש הרמות": (d.tiers || []).map((t) => t.name + " מ-" + t.min_score).join(", "),
      "המסננים": on.length + " פעילים מתוך " + (d.filters || []).length + ", " + on.filter((f) => f.required).length + " חובה",
      "מבנה התבנית": "פריצה ב-" + (st.breakout_within_days || "?") + " ימים אחרונים, דשדוש " +
        (st.mode === "true" ? "לפי האורך האמיתי" : (st.bases || []).map((b) => b.days).join("/") + " ימים"),
    };
  }
  function showFilterErrors(errors) {
    const box = $("#filter-errors");
    if (!box) return;
    box.replaceChildren();
    if (errors && errors.length) {
      box.append(h("div", { class: "banner error" }, h("div", {}, "המסננים לא נשמרו:", h("ul", {}, errors.map((e) => h("li", { text: e }))))));
      box.scrollIntoView({ block: "center" });
    }
  }
  async function saveFilters() {
    const res = await api("/api/filters", { filters: S.fdraft });
    if (!res.ok) { showFilterErrors(res.errors || [res.message || "שגיאה"]); return; }
    S.state.filters = res.filters;
    S.fdraft = null;
    await reloadState();
    renderFilters();
    toast(res.message);
  }
  async function resetFilters() {
    if (!confirm("להחזיר את כל המסננים, המשקלים והרמות לברירת המחדל? מסנני נוסחה שהוספת יימחקו.")) return;
    const res = await api("/api/filters/reset", {});
    S.fdraft = null;
    await reloadState();
    renderFilters();
    toast(res.message);
  }

  // ----------------------------------------------------------------- settings
  function setMsg(key, text, ok) {
    S.msgs[key] = { text, ok };
    const el = document.querySelector('[data-msg="' + key + '"]');
    if (el) { el.textContent = text; el.className = "msg " + (ok ? "ok" : "err"); }
  }
  function msgSlot(key) {
    const m = S.msgs[key];
    return h("div", { class: "msg " + (m ? (m.ok ? "ok" : "err") : ""), "data-msg": key, text: m ? m.text : "" });
  }
  async function saveSettings(quiet) {
    const res = await api("/api/settings", { settings: S.sdraft });
    if (res.ok) {
      S.state.settings = res.settings;
      S.sdraft = clone(res.settings);
      if (!quiet) toast(res.message);
    } else if (!quiet) toast(res.message || "ההגדרות לא נשמרו", true);
    return res.ok;
  }
  function secretField(name, label, help, after) {
    const saved = !!(S.state.secrets || {})[name];
    const input = h("input", { type: "password", autocomplete: "off", placeholder: saved ? "שמור. הקלד ערך חדש כדי להחליף" : "הדבק כאן" });
    const save = async () => {
      const value = input.value.trim();
      if (!value) { toast("השדה ריק", true); return; }
      const res = await api("/api/secret", { name, value });
      S.state.secrets = res.secrets || S.state.secrets;
      toast(res.ok ? label + ": נשמר" : res.message, !res.ok);
      if (after) after(); else renderSettings();
    };
    const remove = async () => {
      const res = await api("/api/secret", { name, value: "" });
      S.state.secrets = res.secrets || S.state.secrets;
      toast(label + ": נמחק");
      if (after) after(); else renderSettings();
    };
    const box = h("div", {}, h("label", { class: "f" }, h("span", {}, label, saved ? h("span", { class: "badge-ok", text: S.state.phone ? "  שמור בענן" : S.state.android ? "  שמור בטלפון" : "  שמור במחשב הזה" }) : null),
      h("div", { class: "inline" }, input, h("button", { class: "btn sm", text: "שמור", onclick: save }),
        saved ? h("button", { class: "btn sm danger", text: "מחק", onclick: remove }) : null)),
    help ? h("div", { class: "muted small", text: help }) : null);
    // saves a value that was typed but whose own "save" button was not pressed
    box.flush = async () => {
      const value = input.value.trim();
      if (!value) return;
      const res = await api("/api/secret", { name, value });
      S.state.secrets = res.secrets || S.state.secrets;
      input.value = "";
    };
    return box;
  }

  // ------------------------------------------------------------------ the guide and the personal assistant (2.65)
  // User 2026-12-13: "a personal assistant in the app that can explain to me in Hebrew what everything is - if I
  // don't understand something on the screen in front of me, when it is on I mark it and it explains", and "a very
  // detailed, simple user guide in Settings". One source for both: guide.js (window.YT_GUIDE). His choice for the
  // assistant: the built-in explanations always, and Claude as an option with a key of his own.
  const GUIDE = () => window.YT_GUIDE || [];
  function guideTopics() {
    const out = [];
    for (const ch of GUIDE()) for (const it of ch.items) out.push(Object.assign({ chapter: ch.title }, it));
    return out;
  }
  function guideBody(text) {
    const box = h("div", { class: "g-body" });
    const say = (x) => (/[+\u2212]\d|\dR/.test(x) ? richText(x) : [x]);           // a signed number inside Hebrew keeps its order
    for (const para of String(text || "").split(/\n\s*\n/)) {
      let ul = null;
      for (const line of para.split("\n")) {
        if (/^\s*[•\-\*] /.test(line)) {
          if (!ul) { ul = h("ul", {}); box.append(ul); }
          ul.append(h("li", {}, ...say(line.replace(/^\s*[•\-\*] /, ""))));
        } else {
          ul = null;
          if (line.trim()) box.append(h("p", {}, ...say(line.replace(/^#+ /, ""))));
        }
      }
    }
    return box;
  }
  function guidePlain() {
    return GUIDE().map((ch) => "## " + ch.title + "\n" + ch.items.map((it) => "### " + it.title + "\n" + it.text).join("\n\n")).join("\n\n");
  }
  function openGuide(topicId) {
    const close = () => { overlay.remove(); document.removeEventListener("keydown", onKey); if (!document.querySelector(".ex-overlay")) document.body.classList.remove("ex-open"); };
    const onKey = (ev) => { if (ev.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    document.body.classList.add("ex-open");
    const search = h("input", { type: "search", class: "g-search", placeholder: "חיפוש במדריך (למשל: סטופ, התראה, סימולטור)", "aria-label": "חיפוש במדריך" });
    const list = h("div", { class: "g-list" });
    const draw = () => {
      const q = search.value.trim();
      list.replaceChildren();
      let hits = 0;
      for (const ch of GUIDE()) {
        const items = ch.items.filter((it) => !q || (it.title + " " + it.text + " " + (it.keys || []).join(" ")).includes(q));
        if (!items.length) continue;
        const sec = h("section", { class: "g-chapter" }, h("h2", { text: ch.title }));
        for (const it of items) {
          hits++;
          const d = h("details", { class: "g-item", id: "g-" + it.id }, h("summary", { text: it.title }), guideBody(it.text));
          if (q || it.id === topicId) d.open = true;
          sec.append(d);
        }
        list.append(sec);
      }
      if (!hits) list.append(h("p", { class: "muted", text: "לא נמצא. נסה מילה אחרת, או השתמש בעוזר 🙋." }));
    };
    search.addEventListener("input", draw);
    const overlay = h("div", { class: "ex-overlay g-overlay", role: "dialog", "aria-modal": "true", "aria-label": "מדריך משתמש" },
      h("div", { class: "ex-panel g-panel" },
        h("div", { class: "ex-head" }, h("h2", { text: "📖 מדריך משתמש" }), h("button", { class: "btn sm", type: "button", text: "סגור ✕", onclick: close })),
        h("p", { class: "muted small", text: "כל לשונית, כפתור ויכולת, בשפה פשוטה. אפשר לחפש מילה או לפתוח פרק. טיפ: כפתור העוזר 🙋 בפינת המסך מסביר כל דבר שתיגע בו." }),
        search, list));
    overlay.addEventListener("click", (ev) => { if (ev.target === overlay) close(); });
    document.body.append(overlay);
    draw();
    if (topicId) {
      const el = overlay.querySelector("#g-" + topicId);
      if (el) setTimeout(() => el.scrollIntoView({ block: "start" }), 60);
    }
  }

  const HELP = { on: false, bubble: null, hl: null, banner: null, fab: null };
  const SVG_TOPICS = [[".pc-alert-tag, .pc-addalert, .pc-ed-handle, .pc-ed-grip", "alert-chart"], [".pc-auto", "auto"],
    ["svg.tap-full", "chart-open"], ["svg.ex-svg", "chart-move"]];
  const TAB_TOPIC = { results: "results-groups", news: "news-main", board: "board-main", watch: "watch-list", portfolio: "portfolio-main",
    sim: "sim-main", check: "check-main", similar: "similar", backtest: "backtest-main", history: "history-main", filters: "filters-main",
    settings: "set-general", admin: "admin" };
  const inHelpUi = (el) => !!(el && el.closest && el.closest("#yt-help-fab, .help-banner, .help-bubble"));
  function helpFab() {
    if (HELP.fab) return;
    HELP.fab = h("button", { id: "yt-help-fab", class: "help-fab", type: "button", "aria-pressed": "false", text: "🙋",
      title: "העוזר האישי: לחץ, ואז על כל דבר במסך כדי לקבל הסבר", "aria-label": "העוזר האישי" });
    HELP.fab.addEventListener("click", (ev) => { ev.stopPropagation(); helpMode(!HELP.on); });
    document.body.append(HELP.fab);
    // while the assistant is on, a touch explains instead of doing: the screen's own handlers never see it
    for (const type of ["pointerdown", "mousedown", "touchstart", "dblclick"]) {
      document.addEventListener(type, (ev) => {
        if (!HELP.on || inHelpUi(ev.target)) return;
        ev.stopPropagation();
        if (ev.type !== "touchstart") ev.preventDefault();          // a finger may still scroll the page
      }, { capture: true, passive: false });
    }
    document.addEventListener("click", (ev) => {
      if (!HELP.on || inHelpUi(ev.target)) return;
      ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation();
      if (document.activeElement && document.activeElement.blur && !inHelpUi(document.activeElement)) document.activeElement.blur();
      explainAt(ev.target);
    }, true);
    document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && HELP.on) helpMode(false); });
  }
  function helpMode(on) {
    HELP.on = !!on;
    document.body.classList.toggle("help-mode", HELP.on);
    if (HELP.fab) { HELP.fab.setAttribute("aria-pressed", HELP.on ? "true" : "false"); HELP.fab.textContent = HELP.on ? "✕" : "🙋"; }
    if (HELP.on) {
      if (!HELP.banner) {
        HELP.banner = h("div", { class: "help-banner", role: "status" },
          h("span", { text: "גע בכל דבר במסך להסבר" }),
          h("button", { class: "btn sm", type: "button", text: "סיום", onclick: () => helpMode(false) }));
        document.body.append(HELP.banner);
      }
    } else {
      for (const k of ["banner", "bubble"]) if (HELP[k]) { HELP[k].remove(); HELP[k] = null; }
      if (HELP.hl) { HELP.hl.classList.remove("help-hl"); HELP.hl = null; }
    }
  }
  // what was touched -> the guide's topic: the nearest text on the way up that a topic knows (its own label, the
  // field's name, the column's head, the card's title), else the tab's topic
  function findTopic(el) {
    const topics = guideTopics();
    const byId = Object.fromEntries(topics.map((t) => [t.id, t]));
    // 2.69, user 2026-12-14: "explanations of every detail in the simulator ... every line with its exact
    // explanation". An item may name its topic (data-help) and say what its own numbers mean (data-say): the
    // nearest of each, on the way up from what was touched, comes first.
    const sayEl = el.closest ? el.closest("[data-say]") : null;
    const helpEl = el.closest ? el.closest("[data-help]") : null;
    const say = sayEl && (!helpEl || helpEl.contains(sayEl) || sayEl === helpEl) ? sayEl.getAttribute("data-say") : (helpEl && helpEl.getAttribute("data-say")) || "";
    const tabBtn = document.querySelector('.tabs button[aria-selected="true"]');
    const tab = tabBtn ? tabBtn.textContent.trim() : "";
    let card = "";
    const cands = [];
    const push = (t) => { t = String(t || "").trim().replace(/\s+/g, " "); if (t.length >= 2 && t.length <= 120 && !cands.includes(t)) cands.push(t); };
    let e = el, depth = 0;
    while (e && e !== document.body && depth < 14) {
      if (e.nodeType === 1) {
        if (e.getAttribute) { push(e.getAttribute("aria-label")); push(e.getAttribute("title")); push(e.getAttribute("placeholder")); }
        if (depth < 4) { const t = (e.innerText || e.textContent || "").trim(); if (t.length <= 60) push(t); }
        if (e.tagName === "LABEL") push(e.innerText);
        if ((e.tagName === "TD" || e.tagName === "TH") && e.closest) {
          const tbl = e.closest("table"), row = tbl && tbl.tHead && tbl.tHead.rows[0], th = row && row.cells[e.cellIndex];
          if (th) push(th.innerText);
        }
        if (e.matches && e.matches(".card, details, section, .bt, .pcard, .ex-box, .ed-sheet, .ex-panel, .g-item, .modal, .tv-ticket")) {
          const head = e.querySelector(":scope > h2, :scope > h3, :scope > summary, :scope > .ex-head h2, h2, h3");
          if (head) { push(head.innerText); if (!card) card = head.innerText.trim().replace(/\s+/g, " ").slice(0, 100); }
        }
      }
      e = e.parentElement || (e.parentNode && e.parentNode.host) || null;
      depth++;
    }
    const where = { card: card, tab: tab, say: say };
    if (helpEl && byId[helpEl.getAttribute("data-help")]) return Object.assign({ topic: byId[helpEl.getAttribute("data-help")], matched: null }, where);
    for (const [sel, id] of SVG_TOPICS) if (el.closest && el.closest(sel) && byId[id]) return Object.assign({ topic: byId[id], matched: null }, where);
    const norm = (x) => x.replace(/[()\[\]:.׳״'"!?…]/g, "").replace(/\s+/g, " ").trim();
    for (const c of cands) {
      const a = norm(c);
      if (!a) continue;
      let best = null, bestLen = 0;
      for (const t of topics) {
        for (const k of (t.keys || []).concat([t.title])) {
          const b = norm(k || "");
          if (b.length < 2) continue;
          const hit = a === b || (b.length >= 4 && a.startsWith(b)) || (a.length >= 4 && b.startsWith(a)) || (b.length >= 6 && a.includes(b));
          if (hit && b.length > bestLen) { best = t; bestLen = b.length; }
        }
      }
      if (best) return Object.assign({ topic: best, matched: c }, where);
    }
    return Object.assign({ topic: byId[TAB_TOPIC[S.tab]] || topics[0] || null, matched: null }, where);
  }
  function explainAt(el) {
    const found = findTopic(el);
    if (HELP.hl) HELP.hl.classList.remove("help-hl");
    const mark = el.closest ? (el.closest("button, a, input, select, textarea, label, td, th, h2, h3, summary, .pcard, .bt, svg") || el) : null;
    if (mark && mark.classList) { mark.classList.add("help-hl"); HELP.hl = mark; }
    const raw = ((el.closest && el.closest("svg")) ? "" : (el.innerText || el.textContent || "")) || (el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title"))) || "";
    showHelp(found, raw.trim().replace(/\s+/g, " ").slice(0, 90));
  }
  function showHelp(found, what) {
    if (HELP.bubble) HELP.bubble.remove();
    const t = found.topic;
    const history = [];
    const hasKey = !!((S.state && S.state.secrets) || {}).anthropic_api_key;
    const answers = h("div", { class: "help-answers" });
    const q = h("textarea", { rows: 2, class: "help-q", placeholder: "שאל כל שאלה על מה שסימנת...", "aria-label": "שאלה ל-Claude" });
    const sendBtn = h("button", { class: "btn primary sm", type: "button", text: "שאל את Claude" });
    const send = async () => {
      const question = q.value.trim() || "תסביר לי מה זה, למה זה משמש ואיך משתמשים בזה.";
      q.value = ""; sendBtn.disabled = true;
      answers.append(h("div", { class: "help-msg me", text: question }));
      const wait = h("div", { class: "help-msg ai muted", text: "Claude חושב..." });
      answers.append(wait);
      wait.scrollIntoView({ block: "nearest" });
      try {
        const res = await api("/api/assistant/ask", { question: question, history: history, guide: guidePlain(),
          context: { tab: found.tab, element: found.say ? found.say.slice(0, 600) : what, card: found.card || "", topic: t ? t.title : "" } });
        if (!res || !res.ok) { wait.className = "help-msg err"; wait.textContent = (res && res.message) || "אין תשובה."; }
        else {
          wait.className = "help-msg ai";
          wait.replaceChildren(guideBody(res.answer));
          history.push({ role: "user", content: question }, { role: "assistant", content: res.answer });
        }
      } catch (e) { wait.className = "help-msg err"; wait.textContent = "השאלה לא נשלחה: " + e.message; }
      sendBtn.disabled = false;
      wait.scrollIntoView({ block: "nearest" });
    };
    sendBtn.addEventListener("click", send);
    q.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); send(); } });
    const ask = hasKey ? h("div", { class: "help-ask" }, answers, h("div", { class: "help-ask-row" }, q, sendBtn))
      : h("p", { class: "muted small help-ask", text: "רוצה לשאול שאלה חופשית? אפשר לחבר את Claude בהגדרות ← העוזר האישי." });
    const b = h("div", { class: "help-bubble", role: "dialog", "aria-label": "הסבר" },
      h("div", { class: "help-head" }, h("b", { text: "🙋 " + (t ? t.title : "הסבר") }),
        h("button", { class: "btn sm", type: "button", text: "✕", "aria-label": "סגור את ההסבר", onclick: () => { b.remove(); HELP.bubble = null; } })),
      what && !found.say ? h("div", { class: "muted small help-what", text: "סימנת: " + what }) : null,
      found.say ? h("div", { class: "help-say" }, h("b", { text: "מה כתוב כאן: " }), ...richText(found.say)) : null,
      h("div", { class: "help-text" }, t ? guideBody(t.text) : h("p", { text: "לא מצאתי הסבר מוכן לזה. אפשר לשאול את Claude, או לחפש במדריך." })),
      h("div", { class: "help-actions" },
        h("button", { class: "btn sm", type: "button", text: "📖 פתח במדריך", onclick: () => { const id = t && t.id; helpMode(false); openGuide(id); } }),
        h("button", { class: "btn sm", type: "button", text: "סיום מצב עוזר", onclick: () => helpMode(false) }),
        h("span", { class: "muted small", text: "אפשר לגעת בעוד דבר במסך." })),
      ask);
    HELP.bubble = b;
    document.body.append(b);
  }

  // 2.81, user 2026-12-17: "every engine with its own settings, separately - not one crowded page; every parameter it
  // uses can be changed, with the ideal build as the default; a clean, simple, tidy look". One card: the engines in
  // tabs, and for the chosen one, its switch, what it looks for, and each of its parameters on its own row with its
  // default beside it. The correction engine's settings stay where they are used, in the results' filter.
  // 2.83, user 2026-12-17: "the engines work by filters, so it's one category - merge what you added in Settings into
  // Filters, logically, organised by scan engine and its filters". The engines' card now lives in the Filters tab,
  // with its own draft (S.edraft) and its own save, which writes only the engines and the rule near the line.
  // 2.126, user 2026-12-23: "make the program, when it scans stocks by all the filters - all the longs and the shorts - look
  // only at a weekly chart". One switch for all of them, at the top of the Filters tab; it saves at once.
  function frameCard(onChange) {
    const week = scanWeek(), card = h("div", { class: "card frame-card", "data-help": "scan-frame" });
    const pick = async (frame, btn) => {
      if ((frame === "week") === scanWeek()) return;
      btn.disabled = true;
      let res;
      try { res = await api("/api/settings/frame", { frame }); } catch (e) { toast("השמירה נכשלה: " + e.message, true); btn.disabled = false; return; }
      if (!res.ok) { toast(res.message || "השמירה נכשלה.", true); btn.disabled = false; return; }
      Object.assign(S.state, { settings: res.settings, scan_frame: res.scan_frame, engine_params: res.engine_params, needs_scan: true });
      if (S.sdraft) S.sdraft.scan_frame = res.scan_frame;
      toast(res.message);
      S.frameFocus = true;                       // the screen is drawn again: the keyboard stays where it was
      onChange();
    };
    const opt = (frame, title, sub) => { const on = (frame === "week") === week;
      const b = h("button", { type: "button", class: "frame-opt" + (on ? " on" : ""), "aria-pressed": on ? "true" : "false", "data-help": "scan-frame",
        onclick: () => pick(frame, b) }, h("b", { text: title }), h("span", { text: sub })); return b; };
    card.append(h("h2", { text: "על איזה גרף מסננים" }),
      h("div", { class: "frame-pick" }, opt("week", "שבועי", "כל נר הוא שבוע"), opt("day", "יומי", "כל נר הוא יום")),
      h("p", { class: "hint", text: week
        ? "כל המסננים, לונג ושורט, קוראים רק את הגרף השבועי, גם את המגמה. השבוע שעוד לא נגמר נספר כמו שהוא עד הסגירה האחרונה, ולכן יש קריאה חדשה אחרי כל יום מסחר. הכניסה, הסטופ והיעד מתבצעים כרגיל, ביום המסחר הבא. גם הגרף של כל מניה נפתח בשבועי, ונוסחאות של מנוע הגילוי, שקוראות גרף יומי, ממתינות."
        : "המסננים קוראים את הגרף היומי, ואת המגמה בגרף החודשי." }),
      h("details", { class: "more" }, h("summary", { text: "מה הראתה הבדיקה על העבר?" }),
        h("p", { class: "muted small" }, ...richText("בדקתי את ארבעת המנועים בשני הגרפים על מניות אמריקאיות, מ-2010 עד 11/12/2026, אחרי עלויות של 0.1% לעסקה. לונג: בשבועי +0.20R לעסקה, ביומי +0.05R. בשנתיים האחרונות +0.05R מול −0.08R. חלק גדול מהיתרון הוא עליית השוק והחזקה ארוכה יותר: מול מדד S&P 500 באותם ימים לא היה יתרון. שורט: בערך −0.13R בשניהם, כלומר הפסד. תוצאות העבר לא מבטיחות את העתיד.")),
        h("p", { class: "muted small", text: "לונג מהגרף השבועי יכול להישאר פתוח עד 120 ימי מסחר, ושורט עד 30: כך יצא טוב יותר בבדיקה. לכל גרף מספרים משלו במנועים למטה, ובחזרה ליומי הכול כמו שהשארת." })));
    return card;
  }
  function engineCards(d, onSaved, redraw) {
    const out = [];
    out.push(frameCard(redraw || onSaved));
    d.engines = Object.assign({ enabled: ENGINE_ORDER.slice(), min_cap_us_musd: 2000, min_cap_ta_mils: 1000 }, d.engines || {});
    d.engines.params = d.engines.params || {};
    d.engines.params_week = d.engines.params_week || {};
    // 2.84, user 2026-12-17: "what's missing is a support breakdown for a short, a touch of resistance and back down
    // for a short - with all their filters and options". Every short engine is its own engine: its own switch, its
    // own lines, its own rule near the line. Settings from before 2.84 had one set for both: the short starts as a copy.
    if (!Array.isArray(d.engines.enabled_short)) d.engines.enabled_short = (d.engines.enabled || []).slice();
    if (!d.engines.params_short || typeof d.engines.params_short !== "object") d.engines.params_short = clone(d.engines.params);
    if (!d.engines.params_short_week || typeof d.engines.params_short_week !== "object") d.engines.params_short_week = clone(d.engines.params_week);
    const GD = { enabled: true, pct: 2, days: 60, mode: "flag", penalty: 50 };
    d.entry_guard_short = Object.assign({}, GD, d.entry_guard_short || d.entry_guard || {});
    d.entry_guard = Object.assign({}, GD, d.entry_guard || {});
    const week = scanWeek();                    // 2.126: each chart its own numbers; the jump's are of days in both
    const schema = ((S.state || {}).engine_params_by || {})[week ? "week" : "day"] || (S.state || {}).engine_params || {};
    const onSet = { long: new Set(d.engines.enabled || []), short: new Set(d.engines.enabled_short || []) };
    const PKEY = week ? { long: "params_week", short: "params_short_week" } : { long: "params", short: "params_short" };
    const bagOf = (side, e) => d.engines[e === "spike" ? "params_short" : PKEY[side]];
    const SIDE_WORD = { long: "לונג", short: "שורט" };
    const inner = h("div", { class: "engset" });
    const card = h("div", { class: "card engcard", "data-help": "eng-settings" }, h("h2", { text: "מנועי הסריקה והמסננים שלהם" }), inner);
    const corr = {};                            // the correction engine's own filters, per side: built once, they save themselves
    const draw = () => {
      const side = S.engSide === "short" ? "short" : "long";
      const e = S.engTab && enginesOf(side).includes(S.engTab) ? S.engTab : "pullback";
      const on = onSet[side];
      const hintOf = (sd, x) => engineHint(sd, x, week);
      const tabGroup = (sd) => h("div", { class: "engtabgroup" + (sd === side ? " cur" : "") },
        h("div", { class: "engtabhead", text: sd === "long" ? "מנועי לונג (קנייה)" : "מנועי שורט (מכירה בחסר)" }),
        h("div", { class: "engtabs", role: "tablist", "aria-label": sd === "long" ? "מנועי לונג" : "מנועי שורט" }, ...enginesOf(sd).map((x) => {
          const cur = sd === side && x === e, isOn = onSet[sd].has(x);
          return h("button", { type: "button", role: "tab", class: (cur ? "on" : "") + (isOn ? "" : " off") + " side-" + sd, "aria-selected": cur ? "true" : "false",
            "data-help": "eng-" + x, "data-say": "מנוע " + SIDE_WORD[sd] + ": " + ENGINE_NAME[sd][x] + ". " + hintOf(sd, x) + " " + (isOn ? "● = המנוע פעיל ומביא תוצאות בכל סריקה." : "○ = המנוע כבוי ולא מביא תוצאות.") + " לכל מנוע, בלונג ובשורט, הגדרות משלו. נגיעה בלשונית פותחת אותן.",
            onclick: () => { S.engSide = sd; S.engTab = x; draw(); } }, h("span", { text: ENGINE_NAME[sd][x] }), h("span", { class: "dot", text: isOn ? "●" : "○" }));
        })));
      const sw = h("label", { class: "switch", "data-help": "eng-switch", "data-say": (on.has(e) ? "המנוע " + ENGINE_NAME[side][e] + " פעיל: בכל סריקה הוא מחפש עסקאות " + SIDE_WORD[side] + ", והן מופיעות בתוצאות בחלק משלו." : "המנוע " + ENGINE_NAME[side][e] + " כבוי: הסריקה לא מחפשת את התבנית שלו.") + (e === "spike" ? "" : " זה לא משנה את המנוע המקביל ב" + (side === "long" ? "שורט" : "לונג") + ".") + " השינוי נכנס לתוקף אחרי \"שמור את הגדרות המנועים\" ובסריקה הבאה. כיבוי מנוע לא מוחק את ההגדרות שלו." }, h("input", { type: "checkbox", checked: on.has(e), onchange: (ev) => {
        if (ev.target.checked) on.add(e); else on.delete(e);
        d.engines[side === "short" ? "enabled_short" : "enabled"] = enginesOf(side).filter((x) => on.has(x)); draw(); } }),
        h("span", { text: on.has(e) ? "המנוע פעיל" : "המנוע כבוי" }));
      const head = h("div", { class: "enghead2" },
        h("div", {}, h("h3", { text: ENGINE_NAME[side][e] }), h("div", { class: "muted small", text: side === "long" ? "מנוע לונג: קנייה" : "מנוע שורט: מכירה בחסר" })), sw);
      const what = h("p", { class: "engwhat", text: hintOf(side, e), "data-help": "eng-" + e, "data-say": "מה המנוע מחפש: " + hintOf(side, e) });
      const g = side === "short" ? d.entry_guard_short : d.entry_guard;
      const up = side === "long";
      let body;
      if (e === "pullback") {
        const ruleName = up ? "לונג ליד התנגדות" : "שורט ליד תמיכה";
        const near = h("div", { class: "enggroup", "data-help": "eng-guard" }, h("div", { class: "enggroup-t", text: ruleName,
          "data-say": "הכלל של המנוע הזה (וגם של " + ENGINE_NAME[side].bounce + "): " + (up ? "לונג שעומד קרוב מתחת להתנגדות, בלי פריצה" : "שורט שעומד קרוב מעל תמיכה, בלי שבירה") + ", הוא עסקה בסיכון: המחיר יכול להיעצר בקו ולחזור. הכלל מסמן אותה, מוריד לה את הציון ולא שולח עליה התראה, או מוריד אותה מהרשימה, לפי מה שבחרת. לשורט ולונג כלל נפרד." }),
          h("div", { class: "engrows" },
            h("div", { class: "engrow", "data-say": g.enabled ? "הכלל פעיל: כל " + (up ? "לונג קרוב מתחת להתנגדות" : "שורט קרוב מעל תמיכה") + " מסומן או יורד מהרשימה." : "הכלל כבוי: המנוע לא בודק אם העסקה קרובה ל" + (up ? "התנגדות." : "תמיכה.") },
              h("div", { class: "engtext" }, h("div", { class: "englabel", text: "הכלל פעיל" }), h("div", { class: "muted small", text: "מומלץ להשאיר פעיל." })),
              h("div", { class: "engval" }, h("input", { type: "checkbox", checked: !!g.enabled, "aria-label": "הכלל פעיל", onchange: (ev) => { g.enabled = ev.target.checked; draw(); } }))),
            h("div", { class: "engrow", "data-say": "קרוב = עד " + g.pct + "% מהקו. " + (up ? "סגירה עד " + g.pct + "% מתחת לשיא של " + g.days + " הימים. דוגמה: שיא 100 = כל סגירה בין " + fmtNum(100 - Number(g.pct || 0), 1) + " ל-100 נחשבת קרובה." : "סגירה עד " + g.pct + "% מעל השפל של " + g.days + " הימים. דוגמה: שפל 100 = כל סגירה בין 100 ל-" + fmtNum(100 + Number(g.pct || 0), 1) + " נחשבת קרובה.") + " מספר גבוה יותר תופס יותר מניות. ברירת המחדל 2." },
              h("div", { class: "engtext" }, h("div", { class: "englabel", text: "קרוב = עד כמה % מהקו" }), h("div", { class: "muted small", text: "ברירת מחדל 2." })),
              h("div", { class: "engval" }, numInput(g, "pct", { min: 0.5, max: 10, step: 0.5, cls: "num" }))),
            h("div", { class: "engrow", "data-say": "הקו = " + (up ? "השיא הגבוה ביותר" : "השפל הנמוך ביותר") + " של " + g.days + " ימי המסחר האחרונים. 60 = כ-3 חודשים" + (week ? ", שהם 12 נרות בגרף השבועי" : "") + ". תקופה ארוכה יותר = קו משמעותי יותר. ברירת המחדל 60." },
              h("div", { class: "engtext" }, h("div", { class: "englabel", text: up ? "הקו = השיא של כמה ימים" : "הקו = השפל של כמה ימים" }), h("div", { class: "muted small", text: "ברירת מחדל 60, כ-3 חודשים" + (week ? " (12 נרות שבועיים)." : ".") })),
              h("div", { class: "engval" }, numInput(g, "days", { min: 20, max: 250, step: 5, cls: "num" }))),
            h("div", { class: "engrow", "data-say": g.mode === "drop" ? "מה קורה לעסקה כזו: היא יורדת מהרשימה ולא מופיעה בכלל." : "מה קורה לעסקה כזו: היא נשארת ברשימה עם תגית אדומה \"" + (up ? "קרובה להתנגדות" : "קרובה לתמיכה") + "\", הציון הכולל שלה יורד ב-" + g.penalty + " נקודות, ולא נשלחת עליה התראה ולא נפתחת עליה עסקה בסימולטור." },
              h("div", { class: "engtext" }, h("div", { class: "englabel", text: "מה עושים עם עסקה כזו" }), h("div", { class: "muted small", text: "ברירת מחדל: מסמנים ומורידים ציון, כדי שתראה למה." })),
              h("div", { class: "engval" }, h("select", { "aria-label": "מה עושים עם עסקה כזו", onchange: (ev) => { g.mode = ev.target.value; draw(); } },
                h("option", { value: "flag", selected: g.mode !== "drop", text: "מסמנים ומורידים ציון" }),
                h("option", { value: "drop", selected: g.mode === "drop", text: "מורידים מהרשימה" })))),
            g.mode === "drop" ? null : h("div", { class: "engrow", "data-say": "כמה נקודות יורדות מהציון הכולל (מתוך 100) לעסקה קרובה לקו. 50 = עסקה טובה של 75 יורדת ל-25. ברירת המחדל 50." },
              h("div", { class: "engtext" }, h("div", { class: "englabel", text: "כמה יורד מהציון" }), h("div", { class: "muted small", text: "נקודות מתוך 100. ברירת מחדל 50." })),
              h("div", { class: "engval" }, numInput(g, "penalty", { min: 10, max: 100, step: 5, cls: "num" })))));
        // 2.93, user 2026-12-17 (voice): "maybe not only a big green candle, but after it another green daily candle,
        // even a small one - or leave it as it is and follow, because it may miss many chances". Off by default; the
        // simulator's analysis compares the trades whose next day closed their way with the rest.
        d.engines.confirm_pullback = Object.assign({ long: false, short: false }, d.engines.confirm_pullback || {});
        const cf = d.engines.confirm_pullback;
        const confirmBox = h("div", { class: "enggroup", "data-help": "eng-confirm" }, h("div", { class: "enggroup-t", text: "נר אישור" }),
          h("div", { class: "engrows" },
            h("div", { class: "engrow", "data-say": cf[side] ? "פעיל: נר " + (up ? "ירוק גדול" : "אדום גדול") + " של חזרה עוד לא נותן עסקה. המניה מסומנת \"ממתינה לנר אישור\", והעסקה מופיעה רק אם גם " + (week ? "השבוע" : "יום המסחר") + " שאחריו " + (week ? "" : "נסגר ") + (up ? "ירוק" : "אדום") + ", אפילו קטן. הכניסה במחיר הסגירה של יום האישור."
              : "כבוי (ברירת המחדל): העסקה מופיעה כבר " + (week ? "בשבוע" : "ביום") + " של נר החזרה. בכל מקרה הסימולטור רושם לכל עסקה אם היום שאחריה נסגר בכיוון שלה, ובלשונית מה עבד אפשר להשוות בין שתי הקבוצות לפני שמחליטים." },
              h("div", { class: "engtext" }, h("div", { class: "englabel", text: "לחכות לנר אישור" }),
                h("div", { class: "muted small", text: "אחרי נר החזרה, לחכות שגם " + (week ? "השבוע הבא יהיה " : "היום הבא ייסגר ") + (up ? "ירוק" : "אדום") + ", אפילו קטן. ברירת מחדל: כבוי." })),
              h("div", { class: "engval" }, h("input", { type: "checkbox", checked: !!cf[side], "aria-label": "לחכות לנר אישור", onchange: (ev) => { cf[side] = ev.target.checked; draw(); } })))));
        S.side = side;                            // the filters below act on the side of this tab
        body = h("div", {}, near, confirmBox,
          h("div", { class: "enggroup", "data-help": "eng-pullback" }, h("div", { class: "enggroup-t", text: up ? "המסננים של תיקון וחזרה בלונג" : "המסננים של תיקון וחזרה בשורט" }),
            h("p", { class: "muted small", text: "המסננים והיציאה של המנוע הזה נשמרים מיד כשמסמנים. לשורט רשימה נפרדת מהלונג. מה רואים ברשימה (" + (week ? "שבועות" : "ימי") + " תיקון, עומק, נר החזרה) קובעים במסך התוצאות, ב\"⚙ סינון\"." }),
            corr[side] || (corr[side] = correctionFilters(side))));
      } else {
        const bag = bagOf(side, e), jump = e === "spike";
        const P = bag[e] = Object.assign({}, bag[e] || {});
        const rows = (schema[e] || []).map((p) => {
          const val = P[p.key] === undefined || P[p.key] === null ? p.default : P[p.key];
          const changed = Number(val) !== Number(p.default);
          const inp = h("input", { type: "number", min: p.min, max: p.max, step: p.step, value: val, class: "num", inputmode: "decimal" });
          const def = h("span", { class: "engdef" + (changed ? " changed" : ""), text: changed ? "שונה · ברירת מחדל " + p.default : "ברירת מחדל" });
          inp.addEventListener("input", () => {
            if (inp.value === "") { delete P[p.key]; } else P[p.key] = Number(inp.value);
            const now = P[p.key] === undefined ? p.default : P[p.key], ch = Number(now) !== Number(p.default);
            row.setAttribute("data-say", paramSay(e, p, now, side, week));
            def.className = "engdef" + (ch ? " changed" : ""); def.textContent = ch ? "שונה · ברירת מחדל " + p.default : "ברירת מחדל";
            row.classList.toggle("changed", ch);
          });
          const row = h("div", { class: "engrow" + (changed ? " changed" : ""), "data-help": "eng-" + e, "data-say": paramSay(e, p, val, side, week) },
            h("div", { class: "engtext" }, h("div", { class: "englabel", text: engLabel(e, p.label, side) }), h("div", { class: "muted small", text: engLabel(e, p.help, side) })),
            h("div", { class: "engval" }, inp, def));
          return row;
        });
        const split = rows.length - (jump ? 5 : 3); // the last three are the trade's build (stop, target, risk); the jump's, five
        // 2.126: what a person should know before turning the jump's engine on
        const about = !jump ? null : h("div", { class: "spike-about", "data-help": "eng-spike" },
          h("p", { text: "הרעיון הפוך משאר השורטים: הם מוכרים מניה חלשה אחרי נר אדום, והיא קופצת בחזרה. המנוע הזה מחכה לקפיצה, ומוכר לתוכה." }),
          h("ul", {}, h("li", {}, ...richText(spikeTested())),
            h("li", { text: "ברוב הימים אין לו עסקאות: היו 14 ימים כאלה ב-2025 ו-30 ב-2026, ובימים כאלה יש הרבה מניות ביחד. ימים אחרים נתנו בערך אפס." }),
            h("li", { text: "בערך אחת מכל שש פקודות מתמלאת. מי שלא מתמלאת באותו יום מתבטלת." }),
            h("li", { text: "הוא קורא נרות יומיים גם כשהסריקה שבועית. על נרות שבועיים בדקתי אותו והוא חלש מדי." }),
            h("li", { text: "לא נמדדה עמלת ההשאלה, והברוקר צריך שתהיה לו המניה להשאיל. בגלל שהרבה מניות נכנסות באותו יום, כולן יכולות להפסיד ביחד: כדאי סיכון קטן לכל אחת." })));
        const pbName = ENGINE_NAME[side].pullback;
        const guardNote = e === "bounce" ? h("p", { class: "muted small", "data-help": "eng-guard",
          "data-say": "גם על המנוע הזה חל הכלל \"" + (up ? "לונג ליד התנגדות" : "שורט ליד תמיכה") + "\": " + (g.enabled ? (g.mode === "drop" ? "עסקה קרובה לקו יורדת מהרשימה." : "עסקה קרובה לקו מסומנת והציון שלה יורד ב-" + g.penalty + ".") : "עכשיו הכלל כבוי.") + " משנים אותו בלשונית " + pbName + ", כי זה כלל אחד לשני המנועים של ה" + SIDE_WORD[side] + ".",
          text: "כלל הקו (" + (up ? "לונג ליד התנגדות" : "שורט ליד תמיכה") + ") חל גם כאן. משנים אותו בלשונית " + pbName + ". עכשיו: " + (g.enabled ? (g.mode === "drop" ? "מורידים מהרשימה" : "מסמנים ומורידים " + g.penalty + " מהציון") : "כבוי") + "." }) : null;
        body = h("div", {}, guardNote, about,
          h("div", { class: "enggroup" }, h("div", { class: "enggroup-t", text: "מה נחשב תבנית", "data-help": "eng-groups", "data-say": "מה נחשב תבנית: השורות שקובעות אילו מניות המנוע " + ENGINE_NAME[side][e] + " מוצא. החמרה כאן = פחות מניות ברשימה, ובדרך כלל תבניות נקיות יותר." }), h("div", { class: "engrows" }, ...rows.slice(0, split))),
          h("div", { class: "enggroup" }, h("div", { class: "enggroup-t", text: "בניית העסקה", "data-help": "eng-groups", "data-say": (jump ? "בניית העסקה: באיזה מחיר מוכרים, איפה הסטופ, איך יוצאים, ומה הסיכון המקסימלי, לכל מניה שהמנוע " : "בניית העסקה: איפה הסטופ, איפה היעד, ומה הסיכון המקסימלי, לכל מניה שהמנוע ") + ENGINE_NAME[side][e] + " מצא. השורות האלה לא משנות אילו מניות נמצאות, חוץ מ\"סיכון מקסימלי\", שמוריד מניות שהסטופ שלהן רחוק מדי." }), h("div", { class: "engrows" }, ...rows.slice(split))),
          h("div", { class: "actions" }, h("button", { type: "button", class: "btn small", text: "↺ חזרה לברירות המחדל של המנוע", "data-help": "eng-" + e, "data-say": "מחזיר את כל השורות של המנוע " + ENGINE_NAME[side][e] + " לברירות המחדל (המבנה המומלץ), ומוחק רק את השינויים שלך במנוע הזה" + (jump ? "" : ", בגרף ה" + (week ? "שבועי" : "יומי")) + ". מנועים אחרים לא משתנים. נשמר אחרי \"שמור את הגדרות המנועים\".", onclick: () => { delete bagOf(side, e)[e]; draw(); } })));
      }
      inner.replaceChildren(
        h("p", { class: "hint", text: "כל מנוע מחפש סוג אחר של עסקה ומביא רשימה משלו. יש ארבעה מנועי לונג וחמישה מנועי שורט, ולכל אחד הגדרות ומסננים משלו. בחר מנוע כדי לראות ולשנות את ההגדרות שלו. שינוי נכנס לתוקף אחרי \"שמור את הגדרות המנועים\" ובסריקה הבאה." }),
        tabGroup("long"), tabGroup("short"), h("div", { class: "engpanel side-" + side }, head, what, body),
        h("div", { class: "enggroup", "data-help": "eng-caps" }, h("div", { class: "enggroup-t", text: "לכל המנועים: רק חברות גדולות" }),
          h("div", { class: "engrows" },
            h("div", { class: "engrow", "data-say": "שווי שוק מינימלי בארה\"ב: " + (d.engines.min_cap_us_musd || 0) + " מיליון דולר. מניה אמריקאית של חברה קטנה מזה לא נכנסת לאף מנוע, לונג או שורט (גם לא לתיקון וחזרה). 0 = בלי גבול. ברירת המחדל 2,000 = 2 מיליארד דולר: חברות גדולות, נזילות, עם פחות קפיצות פתאומיות." }, h("div", { class: "engtext" }, h("div", { class: "englabel", text: "שווי שוק מינימלי בארה\"ב (מיליון $)" }), h("div", { class: "muted small", text: "2,000 = 2 מיליארד דולר." })),
              h("div", { class: "engval" }, numInput(d.engines, "min_cap_us_musd", { min: 0, step: 100, cls: "num" }))),
            h("div", { class: "engrow", "data-say": "שווי שוק מינימלי בת\"א: " + (d.engines.min_cap_ta_mils || 0) + " מיליון שקל. מניה בתל אביב של חברה קטנה מזה לא נכנסת לאף מנוע, לונג או שורט. 0 = בלי גבול. ברירת המחדל 1,000 = מיליארד שקל." }, h("div", { class: "engtext" }, h("div", { class: "englabel", text: "שווי שוק מינימלי בת\"א (מיליון ₪)" }), h("div", { class: "muted small", text: "1,000 = מיליארד שקל." })),
              h("div", { class: "engval" }, numInput(d.engines, "min_cap_ta_mils", { min: 0, step: 100, cls: "num" }))))));
      labelRows(inner);
    };
    draw();
    out.push(card);
    card.append(h("div", { class: "actions engsave" },
      h("button", { class: "btn primary", type: "button", text: "שמור את הגדרות המנועים", onclick: async () => {
        let res;
        try { res = await api("/api/settings/engines", { engines: d.engines, entry_guard: d.entry_guard, entry_guard_short: d.entry_guard_short }); } catch (err) { toast("השמירה נכשלה: " + err.message, true); return; }
        if (!res.ok) { toast(res.message || "השמירה נכשלה.", true); return; }
        S.state.settings = res.settings;
        if (S.sdraft) { for (const k of ["engines", "entry_guard", "entry_guard_short"]) S.sdraft[k] = clone(res.settings[k] || {}); }
        toast(res.message);
        if (onSaved) onSaved();
      } }),
      h("button", { class: "btn", type: "button", text: "בטל שינויים", onclick: () => { if (onSaved) onSaved(); } }),
      h("span", { class: "muted small", text: "נכנס לתוקף בסריקה הבאה." })));
    return out;
  }
  function avStatusLine() {
    const el = h("p", { class: "muted small", text: "" });
    api("/api/news/av").then((r) => {
      if (!r || !r.key) { el.textContent = "אין מפתח: הסיווג לפי מילים בכותרת."; return; }
      if (r.paused_until) {            // 2.117: the service answers that these news need a paid plan
        el.textContent = "המפתח שמור, אבל Alpha Vantage עונה שהחדשות דורשות מנוי בתשלום. בינתיים הציון קורא כותרות מ-Yahoo ומ-Alpaca. ננסה שוב ב-"
          + fmtDate(r.paused_until, true) + ".";
        return;
      }
      el.textContent = "המפתח שמור. היום נוצלו " + (r.used || 0) + " מתוך " + r.per_day + " בקשות." + (r.stopped ? " " + r.stopped : "");
    }).catch(() => {});
    return el;
  }
  function soundCard(d) {
    d.sound = Object.assign({ hot: true, min_overall: 80, very_hot: true }, d.sound || {});
    const out = [];
    out.push(h("div", { class: "card", "data-help": "eng-sound" }, h("h2", { text: "צלצול לעסקאות חמות" }),
      h("p", { class: "hint", text: "עסקה חמה: העסקה הכי טובה של האסטרטגיה (הרמה הראשונה בלונג, או שורט שמתאים), או ציון כללי מעל הסף. כל עסקה חמה חדשה מקבלת התראה משלה בטלפון, ובאפליקציה הפתוחה נשמע צלצול." }),
      h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!d.sound.hot, onchange: (ev) => { d.sound.hot = ev.target.checked; } }), " התראה וצלצול לעסקאות חמות"),
      // 2.103, user 2026-12-18: a really hot trade whose price walks its way now comes with a sound, by default
      helpOn(h("label", { class: "chk" }, h("input", { type: "checkbox", checked: d.sound.very_hot !== false, onchange: (ev) => { d.sound.very_hot = ev.target.checked; } }),
        " 🔥🔥 התראה עם צליל לעסקה חמה מאוד, כשהמחיר הולך בכיוון העסקה"), "very-hot"),
      h("p", { class: "hint", text: "עסקה חמה מאוד: חמה בשני התנאים יחד (העסקה הכי טובה של האסטרטגיה וגם ציון כללי מעל הסף), בלי הערת זהירות, וביום המסחר שאחרי האיתות המחיר עכשיו מעל הפתיחה ומעל הסגירה של אתמול בלונג (מתחת לשתיהן בשורט), עוד לא בסטופ ולא ביעד. נבדק בבדיקות השעתיות במהלך המסחר, וכל עסקה פעם אחת." }),
      h("div", { class: "fields" }, helpOn(field("ציון כללי מינימלי", numInput(d.sound, "min_overall", { min: 50, max: 100, step: 5 })), "eng-sound",
        "ציון כללי מינימלי: " + d.sound.min_overall + ". עסקה עם ציון כולל כזה ומעלה נחשבת חמה. מנוע אחד לבד מגיע לכל היותר ל-75, ולכן ב-80 צריך שני מנועים שמצאו את אותה מניה, או את העסקה הכי טובה של תיקון וחזרה. 70 = יותר צלצולים, 90 = רק המקרים החזקים מאוד.")),
      h("div", { class: "actions" }, h("button", { type: "button", class: "btn small", text: "🔔 נסה את הצלצול", onclick: () => ring() }))));

    return out[0];
  }
  function renderSettings() {
    const root = $("#tab-settings");
    const st = S.state;
    if (!S.sdraft) S.sdraft = clone(st.settings);
    const d = S.sdraft;
    const out = [];
    const provs = (st.providers || []).filter((p) => p.id !== "demo");

    // 2.65: the user's guide and the personal assistant, first
    out.push(h("div", { class: "card nofold guide-entry" },
      h("button", { class: "btn primary", type: "button", text: "📖 מדריך משתמש: כל מה שהאפליקציה יודעת לעשות", onclick: () => openGuide() }),
      h("p", { class: "muted small", text: "הסבר פשוט ומפורט לכל לשונית, כפתור ויכולת, עם חיפוש. ולכל דבר במסך: כפתור העוזר 🙋 בפינה, ואז נגיעה במה שלא ברור." })));
    // 2.83: the engines and their rules moved to the Filters tab; the ring for hot trades is an alert, so it stays
    out.push(h("div", { class: "card nofold" }, h("p", { class: "small" }, "מנועי הסריקה וההגדרות שלהם נמצאים עכשיו בלשונית ",
      h("button", { type: "button", class: "btn sm", text: "מסננים", onclick: () => showTab("filters") }), ", יחד עם המסננים של כל מנוע.")));
    out.push(soundCard(d));
    // 2.106, user 2026-12-19: the trades' news in their score
    d.news = Object.assign({ score: true }, d.news || {});
    out.push(h("div", { class: "card", "data-help": "news-score" }, h("h2", { text: "📰 חדשות בציון של העסקה" }),
      h("p", { class: "hint", text: "בכל סריקה נקראות הכותרות האחרונות של כל מניה שיש לה עסקה (מ-Yahoo, וגם מ-Alpaca אם הוגדרו מפתחות), וכל כותרת מסווגת לטובה או לרעה לפי מילים בכותרת. בלונג: דוח חלש או הורדת תחזית מורידים 15 נקודות, חדשות רעות אחרות 10, וחדשות טובות בלבד מוסיפות 5. בשורט ההפך." }),
      h("label", { class: "chk" }, h("input", { type: "checkbox", checked: d.news.score !== false, onchange: (ev) => { d.news.score = ev.target.checked; } }), " לשקלל חדשות טובות ורעות בציון"),
      // 2.107: a classifier that reads financial text, free with a key: Alpha Vantage's news and sentiment
      h("p", { class: "hint", text: "סיווג מדויק יותר, בחינם: Alpha Vantage נותן לכל כתבה ציון חיובי או שלילי לכל מניה שהיא עוסקת בה, ולא רק לפי מילים. צריך מפתח חינמי מ-alphavantage.co (מספיק שם ומייל), עם 25 בקשות ביום. העסקאות עם הציון הגבוה ביותר נבדקות שם קודם, והשאר לפי מילים בכותרת." }),
      secretField("alphavantage_key", "מפתח Alpha Vantage", "מקבלים אותו בעמוד Get Free API Key באתר alphavantage.co. הדבק ושמור."),
      avStatusLine(),
      h("p", { class: "hint", text: "ובכל מקרה: כותרת נספרת בציון רק אם המחיר הגיב אליה. ביום התגובה המניה זזה בכיוון של הידיעה לפחות 2.5%, וגם פי 1.5 מהתנועה הרגילה שלה, במחזור של פי 1.5 לפחות מהרגיל." })));
    d.assistant = Object.assign({ model: "claude-sonnet-5-5" }, d.assistant || {});
    const models = [["claude-sonnet-5-5", "Claude Sonnet 5.5 (מאוזן, מומלץ)"], ["claude-haiku-5-5", "Claude Haiku 5.5 (זול ומהיר)"], ["claude-opus-5-5", "Claude Opus 5.5 (הכי מעמיק, יקר יותר)"]];
    out.push(h("div", { class: "card" }, h("h2", { text: "העוזר האישי" }),
      h("p", { class: "hint", text: "כפתור 🙋 בפינת המסך מפעיל את העוזר: אחרי הלחיצה, נגיעה בכל דבר במסך מראה הסבר בעברית מהמדריך, בלי אינטרנט ובחינם. לחיצה נוספת (או \"סיום\") מכבה." }),
      h("p", { class: "hint", text: "רשות: שאלות חופשיות ל-Claude, עם ההקשר של מה שסימנת והמדריך כולו. צריך מפתח API של Anthropic: נרשמים ב-console.anthropic.com, טוענים קרדיט, ויוצרים מפתח (API Keys ← Create Key). המפתח נשמר רק במכשיר הזה ונשלח רק ל-Anthropic. התשלום לפי שימוש: בדרך כלל אגורות בודדות לשאלה." }),
      h("div", { class: "fields" },
        secretField("anthropic_api_key", "מפתח Anthropic (ל-Claude)", "מתחיל ב-sk-ant-. הדבק ושמור. אפשר למחוק בכל רגע."),
        field("המודל של Claude", h("select", { onchange: (ev) => { d.assistant.model = ev.target.value; } },
          models.map(([v, t]) => h("option", { value: v, selected: d.assistant.model === v, text: t }))), "שינוי כאן נשמר ב\"שמור הגדרות\" למטה."))));

    // data sources
    const dcard = h("div", { class: "card" }, h("h2", { text: "מקור הנתונים" }),
      h("p", { class: "hint", text: "לכל שוק בוחרים מאיפה מגיעים המחירים, ובנפרד מאיפה מגיעים נתוני החברה. מקור שדורש מפתח: הזן את המפתח למטה, לחץ על בדיקת חיבור, ואז בחר אותו כאן ושמור. שוק שהמקור של נתוני החברה לא מכסה מקבל אותם ממקור המחירים שלו." }));
    const grid = h("div", { class: "fields" });
    for (const m of Object.keys(st.markets || {})) {
      const sel = h("select", { onchange: (ev) => { d.data.prices[m] = ev.target.value; } },
        provs.filter((p) => p.supports_prices && p.markets.includes(m)).map((p) => h("option", { value: p.id, selected: d.data.prices[m] === p.id, text: p.label })));
      grid.append(field("מחירים: " + marketLabel(m), sel));
    }
    grid.append(field("נתוני חברה (פונדמנטלי)", h("select", { onchange: (ev) => { d.data.fundamentals = ev.target.value; } },
      provs.filter((p) => p.supports_fundamentals).map((p) => h("option", { value: p.id, selected: d.data.fundamentals === p.id, text: p.label })))));
    // 2.117, user 2026-12-22: the live price in New York almost in real time, the scans from their own source
    d.data.live = d.data.live || {};
    grid.append(field("מחיר חי בארה״ב", h("select", { onchange: (ev) => { d.data.live.US = ev.target.value; } },
      [["auto", "אוטומטי: Yahoo כשהמקור של הסריקה מאחר"], ["yahoo", "Yahoo (כמעט בזמן אמת)"], ["scan", "אותו מקור כמו הסריקה"]]
        .map(([v, t]) => h("option", { value: v, selected: (d.data.live.US || "auto") === v, text: t }))),
      "הסריקות ממשיכות מהמקור שבחרת למעלה. ב-Alpaca החינמי המחיר מאחר בכ-16 דקות"));
    grid.append(field("כמה ימים אחורה לטעון", numInput(d.data, "history_days", { min: 200, max: 3000, step: 10 }), "ימים בלוח השנה. 420 מספיקים למסננים הקיימים"));
    d.data.benchmarks = d.data.benchmarks || {};
    for (const m of Object.keys(st.markets || {})) {
      const inp = h("input", { type: "text", value: d.data.benchmarks[m] || "", style: "direction:ltr;max-width:160px", placeholder: m === "TA" ? "^TA125.TA" : "SPY" });
      inp.addEventListener("input", () => { d.data.benchmarks[m] = inp.value; });
      grid.append(field("מדד ייחוס: " + marketLabel(m), inp, "משמש לבדוק את מצב השוק ואת הכוח היחסי של המניה. אפשר קרן סל שעוקבת אחרי המדד (למשל SPY). אם המקור לא מכיר אותו, המסננים האלה פשוט לא יבדקו"));
    }
    dcard.append(grid);
    for (const p of provs) {
      d.data.providers[p.id] = d.data.providers[p.id] || {};
      const opts = d.data.providers[p.id];
      const box = h("div", { class: "src" }, h("div", { class: "name", text: p.label }), h("div", { class: "muted small", text: p.note }));
      const og = h("div", { class: "fields", style: "margin-top:8px" });
      for (const o of p.options || []) {
        if (o.kind === "secret") og.append(secretField(o.secret, o.label, o.help));
        else if (o.kind === "select") {
          if (opts[o.key] === undefined) opts[o.key] = o.default;
          og.append(field(o.label, h("select", { onchange: (ev) => { opts[o.key] = ev.target.value; } },
            (o.choices || []).map((c) => h("option", { value: c[0], selected: opts[o.key] === c[0], text: c[1] })))));
        } else if (o.kind === "text") {
          if (opts[o.key] === undefined) opts[o.key] = o.default || "";
          og.append(field(o.label, h("input", { type: "text", value: opts[o.key], style: "direction:ltr",
            oninput: (ev) => { opts[o.key] = ev.target.value; } }), o.help));
        } else if (o.kind === "bool") {
          if (opts[o.key] === undefined) opts[o.key] = !!o.default;
          og.append(h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!opts[o.key], onchange: (ev) => { opts[o.key] = ev.target.checked; } }), o.label));
        } else {
          if (opts[o.key] === undefined) opts[o.key] = o.default;
          og.append(field(o.label, numInput(opts, o.key, { min: o.min, max: o.max, step: 1 }), o.help));
        }
      }
      box.append(og, h("div", { class: "actions" },
        h("button", { class: "btn sm", text: "בדיקת חיבור", onclick: async (ev) => {
          ev.target.disabled = true;
          setMsg("check-" + p.id, "בודק...", true);
          try {
            await saveSettings(true);
            const res = await api("/api/provider/check", { id: p.id });
            setMsg("check-" + p.id, res.message, !!res.ok);
          } catch (e) { setMsg("check-" + p.id, "הבדיקה נכשלה: " + e.message, false); }
          ev.target.disabled = false;
        } }), msgSlot("check-" + p.id)));
      dcard.append(box);
    }
    out.push(dcard);

    // the account, for the share count under each plan
    d.risk = d.risk || {}; d.track = d.track || {};
    if (d.track.risk_per_trade_pct === undefined) d.track.risk_per_trade_pct = 1;
    if (d.risk.max_position_pct === undefined) d.risk.max_position_pct = 100;
    if (d.track.cost_pct === undefined) d.track.cost_pct = 0.1;
    if (d.track.cost_pct_ta === undefined) d.track.cost_pct_ta = 0.35;
    if (d.track.commission_per_share === undefined) d.track.commission_per_share = 0;
    if (d.track.commission_min === undefined) d.track.commission_min = 0;
    out.push(h("div", { class: "card" }, h("h2", { text: "החשבון שלי" }),
      h("p", { class: "hint", text: "לפי הנתונים האלה, מתחת לכל תוכנית עסקה תופיע כמות המניות לקנות, העלות, וההפסד אם הסטופ נפגע. הנתונים נשמרים רק במחשב שלך. השאר 0 בשוק שאתה לא סוחר בו." }),
      h("div", { class: "fields" },
        field("גודל החשבון לארה״ב ($)", numInput(d.risk, "account_usd", { min: 0, step: 100 })),
        field("גודל החשבון לת״א (₪)", numInput(d.risk, "account_ils", { min: 0, step: 100 })),
        field("סיכון לעסקה (% מהחשבון)", numInput(d.track, "risk_per_trade_pct", { min: 0.1, max: 5, step: 0.1 }), "כמה מהחשבון מותר להפסיד אם הסטופ נפגע. 1% הוא הנפוץ"),
        field("פוזיציה אחת לכל היותר (% מהחשבון)", numInput(d.risk, "max_position_pct", { min: 1, max: 100, step: 1 }), "100 = בלי הגבלה. למשל 25 = אף מניה לא תיקח יותר מרבע מהחשבון"),
        field("עלות עסקה בארה״ב, הלוך ושוב (%)", numInput(d.track, "cost_pct", { min: 0, max: 5, step: 0.01 }), "עמלות ופער קנייה-מכירה. ב-Interactive Brokers בערך 0.1%. כשממלאים את שני השדות הבאים, הסימולטור והתוכנית מחשבים לפיהם במקום האחוז הזה"),
        field("עמלה למניה בארה״ב ($)", numInput(d.track, "commission_per_share", { min: 0, max: 1, step: 0.001 }), "לפי התעריפון של הברוקר שלך. 0 = לחשב לפי האחוז הקבוע"),
        field("עמלה מינימלית לפעולה בארה״ב ($)", numInput(d.track, "commission_min", { min: 0, max: 100, step: 0.1 }), "המינימום לכל קנייה או מכירה. העלות היא עמלה בכניסה ועמלה ביציאה, בלי פער קנייה-מכירה"),
        field("עלות עסקה בת״א, הלוך ושוב (%)", numInput(d.track, "cost_pct_ta", { min: 0, max: 5, step: 0.01 }), "באקסלנס בערך 0.35%, כולל פער קנייה-מכירה רחב יותר")),
      h("div", { class: "actions" }, h("button", { class: "btn primary", text: "שמור", onclick: async () => { await saveSettings(); } }))));

    // universe
    const ucard = h("div", { class: "card" }, h("h2", { text: "אילו מניות לסרוק" }),
      h("p", { class: "hint", text: "סמן את הרשימות לסריקה. אפשר להוסיף סימולים משלך: מניות ארה״ב כמו שהן (AAPL), מניות ת״א עם הסיומת ‎.TA‎ (למשל TEVA.TA)." }));
    const ul = h("div", { class: "fields ulists" });
    for (const u of st.universes || []) {
      ul.append(h("label", { class: "chk" },
        h("input", { type: "checkbox", checked: d.universe.lists.includes(u.id), onchange: (ev) => {
          d.universe.lists = d.universe.lists.filter((x) => x !== u.id);
          if (ev.target.checked) d.universe.lists.push(u.id);
        } }),
        h("span", {}, u.label, h("span", { class: "muted small", style: "display:block" }, num(fmtNum(u.count)), " סימולים", u.updated ? [", עודכן ", num(fmtDate(u.updated))] : null,
          !u.count && u.refreshable ? h("span", { class: "neg", text: " · עוד לא ירדה: לחץ \"רענן את הרשימות מהאינטרנט\"" }) : null))));
    }
    // 2.71, user 2026-12-14: "add the filtering in the scan engine too - by sector"
    if (!Array.isArray(d.universe.sectors)) d.universe.sectors = [];
    const usec = { sectors: d.universe.sectors };
    const secPick = sectorPicker(usec, "מסומן ענף: הסריקה בודקת רק מניות מהענפים המסומנים. לא מסומן אף ענף: כל המניות. הענף של מניה נקרא פעם אחת ונשמר (מניות בלי ענף ידוע ייקראו בהדרגה, עד 400 בכל סריקה).");
    secPick.addEventListener("change", () => { d.universe.sectors = usec.sectors; });
    ucard.append(ul, secPick, h("div", { style: "margin-top:12px" }, field("סימולים נוספים", h("textarea", { value: (d.universe.custom || []).join(", "),
      oninput: (ev) => { d.universe.custom = ev.target.value; } }), "מופרדים בפסיק, ברווח או בשורה חדשה")),
    h("div", { class: "actions" }, h("button", { class: "btn sm", text: "רענן את הרשימות מהאינטרנט", onclick: async (ev) => {
      ev.target.disabled = true;
      setMsg("universe", "מרענן...", true);
      try {
        const res = await api("/api/universe/refresh", {});
        S.state.universes = res.universes;
        setMsg("universe", Object.entries(res.results || {}).map(([k, v]) => k + ": " + v).join("  |  "), true);
      } catch (e) { setMsg("universe", "הרענון נכשל: " + e.message, false); }
      ev.target.disabled = false;
    } }), msgSlot("universe")),
    h("p", { class: "muted small", style: "margin-top:8px", text: "רשימות ת״א הן קובצי טקסט בתיקייה universes שבתיקיית התוכנה, ואפשר לערוך אותן ידנית כשהרכב המדד משתנה." }));
    out.push(ucard);

    // schedule
    const sch = d.schedule || {};
    const exists = !!(st.schedule || {}).exists;
    const scard = h("div", { class: "card" }, h("h2", { text: "סריקה יומית אוטומטית" }),
      h("p", { class: "hint", text: S.state.android
        ? "האפליקציה תריץ את הסריקה בטלפון כל יום בשעה שתבחר, ותשלח לך את הסיכום בהתראה. אם הטלפון כבוי או ישן באותה שעה, הסריקה תרוץ כשהוא יתעורר. המסחר בארה״ב נסגר ב-23:00 שעון ישראל ברוב השנה, ולכן 23:40 היא שעה מתאימה."
        : S.state.phone
        ? "הענן יריץ את הסריקה כל יום מסחר בשעה שתבחר (שעון ישראל), גם כשהטלפון והמחשב כבויים. המסחר בארה״ב נסגר ב-23:00 שעון ישראל ברוב השנה, ולכן 23:40 היא שעה מתאימה."
        : "Windows יריץ את הסריקה כל יום בשעה שתבחר, גם כשהחלון סגור. אם המחשב היה כבוי באותה שעה, הסריקה תרוץ כשהוא יידלק. המסחר בארה״ב נסגר ב-23:00 שעון ישראל ברוב השנה, ולכן 23:40 היא שעה מתאימה." }));
    if (!(st.schedule || {}).supported) {
      scard.append(h("p", { class: "muted", text: "הסריקה האוטומטית זמינה ב-Windows בלבד." }));
    } else {
      const time = h("input", { type: "time", class: "w-m", value: sch.time || "23:40" });
      const act = async (enabled) => {
        const res = await api("/api/schedule", { enabled, time: time.value });
        if (res.ok) { S.state.schedule.exists = res.exists; S.state.settings.schedule = res.schedule; d.schedule = clone(res.schedule); }
        setMsg("schedule", res.message, !!res.ok);
        renderSettings();
      };
      scard.append(h("div", { class: "inline" }, field("שעה", time),
        h("button", { class: "btn primary", style: "align-self:end", text: exists ? "עדכן שעה" : "הפעל סריקה יומית", onclick: () => act(true) }),
        exists ? h("button", { class: "btn danger", style: "align-self:end", text: "בטל סריקה יומית", onclick: () => act(false) }) : null),
      h("p", { style: "margin-top:8px" }, exists ? h("span", { class: "badge-ok", text: "פעילה." }) : h("span", { class: "muted", text: "לא פעילה." })), msgSlot("schedule"));
    }
    // 2.82: the background task on the computer - the alerts, the price levels and the weekly summary
    const bg = st.background || {};
    if (bg.supported) {
      const bgAct = async (enabled) => {
        const res = await api("/api/background", { enabled });
        if (res.background) S.state.background = res.background;
        setMsg("background", res.message, !!res.ok);
        renderSettings();
      };
      const ranWords = { alerts: "התראות", prices: "רמות מחיר", weekly: "סיכום שבועי" };
      const last = bg.last_round ? new Date(bg.last_round) : null;
      scard.append(h("div", { class: "bgbox", "data-help": "bg-task" },
        h("h3", { text: "ריצה ברקע במחשב" }),
        h("p", { class: "hint", text: "כש-Windows מריץ את זה, המחשב בודק כל 15 דקות מה צריך לרוץ, גם כשהתוכנה סגורה: ההתראות על עסקאות שמתהוות מכל המנועים, הצלצול לעסקה חמה, רמות המחיר שקבעת במעקב, והסיכום השבועי של הסימולטור. כל דבר רץ רק כשהגיע זמנו, ולכן רוב הבדיקות נגמרות מיד. המחשב צריך להיות דלוק ומחובר לחשבון שלך." }),
        h("div", { class: "inline" },
          h("button", { class: "btn" + (bg.exists ? "" : " primary"), text: bg.exists ? "הפעל מחדש" : "הפעל ריצה ברקע", onclick: () => bgAct(true) }),
          bg.exists ? h("button", { class: "btn danger", text: "בטל ריצה ברקע", onclick: () => bgAct(false) }) : null),
        h("p", { style: "margin-top:8px", "data-help": "bg-task", "data-say": (bg.exists ? "הריצה ברקע פעילה: Windows מריץ בדיקה כל 15 דקות, גם כשהתוכנה סגורה." : "הריצה ברקע לא פעילה: כשהתוכנה סגורה, ההתראות במהלך היום, רמות המחיר והסיכום השבועי לא רצים במחשב הזה.") +
          (last ? " הבדיקה האחרונה רצה ב-" + last.toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) + ((bg.last_ran || []).length ? " והריצה: " + bg.last_ran.map((x) => ranWords[x] || x).join(", ") + "." : ", ולא היה מה להריץ (למשל כי אין שוק פתוח, או שעוד לא הגיע הזמן)." ) : "") },
          bg.exists ? h("span", { class: "badge-ok", text: "פעילה." }) : h("span", { class: "muted", text: "לא פעילה." }),
          last ? h("span", { class: "muted small", text: "  בדיקה אחרונה: " + last.toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) +
            ((bg.last_ran || []).length ? " (" + bg.last_ran.map((x) => ranWords[x] || x).join(", ") + ")" : " (לא היה מה להריץ)") }) : null),
        bg.last_error ? h("p", { class: "muted small", text: "תקלה אחרונה: " + bg.last_error }) : null,
        msgSlot("background")));
    }
    scard.append(h("label", { class: "chk", style: "margin-top:10px" },
      h("input", { type: "checkbox", checked: !!d.ui.auto_scan_on_open, onchange: (ev) => { d.ui.auto_scan_on_open = ev.target.checked; } }),
      "לסרוק אוטומטית בפתיחת התוכנה כשיש יום מסחר שעוד לא נסרק"),
      h("p", { class: "muted small", text: "גם אחרי שינוי במסננים או ביציאה התוכנה תסרוק בפתיחה, כדי שההמלצות יתאימו להגדרות החדשות. בלי הסימון היא סורקת רק כשלוחצים \"סרוק עכשיו\" (או בסריקה היומית, אם היא פעילה). המעקב קדימה לא מפספס יום שלא נסרק: כל סריקה משלימה גם את 5 ימי המסחר שלפניה." }));
    out.push(scard);

    // what to be told about (applies to every channel: Telegram, WhatsApp, e-mail)
    const nt = d.notify;
    const tierList = (S.state.filters.tiers || []).slice().sort((a, b) => b.min_score - a.min_score);
    const upTo = h("select", { onchange: (ev) => { nt.up_to_tier = +ev.target.value; } },
      tierList.map((t, k) => h("option", { value: String(t.id), selected: (nt.up_to_tier || 3) === t.id,
        text: k === 0 ? "רק \"" + t.name + "\"" : "עד \"" + t.name + "\" (כולל הרמות שמעליה)" })));
    const detail = h("select", { onchange: (ev) => { nt.detail = ev.target.value; } },
      h("option", { value: "full", text: "מלא: לכל מניה כניסה, סטופ, יעד והנתונים שעמדו מאחורי הציון", selected: (nt.detail || "full") === "full" }),
      h("option", { value: "short", text: "קצר: שורה אחת לכל מניה", selected: nt.detail === "short" }));
    const maxPer = h("input", { type: "number", min: 1, max: 30, class: "w-s", value: String(nt.max_per_tier || 6), style: "direction:ltr", oninput: (ev) => { nt.max_per_tier = +ev.target.value || 6; } });
    const chk = (key, label, dflt) => h("label", { class: "chk" }, h("input", { type: "checkbox", checked: nt[key] === undefined ? dflt : !!nt[key], onchange: (ev) => { nt[key] = ev.target.checked; } }), label);
    out.push(h("div", { class: "card" }, h("h2", { text: "מה לשלוח בהתראות ומתי" }),
      h("p", { class: "hint", text: "ההגדרות כאן חלות על כל ערוצי ההתראה (טלגרם, וואטסאפ ומייל). ההתראה נשלחת אחרי הסריקה היומית האוטומטית, בשעה שקבעת בכרטיס \"סריקה יומית אוטומטית\" למעלה, ועוד התראות נפרדות כשמשהו ברשימת המעקב או בתיק שלך משתנה. כדי לקבל התראות צריך גם להפעיל ערוץ אחד לפחות למטה." }),
      // 2.89: in the correction mode the summary lists every engine's trades, long and short; the tiers and "only
      // new stocks" belong to the old breakout strategy and changed nothing, so they are not offered here
      pbMode() ? h("p", { class: "muted small", text: "בסיכום אחרי הסריקה מופיעות כל העסקאות של היום: תיקון וחזרה בלונג ובשורט, וכל מנוע נוסף שמצא עסקה (🔥 ליד עסקה חמה). בחירת הרמות ו\"רק מניות חדשות\" שייכות לאסטרטגיית הפריצות, ולכן הן לא מופיעות כאן." }) : null,
      h("div", { class: "fields" },
        pbMode() ? null : field("על אילו מניות לספר לי", upTo, "למשל רק על ההתאמה הגבוהה, או גם על הפושרת."),
        field("כמה פרטים", detail),
        field(pbMode() ? "מקסימום מניות לכל סוג עסקה" : "מקסימום מניות לכל רמה", maxPer, "אם יש יותר, ההודעה תציין כמה עוד יש.")),
      h("div", { class: "actions", style: "flex-direction:column;align-items:flex-start;gap:6px" },
        pbMode() ? null : chk("only_new", "לספר רק על מניות חדשות שלא הופיעו בסריקה הקודמת", false),
        chk("when_empty", "לשלוח הודעה גם ביום שאין בו מניות מתאימות", true),
        chk("on_manual_scan", "לשלוח התראה גם אחרי סריקה ידנית", false),
        chk("watch_alerts", pbMode() ? "להתריע כשנמצאת עסקה במניה מרשימת המעקב" : "להתריע כשמניה ברשימת המעקב נכנסת לרמה או קרובה לפריצה", true),
        chk("portfolio_alerts", "להתריע על העסקאות שלי: סטופ קרוב, סטופ הופעל, יעד הושג", true))));

    // alerts during the trading day, sent from the cloud
    nt.alerts = Object.assign({ enabled: false, long: true, short: true, sim: true, portfolio: true, watch_drop: true, drop_pct: 5, min_cap_musd: 0, max_items: 8, every_minutes: 60, watch_price: true, sim_weekly: true, daily_summary: true, daily_time: "23:45", from: "", to: "" }, nt.alerts || {});
    const onPhone = !!S.state.android;
    const al = nt.alerts;
    const achk = (key, label) => h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!al[key], onchange: (ev) => { al[key] = ev.target.checked; } }), label);
    const anum = (key, w) => h("input", { type: "number", min: 0, step: "any", class: "w-s", value: String(al[key] || 0), style: "direction:ltr;width:" + (w || 90) + "px", oninput: (ev) => { al[key] = +ev.target.value || 0; } });
    // 2.91, user 2026-12-17: "from 12 at night to 8 in the morning I want a break from this app's alerts"
    nt.quiet = Object.assign({ enabled: true, from: "00:00", to: "08:00" }, nt.quiet || {});
    out.push((() => {
      const q = nt.quiet;
      const msg = h("p", { class: "muted small" });
      const mins = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(v || ""); return m ? +m[1] * 60 + +m[2] : null; };
      const note = () => {
        const a = mins(q.from), b = mins(q.to);
        if (!q.enabled) { msg.textContent = "כבוי: התראות יכולות להגיע בכל שעה."; return; }
        if (a === null || b === null || a === b) { msg.textContent = "בחר שעת התחלה ושעת סיום שונות. בלי שעות, אין שעות שקט."; return; }
        msg.textContent = "בלי התראות מ-" + q.from + " עד " + q.to + (a < b ? "" : " למחרת") + ", שעון ישראל. מה שמגיע בזמן הזה מחכה בלשונית התראות, וב-" + q.to + " מגיעה התראה אחת שמסכמת אותו.";
      };
      const t = (key) => {
        const i = h("input", { type: "time", value: q[key] || "", style: "direction:ltr;width:130px" });
        i.addEventListener("change", () => { q[key] = i.value || ""; note(); });
        return i;
      };
      note();
      return h("div", { class: "card", "data-help": "quiet-hours" }, h("h2", { text: "שעות שקט" }),
        h("p", { class: "hint", text: "שעות שבהן האפליקציה לא שולחת שום התראה: לא פוש בטלפון, לא טלגרם, לא וואטסאפ ולא מייל. הבדיקות ממשיכות כרגיל, ושום דבר לא הולך לאיבוד: מה שנמצא בשעות האלה נשמר בלשונית התראות, ובסוף שעות השקט מגיעה התראה אחת שמסכמת אותו." }),
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!q.enabled, onchange: (ev) => { q.enabled = ev.target.checked; note(); } }), "להפעיל שעות שקט"),
        h("div", { class: "fields" }, field("משעה", t("from")), field("עד שעה", t("to"))), msg);
    })());
    out.push(h("div", { class: "card" }, h("h2", { text: onPhone ? "התראות במהלך יום המסחר (פוש בטלפון)" : "התראות במהלך יום המסחר (מהענן)" }),
      h("p", { class: "hint", text: onPhone
        ? "כבוי, אלא אם תפעיל כאן. כשזה פעיל, האפליקציה בודקת את השוק ברקע גם כשהיא סגורה, כל פרק זמן שתקבע, רק בזמן שהבורסה פתוחה (ת״א מהבוקר, ארה״ב עד 23:00 שעון ישראל), ואם תבחר למטה שעות, רק בהן. בכל בדיקה היא מורידה מחירים של כל המניות ברשימות שלך, ולכן זה צורך סוללה ואינטרנט. התראה נשלחת רק כשיש חדש, וכל דבר פעם אחת. עסקה שמתהווה היום מסומנת ככזו: הנר של היום עוד לא נסגר. בלי זה, הסורק בודק רק כשאתה לוחץ \"סרוק עכשיו\" או בסריקה היומית בשעה שקבעת."
        : "כשהסורק רץ בענן (GitHub), הוא בודק כל חצי שעה בזמן שהבורסה פתוחה, גם כשהמחשב כבוי, ושולח הודעה רק כשיש חדש. כל דבר נשלח פעם אחת. עסקה שמתהווה היום מסומנת ככזו: הנר של היום עוד לא נסגר, והתמונה יכולה להשתנות עד הסגירה. ההגדרות כאן עוברות לענן כשמעלים את settings.json למאגר." }),
      h("div", { class: "actions", style: "flex-direction:column;align-items:flex-start;gap:6px" },
        achk("enabled", "לשלוח התראות במהלך היום"),
        // 2.89: since 2.82 these two switches cover every engine's trades, not only the correction's
        achk("long", pbMode() ? "עסקאות לונג שמתהוות היום, מכל המנועים הפעילים" : "עסקת קנייה שמתאימה לתנאים שלך (חזרה לעלייה אחרי תיקון)"),
        achk("short", pbMode() ? "עסקאות שורט שמתהוות היום, מכל המנועים הפעילים" : "עסקת שורט שמתאימה לתנאים (חזרה לירידה אחרי תיקון)"),
        achk("sim", "הסימולטור: פקודה בוצעה, סטופ, יעד"),
        achk("portfolio", "התיק שלי: סטופ קרוב, סטופ הופעל, יעד הושג"),
        achk("watch_drop", "רשימת המעקב: ירידה חדה היום"),
        achk("watch_price", "רשימת המעקב: המחיר עבר רמה שקבעתי (בלשונית רשימת מעקב)"),
        onPhone ? achk("sim_weekly", "סיכום שבועי של הסימולטור, בשישי בלילה אחרי סגירת וול סטריט (נשלח כשהבדיקות כאן או הסריקה היומית האוטומטית פעילות)") : null,
        achk("daily_summary", "סיכום יומי בכל יום מסחר מ-23:45: מה נכנס ויצא בסימולטור, מה עבד ומה לא, והסריקה של היום (נשלח כשהבדיקות כאן או הסריקה היומית האוטומטית פעילות)")),
      h("div", { class: "fields" },
        field("ירידה חדה: לפחות %", anum("drop_pct")),
        field("רק מניות עם שווי שוק מעל (מיליון $, 0 = הכל)", anum("min_cap_musd", 110)),
        field("מקסימום עסקאות בהודעה", anum("max_items")),
        onPhone ? field("לבדוק כל (דקות, 15 עד 240)", anum("every_minutes")) : null),
      // 2.48: from which hour to which hour (user 2026-12-08: "so I can choose from which hour to which hour")
      (() => {
        const t = (key) => {
          const i = h("input", { type: "time", value: al[key] || "", style: "direction:ltr;width:130px" });
          i.addEventListener("change", () => { al[key] = i.value || ""; note(); });
          return i;
        };
        const from = t("from"), to = t("to");
        const msg = h("p", { class: "muted small" });
        const mins = (v) => { const m = /^(\d{1,2}):(\d{2})$/.exec(v || ""); return m ? +m[1] * 60 + +m[2] : null; };
        const note = () => {
          const a = mins(al.from), b = mins(al.to);
          if (a === null || b === null || a === b) { msg.textContent = "בלי שעות: בכל שעות המסחר (ת״א מהבוקר עד 17:30, בשישי עד 13:50; ארה״ב 16:30 עד 23:00 שעון ישראל)."; return; }
          const inside = (x) => a < b ? x >= a && x < b : x >= a || x < b;
          let trading = false;
          for (let x = 9 * 60 + 45; x < 23 * 60; x += 15) if (inside(x)) { trading = true; break; }
          msg.textContent = (a < b ? "בדיקות רק בין " : "בדיקות מ-") + al.from + (a < b ? " ל-" : " עד ") + al.to + (a < b ? "" : " למחרת") + ", שעון ישראל, וגם אז רק כשבורסה פתוחה." +
            (trading ? "" : " שים לב: בשעות האלה אין מסחר, אז לא תהיה אף בדיקה.");
        };
        note();
        return h("div", {}, h("div", { class: "fields" }, field("משעה", from), field("עד שעה", to),
          h("button", { type: "button", class: "btn small", style: "align-self:end", text: "כל שעות המסחר", onclick: () => { al.from = al.to = ""; from.value = to.value = ""; note(); } })), msg);
      })()));

    // good news (2.26)
    d.news = Object.assign({ enabled: true, days: 7, earnings_days: 3, notify: true }, d.news || {});
    const nw = d.news;
    if (tabShown("news", S.state.settings)) out.push(h("div", { class: "card" }, h("h2", { text: "חדשות טובות" }),
      h("p", { class: "hint", text: "כותרות על מניות ארה״ב מ-Benzinga, דרך Alpaca (צריך את מפתחות Alpaca שבמקורות הנתונים). מתעדכן בכל סריקה ובכל בדיקה שעתית, ורק מה שחדש מאז הפעם הקודמת יורד. מופיע בלשונית \"חדשות טובות\", כתגית ליד מניות בתוצאות, וכמסנן בתוצאות." }),
      h("div", { class: "actions", style: "flex-direction:column;align-items:flex-start;gap:6px" },
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!nw.enabled, onchange: (ev) => { nw.enabled = ev.target.checked; } }), "לחפש חדשות טובות"),
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!nw.notify, onchange: (ev) => { nw.notify = ev.target.checked; } }), "התראה על חדשות טובות במניות שבתוצאות של היום, ברשימת המעקב ובסימולטור")),
      h("div", { class: "fields" },
        field("לכמה ימים אחורה (1 עד 14)", h("input", { type: "number", min: 1, max: 14, class: "w-s", value: String(nw.days), style: "direction:ltr;width:90px", oninput: (ev) => { nw.days = +ev.target.value || 7; } })),
        field("\"דוח טוב\" מסומן עד כמה ימים אחרי הדוח (1 עד 7)", h("input", { type: "number", min: 1, max: 7, class: "w-s", value: String(nw.earnings_days), style: "direction:ltr;width:90px", oninput: (ev) => { nw.earnings_days = +ev.target.value || 3; } })))));

    // telegram
    const tg = d.notify.telegram;
    const chats = h("div", { class: "inline", style: "margin-top:6px" });
    const chatInput = h("input", { type: "text", class: "w-m", value: tg.chat_id || "", oninput: (ev) => { tg.chat_id = ev.target.value.trim(); } });
    const tcard = h("div", { class: "card" }, h("h2", { text: "התראה לטלפון בטלגרם" }),
      h("p", { class: "hint" }, "אחרי כל סריקה יומית נשלח לטלגרם שלך סיכום קצר. ההגדרה חד-פעמית: בטלגרם, פתח צ'אט עם ", h("span", { class: "ltr", text: "@BotFather" }),
        ", שלח ", h("span", { class: "ltr", text: "/newbot" }), " וקבל טוקן. הדבק אותו כאן, שלח הודעה כלשהי לבוט החדש מהטלפון, ולחץ על \"מצא את הצ'אט שלי\"."),
      h("div", { class: "fields" }, secretField("telegram_bot_token", "הטוקן של הבוט", "הטוקן נשמר רק במחשב הזה ונשלח רק לשרתי טלגרם."),
        h("div", {}, field("מזהה הצ'אט", chatInput),
          h("div", { class: "actions", style: "margin-top:6px" }, h("button", { class: "btn sm", text: "מצא את הצ'אט שלי", onclick: async () => {
            const res = await api("/api/telegram/find", {});
            chats.replaceChildren();
            if (!res.ok) { setMsg("telegram", res.message, false); return; }
            setMsg("telegram", "בחר את הצ'אט שלך:", true);
            for (const c of res.chats) {
              chats.append(h("button", { class: "btn sm", text: c.name + " (" + c.chat_id + ")", onclick: async () => {
                tg.chat_id = c.chat_id; chatInput.value = c.chat_id; tg.enabled = true;
                await saveSettings(true); renderSettings(); setMsg("telegram", "הצ'אט נבחר וההתראות הופעלו.", true);
              } }));
            }
          } })), chats)),
      h("div", { class: "actions" },
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!tg.enabled, onchange: (ev) => { tg.enabled = ev.target.checked; } }), "לשלוח התראות")),

      h("div", { class: "actions" }, h("button", { class: "btn sm", text: "שלח הודעת בדיקה", onclick: async () => {
        await saveSettings(true);
        const res = await api("/api/telegram/test", {});
        setMsg("telegram", res.message, !!res.ok);
      } }), msgSlot("telegram")));
    out.push(tcard);

    // WhatsApp (CallMeBot or GREEN-API) and e-mail
    const wa = d.notify.whatsapp || (d.notify.whatsapp = { enabled: false, phone: "" });
    wa.provider = wa.provider || "callmebot";
    const green = wa.green || (wa.green = { id: "", api_url: "https://api.green-api.com" });
    const phoneInput = h("input", { type: "text", value: wa.phone || "", placeholder: "0501234567", style: "direction:ltr", oninput: (ev) => { wa.phone = ev.target.value; } });
    const provider = h("select", { onchange: (ev) => { wa.provider = ev.target.value; renderSettings(); } },
      h("option", { value: "callmebot", text: "CallMeBot (הכי פשוט)", selected: wa.provider === "callmebot" }),
      h("option", { value: "greenapi", text: "GREEN-API (יציב יותר, חינם עד 3 צ'אטים)", selected: wa.provider === "greenapi" }));
    const intro = wa.provider === "greenapi"
      ? h("div", {},
        h("p", { class: "hint" }, "השירות מתחבר לוואטסאפ של מספר שולח, ושולח ממנו הודעה אליך. מומלץ שהשולח יהיה מספר משני (כרטיס SIM נוסף), והנמען המספר הראשי שלך. אם השולח והנמען אותו מספר, ההודעה מסומנת כנקראה ואין התראה בטלפון."),
        h("ol", { class: "hint" },
          h("li", {}, "היכנס ל-console.green-api.com, הירשם ולחץ \"Create instance\", ובחר את התוכנית החינמית Developer."),
          h("li", {}, "בעמוד המופע לחץ \"Get QR\" וסרוק אותו מהטלפון: ווטסאפ, מכשירים מקושרים, קישור מכשיר."),
          h("li", {}, "העתק לכאן את מספר ה-Instance (idInstance) ואת ה-Token (apiTokenInstance), ואת כתובת השרת (apiUrl) אם היא שונה מברירת המחדל."),
          h("li", {}, "בשדה \"מספר הטלפון שלך\" הזן את המספר שיקבל את ההודעות, ולחץ \"שלח הודעת בדיקה\".")))
      : h("p", { class: "hint" }, "אחרי כל סריקה יומית נשלח לוואטסאפ שלך סיכום: מה עבר, כניסה, סטופ ויעד, ואיך הצליחו ההמלצות הקודמות. השירות חינמי לשימוש אישי (CallMeBot) והוא לא חלק מוואטסאפ עצמה. הגדרה חד-פעמית: שמור בטלפון את המספר ", h("span", { class: "ltr", text: "+34 644 71 81 99" }),
        " כאיש קשר, שלח לו בוואטסאפ את המשפט ", h("span", { class: "ltr", text: "I allow callmebot to send me messages" }), ", ותקבל בחזרה מפתח אישי. אם לא הגיע מפתח, נסה שוב אחרי 24 שעות. המספר ל-CallMeBot עשוי להשתנות, והוא מופיע באתר callmebot.com.");
    const tokenBox = secretField("greenapi_token", "Token (apiTokenInstance)", "ה-Token נשמר רק במחשב הזה ונשלח רק ל-GREEN-API. אחרי הקלדה אפשר ללחוץ \"שמור\" או פשוט \"שלח הודעת בדיקה\".");
    const fields = wa.provider === "greenapi"
      ? h("div", { class: "fields" }, field("מספר הטלפון שלך (הנמען)", phoneInput),
        field("Instance (idInstance)", h("input", { type: "text", value: green.id || "", placeholder: "1101234567", inputmode: "numeric", style: "direction:ltr", oninput: (ev) => { green.id = ev.target.value; } })),
        field("כתובת השרת (apiUrl)", h("input", { type: "text", value: green.api_url || "", placeholder: "https://api.green-api.com", style: "direction:ltr", oninput: (ev) => { green.api_url = ev.target.value; } })),
        tokenBox)
      : h("div", { class: "fields" }, field("מספר הטלפון שלך", phoneInput), secretField("whatsapp_apikey", "המפתח שקיבלת", "המפתח נשמר רק במחשב הזה ונשלח רק לשירות CallMeBot."));
    const wcard = h("div", { class: "card" }, h("h2", { text: "התראות לוואטסאפ" }),
      h("div", { class: "fields" }, field("שירות שליחה", provider)),
      intro, fields,
      h("div", { class: "actions" },
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!wa.enabled, onchange: (ev) => { wa.enabled = ev.target.checked; } }), "לשלוח התראות לוואטסאפ"),
        h("button", { class: "btn sm", text: "שלח הודעת בדיקה", onclick: async () => {
          if (tokenBox.flush && wa.provider === "greenapi") await tokenBox.flush();
          await saveSettings(true);
          const res = await api("/api/whatsapp/test", {});
          setMsg("whatsapp", res.message, !!res.ok);
          if (wa.provider === "greenapi") renderSettings();
        } }),
        wa.provider === "greenapi" ? h("button", { class: "btn sm danger", text: "מחק את נתוני GREEN-API ושים חשבון חדש", onclick: async () => {
          if (!confirm("למחוק מהתוכנה את מספר ה-Instance, הכתובת וה-Token של GREEN-API? אחר כך תוכל להזין חשבון חדש.")) return;
          green.id = ""; green.api_url = "https://api.green-api.com";
          const r = await api("/api/secret", { name: "greenapi_token", value: "" });
          S.state.secrets = r.secrets || S.state.secrets;
          await saveSettings(true);
          toast("הנתונים הישנים נמחקו. הזן את הנתונים של החשבון החדש.");
          renderSettings();
        } }) : null, msgSlot("whatsapp")));
    out.push(wcard);

    const em = d.notify.email || (d.notify.email = { enabled: false, to: "", host: "smtp.gmail.com", port: 465, user: "", security: "ssl" });
    const emField = (key, label, extra) => field(label, h("input", Object.assign({ type: "text", value: em[key] === undefined ? "" : String(em[key]), style: "direction:ltr", oninput: (ev) => { em[key] = ev.target.value; } }, extra || {})));
    const ecard = h("div", { class: "card" }, h("h2", { text: "התראות במייל" }),
      h("p", { class: "hint", text: "אותו סיכום נשלח למייל שלך. בג'ימייל: הפעל אימות דו-שלבי בחשבון גוגל, צור \"סיסמת אפליקציה\" (אבטחה, סיסמאות אפליקציה) והזן אותה כאן במקום הסיסמה הרגילה. הסיסמה נשמרת רק במחשב הזה ונשלחת רק לשרת המייל." }),
      h("div", { class: "fields" }, emField("to", "לאיזו כתובת לשלוח", { placeholder: "you@gmail.com" }), emField("user", "שם המשתמש בשרת (בדרך כלל המייל שלך)"),
        secretField("email_password", "סיסמת אפליקציה", "נשמרת רק במחשב הזה."), emField("host", "שרת יוצא (SMTP)"), emField("port", "יציאה"),
        field("אבטחה", h("select", { onchange: (ev) => { em.security = ev.target.value; } },
          h("option", { value: "ssl", selected: em.security !== "starttls", text: "SSL (יציאה 465)" }),
          h("option", { value: "starttls", selected: em.security === "starttls", text: "STARTTLS (יציאה 587)" })))),
      h("div", { class: "actions" },
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!em.enabled, onchange: (ev) => { em.enabled = ev.target.checked; } }), "לשלוח התראות במייל"),
        h("button", { class: "btn sm", text: "שלח מייל בדיקה", onclick: async () => {
          await saveSettings(true);
          const res = await api("/api/email/test", {});
          setMsg("email", res.message, !!res.ok);
        } }), msgSlot("email")));
    out.push(ecard);

    // before any key exists (a development copy): offer to create the key pair
    const lic = st.license || {};
    if (lic.can_setup) {
      out.push(h("div", { class: "card" }, h("h2", { text: "נעילה והפצה" }),
        h("p", { class: "hint", text: "כרגע התוכנה פתוחה לכל מי שמקבל אותה. אחרי יצירת מפתחות, כל עותק שתפיץ יהיה נעול וידרוש קוד הפעלה שרק אתה יכול ליצור, בלשונית \"ניהול\"." }),
        h("div", { class: "actions" }, h("button", { class: "btn primary", text: "צור מפתחות והפעל נעילה", onclick: async () => {
          if (!confirm("ליצור מפתחות? גבה אחר כך את התיקייה admin: בלי הקובץ private.key שבה לא תוכל להנפיק קודים.")) return;
          const res = await api("/api/admin/setup", {});
          if (res.ok) { S.state.license = res.license; toast(res.message); updateTop(); renderSettings(); } else toast(res.message, true);
        } }))));
    }

    // general
    out.push(h("div", { class: "card" }, h("h2", { text: "כללי" }),
      h("div", { class: "fields" },
        field("איך לפתוח את התוכנה", h("select", { onchange: (ev) => { d.ui.window = ev.target.value; } },
          h("option", { value: "app", selected: d.ui.window !== "browser", text: "בחלון נפרד" }),
          h("option", { value: "browser", selected: d.ui.window === "browser", text: "בלשונית בדפדפן" }))),
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: d.ui.live_prices !== false, onchange: (ev) => { d.ui.live_prices = ev.target.checked; } }), "לעדכן מחירים חיים במסך התוצאות"),
        h("div", { class: "field" }, h("span", { class: "small", text: "לשוניות נוספות (מוסתרות כדי שהאפליקציה תהיה פשוטה יותר):" }),
          ...OPTIONAL_TABS.map(([t, label]) => h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !(Array.isArray(d.ui.tabs_off) ? d.ui.tabs_off : ["similar", "news", "backtest"]).includes(t),
            onchange: (ev) => { const off = new Set(Array.isArray(d.ui.tabs_off) ? d.ui.tabs_off : ["similar", "news", "backtest"]); if (ev.target.checked) off.delete(t); else off.add(t); d.ui.tabs_off = [...off]; } }),
            "להציג את \"" + label + "\"" + (t === "news" ? " (כשהיא מוסתרת, גם לא מורידים חדשות ולא שולחים עליהן התראות)" : t === "backtest" ? " (מוצגת תמיד כשאסטרטגיית הפריצות פעילה)" : "")))),
        h("label", { class: "chk" }, h("input", { type: "checkbox", checked: !!d.demo_mode, onchange: (ev) => { d.demo_mode = ev.target.checked; } }), "מצב הדגמה (נתונים מומצאים, בלי אינטרנט)")),
      lic.required && !lic.admin ? h("p", { style: "margin-top:12px" }, "התוכנה מופעלת עבור המשתמש ", h("b", { text: lic.username || "" }),
        lic.expires ? [", עד ", num(fmtDate(lic.expires))] : "", ". קוד ההתקנה: ", h("span", { class: "ltr", text: lic.code || "" })) : null,
      h("p", { class: "muted small", style: "margin-top:12px" }, "גרסה ", num(st.version), ". תיקיית התוכנה: ", h("span", { class: "ltr", text: st.home }),
        ". מסננים חדשים נכנסים לתיקייה plugins/filters, ומקורות נתונים חדשים לתיקייה plugins/providers.")));

    out.push(updateCard());
    out.push(diagCard());
    if (S.state.android) out.push(appUpdateCard(d));
    if ((st.security || {}).android) out.push(securityCard());

    out.push(h("div", { class: "actions sticky-actions" },
      h("button", { class: "btn primary", text: "שמור הגדרות", onclick: async () => { if (await saveSettings()) { await reloadState(); updateTop(); renderSettings(); } } }),
      h("button", { class: "btn", text: "בטל שינויים", onclick: () => { S.sdraft = null; renderSettings(); } })));
    root.replaceChildren(...out.map((el) => foldCard(el, settingsBrief(d))));
  }
  // Settings fold (2.28.1): every card is one line - its title and what is set now - and opens with a tap.
  // What is open stays open while the screen is redrawn.
  function settingsBrief(d) {
    const nt = d.notify || {}, al = nt.alerts || {}, sc = d.schedule || {}, pr = (d.data || {}).prices || {};
    const provName = (id) => ((S.state.providers || []).find((x) => x.id === id) || {}).label || id || "–";
    const onoff = (v) => (v ? "פעיל" : "כבוי");
    return {
      "צלצול לעסקאות חמות": onoff((d.sound || {}).hot !== false),
      "מקור הנתונים": "ארה״ב: " + provName(pr.US) + " · ת״א: " + provName(pr.TA),
      "סריקה יומית אוטומטית": sc.enabled ? "פעילה, " + (sc.time || "") : "כבויה",
      // 2.47: this card is what the daily scan's message holds - not the hourly check (the card below)
      "מה לשלוח בהתראות ומתי": "אחרי הסריקה היומית" + (nt.only_new ? ", רק מניות חדשות" : ""),
      "אילו מניות לסרוק": ((d.universe || {}).lists || []).length + " רשימות" + (((d.universe || {}).custom || []).length ? " ועוד " + d.universe.custom.length + " מניות שלך" : ""),
      "התראות במהלך יום המסחר (פוש בטלפון)": !al.enabled ? "כבוי" : "פעיל" + (al.every_minutes ? ", כל " + al.every_minutes + " דקות" : "") + (al.from && al.to && al.from !== al.to ? ", " + al.from + "–" + al.to : ""),
      "פוש בטלפון": !al.enabled ? "כבוי" : "פעיל" + (al.every_minutes ? ", כל " + al.every_minutes + " דקות" : "") + (al.from && al.to && al.from !== al.to ? ", " + al.from + "–" + al.to : ""),
      "חדשות טובות": onoff((d.news || {}).enabled !== false),
      "התראה לטלפון בטלגרם": onoff((nt.telegram || {}).enabled),
      "התראות לוואטסאפ": onoff((nt.whatsapp || {}).enabled),
      "התראות במייל": onoff((nt.email || {}).enabled),
      "אבטחה": securityBrief(),
      "דוח אבחון": "קובץ עם מצב התוכנה, לשליחה בצ'אט",
    };
  }
  function securityBrief() {               // 2.66: the folded Security card's one line
    const sec = (S.state || {}).security || {};
    const a = sec.access || {};
    const all = sec.app_secure && sec.vault && sec.server_key && sec.signed_updates;
    return (all ? "כל ההגנות פעילות" : "חלק מההגנות מגיעות עם האפליקציה החדשה") + (sec.google && a.email ? " · " + a.email : "");
  }
  function foldCard(el, brief) {
    if (!(el instanceof HTMLElement) || !el.classList.contains("card") || el.classList.contains("nofold")) return el;
    const head = el.querySelector(":scope > h2");
    if (!head) return el;
    const title = head.textContent.trim();
    S.setOpen = S.setOpen || new Set();
    const det = h("details", { class: "card setcard" + (el.className.includes("err") ? " err" : "") });
    for (const a of ["data-help", "data-say"]) if (el.getAttribute(a)) det.setAttribute(a, el.getAttribute(a));   // 2.82: the helper keeps the card's topic
    if (S.setOpen.has(title)) det.open = true;
    det.addEventListener("toggle", () => { if (det.open) S.setOpen.add(title); else S.setOpen.delete(title); });
    head.remove();
    det.append(h("summary", {}, h("span", { class: "st-title", text: title }),
      brief[title] ? h("span", { class: "st-brief muted small", text: brief[title] }) : null), h("div", { class: "setbody" }, ...el.childNodes));
    return det;
  }
  // ------------------------------------------------------------------ updates
  // The Android app updates itself (2.27): the newest build from the user's GitHub repository, and update files
  // uploaded from here. Needs a GitHub token (kept on the phone) with Contents: Read and write on that repository.
  // 2.66: what protects the app on this phone, and the Google account it is used with
  function securityCard() {
    const sec = S.state.security || {};
    const a = sec.access || null;
    const row = (label, ok, text) => h("div", { class: "sec-row" },
      h("span", { class: "sec-mark " + (ok === true ? "pos" : ok === false ? "neg" : "muted"), text: ok === true ? "✓" : ok === false ? "✗" : "–" }),
      h("span", {}, h("b", { text: label + ": " }), text));
    const newer = "מגיע עם האפליקציה מגרסה 2.66 (התקנה של האפליקציה החדשה מ-GitHub).";
    const rows = [
      row("נעילה בכניסה", !!sec.app_secure, sec.app_secure ? "טביעת אצבע, זיהוי פנים או קוד הטלפון: בכל פתיחה, ואחרי יותר מדקה מחוץ לאפליקציה." : newer),
      row("צילומי מסך", !!sec.app_secure, !sec.app_secure ? newer : a && a.ok && a.shots ? "מותרים לחשבון הזה (המנהל אישר)." : "חסומים, וגם הקלטת מסך. ברשימת האפליקציות האחרונות האפליקציה נראית ריקה."),
      row("הצפנת מפתחות וטוקנים", !!sec.vault, sec.vault ? "נשמרים מוצפנים, במפתח שנמצא בחומרה המאובטחת של הטלפון ואי אפשר להוציא אותו ממנה." : newer),
      row("השרת הפנימי", !!sec.server_key, sec.server_key ? "עונה רק לאפליקציה הזו, עם מפתח חדש בכל הפעלה. אפליקציות אחרות בטלפון לא יכולות לקרוא או לשנות נתונים." : newer),
      row("עדכוני התוכנה", !!sec.signed_updates, sec.signed_updates ? "מותקן רק עדכון שהמנהל חתם עליו." : "לא נבדקים."),
      row("חתימת האפליקציה", sec.cert_ok === "1" ? true : sec.cert_ok === "0" ? false : null,
        sec.cert_ok === "1" ? "מקורית: חתומה במפתח שהאפליקציה נבנתה איתו." : sec.cert_ok === "0" ? "לא מקורית! העותק הזה נחתם במפתח אחר." : "לא נבדקה."),
    ];
    const parts = [h("h2", { text: "אבטחה" }), h("div", { class: "sec-rows" }, rows)];
    if (!sec.google) {
      parts.push(h("p", { class: "hint", text: "כניסה עם Google: לא מוגדרת באפליקציה הזו, ולכן היא נפתחת בלי חשבון. ההגדרה (פעם אחת, אצל המנהל) מוסברת במדריך, בפרק \"אבטחה וכניסה עם Google\"." }));
    } else if (a) {
      const status = a.ok ? (a.until ? "מאושר עד " + fmtDate(a.until) : "מאושר, ללא הגבלת זמן") : (ACCESS_TEXT[a.reason] || ["לא מאושר"])[0];
      parts.push(h("h3", { text: "החשבון" }),
        h("p", {}, a.email ? ["מחובר כ-", h("b", { class: "ltr", text: a.email }), ". "] : "", status + "."),
        h("p", { class: "muted small", text: "רשימת הגישה של המנהל נבדקה לאחרונה: " + (a.checked ? fmtDate(a.checked) + " " + String(a.checked).slice(11, 16) : "–") + ". היא נבדקת בפתיחה, ולכל היותר פעם ברבע שעה." }),
        h("div", { class: "actions" },
          h("button", { class: "btn sm", type: "button", text: "בדוק את הרשימה עכשיו", onclick: async (ev) => {
            ev.target.disabled = true;
            try {
              const res = await api("/api/access/refresh", {});
              toast(res.message, !res.ok);
              if (res.license && !res.license.active) { location.reload(); return; }
              await reloadState();
              renderSettings();
            } finally { ev.target.disabled = false; }
          } }),
          h("button", { class: "btn sm danger", type: "button", text: "התנתק מהחשבון", onclick: async () => {
            if (!confirm("לצאת מהחשבון? כדי להשתמש שוב באפליקציה תצטרך להתחבר עם Google.")) return;
            await api("/api/access/signout", {});
            location.reload();
          } })));
    }
    if (sec.cert_sha1) {
      parts.push(h("p", { class: "small sec-sha" }, "טביעת המפתח של האפליקציה (SHA-1), להגדרה ב-Google Cloud: ",
        h("span", { class: "code ltr", text: sec.cert_sha1 }), " ",
        h("button", { class: "btn sm", type: "button", text: "העתק", onclick: (ev) => copyText(sec.cert_sha1, ev.target) })));
    }
    return h("div", { class: "card security-card" }, parts);
  }

  function appUpdateCard(d) {
    d.app_update = Object.assign({ repo: "" }, d.app_update || {});
    const au = d.app_update;
    const msg = h("div", { class: "msg" });
    const say = (text, bad) => { msg.className = "msg " + (bad ? "err" : "ok"); msg.textContent = text; };
    const repo = h("input", { type: "text", class: "w-m", value: au.repo || "", placeholder: "שם-משתמש/yair-trade", style: "direction:ltr" });
    const keepRepo = () => { const v = repo.value.trim(); for (const o of [S.sdraft, S.state.settings]) if (o) o.app_update = Object.assign({}, o.app_update, { repo: v }); return v; };
    const after = h("div", { class: "actions" });
    const install = h("button", { class: "btn primary", text: "הורד והתקן", onclick: async () => {
      install.disabled = true; install.textContent = "מוריד (עשרות MB, כדקה)...";
      try { const res = await api("/api/app/install", {}); say(res.message, !res.ok); }
      catch (e) { say("ההורדה נכשלה: " + e.message, true); }
      install.disabled = false; install.textContent = "הורד והתקן";
    } });
    const check = h("button", { class: "btn", text: "בדוק אם יש גרסה חדשה", onclick: async () => {
      check.disabled = true; say("בודק ב-GitHub...");
      try { const res = await api("/api/app/check", { repo: keepRepo() }); say(res.message, !res.ok); after.replaceChildren(...(res.ok && (res.newer || !res.current.code) ? [install] : [])); }
      catch (e) { say("הבדיקה נכשלה: " + e.message, true); }
      check.disabled = false;
    } });
    const picker = h("input", { type: "file", accept: ".zip,application/zip", hidden: true });
    picker.addEventListener("change", async () => {
      const file = picker.files && picker.files[0];
      if (!file) return;
      say("מעלה את " + file.name + " ל-GitHub...");
      try { const res = await api("/api/app/upload", { repo: keepRepo(), name: file.name, data: await readAsBase64(file) }); say(res.message, !res.ok); }
      catch (e) { say("ההעלאה נכשלה: " + e.message, true); }
      picker.value = "";
    });
    const upload = h("button", { class: "btn", text: "העלה קובץ עדכון לענן (cloud-update)", onclick: () => picker.click() });
    return h("div", { class: "card" }, h("h2", { text: "עדכון האפליקציה" }),
      h("p", { class: "hint", text: "האפליקציה עצמה נבנית במאגר שלך ב-GitHub. מכאן אפשר לבדוק אם יש גרסה בנויה חדשה, להוריד ולהתקין אותה, ולהעלות קובץ עדכון (YairTrade-cloud-update-....zip) כדי שהענן יבנה גרסה חדשה. אחרי העלאה האפליקציה בודקת ברקע ושולחת התראה כשהגרסה החדשה מוכנה. עדכון של התוכנה בלבד (StockScanner-...-user.zip) נעשה בכרטיס \"עדכון התוכנה\" שלמעלה." }),
      h("div", { class: "fields" }, field("המאגר ב-GitHub", repo, "בצורה שם-משתמש/שם-מאגר")),
      secretField("github_token", "טוקן GitHub", "ב-GitHub: Settings ← Developer settings ← Fine-grained tokens ← Generate new token. Repository access: רק המאגר הזה. Permissions: Contents: Read and write. נשמר רק בטלפון."),
      h("div", { class: "actions", style: "margin-top:10px" }, check, upload, picker), after, msg);
  }
  function readAsBase64(file) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(",")[1] || "");
      fr.onerror = () => reject(new Error("הקובץ לא נקרא"));
      fr.readAsDataURL(file);
    });
  }
  async function waitForRestart(oldVersion) {
    const overlay = h("div", { class: "updating" }, h("div", { class: "updating-in" },
      h("div", { class: "spin" }), h("h2", { text: "מעדכן ופותח מחדש" }),
      h("p", { class: "muted", text: "זה לוקח כמה שניות. אל תסגור את החלון." })));
    document.body.append(overlay);
    const started = Date.now();
    await new Promise((r) => setTimeout(r, 3000));
    while (Date.now() - started < 90000) {
      try {
        const res = await fetch("/api/ping", { cache: "no-store" });
        const info = await res.json();
        if (res.ok && info && info.version) { location.reload(); return; }
      } catch (e) { /* still restarting */ }
      await new Promise((r) => setTimeout(r, 1200));
    }
    overlay.querySelector("h2").textContent = "העדכון הותקן";
    overlay.querySelector("p").textContent = "סגור את החלון ופתח את התוכנה מחדש מקיצור הדרך.";
    overlay.querySelector(".spin").remove();
  }
  function updateCard() {
    const st = S.state;
    const msg = h("div", { class: "msg" });
    const box = h("div", { class: "update-result" });
    const picker = h("input", { type: "file", accept: ".zip,application/zip", hidden: true });
    let payload = null;
    const say = (text, bad) => { msg.className = "msg " + (bad ? "err" : "ok"); msg.textContent = text; };
    const choose = async (file) => {
      payload = null; box.replaceChildren(); msg.textContent = "";
      if (!file) return;
      say("בודק את הקובץ...");
      try {
        payload = await readAsBase64(file);
        const res = await api("/api/update/inspect", { data: payload });
        if (!res.ok) { payload = null; say(res.message || "הקובץ לא מתאים", true); return; }
        msg.textContent = "";
        box.replaceChildren(h("div", { class: "update-found" },
          h("div", {}, h("b", { text: "גרסה " + res.version }), res.same ? " (אותה גרסה, יתקן קבצים חסרים או פגומים)" : " במקום " + res.current),
          h("div", { class: "muted small", text: (res.changed === 1 ? "קובץ אחד ישתנה" : res.changed === 0 ? "אין קבצים שישתנו" : res.changed + " קבצים ישתנו") + " מתוך " + res.files + ". ההגדרות, המסננים, ההיסטוריה ומפתחות ה-API נשארים כמו שהם." + (res.signed ? " החתימה של המנהל אומתה." : "") }),
          h("div", { class: "actions" }, h("button", { class: "btn primary", text: "עדכן עכשיו", onclick: async (ev) => {
            if (S.scanning && !confirm("סריקה רצה כרגע. העדכון יבטל אותה ויתקין את הגרסה החדשה. להמשיך?")) return;
            ev.target.disabled = true; say(S.scanning ? "מבטל את הסריקה ומתקין..." : "מתקין ובודק...");
            try {
              const done = await api("/api/update/apply", { data: payload });
              if (!done.ok) { say(done.message || "העדכון נכשל", true); ev.target.disabled = false; return; }
              waitForRestart(st.version);
            } catch (e) { say("העדכון נכשל: " + e.message, true); ev.target.disabled = false; }
          } }))));
      } catch (e) { say("הקובץ לא נקרא: " + e.message, true); }
    };
    picker.addEventListener("change", () => choose(picker.files[0]));
    const drop = h("div", { class: "dropzone", tabindex: "0", role: "button", onclick: () => picker.click(),
      onkeydown: (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); picker.click(); } } },
      h("b", { text: "בחר את קובץ העדכון" }), h("span", { class: "muted small", text: "גרור לכאן את קובץ ה-zip שקיבלת, או לחץ לבחירה" }));
    drop.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (ev) => { ev.preventDefault(); drop.classList.remove("over"); choose(ev.dataTransfer.files[0]); });
    const back = st.previous_version ? h("button", { class: "btn sm", text: "חזור לגרסה " + st.previous_version, onclick: async (ev) => {
      if (!confirm("לחזור לגרסה " + st.previous_version + "? ההגדרות וההיסטוריה לא ישתנו.")) return;
      ev.target.disabled = true;
      const res = await api("/api/update/rollback", {});
      if (!res.ok) { say(res.message, true); ev.target.disabled = false; return; }
      waitForRestart(st.version);
    } }) : null;
    return h("div", { class: "card" }, h("h2", { text: "עדכון התוכנה" }),
      h("p", { class: "hint" }, "גרסה מותקנת: ", num(st.version), ". כשיוצאת גרסה חדשה, מקבלים ממני קובץ zip ובוחרים אותו כאן. אין צורך להסיר ולהתקין מחדש."),
      drop, picker, box, h("div", { class: "actions" }, msg, back));
  }
  // 2.115: one file with the state of the app, to send to Claude (user 2026-12-22: "שתהיה לך גישה לאפליקציה")
  function diagCard() {
    const link = exportLink("/api/export.csv?diag=1", "yair-trade-diagnostic.csv", S.state.android ? "צור דוח ושתף" : "צור דוח והורד");
    link.classList.remove("small"); link.classList.add("primary");
    return h("div", { class: "card", "data-help": "diag-report" }, h("h2", { text: "דוח אבחון" }),
      h("p", { class: "hint", text: "קובץ אחד עם מצב התוכנה: הגרסה, ההגדרות והמסננים של הלונג ושל השורט, צירופי המסננים וההחזרות שנעשו מהם, עסקאות הסימולטור, תוצאות ההמלצות מלוח התוצאות ומהמעקב קדימה, תקינות מסד הנתונים והשורות האחרונות ביומן. שולחים אותו בצ'אט, ושם אפשר לבדוק מה קורה באפליקציה וכמה העסקאות שהיא מוצאת שוות." }),
      h("p", { class: "muted small", text: "בלי פרטים אישיים: בלי טוקנים, סיסמאות, מפתחות, כתובות מייל ומספרי טלפון. במקומם כתוב רק אם הם מוגדרים." }),
      h("div", { class: "actions" }, link));
  }
  async function setDemo(on) {
    const settings = clone(S.state.settings);
    settings.demo_mode = on;
    await api("/api/settings", { settings });
    S.sdraft = null;
    await reloadState();
    render();
  }


  // -------------------------------------------------------------------- admin
  async function copyText(text, button) {
    try { await navigator.clipboard.writeText(text); if (button) { const old = button.textContent; button.textContent = "הועתק"; setTimeout(() => { button.textContent = old; }, 1500); } }
    catch (e) { toast("ההעתקה נכשלה. סמן את הטקסט והעתק ידנית.", true); }
  }
  function renderAdmin() {
    const root = $("#tab-admin");
    const lic = (S.state || {}).license || {};
    if (!lic.admin) { root.replaceChildren(h("div", { class: "emptystate" }, h("h2", { text: "הלשונית הזאת זמינה רק בגרסת המנהל" }))); return; }
    const status = (u) => (u.blocked ? ["חסום", "neg"] : u.expires && u.expires < new Date().toISOString().slice(0, 10) ? ["פג תוקף", "neg"] : ["פעיל", ""]);

    // 1. issue a code
    const code = h("input", { type: "text", placeholder: "ABCDE-FGH23", style: "direction:ltr" });
    const user = h("input", { type: "text", placeholder: "למשל: משה כהן" });
    const days = h("select", {}, h("option", { value: "", text: "ללא הגבלה" }), h("option", { value: "30", text: "30 יום" }),
      h("option", { value: "90", text: "90 יום" }), h("option", { value: "365", text: "שנה" }));
    const result = h("div", { class: "issued" });
    const issue = h("div", { class: "card" }, h("h2", { text: "יצירת קוד הפעלה" }),
      h("p", { class: "hint", text: "המשתמש מתקין את גרסת המשתמש ושולח לך את קוד ההתקנה שמופיע אצלו. הזן אותו כאן עם שם משתמש, וקבל קוד הפעלה שמתאים רק לשם הזה ורק למחשב שלו. תוקף קצר מקשה על שימוש לא מורשה, כי בסופו הקוד מפסיק לעבוד עד שתנפיק חדש." }),
      h("div", { class: "fields" }, field("קוד ההתקנה של המשתמש", code), field("שם משתמש", user), field("תוקף", days)),
      h("div", { class: "actions" }, h("button", { class: "btn primary", text: "צור קוד הפעלה", onclick: async () => {
        const res = await api("/api/admin/password", { code: code.value, username: user.value, days: days.value });
        if (!res.ok) { result.replaceChildren(h("span", { class: "msg err", text: res.message })); return; }
        S.state.license.issued = res.issued;
        const box = h("textarea", { readonly: true, rows: 6, style: "direction:ltr;font-family:Consolas,monospace", text: res.token });
        result.replaceChildren(h("div", {}, "קוד ההפעלה עבור ", h("b", { text: res.username }), res.expires ? [", בתוקף עד ", num(fmtDate(res.expires))] : ", ללא הגבלת זמן", ":"),
          box, h("button", { class: "btn sm", text: "העתק", onclick: (ev) => copyText(res.token, ev.target) }));
        renderAdminUsers();
      } }), result));

    // 2. the users
    const usersBox = h("div", { class: "card" });
    const listBox = h("div", {});
    const renderAdminUsers = () => {
      const rows = (S.state.license || {}).issued || [];
      usersBox.replaceChildren(h("h2", { text: "משתמשים" }));
      if (!rows.length) { usersBox.append(h("p", { class: "muted", text: "עדיין לא הונפקו קודים." })); return; }
      const table = h("table", { class: "plain" }, h("thead", {}, h("tr", {}, ["שם", "קוד התקנה", "הונפק", "תוקף", "מצב", ""].map((t) => h("th", { scope: "col", text: t })))));
      const body = h("tbody", {});
      for (const u of rows) {
        const [label, cls] = status(u);
        body.append(h("tr", {}, h("td", {}, h("b", { text: u.username })), h("td", {}, h("span", { class: "ltr", text: u.install_code })),
          h("td", {}, num(fmtDate(u.issued))), h("td", {}, u.expires ? num(fmtDate(u.expires)) : "ללא הגבלה"), h("td", { class: cls, text: label }),
          h("td", {}, h("button", { class: "btn sm", text: "העתק קוד", onclick: (ev) => copyText(u.token, ev.target) }), " ",
            h("button", { class: "btn sm" + (u.blocked ? "" : " danger"), text: u.blocked ? "שחרר" : "חסום", onclick: async () => {
              if (!u.blocked && !confirm("לחסום את " + u.username + "? החסימה תיכנס לתוקף במחשב שלו כשיקבל את רשימת החסימות.")) return;
              const res = await api("/api/admin/block", { id: u.id, blocked: !u.blocked });
              if (!res.ok) { toast(res.message, true); return; }
              S.state.license.issued = res.issued;
              renderAdminUsers();
              showList(res.text);
            } }))));
      }
      table.append(body);
      usersBox.append(table, listBox);
    };
    const showList = (text) => {
      const area = h("textarea", { readonly: true, rows: 3, style: "direction:ltr;font-family:Consolas,monospace", text });
      listBox.replaceChildren(h("h3", { style: "margin-top:14px", text: "רשימת חסימות חתומה" }),
        h("p", { class: "muted small", text: "החסימה נכנסת לתוקף אצל כל משתמש שהרשימה הזאת מגיעה אליו: אוטומטית אם הגדרת כתובת למטה, או אם הדבקת אותה אצלו במסך ההפעלה." }), area,
        h("button", { class: "btn sm", text: "העתק", onclick: (ev) => copyText(text, ev.target) }));
    };
    renderAdminUsers();

    // 3. blocked-list address
    const url = h("input", { type: "text", value: lic.blocked_url || "", placeholder: "https://...", style: "direction:ltr" });
    const net = h("div", { class: "card" }, h("h2", { text: "חסימה אוטומטית דרך כתובת" }),
      h("p", { class: "hint", text: "בלי כתובת, חסימה דורשת שהרשימה תגיע ידנית למחשב של המשתמש, ומשתמש שלא משתף פעולה לא יקבל אותה. כדי שהחסימה תפעל מרחוק, פרסם את רשימת החסימות בקובץ בכתובת קבועה (למשל Gist ב-GitHub, בכתובת raw) והזן אותה כאן. כל עותק מחובר לאינטרנט יבדוק אותה כל כמה שעות. הכתובת נכללת בחבילות שתיצור מעכשיו." }),
      h("div", { class: "fields" }, field("כתובת קובץ החסימות", url)),
      h("div", { class: "actions" },
        h("button", { class: "btn", text: "שמור כתובת", onclick: async () => { const r = await api("/api/admin/blockurl", { url: url.value }); setMsg("url", r.message, !!r.ok); } }),
        h("button", { class: "btn", text: "הצג את הרשימה הנוכחית", onclick: async () => { const r = await api("/api/admin/blocklist", {}); if (r.ok) showList(r.text); } }), msgSlot("url")));

    // 4. packages
    const pack = (kind) => async () => {
      const res = await api("/api/admin/package", { kind });
      setMsg("package", res.message, !!res.ok);
      if (res.ok) { const a = h("a", { href: "/api/admin/download?kind=" + kind, text: "הורד את הקובץ", download: "" }); document.body.append(a); a.click(); a.remove(); }
    };
    const packs = h("div", { class: "card" }, h("h2", { text: "קבצים להפצה" }),
      h("p", { class: "hint", text: "גרסת המשתמש מכילה רק מפתח ציבורי: היא יכולה לבדוק קוד אבל לא ליצור אחד, ואין בה לשונית ניהול. גרסת המנהל כוללת את המפתח הפרטי ומיועדת למחשב נוסף שלך בלבד. אל תיתן אותה לאף אחד." }),
      h("div", { class: "actions" }, h("button", { class: "btn primary", text: "צור גרסת משתמש", onclick: pack("user") }),
        h("button", { class: "btn", text: "צור גרסת מנהל (למחשב שלי בלבד)", onclick: pack("admin") }), msgSlot("package")));

    // 5. keys
    const keys = h("div", { class: "card" }, h("h2", { text: "מפתחות" }),
      h("p", { class: "hint" }, "טביעת האצבע של המפתח הציבורי: ", h("b", { class: "code ltr", text: lic.fingerprint || "" }), ". המפתח הפרטי נמצא בקובץ admin/private.key. גבה אותו במקום בטוח: בלעדיו לא תוכל להנפיק קודים, ומי שמקבל אותו יכול להנפיק קודים במקומך."),
      h("div", { class: "actions" }, h("button", { class: "btn danger", text: "צור מפתחות חדשים (מבטל את כל הקודים)", onclick: async () => {
        if (!confirm("זה מבטל את כל קודי ההפעלה שהונפקו, וכל המשתמשים ידרשו קוד חדש מגרסה חדשה של חבילת המשתמש. להמשיך?")) return;
        const res = await api("/api/admin/rotate", { confirm: true });
        if (res.ok) { S.state.license = res.license; toast(res.message); renderAdmin(); } else toast(res.message, true);
      } })));
    root.replaceChildren(accessAdminCard(), issue, usersBox, net, packs, keys);
  }

  // 2.66: who may use the Android app - Google accounts the administrator approves (scanner/access.py). The list is
  // signed with the administrator's key and published as one public file; it holds no e-mail, only a hash of each.
  function accessAdminCard() {
    const box = h("div", { class: "card access-admin" });
    const draw = (view) => {
      if (view && S.state.security) S.state.security.admin = view;
      view = view || (S.state.security || {}).admin || { users: [], config: {} };
      const cfg = view.config || {};
      const email = h("input", { type: "email", autocomplete: "off", placeholder: "name@gmail.com", style: "direction:ltr" });
      const until = h("input", { type: "date" });
      const shots = h("input", { type: "checkbox" });
      const note = h("input", { type: "text", autocomplete: "off", placeholder: "למשל: אחי" });
      const after = (res) => { toast(res.message, !res.ok); if (res.ok && res.access_admin) draw(res.access_admin); };
      const approve = async () => after(await api("/api/access/approve", { email: email.value, until: until.value, shots: shots.checked, note: note.value }));
      const users = view.users || [];
      const table = users.length ? h("table", { class: "plain" },
        h("thead", {}, h("tr", {}, ["חשבון", "עד", "צילומי מסך", "הערה", "אושר", ""].map((t) => h("th", { scope: "col", text: t })))),
        h("tbody", {}, users.map((u) => h("tr", {},
          h("td", {}, h("b", { class: "ltr", text: u.email })),
          h("td", {}, u.until ? num(fmtDate(u.until)) : "ללא הגבלה"),
          h("td", { text: u.shots ? "מותרים" : "חסומים" }),
          h("td", { text: u.note || "" }),
          h("td", {}, num(fmtDate(u.added))),
          h("td", {},
            h("button", { class: "btn sm", type: "button", text: "ערוך", onclick: () => {
              email.value = u.email; until.value = u.until || ""; shots.checked = !!u.shots; note.value = u.note || "";
              email.scrollIntoView({ block: "center" });
            } }), " ",
            h("button", { class: "btn sm danger", type: "button", text: "בטל גישה", onclick: async () => {
              if (!confirm("לבטל את הגישה של " + u.email + "? האפליקציה שלו תינעל כשתבדוק את הרשימה (בפתיחה, או תוך רבע שעה).")) return;
              after(await api("/api/access/revoke", { email: u.email }));
            } })))))) : h("p", { class: "muted", text: "עדיין לא אושר אף חשבון. אשר קודם את החשבון שלך." });
      const repo = h("input", { type: "text", value: cfg.repo || "", placeholder: "שם-המשתמש/yairtrade-access", style: "direction:ltr" });
      const branch = h("input", { type: "text", value: cfg.branch || "main", style: "direction:ltr" });
      const path = h("input", { type: "text", value: cfg.path || "access.json", style: "direction:ltr" });
      const client = h("input", { type: "text", value: cfg.client_id || "", placeholder: "....apps.googleusercontent.com", style: "direction:ltr" });
      const minApp = h("input", { type: "number", min: 0, value: cfg.min_app || 0 });
      const grace = h("input", { type: "number", min: 1, max: 365, value: cfg.grace_days || 14 });
      const contact = h("input", { type: "text", value: cfg.contact || "", placeholder: "למשל: וואטסאפ של המנהל" });
      const saveCfg = async () => after(await api("/api/access/config", { repo: repo.value, branch: branch.value, path: path.value,
        client_id: client.value, min_app: minApp.value, grace_days: grace.value, contact: contact.value }));
      const props = "GOOGLE_WEB_CLIENT_ID=" + (cfg.client_id || "") + "\nACCESS_URL=" + (view.url || "") + "\n";
      box.replaceChildren(
        h("h2", { text: "האפליקציה בטלפון: מי מורשה להיכנס (Google)" }),
        h("p", { class: "hint", text: "משתמש מתחבר באפליקציה עם חשבון Google ומחכה. כאן מאשרים את כתובת המייל שלו, ו\"אשר\" מפרסם את הרשימה מיד. האפליקציה שלו קוראת אותה בפתיחה (ולכל היותר פעם ברבע שעה) ונפתחת. ביטול גישה מגיע באותה דרך. הרשימה חתומה במפתח שלך, כך שאף אחד אחר לא יכול להוסיף לה חשבון, ואין בה כתובות מייל: רק קוד מגובב של כל כתובת." }),
        h("h3", { text: "אישור חשבון" }),
        h("div", { class: "fields" }, field("כתובת המייל (Google)", email), field("עד תאריך (ריק: ללא הגבלה)", until), field("הערה (רק אצלך)", note),
          h("label", { class: "chk" }, shots, "לאפשר לו צילומי מסך")),
        h("div", { class: "actions" }, h("button", { class: "btn primary", type: "button", text: "אשר ופרסם", onclick: approve })),
        h("h3", { text: "חשבונות מאושרים" + (view.revoked ? " (וגם " + view.revoked + " שבוטלו)" : "") }), table,
        h("h3", { text: "פרסום הרשימה" }),
        h("p", { class: "hint", text: "הרשימה נשמרת כקובץ במאגר ציבורי ב-GitHub (מאגר נפרד, Public, למשל yairtrade-access). צריך גם טוקן מסוג Fine-grained, עם גישה רק למאגר הזה והרשאה Contents: Read and write." }),
        h("div", { class: "fields" }, field("המאגר הציבורי (owner/name)", repo), field("ענף", branch), field("שם הקובץ", path),
          field("מזהה הלקוח של Google (Web client ID)", client, "רק כדי להראות כאן את השורות לבניית האפליקציה."),
          field("גרסת האפליקציה המינימלית (0: כל גרסה)", minApp, "מספר הבנייה של האפליקציה. גרסה ישנה ממנו לא תיפתח."),
          field("כמה ימים אפשר בלי אינטרנט", grace),
          field("פרטי קשר שיוצגו למי שממתין", contact, "שים לב: הרשימה ציבורית. כתוב כאן רק מה שמותר לכולם לראות.")),
        h("div", { class: "actions" }, h("button", { class: "btn", type: "button", text: "שמור", onclick: saveCfg })),
        secretField("access_github_token", "טוקן לפרסום (GitHub)", "נשמר רק במחשב הזה.", () => draw()),
        h("div", { class: "actions" },
          h("button", { class: "btn primary", type: "button", text: "פרסם עכשיו", onclick: async () => after(await api("/api/access/publish", {})) }),
          h("span", { class: "muted small", text: view.published ? "פורסם לאחרונה: " + fmtDate(view.published) + " " + String(view.published).slice(11, 16) + " (מספר " + view.serial + ")" : "עדיין לא פורסם." })),
        view.url ? h("div", { class: "acc-props" },
          h("h3", { text: "לבניית האפליקציה" }),
          h("p", { class: "hint", text: "במאגר הענן (הפרטי) של האפליקציה, בתיקייה הראשית: קובץ בשם app-access.properties עם שתי השורות האלה. אחריו בונים את האפליקציה מחדש (Actions ← Build Android app ← Run workflow), ומהבנייה הזו האפליקציה דורשת כניסה." }),
          h("textarea", { readonly: true, rows: 2, style: "direction:ltr;font-family:Consolas,monospace", text: props }),
          h("button", { class: "btn sm", type: "button", text: "העתק", onclick: (ev) => copyText(props, ev.target) })) : "");
    };
    draw();
    return box;
  }

  // --------------------------------------------------------------- scan, tabs
  const OPTIONAL_TABS = [["similar", "גרף דומה"], ["news", "חדשות טובות"], ["backtest", "מעבדת פריצות"]];
  function tabShown(t, settings) {
    const st = settings || (S.state || {}).settings || {};
    if (t === "backtest" && st.strategy === "breakout") return true;
    const off = (st.ui || {}).tabs_off;
    return !(Array.isArray(off) ? off : ["similar", "news", "backtest"]).includes(t);
  }
  function updateTop() {
    const st = S.state;
    alertsBadge(((st || {}).scan || {}).alerts_unread || 0);
    const adminTab = document.querySelector('.tabs button[data-tab="admin"]');
    if (adminTab) adminTab.hidden = !((st.license || {}).admin);
    // 2.40: three tabs hidden unless the person shows them again (Settings -> General); the breakout lab also
    // shows whenever the breakout strategy is the one on
    for (const t of OPTIONAL_TABS.map((x) => x[0])) {
      const b = document.querySelector('.tabs button[data-tab="' + t + '"]');
      if (b) b.hidden = !tabShown(t);
    }
    if (OPTIONAL_TABS.some((x) => x[0] === S.tab) && !tabShown(S.tab)) setTimeout(() => showTab("results"), 0);
    const p = (st.scan || {}).progress || {};
    S.scanning = !!p.running;
    $("#scan-btn").disabled = S.scanning || S.gone;
    $("#scan-cancel").hidden = !S.scanning;
    $("#scan-cancel").disabled = !!p.cancelling;
    $("#scan-cancel").textContent = p.cancelling ? "מבטל..." : "בטל סריקה";
    $("#scan-btn").textContent = S.scanning ? "סורק..." : "סרוק עכשיו";
    $("#progress").hidden = !S.scanning;
    if (S.scanning) {
      $("#progress-text").textContent = p.text || "סורק";
      $("#progress-count").textContent = p.total ? fmtNum(p.done) + " / " + fmtNum(p.total) : "";
      const stageBase = { prices: 0, evaluate: 0.8, fundamentals: 0.85, done: 1 }[p.stage] || 0;
      const stageSpan = { prices: 0.8, evaluate: 0.05, fundamentals: 0.15 }[p.stage] || 0;
      const frac = stageBase + stageSpan * (p.total ? p.done / p.total : 0);
      $("#progress-fill").style.width = Math.round(frac * 100) + "%";
    }
    const when = $("#scan-when");
    const latest = S.latestStamp;
    when.textContent = latest ? "סריקה אחרונה: " + fmtStamp(latest) : "";
  }
  async function startScan(trigger) {
    try {
      const res = await api("/api/scan", { trigger });
      if (!res.ok) { toast(res.message, true); return; }
      S.state.scan.progress = { running: true, text: "מתחיל סריקה", done: 0, total: 0, stage: "start" };
      S.viewing = null;
      updateTop();
      if (S.tab === "results") renderResults();
    } catch (e) { toast("הסריקה לא התחילה: " + e.message, true); }
  }
  async function reloadState() {
    S.state = await api("/api/state");
    S.lastSeq = S.state.scan.seq;
  }
  async function reloadRun() {
    const data = await api("/api/run");
    S.run = data.run;
    S.latestStamp = data.run ? data.run.finished_at || data.run.started_at : null;
  }
  // ---------------------------------------------------------------- 2.76: the alerts board
  // User 2026-12-14: "a board where all the alerts about the stocks' moves appear - so even if I removed the
  // notification from the phone's banner, I can open the app and see exactly which stock reached the alert's trigger
  // and what happened there".
  function alertsBadge(n) {
    const b = $("#alerts-badge");
    if (!b) return;
    if (n === undefined) n = ((S.state || {}).scan || {}).alerts_unread || 0;
    b.hidden = !n;
    b.textContent = n > 99 ? "99+" : String(n || "");
  }
  const ALERT_ICON = { hot: "🔥", price: "🎯", news: "📰", trade: "📈", drop: "📉", sim: "🧪", win: "🏆", improve: "💡", alert: "🔔", summary: "📋", forward: "🔭", weekly: "🗓", daily: "📅", app: "⬇" };
  function alertWhen(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleDateString("he-IL", { day: "2-digit", month: "2-digit" }) + " " + d.toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" });
    } catch (e) { return iso || ""; }
  }
  function alertDay(iso) {
    try {
      const d = new Date(iso), t = new Date();
      const k = (x) => x.toDateString();
      if (k(d) === k(t)) return "היום";
      const y = new Date(t); y.setDate(t.getDate() - 1);
      if (k(d) === k(y)) return "אתמול";
      return d.toLocaleDateString("he-IL", { weekday: "long", day: "numeric", month: "numeric" });
    } catch (e) { return ""; }
  }
  function alertSince() {
    for (const el of document.querySelectorAll("#tab-alerts [data-since]")) {
      const q = liveSeed(el.dataset.since), then = Number(el.dataset.price);
      if (!q || !q.price || !then) continue;
      const pct = (q.price / then - 1) * 100;
      el.replaceChildren(h("span", { class: "muted", text: "מאז ההתראה: " }), num(fmtSigned(pct, 1), pct > 0 ? "up" : pct < 0 ? "neg" : ""));
    }
  }
  // 2.85, user 2026-12-17 (a voice call): "split the alerts like the results - hot trades in their own tab and the
  // others too - with how many alerts there are and how many I haven't read, the unread ones marked; and split by
  // long and short as well". Each alert is read on its own: a tap on it, or "mark these as read".
  const ALERT_GROUPS = [
    ["all", "הכל", "🔔", null],
    ["hot", "עסקאות חמות", "🔥", ["hot"]],
    ["trade", "עסקאות מתהוות", "📈", ["trade"]],
    ["price", "רמות מחיר", "🎯", ["price", "drop"]],
    ["sim", "סימולטור", "🧪", ["sim", "win", "improve"]],
    ["daily", "סיכום יומי", "📅", ["daily"]],
    ["news", "חדשות", "📰", ["news"]],
    ["general", "סיכומים ועדכונים", "📋", ["summary", "forward", "weekly", "app", "alert"]]];
  const ALERT_GROUP_SAY = {
    all: "כל ההתראות מכל הסוגים, לפי הזמן, החדשה למעלה.",
    hot: "עסקאות חמות 🔥: העסקה הכי טובה של האסטרטגיה, או עסקה עם ציון כולל מעל הסף שבחרת. על כל אחת נשלחת התראה בטלפון ונשמע צלצול.",
    trade: "עסקאות מתהוות: מניות שאחד המנועים מצא במהלך יום המסחר, לפני הסגירה. לא כל אחת תהיה עסקה בסוף היום.",
    price: "רמות מחיר: מניה מרשימת המעקב שעלתה מעל רמה או ירדה מתחת לרמה שקבעת לה, וירידות חדות.",
    sim: "סימולטור: עסקה בסימולטור שנפתחה, נסגרה, הגיעה לסטופ או ליעד, או שצריך למכור אותה מחר בפתיחה.",
    news: "חדשות: ידיעה חדשה על מניה שנמצאת ברשימות שלך.",
    general: "סיכומים ועדכונים: סיכום הסריקה, המעקב קדימה, הסיכום השבועי ועדכוני האפליקציה. לא קשורים למניה אחת.",
    daily: "סיכום יומי: בכל יום מסחר מ-23:45, מה קרה בסימולטור (מה נכנס, מה יצא, מה עבד ומה לא, מה פתוח) והסריקה של היום. כל יום נשמר כאן שנה אחורה." };
  // 2.101, user 2026-12-18: "a daily summary at the close of trading, 23:45, a notification plus its content in the
  // app, in a tab of its own called daily summary, where every day's summary stays: what happened that day in the
  // simulator, which trades went in, which went out, what worked, what did not; and more from the daily scan".
  function dailyBoard() {
    const box = h("div", { class: "dailyboard", "data-help": "daily-summary" }, h("div", { class: "card" }, h("p", { class: "muted", text: "טוען את הסיכומים..." })));
    const draw = (items) => {
      const make = h("button", { type: "button", class: "btn small", text: "הכן את הסיכום של היום עכשיו", "data-help": "daily-summary",
        onclick: async (ev) => {
          ev.currentTarget.disabled = true;
          try { const res = await api("/api/daily/make", {}); if (res && res.ok) { toast(res.message); draw(res.items || []); } else toast((res && res.message) || "הסיכום לא הוכן.", true); }
          catch (e) { toast("הסיכום לא הוכן. " + (e.message || ""), true); }
        } });
      const top = h("div", { class: "card" },
        h("h2", { text: "📅 סיכום יומי" }),
        h("p", { class: "hint", text: "בכל יום מסחר (שני עד שישי) מ-23:45, אחרי הסגירה בוול סטריט: התראה לטלפון, והסיכום המלא כאן. כל יום נשמר שנה אחורה. אם הסריקה היומית רצה באותה שעה, הסיכום מגיע מיד אחריה." }),
        h("div", { class: "actions" }, make));
      const cards = items.map((s, k) => {
        const det = h("details", { class: "card dailycard", open: k === 0 ? true : null },
          h("summary", {}, h("b", { text: s.title || s.day }), h("div", { class: "muted small", text: "בסימולטור: " + (s.short || "") })),
          ...(s.sections || []).map(([title, lines]) => h("div", { class: "dailysec" }, h("h3", { text: title }),
            h("ul", {}, ...(lines || []).map((l) => h("li", { class: /^✓/.test(l) ? "up" : /^✗/.test(l) ? "neg" : "", text: l }))))));
        return det;
      });
      box.replaceChildren(top, ...(cards.length ? cards : [h("div", { class: "card empty" }, h("p", { text: "עוד אין סיכומים. הסיכום הראשון יגיע הערב ב-23:45, או בכפתור למעלה." }))]));
    };
    api("/api/daily").then((res) => draw((res && res.items) || [])).catch((e) => box.replaceChildren(h("div", { class: "banner error" }, h("span", { text: "טעינת הסיכומים נכשלה: " + e.message }))));
    return box;
  }
  function alertGroupOf(it) {
    for (const [k, _t, _i, kinds] of ALERT_GROUPS) if (kinds && kinds.includes(it.kind)) return k;
    return "general";
  }
  // 2.100, user 2026-12-17 (voice, an ALHC short at its stop, -4.7%, under a green test tube): the simulator's
  // closed trade is told plainly. The words say "stop loss" / "take profit" (alerts written before 2.100 are read
  // the same way), and the test tube sits on green for a trade closed in profit, on red for one closed in a loss.
  function simWords(it) {
    const t = String(it.text || "");
    if (it.kind !== "sim") return t;
    return t.replace(/הגיעה לסטופ(?! לוס)/g, "הגיעה לסטופ לוס").replace(/הגיעה ליעד/g, "הגיעה לטייק פרופיט");
  }
  function simResultOf(it) {
    if (it.kind === "win") return "win";
    if (it.kind !== "sim") return null;
    const m = /([+-]\d+(?:\.\d+)?)%\s*$/.exec(String(it.text || "").replace(/\*/g, "").trim());
    if (!m) return null;
    const v = Number(m[1]);
    return v > 0 ? "win" : v < 0 ? "loss" : null;
  }
  function alertSideOf(it) {
    if (it.side === "long" || it.side === "short") return it.side;
    if (["hot", "trade", "sim", "win"].includes(it.kind)) return /שורט/.test((it.trigger || "") + " " + (it.text || "")) ? "short" : "long";
    return null;                                 // a price level, news, a summary: neither long nor short
  }
  // 2.90, user 2026-12-17 (a voice call): a stock in an alert, and the hot trades above all, gets the same card as in
  // the scan's results: the chart, the plan with "open in the simulator", TradingView, TipRanks and the other sites,
  // and the same facts. The card is the results' own, of the stock's row in the last scan (the alert's side and
  // engine first). A stock that is not in the last scan gets the chart, the links and a manual trade.
  function alertRowOf(it) {
    const sym = String(it.symbol || "").toUpperCase();
    const rows = ((S.run || {}).results || []).filter((x) => String(x.symbol || "").toUpperCase() === sym);
    if (!rows.length) return null;
    const sd = alertSideOf(it), eng = it.engine;
    const fit = (x) => (sd && x.group === sd ? 8 : 0) + (eng && x.group && x.group !== "formula" && engineOf(x) === eng ? 4 : 0)
      + (x.group === "formula" ? 0 : 2) + (x.plan ? 1 : 0);
    return rows.slice().sort((a, b) => fit(b) - fit(a) || ((b.overall || {}).score || 0) - ((a.overall || {}).score || 0))[0];
  }
  function alertCard(it, mk) {
    const r = alertRowOf(it);
    const asOf = ((S.run || {}).summary || {}).as_of;
    const from = h("p", { class: "muted small", text: r ? "הכרטיס מהסריקה האחרונה" + (asOf ? " (" + fmtDate(asOf) + ")" : "") + ", כמו בלשונית תוצאות."
      : "המניה לא נמצאת בתוצאות של הסריקה האחרונה, ולכן אין כאן תוכנית עסקה מהסריקה. הגרף, הקישורים ועסקה ידנית בסימולטור זמינים." });
    if (r && r.group === "formula") return h("div", { class: "alertcard" }, from, fmDetail(r));
    if (r && r.group) return h("div", { class: "alertcard" }, from, pbDetail(r));
    if (r && r.filters) return h("div", { class: "alertcard" }, from, detail(r));
    const ref = { symbol: it.symbol, market: mk, name: it.name || "", last_close: it.price };
    const holder = h("div", {});
    holder.append(h("button", { class: "btn small", type: "button", text: "עסקה ידנית בסימולטור", onclick: (ev) => { ev.stopPropagation();
      holder.replaceChildren(manualForm({ symbol: it.symbol, name: "", market: mk, close: it.price, side: alertSideOf(it) === "short" ? "short" : "long" },
        () => holder.replaceChildren(h("p", { class: "hint", text: "העסקה נפתחה. אפשר לעקוב אחריה בלשונית סימולטור." })))); } }));
    return h("div", { class: "alertcard" }, from, h("div", { class: "pbdetail" },
      liveLine(it.symbol, mk, it.price ? { price: it.price } : null, alertSideOf(it)),
      chartPanel(ref, { compact: true }),
      h("div", { class: "tvbar" }, h("a", { class: "btn primary tvbtn", href: tvLink(ref), target: "_blank", rel: "noopener", text: "TradingView" }), ...researchButtons(ref)),
      holder));
  }
  async function renderAlerts() {
    const root = $("#tab-alerts");
    let data;
    try { data = await api("/api/alerts"); } catch (e) { root.replaceChildren(h("div", { class: "banner error" }, h("span", { text: "טעינת ההתראות נכשלה: " + e.message }))); return; }
    if (S.tab !== "alerts") return;
    const labels = data.labels || {};
    const seenUpTo = data.seen || 0;
    const read = new Set(data.read || []);
    const unreadOf = (it) => it.kind !== "alert" && it.id > seenUpTo && !read.has(it.id);
    const g = ALERT_GROUPS.some((x) => x[0] === S.alertsGroup) ? S.alertsGroup : "all";
    const side = ["long", "short"].includes(S.alertsSide) ? S.alertsSide : "both";
    const q = (S.alertsQ || "").trim().toUpperCase();
    // the phone's whole message is shown once, by its parts (each stock its own item); the whole stays under "summaries"
    const all = (data.items || []).filter((x) => !(x.kind === "alert" && x.quiet && !x.symbol));
    const inGroup = (it, k) => k === "all" || alertGroupOf(it) === k;
    const inSide = (it) => side === "both" || alertSideOf(it) === side;
    const count = (k) => { const xs = all.filter((x) => inGroup(x, k) && inSide(x)); return [xs.length, xs.filter(unreadOf).length]; };
    const groupTabs = h("div", { class: "alerttabs", role: "tablist", "aria-label": "סוגי התראות" }, ...ALERT_GROUPS.map(([k, t, ic]) => {
      const [n, u] = count(k);
      return h("button", { type: "button", role: "tab", class: (k === g ? "on" : "") + (u ? " has-unread" : ""), "aria-selected": k === g ? "true" : "false",
        "data-help": "alerts-tabs", "data-say": t + ": " + n + " התראות" + (u ? ", מתוכן " + u + " שלא נקראו." : ", כולן נקראו.") + " " + ALERT_GROUP_SAY[k],
        onclick: () => { S.alertsGroup = k; renderAlerts(); } },
        h("span", { class: "at-name", text: ic + " " + t }),
        h("span", { class: "at-count num", text: String(n) }),
        u ? h("span", { class: "at-unread num", text: u + " חדשות" }) : null);
    }));
    const sideCount = (sd) => all.filter((x) => inGroup(x, g) && (sd === "both" || alertSideOf(x) === sd));
    const sideSeg = h("div", { class: "gseg alertside", role: "group", "aria-label": "לונג או שורט", "data-help": "alerts-side",
      "data-say": "לונג או שורט: מציג רק התראות על עסקאות קנייה (לונג) או מכירה בחסר (שורט). עסקאות חמות, מתהוות וסימולטור מתחלקות כך. רמות מחיר, חדשות וסיכומים לא שייכים לצד, ולכן הם מופיעים רק ב\"הכל\"." },
      ...[["both", "הכל"], ["long", "לונג"], ["short", "שורט"]].map(([k, t]) => {
        const xs = sideCount(k), u = xs.filter(unreadOf).length;
        // 2.91, user 2026-12-17 (a screenshot): on a narrow phone the three counts did not fit one row and ran over each other.
        // The count is a second, smaller line under the word.
        return h("button", { type: "button", class: side === k ? "on" : "", "aria-pressed": side === k ? "true" : "false",
          onclick: () => { S.alertsSide = k; renderAlerts(); } },
          h("span", { class: "as-t", text: t }), h("span", { class: "as-n num", text: " (" + xs.length + (u ? " · " + u + " חדשות" : "") + ")" }));
      }));
    const search = h("input", { type: "search", placeholder: "חיפוש מניה", value: S.alertsQ || "", "aria-label": "חיפוש מניה בהתראות" });
    search.addEventListener("input", () => { S.alertsQ = search.value; clearTimeout(S.alertsQT); S.alertsQT = setTimeout(renderAlerts, 300); });
    const shown = all.filter((x) => inGroup(x, g) && inSide(x))
      .filter((x) => !q || String(x.symbol || "").toUpperCase().includes(q) || String(x.text || "").toUpperCase().includes(q));
    const unreadShown = shown.filter(unreadOf);
    const totalUnread = all.filter(unreadOf).length;
    const markBtn = unreadShown.length ? h("button", { type: "button", class: "btn small", "data-help": "alerts-read",
      "data-say": "מסמן כנקראו את " + unreadShown.length + " ההתראות החדשות שמוצגות עכשיו, בלשונית ובצד שבחרת. התראות בלשוניות אחרות נשארות חדשות.",
      text: "✓ סמן " + unreadShown.length + " כנקראו", onclick: () => alertsRead(unreadShown.map((x) => x.id)) }) : null;
    const head = h("div", { class: "card" }, helpOn(h("h2", { text: "התראות" }), "alerts-board"),
      h("p", { class: "hint", text: "כל ההתראות שהתוכנה שלחה לטלפון נשמרות כאן, גם אם מחקת אותן מהבאנר של הטלפון, 90 יום אחורה. בחר סוג, ואם רוצים גם לונג או שורט. התראה שעוד לא קראת מסומנת בנקודה ובמסגרת. מספיק שהיא עברה על המסך, גם רק בגלילה, והיא מסומנת כנקראה." }),
      h("p", { class: "small alertsum", "data-help": "alerts-read", "data-say": "סך הכל " + all.length + " התראות, ומתוכן " + totalUnread + " שעוד לא נקראו. אותו מספר מופיע ליד הלשונית התראות בראש המסך." },
        h("b", { text: "סך הכל: " }), num(String(all.length)), " התראות", totalUnread ? [", ", h("b", { class: "unread-n", text: totalUnread + " לא נקראו" })] : ", כולן נקראו"),
      groupTabs,
      g === "daily" ? null : h("div", { class: "actions alertactions" }, sideSeg, search, markBtn));   // 2.101: a summary has no side or stock
    const parts = [head];
    if (g === "daily") {                      // 2.101: the kept summaries themselves, not only their notifications
      parts.push(dailyBoard());
      root.replaceChildren(...parts);
      alertsBadge(totalUnread);
      const fresh = all.filter((x) => inGroup(x, "daily") && unreadOf(x)).map((x) => x.id);
      if (fresh.length) api("/api/alerts/read", { ids: fresh }).then((r) => { alertsBadge((r && r.unread) || 0); if (S.state && S.state.scan) S.state.scan.alerts_unread = (r && r.unread) || 0; }).catch(() => {});
      return;
    }
    if (!shown.length) {
      parts.push(h("div", { class: "card empty" }, h("p", { text: q ? "אין התראות שמתאימות לחיפוש." : all.length ? "אין התראות כאן" + (side !== "both" ? " ב" + (side === "long" ? "לונג" : "שורט") : "") + "." : "עוד אין התראות. התראות נוצרות כשהן מופעלות בהגדרות (התראות במהלך היום, רמות מחיר ברשימת המעקב, הסימולטור), וגם אחרי כל סריקה עם תוצאות." })));
      root.replaceChildren(...parts);
      alertsBadge(totalUnread);
      return;
    }
    let day = null, list = null;
    if (S.alertsIO) S.alertsIO.disconnect();       // the items drawn before are gone; the new ones are watched below
    S.alertOpen = S.alertOpen || new Set();
    S.alertShut = S.alertShut || new Set();
    const firstHot = new Set();
    for (const it of shown) {
      const d = alertDay(it.at);
      if (d !== day) { day = d; list = h("div", { class: "alertlist" }); parts.push(h("div", { class: "alertday" }, h("h3", { text: d }), list)); }
      const fresh = unreadOf(it);
      const kind = it.very ? "עסקה חמה מאוד" : labels[it.kind] || it.kind;      // 2.103
      const sd = alertSideOf(it);
      const mk = it.market || (it.symbol ? marketOf(it.symbol) : "US");
      // the full card: open by itself on the newest alert of a stock that is a hot trade in the last scan
      const row = it.symbol ? alertRowOf(it) : null;
      const autoOpen = it.kind === "hot" && row && row.hot && !firstHot.has(String(it.symbol).toUpperCase());
      if (it.kind === "hot" && it.symbol) firstHot.add(String(it.symbol).toUpperCase());
      const isOpen = it.symbol && (S.alertOpen.has(it.id) || (autoOpen && !S.alertShut.has(it.id)));
      const cardBox = h("div", { class: "alertcardbox" });
      const cardBtn = it.symbol ? h("button", { type: "button", class: "btn small" + (it.kind === "hot" ? " primary" : ""), "aria-expanded": isOpen ? "true" : "false",
        "data-help": "alerts-card", "data-say": "כרטיס המניה המלא, כמו בתוצאות הסריקה: גרף, תוכנית העסקה עם פתיחה בסימולטור, קישורים ל-TradingView, TipRanks ואתרים נוספים, והנתונים של המניה.",
        text: isOpen ? "▴ הסתר כרטיס" : "▾ כרטיס מלא", onclick: (ev) => {
          ev.stopPropagation();
          const open = !cardBox.firstChild;
          if (open) { S.alertOpen.add(it.id); S.alertShut.delete(it.id); cardBox.replaceChildren(alertCard(it, mk)); }
          else { S.alertOpen.delete(it.id); S.alertShut.add(it.id); cardBox.replaceChildren(); }
          ev.currentTarget.textContent = open ? "▴ הסתר כרטיס" : "▾ כרטיס מלא";
          ev.currentTarget.setAttribute("aria-expanded", open ? "true" : "false");
        } }) : null;
      if (isOpen) cardBox.append(alertCard(it, mk));
      const body = h("div", { class: "alertbody" },
        h("div", { class: "alerttop" },
          fresh ? h("span", { class: "unread-dot", role: "img", "aria-label": "לא נקראה", title: "לא נקראה" }) : null,
          h("span", { class: "alerticon" + (simResultOf(it) ? " res-" + simResultOf(it) : ""), "aria-hidden": "true", text: ALERT_ICON[it.kind] || (it.kind === "hot" ? "🔥" : "🔔") }),
          simResultOf(it) ? h("span", { class: "chip " + (simResultOf(it) === "win" ? "up" : "neg"), text: simResultOf(it) === "win" ? "נסגרה ברווח" : "נסגרה בהפסד" }) : null,
          it.symbol ? h("button", { type: "button", class: "linkbtn ltr alertsym", text: shownSymbol({ symbol: it.symbol, market: mk }), onclick: () => openStock(it.symbol) }) : h("b", { text: kind }),
          it.symbol ? h("span", { class: "chip", text: kind }) : null,
          sd ? h("span", { class: "chip side-chip " + sd, text: sd === "long" ? "לונג" : "שורט" }) : null,
          it.kind === "price" && it.sound ? h("span", { class: "chip", text: "🔔 עם צליל", "data-help": "alert-sound" }) : null,
          fresh ? h("span", { class: "chip up newchip", text: "חדש" }) : null,
          h("span", { class: "muted small alertwhen num", text: alertWhen(it.at) })),
        it.symbol ? stockMeta(it, "block") : null,
        it.trigger ? h("div", { class: "alerttrigger" }, h("b", { text: "מה הפעיל: " }), it.trigger) : null,
        h("div", { class: "alerttext small", text: simWords(it).replace(/\*/g, "") }),
        it.symbol ? h("div", { class: "alertprices small" },
          it.price ? h("span", {}, h("span", { class: "muted", text: "מחיר בהתראה: " }), num(fmtPrice(it.price, mk))) : null,
          it.level ? h("span", {}, h("span", { class: "muted", text: "הרמה: " }), num(fmtPrice(it.level, mk))) : null,
          it.change_pct !== undefined ? h("span", {}, h("span", { class: "muted", text: "שינוי ביום: " }), num(fmtSigned(it.change_pct, 1), (it.change_pct < 0) !== (alertSideOf(it) === "short") ? "neg" : "up")) : null,
          liveLine(it.symbol, mk, it.price ? { price: it.price } : null, alertSideOf(it)),
          it.price ? h("span", { "data-since": it.symbol, "data-price": String(it.price) }) : null) : null,
        it.symbol ? h("div", { class: "actions" }, cardBtn,
          h("button", { type: "button", class: "btn small", text: "פתח את המניה", onclick: () => openStock(it.symbol) }),
          h("button", { type: "button", class: "btn small", text: "גרף", onclick: () => openExplorer({ symbol: it.symbol, market: mk, name: "" }) })) : null,
        cardBox);
      const item = h("div", { class: "alertitem" + (fresh ? " fresh" : "") + (it.symbol ? "" : " general") + (it.kind === "hot" ? " hot" : "") }, body);
      if (fresh) {
        item.addEventListener("click", () => { if (item.classList.contains("fresh")) alertsRead([it.id], item); });
        item.dataset.alertId = String(it.id);
        alertsWatch(item);
      }
      list.append(item);
    }
    const y = window.scrollY;
    root.replaceChildren(...parts);
    if (y) window.scrollTo(0, y);
    alertsBadge(totalUnread);
    setTimeout(alertSince, 1500);
    clearInterval(S.alertsTimer);
    S.alertsTimer = setInterval(() => { if (S.tab !== "alerts") { clearInterval(S.alertsTimer); return; } if (!document.hidden) alertSince(); }, 20000);
  }
  // 2.102, user 2026-12-18: an alert counts as read once it has been on the screen, even only scrolled past,
  // without tapping it. The ids go to the app together, and the counts on the tiles are drawn again once the
  // scrolling stops.
  // 2.103, user 2026-12-18 (a screen recording: 22 hot trades, scrolled to the end, still 22 new): a hot trade's
  // alert opens with its full card, many screens tall, and "half of it in view" never came. Now an alert counts
  // as seen when any part of it crosses the middle of the screen (a thin band there), or when it is whole on the
  // screen (the last ones, which cannot reach the middle) - whatever its height.
  const SEEN_MS = 80;
  function alertsUnmark(el) {
    el.classList.remove("fresh");
    for (const x of el.querySelectorAll(".unread-dot, .newchip")) x.remove();
  }
  function alertsSeenCheck(el) {
    const enough = el._inBand || el._whole;
    if (enough && !el._seenT) el._seenT = setTimeout(() => { el._seenT = null; alertsSeenOne(el); }, SEEN_MS);
    else if (!enough && el._seenT) { clearTimeout(el._seenT); el._seenT = null; }
  }
  function alertsWatch(el) {
    if (!("IntersectionObserver" in window)) return;
    if (!S.alertsIO) {
      S.alertsSeen = new Map();
      const band = new IntersectionObserver((entries) => {
        for (const e of entries) { e.target._inBand = e.isIntersecting; alertsSeenCheck(e.target); }
      }, { rootMargin: "-45% 0px -45% 0px", threshold: 0 });
      const whole = new IntersectionObserver((entries) => {
        for (const e of entries) { e.target._whole = e.isIntersecting && e.intersectionRatio >= 0.98; alertsSeenCheck(e.target); }
      }, { threshold: [0.98, 1] });
      S.alertsIO = {
        observe: (x) => { band.observe(x); whole.observe(x); },
        unobserve: (x) => { band.unobserve(x); whole.unobserve(x); },
        disconnect: () => { band.disconnect(); whole.disconnect(); },
      };
      window.addEventListener("scroll", () => {                          // counts on the tiles: after the scrolling stops
        if (!S.alertsDirty) return;
        clearTimeout(S.alertsRT); S.alertsRT = setTimeout(alertsRedraw, 2500);
      }, { passive: true, capture: true });
    }
    S.alertsIO.observe(el);
  }
  function alertsSeenOne(el) {
    if (!el.isConnected || !el.classList.contains("fresh") || S.tab !== "alerts") return;
    S.alertsIO.unobserve(el);
    alertsUnmark(el);
    S.alertsSeen.set(Number(el.dataset.alertId), true);
    clearTimeout(S.alertsSeenT);
    S.alertsSeenT = setTimeout(alertsSeenSend, 600);
  }
  async function alertsSeenSend() {
    const ids = [...S.alertsSeen.keys()];
    S.alertsSeen.clear();
    if (!ids.length) return;
    let r;
    try { r = await api("/api/alerts/read", { ids }); } catch (e) { return; }      // still unread on the app: marked next time
    alertsBadge(r.unread || 0);
    if (S.state && S.state.scan) S.state.scan.alerts_unread = r.unread || 0;
    S.alertsDirty = true;
    clearTimeout(S.alertsRT); S.alertsRT = setTimeout(alertsRedraw, 2500);
  }
  function alertsRedraw() {
    S.alertsDirty = false;
    if (S.tab === "alerts") renderAlerts();
  }
  async function alertsRead(ids, el) {
    if (!ids.length) return;
    if (el) alertsUnmark(el);                    // one item: unmark it right away, and keep the screen where it is
    let r;
    try { r = await api("/api/alerts/read", { ids }); } catch (e) { toast("הסימון לא נשמר: " + e.message, true); return; }
    alertsBadge(r.unread || 0);
    if (S.state && S.state.scan) S.state.scan.alerts_unread = r.unread || 0;
    if (!el) renderAlerts();
    else {                                       // the counts on the tabs
      clearTimeout(S.alertsRT); S.alertsRT = setTimeout(() => { if (S.tab === "alerts") renderAlerts(); }, 4000);
    }
  }
  // keepY: draw the tab again and come back to this place on the screen (some tabs load their data first)
  function render(keepY) {
    updateTop();
    const draw = { results: renderResults, board: renderScoreboard, alerts: renderAlerts, check: renderCheck, similar: renderSimilar,
      watch: renderWatch, portfolio: renderPortfolio, sim: renderSim, news: renderNews, backtest: renderBacktest, history: renderHistory,
      filters: renderFilters, admin: renderAdmin }[S.tab] || renderSettings;
    const done = draw();
    if (typeof keepY === "number") {
      window.scrollTo(0, keepY);
      Promise.resolve(done).then(() => scrollBack(keepY), () => {});
    }
    return done;
  }
  // The page may still be growing (a chart, a list that loads): try again for a moment until the place is there.
  function scrollBack(y) {
    let n = 0;
    const go = () => { window.scrollTo(0, y); if (Math.abs(window.scrollY - y) > 2 && n++ < 15) setTimeout(go, 100); };
    go();
  }
  // 2.90, user 2026-12-17: the phone's back button returns to where the person was - the same tab, the same kind and
  // side of alerts, and the same place in the list - not to the top. Each move to another tab keeps the place it left.
  function showTab(tab, opt) {
    opt = opt || {};
    if (!opt.back && S.tab && S.tab !== tab) {
      S.navStack = (S.navStack || []).concat([{ tab: S.tab, y: window.scrollY, ag: S.alertsGroup, as: S.alertsSide }]).slice(-30);
    }
    S.tab = tab;
    for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", b.dataset.tab === tab ? "true" : "false");
    for (const name of ["results", "alerts", "news", "board", "watch", "portfolio", "sim", "check", "similar", "backtest", "history", "filters", "settings", "admin"]) $("#tab-" + name).hidden = name !== tab;
    if (typeof opt.y === "number") render(opt.y);
    else { render(); window.scrollTo(0, 0); }
  }
  function goBack() {
    if (document.querySelector("[role=dialog]")) { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); return; }
    const last = (S.navStack || []).pop();
    if (last) {
      if (last.tab === "alerts") { S.alertsGroup = last.ag; S.alertsSide = last.as; }
      showTab(last.tab, { back: true, y: last.y });
    } else if (S.tab !== "results") showTab("results", { back: true });
  }
  window.ytBack = goBack;
  // 2.79, user 2026-12-15: "alerts with a ring for hot trades". While the app is open, a new hot trade (the scan's
  // best: tier 1, a short that fits, or an overall score of 80 and up) rings and says which stocks. The phone's
  // notification of the same alert keeps the phone's own sound. Settings: "sound".
  function ring() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = S.audio || (S.audio = new Ctx());
      if (ctx.state === "suspended") ctx.resume();
      [0, 0.22, 0.44].forEach((t, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.type = "sine"; o.frequency.value = i === 2 ? 1320 : 880;
        g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
        g.gain.exponentialRampToValueAtTime(0.25, ctx.currentTime + t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.18);
        o.connect(g); g.connect(ctx.destination);
        o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.2);
      });
    } catch (e) { /* no sound on this device */ }
  }
  // 2.85: also a price level that was set with a sound ("🔔 צליל" beside the level).
  async function checkHot() {
    const snd = ((S.state || {}).settings || {}).sound || {};
    let data;
    try { data = await api("/api/alerts"); } catch (e) { return; }
    const rings = (data.items || []).filter((x) => x.id && ((x.kind === "hot" && (snd.hot !== false || (x.very && snd.very_hot !== false))) || (x.kind === "price" && x.sound)));
    if (!rings.length) return;
    const top = Math.max(...rings.map((x) => x.id));
    let last = 0;
    try { last = Number(localStorage.getItem("yt_hot_seen") || 0); localStorage.setItem("yt_hot_seen", String(Math.max(top, last))); } catch (e) { /* private window */ }
    if (!last) return;                         // the first look: the alerts of before are not new
    const fresh = rings.filter((x) => x.id > last);
    if (!fresh.length) return;
    ring();
    const symsOf = (list) => [...new Set(list.map((x) => String(x.symbol || "").replace(/\.TA$/, "")))].filter(Boolean);
    const hot = symsOf(fresh.filter((x) => x.kind === "hot")), px = fresh.filter((x) => x.kind === "price");
    const parts = [];
    if (hot.length) parts.push("🔥 " + (hot.length === 1 ? "עסקה חמה: " : hot.length + " עסקאות חמות: ") + hot.join(", "));
    if (px.length) parts.push("🔔 " + (px.length === 1 ? "התראת מחיר: " + String(px[0].text || px[0].symbol || "").split("\n")[0] : px.length + " התראות מחיר: " + symsOf(px).join(", ")));
    toast(parts.join(" · "));
  }
  window.ytRing = ring;
  // 2.116: while the app is not on the screen (another app in front, the phone locked, another browser tab) the check
  // runs every 5 minutes instead of every 10 seconds - often enough for the computer's program, which stops itself
  // after 45 minutes without a word from a window - and coming back checks at once.
  const POLL_HIDDEN_MS = 5 * 60 * 1000;
  function schedulePoll(ms) { clearTimeout(S.pollTimer); S.pollTimer = setTimeout(poll, ms); }
  async function poll() {
    if (S.polling) return;                     // one check at a time
    S.polling = true;
    try {
      const sres = await api("/api/status");
      if (S.gone) { S.gone = false; await reloadState(); await reloadRun(); render(); }
      const finished = S.lastSeq !== null && sres.seq !== S.lastSeq;
      const newAlerts = (sres.alerts_unread || 0) > (((S.state || {}).scan || {}).alerts_unread || 0);
      S.state.scan = sres;
      alertsBadge(sres.alerts_unread || 0);
      if (newAlerts && S.tab === "alerts") renderAlerts();
      if (newAlerts || finished) checkHot();
      if (finished) {
        S.lastSeq = sres.seq;
        S.watch = null;
        await reloadState();
        await loadNews();
        const lr = sres.last_result || {};
        if (lr.status === "failed" || lr.status === "busy") toast("הסריקה נכשלה: " + (lr.error || ""), true);
        else if (lr.status === "nothing_new") { if (lr.trigger === "manual") toast("אין יום מסחר חדש מאז הסריקה האחרונה."); }
        else toast("הסריקה הסתיימה.");
        if (!S.viewing) { await reloadRun(); S.open.clear(); }
        render();
        S.liveNext = 0;
        refreshLive();
      } else {
        const was = S.scanning;
        updateTop();
        if (was !== S.scanning && S.tab === "results") renderResults();
        if ((S.tab === "results" || S.tab === "alerts") && document.visibilityState === "visible" && !idleNow() && Date.now() >= S.liveNext) refreshLive();
      }
    } catch (e) {
      if (!S.gone) { S.gone = true; render(); }
    } finally {
      S.polling = false;
    }
    schedulePoll(document.hidden ? POLL_HIDDEN_MS : (S.scanning ? 1000 : 10000));
  }
  // ------------------------------------------------------------- activation
  function renderLock(lic, message) {
    if (lic.reason === "access") { renderAccessLock(lic.access || {}); return; }
    document.querySelector(".tabs").hidden = true;
    document.querySelector(".scanbox").hidden = true;
    for (const name of ["board", "check", "similar", "history", "filters", "settings", "admin"]) $("#tab-" + name).hidden = true;
    const user = h("input", { type: "text", autocomplete: "off", value: lic.username || "" });
    const token = h("textarea", { rows: 4, autocomplete: "off", spellcheck: false, placeholder: "XXXXX-XXXXX-XXXXX-...", style: "direction:ltr;font-family:Consolas,monospace" });
    const msg = h("div", { class: "msg err", text: message || "" });
    const reasons = {
      blocked: "הגישה של המשתמש הזה נחסמה על ידי המנהל. פנה אליו.",
      expired: "פג תוקף הקוד" + (lic.expires ? " (" + fmtDate(lic.expires) + ")" : "") + ". בקש מהמנהל קוד חדש והזן אותו כאן.",
      invalid: "הקוד השמור לא מתאים למחשב הזה. בקש קוד חדש מהמנהל.",
    };
    if (!message && reasons[lic.reason]) msg.textContent = reasons[lic.reason];
    const go = async () => {
      try {
        const res = await api("/api/license/activate", { username: user.value, token: token.value });
        if (res.ok) { location.reload(); return; }
        msg.textContent = res.message || "ההפעלה נכשלה";
      } catch (e) { msg.textContent = "ההפעלה נכשלה: " + e.message; }
    };
    const list = h("textarea", { rows: 2, placeholder: "{\"blocked\":[...", style: "direction:ltr;font-family:Consolas,monospace" });
    const listMsg = h("div", { class: "msg" });
    const importList = async () => {
      const res = await api("/api/license/revocations", { text: list.value });
      listMsg.className = "msg " + (res.ok ? "ok" : "err");
      listMsg.textContent = res.message || "";
      if (res.ok && res.license && res.license.active) location.reload();
    };
    $("#tab-results").hidden = false;
    $("#tab-results").replaceChildren(h("div", { class: "card lock" },
      h("h1", { text: "הפעלת התוכנה" }),
      h("p", { text: "העותק הזה עדיין לא הופעל במחשב הזה. שלח את קוד ההתקנה למי שנתן לך את התוכנה, וקבל ממנו שם משתמש וקוד הפעלה." }),
      h("p", {}, "קוד ההתקנה של המחשב הזה: ", h("b", { class: "code ltr", text: lic.code || "" }),
        h("button", { class: "btn sm", style: "margin-inline-start:10px", text: "העתק", onclick: (ev) => {
          if (navigator.clipboard) navigator.clipboard.writeText(lic.code || "").then(() => { ev.target.textContent = "הועתק"; });
        } })),
      h("div", { class: "fields", style: "max-width:640px" }, field("שם משתמש", user), field("קוד הפעלה (ארוך, אפשר להדביק)", token)),
      h("div", { class: "actions" }, h("button", { class: "btn primary", text: "הפעל", onclick: go }), msg),
      h("details", { class: "help" }, h("summary", { text: "קיבלת מהמנהל רשימת חסימות או שחרור?" }),
        h("div", { style: "margin-top:8px;max-width:640px" }, list, h("div", { class: "actions" }, h("button", { class: "btn sm", text: "עדכן", onclick: importList }), listMsg)))));
    setInterval(() => { fetch("/api/ping").catch(() => {}); }, 20000);     // keeps the program running while waiting
  }

  // 2.66 (user 2026-12-13: "every user must register through Google", his choice: "only the ones I approve"):
  // the Android app opens for a Google account the administrator approved (scanner/access.py, the app's Java side).
  const ACCESS_TEXT = {
    signin: ["כניסה ל-YAIR TRADE", "האפליקציה פתוחה רק למי שהמנהל אישר. התחבר עם חשבון Google שלך, ואחר כך שלח למנהל את כתובת המייל כדי שיאשר אותה."],
    pending: ["ממתין לאישור המנהל", "החשבון עדיין לא אושר. שלח למנהל את כתובת המייל הזאת. כשהוא יאשר, האפליקציה תיפתח לבד: כל עוד המסך הזה פתוח היא בודקת כל שתי דקות."],
    blocked: ["הגישה בוטלה", "המנהל ביטל את הגישה של החשבון הזה. אם זו טעות, פנה אליו."],
    expired: ["תקופת הגישה הסתיימה", "תקופת הגישה שהמנהל קבע לחשבון הזה הסתיימה. כדי להמשיך, בקש ממנו להאריך אותה."],
    offline: ["צריך חיבור לאינטרנט", "האפליקציה לא הצליחה לבדוק את רשימת הגישה של המנהל. התחבר לאינטרנט ולחץ \"בדוק שוב\"."],
    app_old: ["צריך גרסה חדשה של האפליקציה", "המנהל ביקש שכולם יעברו לגרסה חדשה יותר של האפליקציה. התקן את הגרסה החדשה ופתח שוב."],
    copy: ["עותק לא מקורי", "העותק הזה של האפליקציה לא נחתם על ידי מי שבנה אותה, ולכן הוא לא נפתח. התקן את האפליקציה מהמקור שלה."],
  };
  let accessTimer = null;
  function renderAccessLock(a) {
    document.querySelector(".tabs").hidden = true;
    document.querySelector(".scanbox").hidden = true;
    for (const name of ["board", "check", "similar", "history", "filters", "settings", "admin"]) { const t = $("#tab-" + name); if (t) t.hidden = true; }
    const reason = ACCESS_TEXT[a.reason] ? a.reason : "offline";
    const [title, text] = ACCESS_TEXT[reason];
    const email = a.email || "";
    const check = async (ev) => {
      const btn = ev && ev.target;
      if (btn) btn.disabled = true;
      try {
        const res = await api("/api/access/refresh", {});
        if (res.license && res.license.active) { location.reload(); return; }
        renderAccessLock((res.license && res.license.access) || a);
        if (btn) toast(res.ok ? "נבדק: " + ACCESS_TEXT[((res.license || {}).access || {}).reason || reason][0] : res.message, !res.ok);
      } catch (e) {
        toast("הבדיקה נכשלה: " + e.message, true);
      } finally {
        if (btn) btn.disabled = false;
      }
    };
    const signout = async () => {
      if (!confirm("לצאת מהחשבון " + email + "? אחר כך אפשר להתחבר עם חשבון אחר.")) return;
      try { await api("/api/access/signout", {}); } catch (e) { /* the page reloads anyway */ }
      location.reload();
    };
    const parts = [h("h1", { text: title }), h("p", { text: text })];
    if (email && reason !== "signin") {
      parts.push(h("p", { class: "acc-email" }, "החשבון: ", h("b", { class: "ltr", text: email }), " ",
        h("button", { class: "btn sm", type: "button", text: "העתק את המייל", onclick: (ev) => copyText(email, ev.target) })));
    }
    if (reason === "expired" && a.until) parts.push(h("p", { class: "muted", text: "הגישה הסתיימה ב-" + fmtDate(a.until) + "." }));
    if (reason === "offline" && a.grace_days) parts.push(h("p", { class: "muted", text: "בלי אינטרנט האפליקציה נפתחת עד " + a.grace_days + " ימים מהבדיקה האחרונה, והזמן הזה עבר." }));
    if (reason === "offline" && a.list_error) parts.push(h("p", { class: "muted small", text: "פרטים: " + a.list_error }));
    if (a.error && (reason === "signin" || reason === "pending")) {
      parts.push(h("div", { class: "msg err acc-error" }, h("span", { text: a.error }), " ",
        h("button", { class: "btn sm", type: "button", text: "העתק את השגיאה", onclick: (ev) => copyText(a.error, ev.target) })));
    }
    if (a.contact) parts.push(h("p", { class: "hint" }, "פנייה למנהל: ", h("b", { text: a.contact })));
    const buttons = [];
    if (reason === "signin") {
      buttons.push(h("button", { class: "btn primary acc-google", type: "button", text: "התחבר עם Google", onclick: () => { location.href = "yt-app://google-signin"; } }));
    } else if (reason !== "copy") {
      buttons.push(h("button", { class: "btn primary", type: "button", text: "בדוק שוב", onclick: check }));
      if (email) buttons.push(h("button", { class: "btn", type: "button", text: "החלף חשבון", onclick: signout }));
    }
    parts.push(h("div", { class: "actions" }, buttons));
    if (reason === "signin") parts.push(h("p", { class: "muted small", text: "Google מעביר לאפליקציה רק את כתובת המייל ואת השם. האפליקציה שומרת אותם מוצפנים בטלפון ובודקת אותם מול רשימה חתומה של המנהל. היא לא שולחת אותם לשום מקום." }));
    $("#tab-results").hidden = false;
    $("#tab-results").replaceChildren(h("div", { class: "card lock access-lock" }, parts));
    clearInterval(accessTimer);
    if (reason === "pending" || reason === "offline") {
      accessTimer = setInterval(() => { if (document.visibilityState === "visible") check(); }, 120000);
    }
  }

  // -------------------------------------------------------------- entry screen
  function splash() {
    const el = $("#splash");
    if (!el) return;
    let seen = false;
    try { seen = sessionStorage.getItem("yt-splash") === "1"; sessionStorage.setItem("yt-splash", "1"); } catch (e) { /* private window */ }
    if (seen) { el.remove(); return; }
    const hour = new Date().getHours();
    $("#splash-greet").textContent = hour < 5 ? "לילה טוב" : hour < 12 ? "בוקר טוב" : hour < 17 ? "צהריים טובים" : hour < 21 ? "ערב טוב" : "לילה טוב";
    const calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const close = () => { el.classList.add("out"); setTimeout(() => el.remove(), 700); };
    el.classList.add("play");
    el.addEventListener("click", close);
    setTimeout(close, calm ? 900 : 3100);
  }

  // ------------------------------------------------------------- light / dark
  function applyThemeButton() {
    const light = document.documentElement.dataset.theme === "light";
    const b = $("#theme-btn");
    if (b) b.setAttribute("aria-label", light ? "מעבר לערכת נושא כהה" : "מעבר לערכת נושא בהירה");
  }
  function toggleTheme() {
    const root = document.documentElement;
    const light = root.dataset.theme !== "light";
    root.classList.add("theme-fade");
    if (light) root.dataset.theme = "light"; else delete root.dataset.theme;
    try { localStorage.setItem("yt-theme", light ? "light" : "dark"); } catch (e) { /* storage off: lasts until closed */ }
    applyThemeButton();
    setTimeout(() => root.classList.remove("theme-fade"), 500);
  }

  // The phone's Back button (the Android app): it stays inside the program - it closes an open window, or goes back
  // to the results tab - and never returns to the app's loading screen. To leave, the phone's Home button.
  // A tapped notification about one stock opens it: its row in today's results, or else "check a stock".
  function openStock(symbol) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym) return;
    const mine = ((S.run || {}).results || []).filter((x) => x.symbol === sym);
    const minMonths = (((S.run || {}).summary || {}).pullback || {}).months || 3;
    // 2.79: a stock several engines found: the row the screen shows (its group and engine), else the first
    const r = mine.find((x) => x.group && x.group !== "formula" && pbPass(x, Object.assign({}, pbState(), { group: x.group }), minMonths)) || mine[0];
    if (r && oldChart(S.run)) S.oldShown = S.run.id;              // 2.128: a stock of the folded list was asked for by name
    if (r && r.group) {
      const P = pbState();
      P.group = r.group;
      if (r.group === "formula" || pbPass(r, P, minMonths)) { S.open.add(r.symbol + (r.group === "formula" ? ":fm:" + r.formula.id : ":" + r.group + ":" + engineOf(r))); showTab("results"); setTimeout(() => { const el = document.querySelector("tr.row.open, .pcard.open"); if (el) el.scrollIntoView({ block: "start" }); }, 200); return; }
    } else if (r) { S.open.add(r.symbol); showTab("results"); setTimeout(() => { const el = document.querySelector("tr.row.open, .pcard.open"); if (el) el.scrollIntoView({ block: "start" }); }, 200); return; }
    if ((S.newsMap || {})[sym] && tabShown("news")) { showTab("news"); return; }
    S.checkBox = null;
    showTab("check");
    const input = document.querySelector("#tab-check input[type=text]");
    if (input) { input.value = sym; input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); }
  }
  window.ytOpenStock = openStock;
  // 2.79, user 2026-12-15: "a notification opens straight to its subject in the app". A tapped notification about a
  // stock opens where the alert came from: a simulator trade in the simulator, a watched stock's level in the watch
  // list, good news in the news, a signal in the results. The app's notification brings the stock (#stock=); the
  // alert's kind is read from the alerts board (the newest alert about that stock). #open=<where>:<symbol> also works.
  const ALERT_TAB = { sim: "sim", win: "sim", price: "watch", drop: "watch", news: "news", trade: "results", hot: "results", summary: "results", forward: "board", weekly: "sim" };
  function focusSymbol(tab, sym, tries) {
    const root = $("#tab-" + tab);
    if (!root) return;
    const hit = [...root.querySelectorAll(".tick, .ltr, b, .alertsym")].find((el) => el.textContent.trim().toUpperCase() === sym || el.textContent.trim().toUpperCase() === sym.replace(/\.TA$/, ""));
    if (!hit) { if ((tries || 0) < 8) setTimeout(() => focusSymbol(tab, sym, (tries || 0) + 1), 500); return; }
    const box = hit.closest(".simitem, .simrow, .pcard, tr, .wcard, .witem, .card, li") || hit;
    box.scrollIntoView({ block: "start" });
    box.classList.add("flash");
    setTimeout(() => box.classList.remove("flash"), 4000);
    if (box.matches(".pcard:not(.open), tr.row:not(.open)")) box.click();
  }
  function openTo(where, sym) {
    if (!where || where === "results" || !tabShown(where)) { openStock(sym); return; }
    showTab(where);
    if (sym) setTimeout(() => focusSymbol(where, sym, 0), 600);
  }
  async function openFromNotification(symbol) {
    const sym = String(symbol || "").trim().toUpperCase();
    if (!sym) return;
    let kind = null;
    try {
      const data = await api("/api/alerts");
      const it = (data.items || []).find((x) => String(x.symbol || "").toUpperCase() === sym);
      kind = it ? it.kind : null;
    } catch (e) { /* the alerts board is not there: open the stock as before */ }
    openTo(ALERT_TAB[kind] || "results", sym);
  }
  function deepLink() {
    const hash = location.hash || "";
    const a = /^#stock=([^&]+)/.exec(hash), b = /^#open=([a-z]+):?([^&]*)/.exec(hash);
    if (!a && !b) return;
    try { history.replaceState(history.state, "", location.pathname); } catch (e) { /* ignore */ }
    if (b) openTo(b[1], decodeURIComponent(b[2] || "").toUpperCase());
    else openFromNotification(decodeURIComponent(a[1]));
  }
  function phoneBackButton() {
    history.pushState({ yt: 1 }, "");
    window.addEventListener("popstate", () => {
      history.pushState({ yt: 1 }, "");
      goBack();
    });
  }

  async function init() {
    splash();
    applyThemeButton();
    if ($("#theme-btn")) $("#theme-btn").addEventListener("click", toggleTheme);
    for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => showTab(b.dataset.tab));
    $("#scan-btn").addEventListener("click", () => startScan("manual"));
    $("#scan-cancel").addEventListener("click", async () => {
      if (!confirm("לבטל את הסריקה? התוצאות הקודמות יישארו כמו שהן.")) return;
      const res = await api("/api/scan/cancel", {});
      toast(res.message, !res.ok);
      if (res.ok) { S.state.scan.progress = Object.assign({}, S.state.scan.progress, { cancelling: true, text: "מבטל את הסריקה..." }); updateTop(); }
    });
    try {
      const res = await fetch("/api/license");
      if (res.status === 401) { keyLost(); return; }
      const lic = await res.json();
      if (lic && lic.required && !lic.active) { renderLock(lic); return; }
    } catch (e) { /* an older server: carry on */ }
    try {
      await reloadState();
      await reloadRun();
    } catch (e) {
      $("#tab-results").replaceChildren(h("div", { class: "banner error", text: "לא ניתן לטעון את הנתונים מהתוכנה: " + e.message }));
      return;
    }
    await loadNews();
    render();
    helpFab();                                   // 2.65: the personal assistant
    if (S.state.android) phoneBackButton();
    deepLink();
    checkHot();                                  // 2.79: the hot trades known now are not new (no ring for them)
    window.addEventListener("hashchange", () => {
      takeKey();                                 // the key may come with an #anchor too (the page was not loaded again)
      deepLink();
    });
    simAuto();                                   // 2.52: the simulator's prices, as part of opening the app
    setInterval(autoTick, 2500);
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) return;
      S.lastTouch = Date.now();                    // coming back to the app is using it
      if (!S.polling) poll();                      // 2.116: what happened while away, at once
      if (Date.now() - S.simAt > 120000) simAuto();
      autoTick();
    });
    const st = S.state;
    if (st.needs_scan && st.settings.ui.auto_scan_on_open && !S.scanning && !S.autoTried) {
      S.autoTried = true;
      startScan("auto");
    } else {
      refreshLive();
    }
    schedulePoll(1000);
  }
  document.addEventListener("DOMContentLoaded", init);
})();
