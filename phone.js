// The program's own screen, on a phone. The page and app.js are the Windows program's, unchanged; this file stands
// in for the program on the computer and answers the page's /api/ questions.
//
// In the Android app (2.23, window.Native - see android/): the page is packed inside the app. Its data is the copy
// of the program's answers the cloud writes after every run (the phone-data release of the user's private cloud
// repository, read through GitHub's API with the token typed into the app once). Every action of the screen
// (saving settings or filters, a trade in the simulator, the watch list...) is sent to the cloud, carried out
// there by the program's own code, and its real answer comes back here. A scan or the lab is started as a cloud
// workflow. Chart candles come straight from Yahoo. Nothing needs GitHub's website.
//
// In a plain browser (the older phone page, GitHub Pages): the copy is snap.enc.json next to the page, decrypted
// with the passphrase; there the screen can only be looked at.
(function () {
  "use strict";
  const realFetch = window.fetch.bind(window);
  const native = typeof window.Native !== "undefined" ? window.Native : null;
  const inApp = !!(native && typeof native.getData === "function");
  let snap = null;
  let readyResolve;
  const ready = new Promise((r) => { readyResolve = r; });
  const pending = {};
  let seq = 0;
  window.__nativeCb = function (id, body, ok) {
    const p = pending[id];
    if (!p) return;
    delete pending[id];
    if (ok) p.resolve(body); else p.reject(new Error(body || "שגיאת רשת"));
  };
  function nativeCall(fn, ...args) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      pending[id] = { resolve, reject };
      try { native[fn](...args, id); } catch (e) { delete pending[id]; reject(e); }
    });
  }

  // ---------------------------------------------------------------- decrypting (as mobile.encrypt writes it)
  const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  async function decrypt(blob, pass) {
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
    const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: b64(blob.salt), iterations: blob.iter, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64(blob.iv) }, key, b64(blob.ct));
    return JSON.parse(new TextDecoder().decode(plain));
  }
  function savedPass() {
    try { if (native && native.getPassphrase()) return native.getPassphrase(); } catch (e) { /* older app */ }
    try { return localStorage.getItem("ss_pass") || ""; } catch (e) { return ""; }
  }
  function keepPass(p) {
    try { if (native) native.setPassphrase(p); } catch (e) { /* older app */ }
    try { localStorage.setItem("ss_pass", p); } catch (e) { /* kept for this visit only */ }
  }
  function askPass(message) {
    return new Promise((resolve) => {
      const box = document.createElement("div");
      box.style.cssText = "position:fixed;inset:0;z-index:2000;background:rgba(10,14,20,.85);display:flex;align-items:center;justify-content:center;padding:20px;direction:rtl";
      box.innerHTML = '<div style="background:#fff;color:#222;border-radius:14px;padding:22px;max-width:360px;width:100%;font-family:system-ui,sans-serif">' +
        '<h2 style="margin:0 0 8px">YAIR TRADE</h2><p style="margin:0 0 12px;color:#555"></p>' +
        '<input type="password" style="width:100%;padding:10px;font-size:16px;border:1px solid #bbb;border-radius:8px;direction:ltr" autocomplete="current-password">' +
        '<button style="margin-top:12px;width:100%;padding:11px;font-size:16px;border:0;border-radius:8px;background:#b8903a;color:#fff">פתח</button></div>';
      box.querySelector("p").textContent = message;
      const input = box.querySelector("input");
      const go = () => { const v = input.value; if (!v) return; box.remove(); resolve(v); };
      box.querySelector("button").addEventListener("click", go);
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
      document.body.appendChild(box);
      input.focus();
    });
  }
  async function loadFromCloud() {
    try {
      const extras = loadCloudExtras();
      snap = JSON.parse(await nativeCall("getData"));
      await extras;
    } catch (e) {
      snap = { answers: {}, failed: /עוד לא נמצא|404/.test(e.message)
        ? "עוד אין נתונים בענן: הם נוצרים בסריקה הראשונה. לחץ על \"הפעל סריקה ראשונה בענן\" וחכה כמה דקות."
        : "לא הצלחתי לקרוא את הנתונים מהענן: " + e.message };
    }
    readyResolve();
  }
  async function load() {
    if (inApp) return loadFromCloud();
    let blob;
    try {
      const res = await realFetch("snap.enc.json?t=" + Date.now(), { cache: "no-store" });
      blob = await res.json();
    } catch (e) {
      snap = { answers: {}, failed: "לא ניתן להוריד את הנתונים מהענן: " + e.message };
      readyResolve(); return;
    }
    let pass = savedPass(), note = "הסיסמה של האפליקציה (MOBILE_PASSPHRASE, כמו בהגדרת הענן).";
    for (;;) {
      if (!pass) pass = await askPass(note);
      try {
        snap = await decrypt(blob, pass);
        keepPass(pass);
        break;
      } catch (e) {
        pass = ""; note = "הסיסמה לא נכונה. נסה שוב.";
      }
    }
    readyResolve();
  }

  // ---------------------------------------------------------------- in the app: the cloud's secrets and timetable
  // The keys (Telegram, WhatsApp, e-mail, data sources) are the cloud's GitHub secrets: saved from here sealed, and
  // GitHub only says which exist. The daily scan's time is the cron line of .github/workflows/daily-scan.yml.
  let cloudSecrets = null, cloudSchedule = null;
  const ISRAEL = "Asia/Jerusalem";
  function tzOffset(tz, when) {                      // minutes the zone is ahead of UTC at that moment
    const d = when || new Date();
    const p = {};
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(d).forEach((x) => { p[x.type] = x.value; });
    const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second);
    return Math.round((asUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000);
  }
  const hhmm = (m) => String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0");
  function parseSchedule(f) {
    const m = /^\s*- cron:\s*"(\d+) (\d+) \* \* [0-9,\-]+"/m.exec(f.text || "");
    if (!m) return { sha: f.sha, text: f.text, enabled: false, time: null };
    const local = ((+m[2]) * 60 + (+m[1]) + tzOffset(ISRAEL) + 1440) % 1440;
    return { sha: f.sha, text: f.text, enabled: true, time: hhmm(local) };
  }
  function scheduleText(text, enabled, time) {
    let t = text.replace(/^  # schedule: off.*\n/m, "");
    if (!enabled) return t.replace(/^  schedule:\n(?:    #.*\n)*    - cron: .*\n/m, "  # schedule: off (turned off from the Android app)\n");
    const [h, mi] = String(time || "23:40").split(":").map(Number);
    const local = h * 60 + mi;
    let utc = local - tzOffset(ISRAEL);
    const wrapped = utc < 0;
    utc = (utc + 1440) % 1440;
    const days = !wrapped && local < 720 ? "2-6" : "1-5";        // an early-morning scan looks at the day before
    const line = '    - cron: "' + (utc % 60) + " " + Math.floor(utc / 60) + ' * * ' + days + '"';
    if (/^    - cron: .*$/m.test(t)) return t.replace(/^    - cron: .*$/m, line);
    return t.replace(/^on:\n/m, "on:\n  schedule:\n" + line + "\n");
  }
  async function loadCloudExtras() {
    await Promise.all([
      nativeCall("secrets").then((t) => { cloudSecrets = new Set(JSON.parse(t)); }).catch(() => { cloudSecrets = null; }),
      nativeCall("readSchedule").then((t) => { cloudSchedule = parseSchedule(JSON.parse(t)); }).catch(() => { cloudSchedule = null; }),
    ]);
  }
  function secretsMap(names) {
    const out = {};
    names.forEach((n) => { out[n] = !!(cloudSecrets && cloudSecrets.has(n.toUpperCase())); });
    return out;
  }

  // ---------------------------------------------------------------- live prices (in the app: straight from Yahoo)
  const MARKET_INFO = { US: { label: "ארה״ב", tz: "America/New_York", open: 570, close: 960 },
                        TA: { label: "ת״א", tz: "Asia/Jerusalem", open: 585, close: 1050 } };
  function sessionOpen(market) {                     // as clock.session_open: weekdays, regular hours, no holidays
    const info = MARKET_INFO[market];
    const local = new Date(Date.now() + tzOffset(info.tz) * 60000);
    const day = local.getUTCDay(), mins = local.getUTCHours() * 60 + local.getUTCMinutes();
    return day >= 1 && day <= 5 && mins >= info.open && mins < info.close;
  }
  let liveCache = { id: null, when: 0, answer: null };
  async function liveQuotes(run) {
    if (!run) return { ok: true, quotes: {}, markets: {}, problems: [], at: null };
    if (liveCache.id === run.id && Date.now() - liveCache.when < 20000) return liveCache.answer;
    const symbols = (run.results || []).map((r) => r.symbol).slice(0, 120);
    const markets = {}, quotes = {}, problems = [];
    symbols.forEach((sym) => { const m = /\.TA$/i.test(sym) ? "TA" : "US"; markets[m] = { open: sessionOpen(m), label: MARKET_INFO[m].label }; });
    const r4 = (x) => (x === null || x === undefined ? null : Math.round(x * 10000) / 10000);
    let next = 0;
    async function worker() {
      while (next < symbols.length) {
        const sym = symbols[next++];
        const ysym = /\.TA$/.test(sym) ? sym : sym.replace(/\./g, "-");
        const url = "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(ysym) + "?range=10d&interval=1d&includePrePost=false";
        try {
          const res = (((JSON.parse(await nativeCall("httpGet", url)).chart || {}).result) || [])[0];
          if (!res) continue;
          const q = ((res.indicators || {}).quote || [{}])[0] || {}, off = (res.meta || {}).gmtoffset || 0, bars = [];
          (res.timestamp || []).forEach((t, k) => {
            if ([q.open, q.high, q.low, q.close].some((a) => !a || a[k] === null || a[k] === undefined)) return;
            const day = new Date((t + off) * 1000).toISOString().slice(0, 10);
            const bar = { date: day, open: q.open[k], high: q.high[k], low: q.low[k], close: q.close[k], volume: (q.volume || [])[k] || 0 };
            if (bars.length && bars[bars.length - 1].date === day) bars[bars.length - 1] = bar; else bars.push(bar);
          });
          if (!bars.length) continue;
          const b = bars[bars.length - 1], prev = bars.length > 1 ? bars[bars.length - 2] : null;
          quotes[sym] = { price: r4(b.close), date: b.date, open: r4(b.open), high: r4(b.high), low: r4(b.low), volume: b.volume,
                          prev_close: prev ? r4(prev.close) : null };
        } catch (e) { if (problems.length < 3) problems.push(sym + ": " + e.message); }
      }
    }
    await Promise.all([1, 2, 3, 4, 5, 6].map(worker));
    const now = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19);
    const answer = { ok: true, quotes, markets, problems, at: now };
    liveCache = { id: run.id, when: Date.now(), answer };
    return answer;
  }

  // 2.79: "share the scan's results" - the app's own share sheet (WhatsApp, mail...) for a short text
  if (inApp) window.ytNativeShare = (name, mime, text) => nativeCall("share", name, mime, text);

  // ---------------------------------------------------------------- the table for Excel ("export")
  async function exportCsv(id, name) {
    let text = (snap && snap.csv || {})[id];
    if (!text && inApp) {
      try { text = (await (await askCloud("/api/export.csv?run=" + id)).json()).csv; } catch (e) { text = null; }
    }
    if (!text) { alert("את הטבלה של הסריקה הזו לא הצלחתי להביא."); return; }
    if (inApp) {
      try { await nativeCall("share", name, "text/csv", text); } catch (e) { alert(e.message); }
      return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
  }
  document.addEventListener("click", (ev) => {
    const a = ev.target && ev.target.closest && ev.target.closest('a[href*="/api/export.csv"]');
    if (!a) return;
    ev.preventDefault();
    const id = new URL(a.getAttribute("href"), "http://x/").searchParams.get("run") || "";
    exportCsv(id, a.getAttribute("download") || "yair-trade.csv");
  }, true);

  // ---------------------------------------------------------------- an update file chosen in Settings (in the app)
  const u16 = (b, o) => b[o] | (b[o + 1] << 8);
  const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  const PROGRAM = /^(scanner|tests|android|\.github)\/|^README-CLOUD\.txt$/;
  async function inspectZip(data) {
    const bytes = b64(data || "");
    let eocd = -1;
    for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 70000); i--) if (u32(bytes, i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) return { ok: false, message: "זה לא קובץ zip תקין." };
    let p = u32(bytes, eocd + 16), files = 0, version = null;
    const count = u16(bytes, eocd + 10);
    for (let k = 0; k < count && u32(bytes, p) === 0x02014b50; k++) {
      const method = u16(bytes, p + 10), size = u32(bytes, p + 20), nl = u16(bytes, p + 28), el = u16(bytes, p + 30), cl = u16(bytes, p + 32);
      const local = u32(bytes, p + 42);
      const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nl)).replace(/^StockScanner\//, "");
      p += 46 + nl + el + cl;
      if (name.endsWith("/") || !PROGRAM.test(name) || /license\.(pub|url)$/.test(name) || /\.jks$/.test(name)) continue;
      files++;
      if (name === "scanner/__init__.py") {
        const start = local + 30 + u16(bytes, local + 26) + u16(bytes, local + 28);
        let raw = bytes.subarray(start, start + size);
        if (method === 8) raw = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
        const m = /__version__ = "(.+?)"/.exec(new TextDecoder().decode(raw));
        if (m) version = m[1];
      }
    }
    if (!files) return { ok: false, message: "בקובץ הזה אין קבצים של התוכנה. בחר את קובץ העדכון (cloud-update...zip או StockScanner...zip)." };
    const vt = (v) => String(v || "0").split(".").map((x) => parseInt(x, 10) || 0);
    const cur = (snap && snap.version) || "0", a = vt(version), b = vt(cur);
    for (let i = 0; i < 3; i++) {
      if ((a[i] || 0) < (b[i] || 0)) return { ok: false, message: "זו גרסה ישנה יותר (" + version + ") מזו שבענן (" + cur + ")." };
      if ((a[i] || 0) > (b[i] || 0)) break;
    }
    return { ok: true, version: version || "?", current: cur, same: version === cur, files, changed: files, signed: false };
  }
  function laterNote(text) { try { localStorage.setItem("phone-note", text); } catch (e) { /* no storage */ } }
  function takeNote() {
    try { const t = localStorage.getItem("phone-note"); localStorage.removeItem("phone-note"); return t; } catch (e) { return null; }
  }

  // ---------------------------------------------------------------- the program's answers
  const json = (obj, status) => new Response(JSON.stringify(obj), { status: status || 200, headers: { "Content-Type": "application/json" } });
  const PHONE_NOTE = "בטלפון רואים את הנתונים מהסריקה האחרונה בענן. את השינוי הזה עושים בתוכנה במחשב.";
  async function yahooRows(symbol, frame) {
    if (!native) return { rows: [], problem: "גרף ארוך ושעתי זמינים באפליקציית האנדרואיד. כאן מוצגים 90 הימים מהסריקה." };
    const ysym = /\.TA$/.test(symbol) ? symbol : symbol.replace(/\./g, "-");
    const now = Math.floor(Date.now() / 1000);
    const from = frame === "hour" ? now - 725 * 86400 : now - Math.round(25 * 365.25 * 86400);
    const url = "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(ysym) + "?period1=" + from +
      "&period2=" + (now + 86400) + "&interval=" + (frame === "hour" ? "60m" : "1d") + "&events=div%2Csplits&includePrePost=false";
    const body = JSON.parse(await nativeCall("httpGet", url));
    const r = ((body.chart || {}).result || [])[0];
    if (!r) return { rows: [], problem: "Yahoo לא החזיר נתונים ל-" + symbol };
    const off = (r.meta || {}).gmtoffset || 0, q = ((r.indicators || {}).quote || [{}])[0] || {};
    const rows = [];
    (r.timestamp || []).forEach((t, k) => {
      const o = (q.open || [])[k], h = (q.high || [])[k], l = (q.low || [])[k], c = (q.close || [])[k], v = (q.volume || [])[k];
      if ([o, h, l, c].some((x) => x === null || x === undefined) || c <= 0) return;
      const iso = new Date((t + off) * 1000).toISOString();
      const when = frame === "hour" ? iso.slice(0, 10) + " " + iso.slice(11, 16) : iso.slice(0, 10);
      if (frame !== "hour" && rows.length && rows[rows.length - 1][0] === when) return;     // a second quote of the same day
      const r4 = (x) => Math.round(x * 10000) / 10000;
      rows.push([when, r4(o), r4(h), r4(l), r4(c), v || 0]);
    });
    return { symbol: symbol, frame: frame, rows: rows, source: "Yahoo", problem: rows.length ? null : "אין נתונים" };
  }
  async function answerGet(path) {
    await ready;
    if (snap.failed) return json({ error: snap.failed }, 500);
    const A = snap.answers || {};
    const url = new URL(path, location.href), base = url.pathname.replace(/^.*\/api\//, "/api/");
    if (base === "/api/ping") return json({ app: "stock-scanner", version: snap.version, phone: true });
    if (base === "/api/chart") {
      try { return json(await yahooRows(url.searchParams.get("symbol") || "", url.searchParams.get("frame") === "hour" ? "hour" : "day")); }
      catch (e) { return json({ rows: [], problem: "הורדה מ-Yahoo נכשלה: " + e.message }); }
    }
    if (base === "/api/live") {
      if (!inApp) return json({ quotes: {}, problems: [] });
      const id = url.searchParams.get("id"), latest = A["/api/run"];
      let run = latest && latest.run && (!id || String(latest.run.id) === id) ? latest.run : null;
      if (!run && id) { const hit = A["/api/run?id=" + id] || asked["/api/run?id=" + id]; run = hit && hit.run; }
      return json(await liveQuotes(run));
    }
    if (base === "/api/run" && url.searchParams.get("id")) {
      const hit = A["/api/run?id=" + url.searchParams.get("id")];
      if (hit) return json(hit);
      const latest = A["/api/run"];
      if (latest && latest.run && String(latest.run.id) === url.searchParams.get("id")) return json(latest);
      if (inApp) return askCloud("/api/run?id=" + url.searchParams.get("id"));      // an older scan: the cloud sends it
      return json({ run: null });
    }
    if (base === "/api/portfolio" && url.searchParams.get("month")) {
      const key = "/api/portfolio?month=" + url.searchParams.get("month");
      if (A[key]) return json(A[key]);
      if (inApp) return askCloud(key);
    }
    if (base === "/api/state" && A["/api/state"]) {
      const st = JSON.parse(JSON.stringify(A["/api/state"]));
      st.needs_scan = false;
      if (st.settings && st.settings.ui) st.settings.ui.auto_scan_on_open = false;
      st.phone = { generated: snap.generated, native: !!native };
      if (st.scan) st.scan.progress = cloudProgress();
      if (inApp) {
        if (cloudSecrets) st.secrets = secretsMap(Object.keys(st.secrets || {}));
        if (cloudSchedule) {
          st.schedule = { supported: true, exists: cloudSchedule.enabled };
          if (st.settings) st.settings.schedule = { enabled: cloudSchedule.enabled, time: cloudSchedule.time || "23:40" };
        }
      }
      return json(st);
    }
    if (base === "/api/similar" && inApp) {
      const got = A["/api/similar"] || { result: null };
      return json({ result: got.result, progress: cloudSimilar
        ? { running: true, text: "החיפוש רץ בענן. הוא לוקח כמה דקות (בכל זמן בעבר: יותר); המסך יתעדכן לבד כשיסתיים.", done: 0, total: 0 }
        : { running: false } });
    }
    if (base === "/api/status") {
      const sc = (A["/api/state"] || {}).scan || {};
      return json({ seq: sc.seq || 0, progress: cloudProgress(), last_result: null });
    }
    if (A[base] !== undefined) return json(A[base]);
    return json({ error: "לא זמין בטלפון" }, 404);
  }
  // the screen's actions the cloud carries out (the same list as server.PHONE_POSTS)
  const CLOUD_POSTS = new Set(["/api/settings", "/api/filters", "/api/filters/reset", "/api/formula/check", "/api/provider/check",
    "/api/telegram/find", "/api/telegram/test", "/api/whatsapp/test", "/api/email/test",
    "/api/sim/open", "/api/sim/refresh", "/api/sim/close", "/api/sim/delete",
    "/api/portfolio/add", "/api/portfolio/close", "/api/portfolio/delete",
    "/api/runs/delete", "/api/results/hide",
    "/api/backtest/apply", "/api/backtest/undo",
    "/api/watch/add", "/api/watch/remove", "/api/watch/note", "/api/watch/refresh", "/api/watch/levels", "/api/pricewatch/check",
    "/api/news/refresh",
    "/api/explain", "/api/universe/refresh"]);
  let waiting = 0, cloudScan = false, cloudSimilar = false;
  // a scan running in the cloud shows on the screen like a scan on the computer (with its cancel button)
  const cloudProgress = () => cloudScan
    ? { running: true, text: "הסריקה רצה בענן. המסך יתעדכן לבד כשתסתיים", done: 0, total: 0, stage: "cloud" }
    : { running: false, text: "" };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // a question whose answer is not in the copy (an older scan, another month): asked of the cloud, kept after
  const asked = {};
  async function askCloud(key) {
    if (asked[key]) return json(asked[key]);
    const res = await sendCommand("GET " + key, {});
    const got = await res.clone().json();
    if (got && !got.error && !got.dropped && got.ok !== false) asked[key] = got;
    return res;
  }
  async function sendCommand(base, body) {
    const id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    waiting++; status();
    try {
      await nativeCall("command", JSON.stringify({ id: id, path: base, body: body || {} }));
      const until = Date.now() + 12 * 60 * 1000;
      while (Date.now() < until) {
        await sleep(window.__phonePollMs || 12000);           // (a test can make it shorter)
        let got = null;
        try { got = (JSON.parse(await nativeCall("getCommands")).commands || []).find((c) => c.id === id); } catch (e) { /* not yet */ }
        if (got) {
          try { snap = JSON.parse(await nativeCall("getData")); } catch (e) { /* the old copy stays */ }
          return json(got.answer || { ok: true });
        }
      }
      return json({ ok: false, message: "הענן לא ענה בזמן. ייתכן שהוא עסוק בסריקה; הפעולה תתבצע כשיתפנה. בדוק שוב בעוד כמה דקות." });
    } catch (e) {
      return json({ ok: false, message: "השליחה לענן נכשלה: " + e.message });
    } finally {
      waiting--; status();
    }
  }
  async function answerPost(path, body) {
    await ready;
    const base = new URL(path, location.href).pathname.replace(/^.*\/api\//, "/api/");
    if (inApp) {
      if (base === "/api/scan") {
        try {
          await nativeCall("dispatch", "daily-scan.yml", "");
          cloudScan = true;
          watchRuns(true);
          return json({ ok: true });
        } catch (e) { return json({ ok: false, message: "לא הצלחתי להפעיל סריקה בענן: " + e.message }); }
      }
      if (base === "/api/scan/cancel") {
        try {
          const n = await nativeCall("cancelScans");
          cloudScan = false;
          return json({ ok: true, message: n === "0" ? "אין סריקה שרצה בענן" : "הסריקה בענן נעצרה" });
        }
        catch (e) { return json({ ok: false, message: e.message }); }
      }
      if (base === "/api/similar/start") {
        const params = (body && body.params) || body || {};
        if (!String(params.symbol || "").trim()) return json({ ok: false, message: "הקלד סימול של מניה" });
        try {
          await nativeCall("dispatch", "similar.yml", JSON.stringify({ params: JSON.stringify(params) }));
          cloudSimilar = true;
          watchRuns(true);
          return json({ ok: true, message: "החיפוש התחיל בענן" });
        } catch (e) { return json({ ok: false, message: "לא הצלחתי להפעיל את החיפוש בענן: " + e.message }); }
      }
      if (base === "/api/similar/cancel") {
        try { await nativeCall("cancelRuns", "similar.yml"); cloudSimilar = false; return json({ ok: true }); }
        catch (e) { return json({ ok: false, message: e.message }); }
      }
      if (base === "/api/backtest/start") {
        const b = body || {};
        if (!b.lab) return json({ ok: false, message: "הבדיקה הקצרה רצה בתוכנה במחשב. מכאן אפשר להריץ את מעבדת המסננים, בענן." });
        const inputs = { years: String(b.years || 10), symbols: String(b.max_symbols || 5000), final: b.final ? "yes" : "no",
          split: b.split === "three" ? "three" : "all", universe: "standard" };
        try {
          await nativeCall("dispatch", "filter-lab.yml", JSON.stringify(inputs));
          watchRuns(true);
          return json({ ok: true });          // the line at the top shows it running; the report comes when it ends
        } catch (e) { return json({ ok: false, message: "לא הצלחתי להפעיל את המעבדה בענן: " + e.message }); }
      }
      if (base === "/api/secret") {
        const b = body || {}, names = Object.keys(((snap.answers || {})["/api/state"] || {}).secrets || {});
        if (!names.includes(b.name)) return json({ ok: false, message: "שדה לא מוכר" });
        const value = String(b.value || "").trim();
        try { await nativeCall("setSecret", String(b.name).toUpperCase(), value); }
        catch (e) {
          return json({ ok: false, message: "השמירה בענן נכשלה: " + e.message +
            ". לטוקן של האפליקציה צריך גם את ההרשאה Secrets: Read and write (ב-GitHub, בעריכת הטוקן)." });
        }
        cloudSecrets = cloudSecrets || new Set();
        if (value) cloudSecrets.add(String(b.name).toUpperCase()); else cloudSecrets.delete(String(b.name).toUpperCase());
        return json({ ok: true, message: value ? "נשמר בענן" : "נמחק מהענן", secrets: secretsMap(names) });
      }
      if (base === "/api/schedule") {
        const b = body || {};
        try {
          const f = parseSchedule(JSON.parse(await nativeCall("readSchedule")));
          if (b.enabled && !/^\d{1,2}:\d{2}$/.test(String(b.time || ""))) return json({ ok: false, message: "שעה לא תקינה" });
          const text = scheduleText(f.text, !!b.enabled, b.time);
          if (text !== f.text) await nativeCall("writeSchedule", text, f.sha);
          cloudSchedule = parseSchedule({ sha: null, text });
        } catch (e) { return json({ ok: false, message: "לא הצלחתי לשנות את שעת הסריקה בענן: " + e.message }); }
        const sched = { enabled: cloudSchedule.enabled, time: cloudSchedule.time || b.time || "23:40" };
        return json({ ok: true, schedule: sched, exists: sched.enabled,
          message: sched.enabled ? "הסריקה בענן תרוץ כל יום מסחר בשעה " + sched.time + " (שעון ישראל). GitHub מתחיל לפעמים באיחור של כמה דקות, ובמעבר בין שעון קיץ לחורף השעה זזה בשעה - אז אפשר לעדכן אותה שוב."
                                 : "הסריקה היומית בענן כובתה. ההתראות במהלך המסחר ממשיכות." });
      }
      if (base === "/api/update/inspect") return json(await inspectZip((body || {}).data));
      if (base === "/api/update/apply") {
        try {
          const n = await nativeCall("uploadZipData", (body || {}).data || "");
          laterNote(n === "0" ? "הענן כבר מעודכן: אין בקובץ שום שינוי." :
            "העדכון נשלח לענן (" + n + " קבצים השתנו). אם השתנו המסכים, בעוד כמה דקות יופיע כאן \"עדכון לאפליקציה\".");
          watchRuns(true);
          return json({ ok: true });
        } catch (e) { return json({ ok: false, message: "ההעלאה לענן נכשלה: " + e.message }); }
      }
      if (base === "/api/update/rollback") return json({ ok: false, message: "חזרה לגרסה קודמת נעשית בתוכנה במחשב. בענן: העלה את קובץ העדכון של הגרסה הקודמת." });
      if (CLOUD_POSTS.has(base)) return sendCommand(base, body);
      return json({ ok: false, message: "את זה עושים במחשב (הפעלת רישיון, ניהול, תזמון של Windows, סודות של GitHub)." });
    }
    if (base === "/api/scan") {
      if (!native) return json({ ok: false, message: "סריקה בענן מפעילים מאפליקציית האנדרואיד, או ב-GitHub: Actions ← Daily scan ← Run workflow." });
      try {
        await nativeCall("dispatch", "daily-scan.yml");
        return json({ ok: false, message: "הסריקה בענן הופעלה. התוצאות יופיעו כאן בעוד כמה דקות (משוך למטה או פתח מחדש)." });
      } catch (e) {
        return json({ ok: false, message: "לא הצלחתי להפעיל סריקה בענן: " + e.message + ". בדוק בהגדרות האפליקציה את המאגר והטוקן." });
      }
    }
    return json({ ok: false, message: PHONE_NOTE, errors: [PHONE_NOTE] });
  }
  window.fetch = function (input, opts) {
    const path = typeof input === "string" ? input : (input && input.url) || "";
    if (/^\/api\//.test(path) || /\/api\//.test(path) && path.indexOf(location.origin) === 0) {
      let body = {};
      try { body = opts && opts.body ? JSON.parse(opts.body) : {}; } catch (e) { body = {}; }
      return (opts && opts.method === "POST") ? answerPost(path, body) : answerGet(path);
    }
    return realFetch(input, opts);
  };

  // ---------------------------------------------------------------- what the cloud is doing now (in the app)
  let statusEl = null, runsTimer = null, seenActive = false, noteText = null;
  const RUN_NAMES = { "similar.yml": "חיפוש גרף דומה", "daily-scan.yml": "סריקה", "phone-command.yml": "פעולה מהטלפון", "filter-lab.yml": "מעבדה", "alerts.yml": "בדיקת התראות", "android.yml": "בניית האפליקציה" };
  let runsText = "";
  function status(text) {
    if (text !== undefined) runsText = text;
    if (!statusEl) return;
    const parts = [];
    if (noteText) parts.push(noteText);
    if (waiting) parts.push("ממתין לתשובה מהענן (" + waiting + ")... זה לוקח בדרך כלל דקה-שתיים");
    if (runsText) parts.push(runsText);
    statusEl.textContent = parts.join(" · ");
    statusEl.style.display = parts.length ? "block" : "none";
  }
  let expectUntil = 0;
  async function watchRuns(soon) {
    if (!inApp) return;
    clearTimeout(runsTimer);
    if (soon) expectUntil = Date.now() + 90000;         // a run just asked for: GitHub lists it after some seconds
    let active = [], got = false;
    try {
      const runs = JSON.parse(await nativeCall("runs"));
      got = true;
      active = runs.filter((r) => r.status === "in_progress" || r.status === "queued");
      const names = active.map((r) => RUN_NAMES[(r.path || "").split("/").pop()] || r.name);
      const scanning = active.some((r) => /daily-scan\.yml$/.test(r.path || ""));
      if (scanning || Date.now() > expectUntil) cloudScan = scanning;
      const searching = active.some((r) => /similar\.yml$/.test(r.path || ""));
      if (searching || Date.now() > expectUntil) cloudSimilar = searching;
      status(names.length ? "בענן עכשיו: " + [...new Set(names)].join(", ") : (Date.now() < expectUntil ? "הבקשה נשלחה לענן, ממתין שהריצה תתחיל..." : ""));
    } catch (e) { /* no network now: try later */ }
    if (active.length) { seenActive = true; expectUntil = 0; }
    else if (got && seenActive && !waiting) {           // something finished: show its results, on the same tab
      seenActive = false;
      const on = document.querySelector('.tabs button[aria-selected="true"]');
      try { if (on) localStorage.setItem("phone-tab", on.dataset.tab); } catch (e) { /* no storage */ }
      location.reload();
      return;
    }
    const expecting = Date.now() < expectUntil;
    runsTimer = setTimeout(watchRuns, expecting ? 8000 : active.length ? 20000 : 90000);
  }

  function updatesPanel() {
    const box = document.createElement("div");
    box.style.cssText = "position:fixed;inset:0;z-index:2000;background:rgba(10,14,20,.85);display:flex;align-items:center;justify-content:center;padding:18px;direction:rtl";
    box.innerHTML = '<div style="background:#fff;color:#222;border-radius:14px;padding:20px;max-width:420px;width:100%;font:15px system-ui,sans-serif;line-height:1.5">' +
      '<h2 style="margin:0 0 10px">עדכונים</h2>' +
      '<h3 style="margin:10px 0 4px;font-size:16px">האפליקציה</h3><p id="u-app">בודק...</p><button id="u-install" hidden></button>' +
      '<h3 style="margin:16px 0 4px;font-size:16px">התוכנה בענן</h3><p>כשמגיע קובץ עדכון לענן (cloud-update...zip), שמור אותו בטלפון ובחר אותו כאן. האפליקציה תעלה אותו לענן בעצמה, ואם השתנה גם המסך, תציע עדכון לאפליקציה כמה דקות אחר כך.</p>' +
      '<button id="u-zip">בחר קובץ עדכון</button><p id="u-zipmsg"></p>' +
      '<button id="u-close" style="margin-top:14px">סגור</button></div>';
    const btn = "display:block;width:100%;padding:11px;margin-top:8px;border:0;border-radius:9px;font:16px system-ui,sans-serif;";
    box.querySelectorAll("button").forEach((b) => { b.style.cssText = btn + "background:#c9a24a;color:#1a1406"; });
    box.querySelector("#u-close").style.cssText = btn + "background:#eee;color:#333";
    box.querySelectorAll("h2,h3").forEach((h) => { h.style.color = "#1d2633"; });
    box.querySelector("#u-install").textContent = "התקן את הגרסה החדשה";
    box.querySelector("#u-close").addEventListener("click", () => box.remove());
    const mine = native.appVersion();
    nativeCall("checkUpdate").then((t) => {
      const v = JSON.parse(t);
      if (v.code > mine) {
        box.querySelector("#u-app").textContent = "יש גרסה חדשה: " + (v.name || "") + " (מספר " + v.code + "; מותקנת " + mine + ").";
        const b = box.querySelector("#u-install"); b.hidden = false;
        b.addEventListener("click", () => {
          box.querySelector("#u-app").textContent = "מוריד... אנדרואיד יבקש לאשר את ההתקנה.";
          nativeCall("installUpdate").catch((e) => { box.querySelector("#u-app").textContent = e.message; });
        });
      } else box.querySelector("#u-app").textContent = "האפליקציה מעודכנת (גרסה " + (v.name || "") + ", מספר " + mine + ").";
    }).catch((e) => { box.querySelector("#u-app").textContent = "עוד אין גרסה בענן, או שאין חיבור: " + e.message; });
    box.querySelector("#u-zip").addEventListener("click", () => {
      box.querySelector("#u-zipmsg").textContent = "מעלה לענן...";
      nativeCall("pickZip").then((t) => { box.querySelector("#u-zipmsg").textContent = t; watchRuns(true); })
        .catch((e) => { box.querySelector("#u-zipmsg").textContent = e.message; });
    });
    document.body.appendChild(box);
  }

  // a line at the top: where the data comes from, and the app's own settings
  function banner() {
    if (inApp) {
      const bar0 = document.createElement("div");
      // one thin line, in the app's own colours: where the data comes from and the app's own buttons
      bar0.style.cssText = "direction:rtl;font:12px system-ui,sans-serif;padding:4px 10px;background:#141922;color:#c9a55c;display:flex;gap:6px;align-items:center;flex-wrap:wrap;border-bottom:1px solid rgba(201,165,92,.25)";
      const btnCss = "border:1px solid rgba(201,165,92,.45);background:transparent;color:#e8d6a6;border-radius:999px;padding:1px 9px;font:12px system-ui,sans-serif";
      const add = (text, fn) => { const b = document.createElement("button"); b.textContent = text; b.style.cssText = btnCss; b.addEventListener("click", fn); bar0.appendChild(b); };
      const label = document.createElement("span");
      label.textContent = snap && !snap.failed ? "☁ " + new Date(snap.generated).toLocaleString("he-IL", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : (snap && snap.failed) || "";
      label.style.cssText = "margin-inline-end:auto";
      bar0.appendChild(label);
      if (snap && snap.failed) {                    // the first time, before any scan in the cloud: start one from here
        add("הפעל סריקה ראשונה בענן", async (ev) => {
          ev.target.disabled = true;
          try { await nativeCall("dispatch", "daily-scan.yml", ""); label.textContent = "הסריקה הראשונה התחילה בענן. היא לוקחת כמה דקות (לפעמים רבע שעה); המסך יתעדכן לבד כשתסתיים."; watchRuns(true); }
          catch (e) { label.textContent = "לא הצלחתי להפעיל סריקה: " + e.message; ev.target.disabled = false; }
        });
      }
      add("רענן", () => location.reload());
      add("עדכונים", updatesPanel);
      add("חיבור", () => native.openSetup());
      statusEl = document.createElement("div");
      statusEl.style.cssText = "direction:rtl;font:12px system-ui,sans-serif;padding:3px 10px;background:#22304a;color:#e8eefc;display:none";
      document.body.insertBefore(statusEl, document.body.firstChild);
      document.body.insertBefore(bar0, document.body.firstChild);
      watchRuns(false);
      try {                                           // back to the tab that was open before the page reloaded
        const tabName = localStorage.getItem("phone-tab");
        localStorage.removeItem("phone-tab");
        const btn = tabName && document.querySelector('.tabs button[data-tab="' + tabName + '"]');
        if (btn) setTimeout(() => btn.click(), 600);
      } catch (e) { /* no storage */ }
      noteText = takeNote();
      if (noteText) { status(); setTimeout(() => { noteText = null; status(); }, 180000); }
      nativeCall("checkUpdate").then((t) => {                 // say so once when a newer app is waiting
        const v = JSON.parse(t);
        if (v.code > native.appVersion()) add("⬆ עדכון", updatesPanel);
      }).catch(() => {});
      return;
    }
    if (!snap || snap.failed) return;
    const bar = document.createElement("div");
    bar.style.cssText = "direction:rtl;font:13px system-ui,sans-serif;padding:6px 12px;background:#f3ead6;color:#5a4a20;display:flex;gap:10px;align-items:center;flex-wrap:wrap";
    const when = new Date(snap.generated);
    bar.textContent = "נתונים מהענן, עודכנו " + when.toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) + ". ";
    const reload = document.createElement("button");
    reload.textContent = "רענן";
    reload.style.cssText = "border:1px solid #b8903a;background:#fff;color:#5a4a20;border-radius:6px;padding:2px 10px;font:13px system-ui,sans-serif";
    reload.addEventListener("click", () => location.reload());
    bar.appendChild(reload);
    if (native) {
      const set = document.createElement("button");
      set.textContent = "הגדרות האפליקציה";
      set.style.cssText = reload.style.cssText;
      set.addEventListener("click", () => native.openSetup());
      bar.appendChild(set);
    }
    document.body.insertBefore(bar, document.body.firstChild);
  }
  // the program's screen was laid out for a computer: on a phone, wide tables scroll sideways inside their box
  const css = document.createElement("style");
  css.textContent = "@media (max-width: 760px) { .ex-tools { gap: 6px 8px; } .tabs { overflow-x: auto; white-space: nowrap; } }";
  document.head.appendChild(css);
  document.addEventListener("DOMContentLoaded", () => { load().then(banner); });
})();
