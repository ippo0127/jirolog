/* 二郎ログ 共通スクリプト: 日本時間の営業判定・訪問記録・表示更新（日本語 / 英語） */
(function () {
  "use strict";
  const J = window.JIRO || { stores: [], holidays: {} };
  const EN = document.documentElement.lang === "en";
  const t = (ja, en) => (EN ? en : ja);
  const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  const WD = EN ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] : ["日", "月", "火", "水", "木", "金", "土"];
  const LOG_KEY = "jirolog.v1";
  const root = document.body ? document.body.dataset.root || "" : "";
  // 用語集は 12/5〜12/6 だけ「はじめて」の下にあった。そのころのリンク（guide#glossary）は用語集のページへ。
  // そのころ /glossary を開いた端末は /guide#glossary への 301 を覚えていることがあるので、行き来しないよう1回だけ
  if (location.hash === "#glossary" && /\/guide(\.html)?$/.test(location.pathname)) {
    try { if (!sessionStorage.getItem("jirolog.gl")) { sessionStorage.setItem("jirolog.gl", "1"); location.replace(root + "glossary"); } } catch (_) { /* 保存できない端末はそのまま */ }
  }

  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const toMin = (s) => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const fmt = (min) => {
    const h = Math.floor(min / 60), m = String(min % 60).padStart(2, "0");
    if (h >= 24) return EN ? `${h - 24}:${m} (+1)` : `翌${h - 24}:${m}`;
    return `${h}:${m}`;
  };
  const iso = (d) => d.toISOString().slice(0, 10);
  const shift = (dateStr, n) => { const d = new Date(dateStr + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d; };
  const sname = (s) => (EN && s.name_en) || s.name;
  const snick = (s) => (EN ? s.nick_en : s.nick) || "";
  const sarea = (s) => (EN ? s.area_label_en : s.area_label) || s.area;
  const saccess = (s) => (EN && s.access_en && s.access_en.length ? s.access_en : s.access) || [];

  // 日本は夏時間がないので UTC+9 で固定
  function now() {
    const d = new Date(Date.now() + 9 * 3600e3);
    return { date: iso(d), dow: d.getUTCDay(), min: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }

  // その日の営業時間。[] = 休み、null = 要確認
  function rangesOn(store, dateStr, dow) {
    // 年末年始などの特別営業（data/special_hours.json）はふだんの営業より優先。null は要確認
    if (store.sp && dateStr in store.sp) return store.sp[dateStr];
    const h = store.hours || {};
    if (J.holidays[dateStr]) return "holiday" in h ? h.holiday : null;
    const r = h[DAYS[dow]];
    return r === undefined ? null : r;
  }

  function nextOpen(store, n) {
    for (let i = 1; i <= 7; i++) {
      const d = shift(n.date, i);
      const r = rangesOn(store, iso(d), d.getUTCDay());
      if (r === null) return null;
      if (r.length) {
        const md = `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
        const when = i === 1 ? t("明日", "tomorrow") : EN ? `${WD[d.getUTCDay()]} ${md}` : `${md}(${WD[d.getUTCDay()]})`;
        return `${when} ${fmt(toMin(r[0][0]))}${t("〜", "")}`;
      }
    }
    return null;
  }

  function rangesText(r) {
    if (r === null) return t("要確認", "check");
    if (!r.length) return t("休み", "closed");
    return r.map(([a, b]) => `${fmt(toMin(a))}${t("〜", "–")}${fmt(toMin(b))}`).join(" / ");
  }

  /** state: open | soon | closed | off | unk */
  function status(store, n) {
    n = n || now();
    if (store.status === "closed") return { state: "off", short: t("閉店", "Closed"), label: t("閉店しました", "Permanently closed") };
    if (store.status === "temporarily_closed") return { state: "off", short: t("休業中", "On break"), label: t("休業中", "Temporarily closed") };
    if (store.status === "upcoming") return { state: "unk", short: t("開店予定", "Coming soon"), label: t("開店予定", "Opening soon") };

    const today = rangesOn(store, n.date, n.dow);
    const y = shift(n.date, -1);
    const yr = rangesOn(store, iso(y), y.getUTCDay()) || [];
    for (const [, b] of yr) {
      const B = toMin(b) - 1440;
      if (B > 0 && n.min < B) return { state: "open", short: t("営業中", "Open"), label: t(`営業中 · ${fmt(B)}頃まで`, `Open · until about ${fmt(B)}`), today };
    }
    const hol = J.holidays[n.date];
    const nx = () => { const x = nextOpen(store, n); return x ? t(` · 次は${x}`, ` · next: ${x}`) : ""; };
    // 年末年始などの特別営業の日（data/special_hours.json）
    const sp = store.sp && n.date in store.sp ? J.season || { label: "特別営業", label_en: "special hours" } : null;
    if (today === null) {
      const label = sp ? t(`${sp.label}の営業は要確認`, `${sp.label_en}: check the official account`)
        : hol ? t(`今日は祝日（${hol}）· 営業は要確認`, "Public holiday today · check the official account") : t("今日の営業は要確認", "Check today’s hours");
      return { state: "unk", short: t("要確認", "Check"), label, today };
    }
    if (!today.length) {
      const label = sp ? t(`${sp.label}の休み`, `Closed for the ${sp.label_en}`)
        : hol ? t(`祝日（${hol}）は休み`, "Closed on public holidays") : t("今日は定休日", "Closed today");
      return { state: "off", short: sp ? t("休み", "Closed today") : t("定休", "Closed today"), label: label + nx(), today };
    }
    for (const [a, b] of today) {
      const A = toMin(a), B = toMin(b);
      if (n.min >= A && n.min < B) {
        const soonEnd = B - n.min <= 30;
        const s = soonEnd ? t("まもなく終了", "Closing soon") : t("営業中", "Open");
        return { state: "open", short: s, label: t(`${s} · ${fmt(B)}頃まで`, `${s} · until about ${fmt(B)}`), today };
      }
      if (n.min < A) {
        const soon = A - n.min <= 60;
        return {
          state: soon ? "soon" : "closed",
          short: soon ? t("まもなく", "Soon") : t("時間外", "Closed now"),
          label: soon ? t(`まもなく開店 · ${fmt(A)}〜`, `Opens soon · ${fmt(A)}`) : t(`営業時間外 · ${fmt(A)}〜`, `Closed now · opens ${fmt(A)}`),
          today,
        };
      }
    }
    return { state: "closed", short: t("本日終了", "Done today"), label: t("今日の営業は終了", "Closed for today") + nx(), today };
  }

  // ---- 訪問ログ (localStorage)
  const log = {
    load() {
      try { const v = JSON.parse(localStorage.getItem(LOG_KEY)); return v && Array.isArray(v.entries) ? v : { entries: [] }; }
      catch (_) { return { entries: [] }; }
    },
    save(data) {
      try { localStorage.setItem(LOG_KEY, JSON.stringify(data)); return true; } catch (_) { return false; }
    },
    counts() {
      const c = {};
      for (const e of log.load().entries) c[e.store] = (c[e.store] || 0) + 1;
      return c;
    },
  };

  const activeStores = () => J.stores.filter((s) => s.status === "open" || s.status === "temporarily_closed");
  const byId = Object.fromEntries(J.stores.map((s) => [s.id, s]));

  // 押すと開く欄の写真は、開いたときに読む（閉じたままの写真で通信しない）
  document.addEventListener("toggle", (ev) => {
    const d = ev.target;
    if (d && d.open && d.querySelectorAll) d.querySelectorAll("img[data-src]").forEach((img) => { img.src = img.dataset.src; img.removeAttribute("data-src"); });
  }, true);

  // 今週（月曜から）・今月・今年の杯数。ランキングと同じ数え方
  const mondayOf = (d) => { const x = new Date(d + "T00:00:00Z"); return iso(new Date(x.getTime() - ((x.getUTCDay() + 6) % 7) * 864e5)); };
  function nowPeriods(entries) {
    const today = now().date, week = mondayOf(today), out = { week: 0, month: 0, year: 0 };
    for (const e of entries) {
      if (mondayOf(e.date) === week) out.week++;
      if (e.date.slice(0, 7) === today.slice(0, 7)) out.month++;
      if (e.date.slice(0, 4) === today.slice(0, 4)) out.year++;
    }
    return out;
  }
  // 今週・今月・今年・通算を4つ並べる（分からない期間は「—」）
  // 今週・今月・今年・通算の杯数を1行に（X の「フォロー中・フォロワー」のような並び）
  // ranks: ランキングで5位以内に入っている期間の順位（{week: 2, all: 1} など）。入っている期間だけ、杯数の横に「2位」
  function periodsHTML(pc, total, ranks) {
    const n = (v) => (v === undefined || v === null ? "—" : Number(v) || 0);
    const rk = ranks || {};
    return [[n(pc.week), t("今週", "this week"), rk.week], [n(pc.month), t("今月", "this month"), rk.month],
      [n(pc.year), t("今年", "this year"), rk.year], [Number(total) || 0, t("通算", "all time"), rk.all]]
      .map(([v, l, r]) => {
        const badge = r ? ` <span class="u-rank">${t(`${r}位`, `#${r}`)}</span>` : "";
        return EN ? `<span><b>${v}</b> ${l}${badge}</span>` : `<span>${l} <b>${v}</b>杯${badge}</span>`;
      }).join("");
  }

  // ランキングの並びと順位（杯数の多い順。同じ杯数なら同じ順位で、並びはサーバーの順のまま）。ランキングのページ・マイログ・公開ページで同じ数え方
  function rankRows(users) {
    const rows = (users || []).map((u) => ({ ...u, n: Number(u.bowls) || 0 })).sort((x, y) => y.n - x.n);
    let rank = 0, prev = null;
    rows.forEach((u, i) => { if (u.n !== prev) { rank = i + 1; prev = u.n; } u.rank = rank; });
    return rows;
  }
  // その人が5位以内に入っている期間の順位（週間・月間・年間・通算）。読めなかった期間は入れない
  const RANK_TOP = 5;
  async function topRanks(handle) {
    const api = document.body.dataset.api, out = {};
    if (!api || !handle) return out;
    await Promise.all(["week", "month", "year", "all"].map(async (period) => {
      try {
        const r = await fetch(api + "/api/ranking" + (period === "all" ? "" : `?period=${period}`));
        if (!r.ok) return;
        const me = rankRows((await r.json()).users).find((u) => u.handle === handle);
        if (me && me.n > 0 && me.rank <= RANK_TOP) out[period] = me.rank;
      } catch (_) { /* 読めなければ出さない */ }
    }));
    return out;
  }

  // 制覇状況の店ごとの一覧（counts は {店id: 杯数}）。1店だけの地方は「そのほか」にまとめ、閉店した店は行ったところだけ出す
  function stampHTML(counts) {
    const groups = {}, rows = [], single = [];
    for (const s of activeStores()) (groups[sarea(s)] = groups[sarea(s)] || []).push(s);
    for (const [name, list] of Object.entries(groups)) { if (list.length > 1) rows.push([name, list]); else single.push(...list); }
    if (single.length) rows.push([t("そのほか", "Others"), single]);
    const closed = J.stores.filter((s) => s.status === "closed" && counts[s.id]);
    if (closed.length) rows.push([t("閉店", "Closed"), closed, true]);
    const chip = (s) => {
      const n = counts[s.id] || 0;
      return `<li><a class="stamp${n ? " on" : ""}" href="${root}stores/${esc(s.id)}">${esc(sname(s))}${n ? `<b>${t(`${n}杯`, `×${n}`)}</b>` : ""}</a></li>`;
    };
    return rows.map(([name, list, all]) => `<div class="stamp-row"><div class="stamp-area">${esc(name)}` +
      `${all ? "" : `<span>${list.filter((s) => counts[s.id]).length}/${list.length}</span>`}</div><ul class="stamps">${list.map(chip).join("")}</ul></div>`).join("");
  }

  // 地図アプリで店を開く（build.py の map_urls と同じ形）。一覧の「マップ」はふだん Google マップで、
  // Apple の端末で前に「Apple マップで開く」を選んだ人は Apple マップ（選んだほうを覚える。data-maps-pick）
  const APPLE = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent); // iPad は Macintosh を名乗る
  const MAPS_KEY = "jirolog.maps";
  function mapsPref() {
    try { return APPLE && localStorage.getItem(MAPS_KEY) === "apple" ? "apple" : "google"; } catch (_) { return "google"; }
  }
  function mapsURL(s, kind) {
    const name = s.fn || s.name;
    if ((kind || mapsPref()) === "apple") {
      const q = new URLSearchParams({ q: name });
      if (s.lat) q.set("ll", `${s.lat},${s.lng}`); else q.set("address", s.ad || "");
      return "https://maps.apple.com/?" + q;
    }
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(name + " " + (s.ad || ""));
  }
  const mapLink = (s) => s.status === "closed" ? "" :
    `<a class="sc-map" href="${esc(mapsURL(s))}" rel="noopener" target="_blank" data-maps="${esc(s.id)}">${t("マップ", "Map")}</a>`;
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest && ev.target.closest("[data-maps-pick]");
    if (a) try { localStorage.setItem(MAPS_KEY, a.dataset.mapsPick); } catch (_) { /* 覚えられない端末はいつも Google マップ */ }
  });

  function cardHTML(s, st) {
    return `<li class="store-card" data-id="${esc(s.id)}"><a href="${root}stores/${esc(s.id)}">
      <span class="sc-line1"><span class="sc-name">${esc(sname(s))}</span><span class="sc-nick">${esc(EN ? "" : snick(s))}</span></span>
      <span class="sc-line2"><span class="sc-area">${esc(sarea(s))}</span><span class="live-badge ${st.state}">${esc(st.short)}</span><span class="sc-today">${esc(st.label)}</span></span></a>
      <span class="sc-visited" data-visited="${esc(s.id)}" hidden>${t("行った", "Visited")}</span>${mapLink(s)}</li>`;
  }

  function render() {
    const n = now();
    const counts = log.counts();
    const hol = J.holidays[n.date];
    document.querySelectorAll("[data-clock]").forEach((el) => {
      el.textContent = EN ? `${fmt(n.min)} (${WD[n.dow]}${hol ? ", holiday" : ""})` : `${fmt(n.min)}（${WD[n.dow]}${hol ? "・祝" : ""}）`;
    });

    const statuses = {};
    for (const s of J.stores) statuses[s.id] = status(s, n);

    document.querySelectorAll("[data-live]").forEach((el) => {
      const st = statuses[el.dataset.live]; if (!st) return;
      el.className = "live-badge " + st.state; el.textContent = st.short;
      const card = el.closest(".store-card"); if (card) card.classList.toggle("is-off", st.state === "off");
    });
    document.querySelectorAll("[data-today]").forEach((el) => {
      const st = statuses[el.dataset.today]; if (!st) return;
      el.textContent = st.today !== undefined ? `${t("今日", "Today")} ${rangesText(st.today)}` : st.label;
    });
    document.querySelectorAll("[data-live-line]").forEach((el) => {
      const st = statuses[el.dataset.liveLine]; if (!st) return;
      el.className = "live-line " + st.state; el.textContent = st.label;
    });
    document.querySelectorAll("table.week:not([data-static])").forEach((tb) => {
      const key = hol ? "holiday" : DAYS[n.dow];
      tb.querySelectorAll("tr").forEach((tr) => tr.classList.toggle("is-today", tr.dataset.day === key));
    });

    const open = J.stores.filter((s) => statuses[s.id].state === "open");
    document.querySelectorAll("[data-open-count]").forEach((el) => { el.textContent = open.length; });
    document.querySelectorAll("[data-open-list]").forEach((ul) => {
      ul.innerHTML = open.map((s) => cardHTML(s, statuses[s.id])).join("");
      const empty = document.querySelector("[data-open-empty]"); if (empty) empty.hidden = open.length > 0;
    });

    document.querySelectorAll("[data-visited]").forEach((el) => { el.hidden = !counts[el.dataset.visited]; });
    if (mapsPref() === "apple") document.querySelectorAll("a[data-maps]").forEach((a) => { const s = byId[a.dataset.maps]; if (s) a.href = mapsURL(s, "apple"); });
    document.querySelectorAll("[data-visited-pill]").forEach((el) => {
      const c = counts[el.dataset.visitedPill] || 0; el.hidden = !c; el.textContent = t(`記録 ${c} 杯`, `${c} visit${c === 1 ? "" : "s"} logged`);
    });
    document.querySelectorAll("[data-progress]").forEach((el) => {
      const act = activeStores(), done = act.filter((s) => counts[s.id]).length;
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      el.querySelector(".bar span").style.width = (act.length ? (100 * done) / act.length : 0) + "%";
      el.querySelector("[data-progress-text]").textContent = total
        ? t(`${act.length} 店中 ${done} 店に行きました（${total} 杯）`, `${done} of ${act.length} shops visited (${total} bowls)`)
        : t("まだ記録がありません", "Nothing logged yet");
    });
    document.dispatchEvent(new CustomEvent("jiro:render", { detail: { now: n, statuses } }));
  }

  // オフライン対応: Service Worker を登録する（ページ・全店の情報を端末に保存し、電波がなくても開けるように）
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}));
  }
  // 電波がないときは、保存した情報の日付を出す
  function offlineNote() {
    let el = document.getElementById("offline-note");
    if (navigator.onLine) { if (el) el.remove(); return; }
    if (!el) {
      el = document.createElement("p");
      el.id = "offline-note";
      el.className = "offline-note";
      const main = document.querySelector("main");
      if (main) main.prepend(el);
    }
    el.textContent = t(`オフラインで表示しています（情報は ${J.updated || "前回"} 時点）`, `Offline (information as of ${J.updated || "your last visit"})`);
  }
  addEventListener("online", offlineNote);
  addEventListener("offline", offlineNote);
  offlineNote();

  // 公開プロフィールの顔: 写真があれば写真、なければ既定のアイコン（ヤサイを盛った丼）
  // 画像は言語の根（英語版は en/）ではなく、共通の assets/ にある
  const DEFAULT_AVATAR = (document.body ? document.body.dataset.assets || "" : "") + "assets/avatar.svg";

  // ---- どこで開いているか。アプリの中のブラウザ（LINE・X・Instagram・Google アプリなど）と、iPhone のホーム画面に追加した二郎ログは、
  // どちらも Safari・Chrome とは記録の保存場所が別（Safari でつけた記録が出てこない）。マイログで案内する（account.js の drawWhere）
  const UA = navigator.userAgent, IOS = /iPhone|iPad|iPod/.test(UA);
  const standalone = navigator.standalone === true || !!(window.matchMedia && matchMedia("(display-mode: standalone)").matches);
  const inApp = standalone ? "" : / Line\//.test(UA) ? "LINE" : /Instagram/.test(UA) ? "Instagram" : /FBAN|FBAV|FB_IAB/.test(UA) ? "Facebook"
    : /Twitter/.test(UA) ? "X" : /YJApp/.test(UA) ? "Yahoo! JAPAN" : IOS && /\bGSA\//.test(UA) ? "Google"
    : (IOS && !/Safari\//.test(UA)) || (/Android/.test(UA) && /; wv\)/.test(UA)) ? "app" : "";
  // Android はホーム画面に追加しても Chrome と同じ保存場所なので、別になるのは iPhone・iPad・Mac だけ
  const where = { inApp, homeApp: standalone && !/Android/.test(UA), ios: IOS };
  // LINE の中では、まだ記録のない人がマイログへのリンクを押したら、ふだんのブラウザで開く（LINE の openExternalBrowser=1）
  const XB = "openExternalBrowser";
  const fresh = () => { try { return !log.load().entries.length && !localStorage.getItem("jirolog.account.v1"); } catch (_) { return false; } };
  if (inApp === "LINE") {
    document.addEventListener("click", (ev) => {
      const a = ev.target.closest && ev.target.closest("a[href]");
      if (!a || !fresh()) return;
      const u = new URL(a.href, location.href);
      if (u.origin !== location.origin || !/^\/(en\/)?log(\.html)?$/.test(u.pathname) || u.searchParams.has(XB)) return;
      u.searchParams.set(XB, "1");
      a.href = u.href;
    }, true);
  } else if (new URLSearchParams(location.search).has(XB)) {
    // ブラウザで開き直したあとは、アドレスから外しておく
    const u = new URL(location.href);
    u.searchParams.delete(XB);
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }

  window.JL = { J, EN, t, esc, now, status, rangesOn, rangesText, toMin, fmt, iso, log, byId, activeStores, stampHTML, nowPeriods, periodsHTML, rankRows, topRanks, RANK_TOP, cardHTML, render, root, APPLE, mapsURL, WD, DAYS, sname, snick, sarea, saccess, DEFAULT_AVATAR, where };

  // 広告を止めた端末（?noads=1 を開いた端末。layout の noads_js）では、下にそう出して戻すリンクを見せる
  if (document.documentElement.classList.contains("noads")) { const n = document.querySelector("[data-noads-line]"); if (n) n.hidden = false; }

  // 「あなたは◯人目の閲覧者です」: 1回の来訪（タブを閉じるまで）につき1回だけ数える。送るのは「来た」ことだけ
  async function visits() {
    const url = document.body.dataset.views;
    const line = document.querySelector("[data-views-line]");
    // 手元の確認（localhost）では数えない
    if (!url || !line || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;
    let n = null;
    try { n = JSON.parse(sessionStorage.getItem("jl.visits")); } catch (_) { /* 使えないブラウザもある */ }
    if (n == null) {
      try {
        const r = await fetch(url, { method: "POST", body: JSON.stringify({ path: "/" }), headers: { "Content-Type": "text/plain" } });
        if (!r.ok) return;
        n = (await r.json()).total;
        try { sessionStorage.setItem("jl.visits", JSON.stringify(n)); } catch (_) { /* 保存できなくても表示はする */ }
      } catch (_) { return; }
    }
    line.querySelector("[data-visits]").textContent = Number(n).toLocaleString(EN ? "en-US" : "ja-JP");
    line.hidden = false;
  }

  // シェア: スマホなどは端末の共有メニュー、ほかは X・LINE・URL コピー
  function shareBar() {
    const bar = document.querySelector("[data-share]");
    if (!bar) return;
    const url = bar.dataset.url, title = bar.dataset.title;
    const native = bar.querySelector("[data-share-native]");
    if (navigator.share && native) {
      native.hidden = false;
      native.addEventListener("click", () => navigator.share({ title, url }).catch(() => {}));
    }
    const copy = bar.querySelector("[data-copy-url]");
    if (copy) copy.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(url); copy.textContent = t("コピーしました", "Copied"); }
      catch (_) { prompt(t("この URL をコピーしてください", "Copy this link"), url); }
    });
  }

  function start() {
    shareBar();
    visits();
    render();
    // 分が変わるたびに更新
    const wait = 60000 - (Date.now() % 60000) + 50;
    setTimeout(() => { render(); setInterval(render, 60000); }, wait);
    window.addEventListener("storage", (ev) => { if (ev.key === LOG_KEY) render(); });
  }
  // defer 読み込みの各ページ用スクリプトがリスナーを登録してから最初の描画をする
  if (document.readyState === "complete") start(); else document.addEventListener("DOMContentLoaded", start);
})();
