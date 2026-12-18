/* 公開プロフィール（u/?h=ID）・ランキング・みんなの最近の一杯（ひろば）と、店のページの「みんなの一杯」 */
(function () {
  "use strict";
  const API = document.body.dataset.api;
  const { EN, t, esc, byId, activeStores, stampHTML, periodsHTML, rankRows, RANK_TOP, root, WD, sname, DEFAULT_AVATAR } = window.JL;
  // 顔: 写真があれば写真、なければ既定のアイコン
  const avatarUrl = (h, av) => `${API}/api/avatar?h=${encodeURIComponent(h)}&v=${Number(av) || 0}`;
  function face(handle, _icon, av, big, size) {
    const src = av ? avatarUrl(handle, av) : DEFAULT_AVATAR;
    const n = size || (big ? 64 : 28);
    return `<img class="u-photo${big ? " u-photo-lg" : ""}" src="${esc(src)}" alt="" width="${n}" height="${n}" loading="lazy" decoding="async">`;
  }

  async function get(path) {
    try {
      const r = await fetch(API + path);
      let data = {};
      try { data = await r.json(); } catch (_) { /* 中身なし */ }
      return { ok: r.ok, status: r.status, data };
    } catch (_) {
      return { ok: false, status: 0, data: {} };
    }
  }

  // ---- ほかの人が書いた文は、決まった言葉でできているときだけ出す
  // メニュー: その店のメニューか、記録フォームの候補にある名前だけ
  const PRESET_PAIRS = [["小ラーメン", "Small ramen"], ["小豚ラーメン", "Small ramen + extra pork"], ["大ラーメン", "Large ramen"],
    ["大豚ラーメン", "Large ramen + extra pork"], ["小ラーメン 麺少なめ", "Small ramen, less noodles"], ["汁なし", "Shiru-nashi"], ["つけ麺", "Tsukemen"]];
  const PRESETS = new Map(PRESET_PAIRS.flatMap(([ja, en]) => [[ja, t(ja, en)], [en, t(ja, en)]]));
  function menuText(x) {
    const s = byId[x.store];
    const names = new Map();
    for (const m of (s && s.menu) || []) {
      const shown = EN ? m.e || m.n : m.n;
      names.set(m.n, shown);
      if (m.e) names.set(m.e, shown);
    }
    const parts = Array.isArray(x.items) && x.items.length ? x.items : String(x.menu || "").split(" + ");
    if (!x.items && PRESETS.has(String(x.menu || "").trim())) return PRESETS.get(String(x.menu).trim());
    return parts.map((n) => String(n).trim()).map((n) => names.get(n) || PRESETS.get(n) || "").filter(Boolean).join(" + ");
  }

  // コール: ヤサイ・ニンニク・アブラ・カラメ・マシ などの組み合わせだけ
  const CALL_WORDS = [
    "ヤサイ", "野菜", "ニンニク", "大蒜", "アブラ", "脂", "油", "カラメ", "辛目", "マシ", "増シ", "増", "スコシ", "少シ", "少ナメ", "少量", "少", "スクナメ",
    "チョイ", "チョット", "ヌキ", "抜キ", "ナシ", "無シ", "無", "イラナイ", "全部", "ゼンブ", "全", "ゼン", "ソノママ", "普通", "フツウ", "フツー",
    "オオメ", "多メ", "多", "デ", "ト", "オ願イシマス", "オネガイシマス", "オ願イ", "オネガイ", "ショウガ", "ショーガ", "生姜", "唐辛子", "トウガラシ", "一味", "七味",
    "魚粉", "ギョフン", "ネギ", "玉ネギ", "タマネギ", "ニラ", "生卵", "卵", "タマゴ", "チーズ", "粉チーズ", "マヨ", "マヨネーズ", "ラー油", "辛", "カラ",
    "麺", "メン", "カタメ", "硬メ", "固メ", "ヤワメ", "柔ラカメ", "半分", "ハンブン", "汁", "ツユ", "ダブル", "ダブ",
    "yasai", "ninniku", "abura", "karame", "mashi", "sukoshi", "sukuname", "nuki", "nashi", "zenbu", "zen", "sonomama", "de", "to", "onegaishimasu",
    "futsu", "futsuu", "oome", "katame", "yawame", "men", "hanbun", "garlic", "vegetables", "vegetable", "veggies", "veg", "backfat", "fat", "back",
    "extra", "more", "less", "little", "alittle", "a", "no", "none", "normal", "all", "everything", "asis", "sauce", "soysauce", "soy", "with", "and",
    "please", "plain", "noodles", "noodle", "half", "firm", "soft", "ginger", "egg", "cheese", "mayo", "spicy", "chili", "double",
  ].map((w) => w.normalize("NFKC").toLowerCase());
  const kata = (s) => s.replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60));
  function callText(call) {
    const raw = String(call || "").trim();
    const s = kata(raw.normalize("NFKC").toLowerCase()).replace(/[\s、。・,.\/+&!?！？~〜（）()-]/g, "");
    if (!s || raw.length > 40) return "";
    // 頭から順に、どこまで決まった言葉だけで区切れるかを調べる
    const ok = new Array(s.length + 1).fill(false);
    ok[0] = true;
    for (let i = 0; i < s.length; i++) if (ok[i]) for (const w of CALL_WORDS) if (s.startsWith(w, i)) ok[i + w.length] = true;
    return ok[s.length] ? raw : "";
  }

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function whenText(w) {
    const [y, m, d] = String(w).split("-");
    if (!d) return EN ? `${MONTHS[Number(m) - 1]} ${y}` : `${y}年${Number(m)}月`;
    const wd = WD[new Date(`${w}T00:00:00Z`).getUTCDay()];
    return EN ? `${wd} ${w}` : `${y}/${m}/${d}(${wd})`;
  }
  // タイムラインの日付: 今年なら「12/6(土)」、日付を出さない人は「2026年12月」
  function tlWhen(w) {
    const [y, m, d] = String(w).split("-");
    if (!d || y !== window.JL.now().date.slice(0, 4)) return whenText(w);
    const wd = WD[new Date(`${w}T00:00:00Z`).getUTCDay()];
    return EN ? `${MONTHS[Number(m) - 1]} ${Number(d)}` : `${Number(m)}/${Number(d)}(${wd})`;
  }
  // 記録の写真（開いたときに読む）
  const photoImg = (key) => (/^[a-z0-9]{20}$/.test(key || "") ? `<img class="li-photo" data-src="${API}/api/photo?k=${key}" alt="${t("写真", "Photo")}">` : "");
  // コメント（本人が書いた公開のひとこと）。サーバーが使えない言葉・URL を落としたものだけが来る
  const commentText = (c) => (typeof c === "string" ? c.trim().slice(0, 140) : "");
  const storeLink = (s) => `<a href="${root}stores/${esc(s.id)}">${esc(sname(s))}</a>${s.status === "closed" ? `<span class="small muted">${t("（閉店）", " (closed)")}</span>` : ""}`;

  // ---------------------------------------------------------------- 公開プロフィール
  async function profilePage(page) {
    const status = page.querySelector("[data-user-status]");
    const h = String(new URLSearchParams(location.search).get("h") || "").toLowerCase();
    // シェアボタンが、このページ（?h= 付き）を共有するように
    const bar = document.querySelector("[data-share]");
    const retarget = (text) => {
      if (!bar || !/^[a-z0-9_]{3,20}$/.test(h)) return;
      const url = new URL(`${root}u/?h=${h}`, location.href).href;
      bar.dataset.url = url;
      for (const a of bar.querySelectorAll("a[href]")) {
        const x = new URL(a.href);
        if (!x.searchParams.has("url")) continue;
        x.searchParams.set("url", url);
        if (text && x.searchParams.has("text")) x.searchParams.set("text", text);
        a.href = x.href;
      }
    };
    retarget();
    if (!/^[a-z0-9_]{3,20}$/.test(h)) { status.textContent = t("ページが見つかりませんでした。", "Page not found."); return; }
    const r = await get(`/api/user?h=${encodeURIComponent(h)}`);
    if (!r.ok) {
      status.textContent = r.status === 404 ? t("このページは見つかりませんでした（公開をやめた可能性があります）。", "This page was not found (it may have been unpublished).")
        : t("読み込めませんでした。時間をおいて開き直してください。", "Could not load. Please try again later.");
      return;
    }
    const u = r.data;
    document.title = `${u.name}（@${u.handle}）｜` + t("二郎ログ", "Jiro Log");
    if (bar) bar.dataset.title = document.title;
    retarget(t(`${u.name}（@${u.handle}）｜ラーメン二郎 直系 ${Number(u.shops) || 0} 店・${Number(u.bowls) || 0} 杯`, `${u.name} (@${u.handle}) | Ramen Jiro: ${Number(u.shops) || 0} shops, ${Number(u.bowls) || 0} bowls`));
    page.querySelector("[data-user-name]").textContent = u.name;
    const pr = u.profile || {};
    page.querySelector("[data-user-icon]").innerHTML = face(u.handle, pr.icon, pr.av, true);
    const bio = page.querySelector("[data-user-bio]");
    if (pr.bio) { bio.textContent = pr.bio; bio.hidden = false; }
    const facts = [];
    const home = (pr.fav || []).find((id) => byId[id]);
    if (home) facts.push(`<li><strong>${t("ホーム二郎", "Home Jiro")}</strong> ${storeLink(byId[home])}</li>`);
    if (/^[A-Za-z0-9_]{1,15}$/.test(pr.x || "")) facts.push(`<li><strong>X</strong> <a href="https://x.com/${esc(pr.x)}" rel="nofollow ugc noopener" target="_blank">@${esc(pr.x)}</a></li>`);
    const fl = page.querySelector("[data-user-facts]");
    if (facts.length) { fl.innerHTML = facts.join(""); fl.hidden = false; }
    page.querySelector("[data-user-handle]").textContent = `@${u.handle}`;
    // 自分のページなら「プロフィールを編集」と「記録する」（マイログへ）を出し、「報告」は出さない
    let mine = "";
    try { mine = (JSON.parse(localStorage.getItem("jirolog.account.v1")) || {}).handle || ""; } catch (_) { /* 読めない環境 */ }
    const self = mine === u.handle;
    page.querySelectorAll("[data-self-only]").forEach((el) => { el.hidden = !self; });
    page.querySelectorAll("[data-other-only]").forEach((el) => { el.hidden = self; });
    page.querySelector("[data-user-since]").textContent = [
      t(`${whenText(u.since)}から公開`, `Public since ${whenText(u.since)}`),
    ].filter(Boolean).join(" · ");

    // 今週（月曜から）・今月・今年・通算の杯数。数え方はランキングと同じ
    // ランキングで5位以内に入っている期間は、杯数の横に順位を出す
    let pcNow = u.periods || {}, ranks = {};
    const drawPeriods = () => { page.querySelector("[data-user-periods]").innerHTML = periodsHTML(pcNow, u.bowls, ranks); };
    drawPeriods();
    if (!u.periods) periodsFromRanking(u.handle).then((pc) => { pcNow = pc; drawPeriods(); });
    window.JL.topRanks(u.handle).then((rk) => { ranks = rk; drawPeriods(); });

    const visited = (u.stores || []).filter((x) => byId[x.id]);
    const counts = Object.fromEntries(visited.map((x) => [x.id, x.n]));
    const act = activeStores();
    const done = act.filter((s) => counts[s.id]).length;
    page.querySelector("[data-user-stats]").innerHTML = [
      [`${done}<small>/${act.length}</small>`, t("訪問 店", "shops visited")],
    ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("");
    page.querySelector("[data-user-bar]").style.width = (act.length ? (100 * done) / act.length : 0) + "%";

    page.querySelector("[data-user-stamps]").innerHTML = stampHTML(counts);


    // 記録一覧: 全部の記録を新しい順に50件ずつ出し、「もっと見る」でさらに50件。年・年月を選ぶとその分だけにする（マイログと同じ）。
    // サーバーは新しい50件と月ごとの杯数を返すので、それより前は、出す件数に届くまでの月だけ ?m= で読みに行く
    const listEl = page.querySelector("[data-user-recent]"), monthSel = page.querySelector("[data-user-month]");
    const moreBox = page.querySelector("[data-user-more]"), moreBtn = moreBox.querySelector("button");
    // 押すと開く: 閉じているときは日付と店だけ。開くとメニュー・コールと店のページ
    const item = (x) => {
      const s = byId[x.store];
      const rows = [[t("メニュー", "Order"), menuText(x)], [t("コール", "Call"), callText(x.call)], [t("コメント", "Comment"), commentText(x.comment)]].filter(([, v]) => v);
      return `<li class="log-item log-fold"><details><summary><span class="date">${esc(whenText(x.when))}</span><span class="li-store">${esc(sname(s))}` +
        `${s.status === "closed" ? `<span class="small muted">${t("（閉店）", " (closed)")}</span>` : ""}${x.photo ? `<span class="li-tag">${t("写真", "Photo")}</span>` : ""}</span></summary>` +
        photoImg(x.photo) + (rows.length ? `<dl class="li-more">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "") +
        `<div class="actions"><a class="btn btn-small" href="${root}stores/${esc(s.id)}">${t("店のページ", "Shop page")}</a></div></details></li>`;
    };
    const drawList = (list, empty) => { listEl.innerHTML = list.filter((x) => byId[x.store]).map(item).join("") || `<li class="muted">${empty}</li>`; };
    const latest = u.recent || []; // 新しい50件
    // 月ごとの杯数。サーバーが返さない版では手元の50件から数え、50件ちょうどならいちばん古い月は途中までかもしれないので外す
    let months = u.months;
    const full = !!months;
    if (!months) {
      months = {};
      for (const x of latest) months[x.when.slice(0, 7)] = (months[x.when.slice(0, 7)] || 0) + 1;
      if (latest.length >= 50) delete months[latest[latest.length - 1].when.slice(0, 7)];
    }
    const keys = Object.keys(months).sort().reverse();
    // 選ぶ欄: すべて・年月（新しい順）。2年以上にまたがるときは、各年の月の前に「2026年」も入れる
    const years = {};
    for (const m of keys) years[m.slice(0, 4)] = (years[m.slice(0, 4)] || 0) + months[m];
    const multiYear = Object.keys(years).length > 1;
    const opt = (v, label, n) => `<option value="${v}">${esc(label)}${t(`（${n}）`, ` (${n})`)}</option>`;
    let opts = opt("all", t("すべて", "All"), keys.reduce((a, m) => a + months[m], 0)), lastY = "";
    for (const m of keys) {
      const y = m.slice(0, 4);
      if (multiYear && y !== lastY) opts += opt(y, t(`${y}年`, y), years[y]);
      lastY = y;
      opts += opt(m, whenText(m), months[m]);
    }
    monthSel.innerHTML = opts;
    monthSel.value = "all";
    monthSel.hidden = !latest.length;
    const PAGE = 50;
    let limit = PAGE, seq = 0;
    const byMonth = {}; // 読みに行った月の記録（読めなかった月は入れず、次にまた読む）
    async function monthList(m) {
      const have = latest.filter((x) => x.when.startsWith(m));
      if (!full || have.length >= months[m]) return have;
      if (!(m in byMonth)) {
        const r2 = await get(`/api/user?h=${encodeURIComponent(u.handle)}&m=${m}`);
        if (r2.ok) byMonth[m] = r2.data.recent || [];
      }
      return byMonth[m] || have;
    }
    async function showList() {
      const f = monthSel.value, my = ++seq;
      const ms = keys.filter((m) => f === "all" || m.startsWith(f));
      const count = ms.reduce((a, m) => a + months[m], 0);
      const need = [];
      for (let n = 0, i = 0; i < ms.length && n < limit; i++) { need.push(ms[i]); n += months[ms[i]]; }
      if (!moreBox.hidden) { moreBtn.disabled = true; moreBtn.textContent = t("読み込み中…", "Loading…"); }
      // 最初の50件は、サーバーが最初に返した新しい50件のまま（読みに行かない）
      const list = f === "all" && limit <= latest.length ? latest.slice(0, limit) : (await Promise.all(need.map(monthList))).flat().slice(0, limit);
      if (my !== seq) return; // 読んでいる間に選び直したとき
      drawList(list, latest.length ? t("この期間の記録はありません。", "Nothing in this period.") : t("まだ記録がありません。", "Nothing logged yet."));
      const rest = Math.max(0, count - limit);
      moreBox.hidden = rest <= 0;
      moreBtn.disabled = false;
      moreBtn.textContent = t(`もっと見る（あと ${rest} 件）`, `Show more (${rest} left)`);
    }
    monthSel.addEventListener("change", () => { limit = PAGE; showList(); });
    moreBtn.addEventListener("click", () => { limit += PAGE; showList(); });
    showList();

    page.querySelector("[data-user-report]").href = `${root}report?` + new URLSearchParams({ page: `u/?h=${u.handle}`, kind: "profile" });
    status.hidden = true;
    page.querySelector("[data-user-body]").hidden = false;
  }

  // サーバーが期間ごとの杯数を返さない版のときは、ランキング（上位50人）から探す。
  // 載っていなくて、全員が載っている期間なら 0、上位50人より下なら「—」
  async function periodsFromRanking(handle) {
    const out = {};
    await Promise.all(["week", "month", "year"].map(async (period) => {
      const r = await get(`/api/ranking?period=${period}`);
      if (!r.ok) return;
      const users = r.data.users || [];
      const me = users.find((x) => x.handle === handle);
      if (me) out[period] = me.bowls;
      else if ((Number(r.data.total) || 0) <= users.length) out[period] = 0;
    }));
    return out;
  }

  // ---------------------------------------------------------------- ランキング
  // 週間・月間・年間・通算。どれも杯数だけで並べる（同じ杯数なら同じ順位）。表の見出しは付けず、各行の右に「3杯」。最初は週間
  const PERIODS = ["week", "month", "year", "all"];
  // 最初は5位まで。「全体を見る」を押すと、サーバーが返す上位50人まで（押したあとは期間を替えても全体のまま）
  async function rankingPage(tbody) {
    const tabs = document.querySelector("[data-rank-tabs]");
    const totalEl = document.querySelector("[data-ranking-total]");
    const moreBox = document.querySelector("[data-rank-more]"), moreBtn = moreBox && moreBox.querySelector("button");
    const row = (text) => `<tr><td colspan="3" class="muted">${text}</td></tr>`;
    let seq = 0, showAll = false, current = "week";
    if (moreBtn) moreBtn.addEventListener("click", () => { showAll = true; show(current); });
    async function show(period) {
      current = period;
      if (moreBox) moreBox.hidden = true;
      if (tabs) tabs.querySelectorAll("a").forEach((a) => a.classList.toggle("on", a.dataset.period === period));
      const my = ++seq;
      const all = period === "all";
      tbody.innerHTML = row(t("読み込み中…", "Loading…"));
      if (totalEl) totalEl.textContent = "";
      const r = await get("/api/ranking" + (period === "all" ? "" : `?period=${period}`));
      if (my !== seq) return; // 途中でタブを替えたとき
      if (!r.ok) { tbody.innerHTML = row(t("読み込めませんでした。時間をおいて開き直してください。", "Could not load. Please try again later.")); return; }
      // サーバーの並びが古くても杯数の順になるよう、ここでも並べ直す。同じ杯数なら同じ順位で、5位の同点の人までは最初から出す
      const ranked = rankRows(r.data.users);
      const users = showAll ? ranked : ranked.filter((u) => u.rank <= RANK_TOP);
      if (moreBox && users.length < ranked.length) {
        moreBtn.textContent = t(`全体を見る（${ranked.length}人）`, `See all (${ranked.length})`);
        moreBox.hidden = false;
      }
      tbody.innerHTML = users.map((u) => {
        const a = u.n, rank = u.rank;
        const fav = byId[u.fav] ? ` <span class="small muted">${t("ホーム", "home")}: ${esc(sname(byId[u.fav]))}</span>` : "";
        return `<tr${rank <= 3 ? ` class="top${rank}"` : ""}><td>${rank}</td><th>${face(u.handle, u.icon, u.av)} <a href="${root}u/?h=${esc(u.handle)}">${esc(u.name)}</a> <span class="small muted">@${esc(u.handle)}</span>${fav}</th>` +
          `<td class="rank-n">${t(`<b>${a}</b>杯`, `<b>${a}</b> ${a === 1 ? "bowl" : "bowls"}`)}</td></tr>`;
      }).join("") || row(all ? t("まだ参加者がいません。", "No one yet.")
        : { week: t("今週の記録はまだありません。", "No bowls this week yet."), month: t("今月の記録はまだありません。", "No bowls this month yet."),
            year: t("今年の記録はまだありません。", "No bowls this year yet.") }[period]);
      if (totalEl && r.data.total) totalEl.textContent = t(`${r.data.total} 人`, `${r.data.total} ${r.data.total === 1 ? "person" : "people"}`);
    }
    if (tabs) tabs.addEventListener("click", (ev) => {
      const a = ev.target.closest("a[data-period]");
      if (!a) return;
      ev.preventDefault();
      history.replaceState(null, "", "#" + a.dataset.period);
      show(a.dataset.period);
    });
    const fromHash = () => { const h = location.hash.slice(1); return PERIODS.includes(h) ? h : "week"; }; // 最初は週間（毎週だれでも上を狙える）
    addEventListener("hashchange", () => show(fromHash()));
    show(fromHash());
  }

  // ---------------------------------------------------------------- みんなの最近の一杯
  // 50件ずつ。下まで来たら続き（古い記録）を読む（X のタイムラインのように）。Worker が続きに対応する前は、最初の50件だけ
  async function feedPage(list) {
    const more = document.querySelector("[data-feed-more]");
    let offset = 0, busy = false, done = false;
    const seen = new Set();
    const empty = (text) => `<li class="muted">${text}</li>`;
    async function next() {
      if (busy || done) return;
      busy = true;
      if (offset && more) more.textContent = t("読み込み中…", "Loading…");
      const r = await get("/api/feed" + (offset ? `?offset=${offset}` : ""));
      busy = false;
      if (!r.ok) {
        if (!offset) { done = true; list.innerHTML = empty(r.status === 404 ? t("まもなく見られるようになります。", "Coming soon.") : t("読み込めませんでした。時間をおいて開き直してください。", "Could not load. Please try again later.")); return; }
        if (more) { more.innerHTML = `${t("読み込めませんでした。", "Could not load.")} <button class="text-btn" type="button">${t("もう一度", "Try again")}</button>`; more.querySelector("button").onclick = next; }
        return;
      }
      const raw = r.data.items || [];
      // 続きを読んでいる間に新しい記録が増えると、同じ記録がもう一度来ることがあるので id で除く
      const items = raw.filter((x) => byId[x.store] && !(x.id && seen.has(x.id)));
      items.forEach((x) => { if (x.id) seen.add(x.id); });
      const html = items.map((x) => tlItem(x)).join("");
      if (!offset) list.innerHTML = html || empty(t("まだ記録がありません。", "Nothing yet."));
      else list.insertAdjacentHTML("beforeend", html);
      offset += raw.length;
      done = r.data.more !== true || !raw.length;
      if (more) more.textContent = "";
      if (!done && near()) next(); // 画面が長くて、もう下が見えているとき
    }
    const near = () => list.getBoundingClientRect().bottom < innerHeight + 1200;
    await next();
    if (done || !more) return;
    more.hidden = false; // 下の目印（見えたら続きを読む。読んでいる間は「読み込み中…」）
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => { if (done) io.disconnect(); else if (es.some((x) => x.isIntersecting)) next(); }, { rootMargin: "1200px 0px" });
      io.observe(more);
    } else addEventListener("scroll", () => { if (near()) next(); }, { passive: true });
  }

  // X のタイムラインのような並び: 顔・名前・@ID・日付、その下に店とメニュー、コール、コメント、写真。
  // here: 店のページの中（店の名前は出さず、メニューだけ）
  function tlItem(x, here) {
    const href = `${root}u/?h=${esc(x.handle)}`;
    const menu = menuText(x), call = callText(x.call), comment = commentText(x.comment);
    const pic = /^[a-z0-9]{20}$/.test(x.photo || "")
      ? `<img class="tl-photo" src="${API}/api/photo?k=${x.photo}" alt="${t("写真", "Photo")}" loading="lazy" decoding="async">` : "";
    // 投稿の中の行は <p> にしない（div）。AdSense の自動広告は段落のあとに入るので、<p> だと投稿の途中（名前と店のあいだ、コールとコメントのあいだ）に広告が入っていた（2026-12-18）
    const what = here ? (menu ? `<div class="tl-what"><span class="tl-menu">${esc(menu)}</span></div>` : "")
      : `<div class="tl-what">${storeLink(byId[x.store])}${menu ? ` <span class="tl-menu">${esc(menu)}</span>` : ""}</div>`;
    return `<li class="tl-item"><a class="tl-face" href="${href}" tabindex="-1" aria-hidden="true">${face(x.handle, x.icon, x.av, false, 40)}</a><div class="tl-body">` +
      `<div class="tl-head"><a class="tl-name" href="${href}">${esc(x.name)}</a> <span class="tl-handle">@${esc(x.handle)}</span> <span class="tl-when">· ${esc(tlWhen(x.when))}</span></div>` +
      what + (call ? `<div class="tl-call">${t("コール", "Call")}: ${esc(call)}</div>` : "") +
      (comment ? `<div class="tl-comment">${esc(comment)}</div>` : "") + pic + `</div></li>`;
  }

  // ---------------------------------------------------------------- 店のページの「みんなの一杯」
  // 見える所に近づいてから1回だけ読む（営業時間だけ見て帰る人のぶん、Worker の無料枠を使わない）
  function storeFeed(sec) {
    const list = sec.querySelector("[data-store-feed-list]");
    const load = async () => {
      const r = await get("/api/feed?store=" + encodeURIComponent(sec.dataset.storeFeed));
      if (!r.ok) { sec.hidden = true; return; }
      const items = (r.data.items || []).filter((x) => x.store === sec.dataset.storeFeed && byId[x.store]).slice(0, 10);
      if (!items.length) {
        // まだ記録がない店: 見出しつきの欄にせず、最初の一杯をすすめる1行だけ（区切りのタブも出さない）
        sec.classList.add("bowls-none");
        sec.innerHTML = `<p class="bowls-empty">${t("この店の一杯を、最初に記録しませんか？", "Be the first to log a bowl at this shop.")} ` +
          `<a class="btn btn-small btn-primary" href="${root}log.html?store=${encodeURIComponent(sec.dataset.storeFeed)}">${t("記録する", "Log a visit")}</a></p>`;
        document.querySelectorAll('[data-store-tabs] a[href="#bowls"]').forEach((a) => { a.hidden = true; });
        return;
      }
      list.innerHTML = items.map((x) => tlItem(x, true)).join("");
    };
    if (!("IntersectionObserver" in window)) { load(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { io.disconnect(); load(); } }, { rootMargin: "800px 0px" });
    io.observe(sec);
  }

  try {
    // 公開している人には「自分の記録も公開する」を出さない（公開しない登録の人には出す）
    const acc = JSON.parse(localStorage.getItem("jirolog.account.v1") || "null");
    if (acc && acc.public !== false) document.querySelectorAll("[data-guest-only]").forEach((el) => { el.hidden = true; });
  } catch (_) { /* 読めない環境 */ }

  const page = document.querySelector("[data-user-page]");
  const tbody = document.querySelector("[data-ranking]");
  const feedList = document.querySelector("[data-feed]");
  const storeSec = document.querySelector("[data-store-feed]");
  if (!API) {
    if (storeSec) storeSec.hidden = true;
    if (page) page.querySelector("[data-user-status]").textContent = t("いまは表示できません。", "Not available right now.");
    return;
  }
  if (page) profilePage(page);
  if (tbody) rankingPage(tbody);
  if (feedList) feedPage(feedList);
  if (storeSec) storeFeed(storeSec);
})();
