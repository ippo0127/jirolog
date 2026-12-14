/* マイ二郎ログ: 記録の追加・一覧・集計・書き出し */
(function () {
  "use strict";
  const form = document.querySelector("[data-log-form]");
  if (!form) return;
  const { J, EN, t, esc, log, byId, activeStores, stampHTML, nowPeriods, periodsHTML, root, WD, sname, sarea } = window.JL;
  const F = form.elements;
  const msg = document.querySelector("[data-log-msg]");
  const notes = new Map(); // 記録のそばに出す知らせ（「記録しました」・写真の様子）。一覧を描き直しても残し、次に記録の欄を開いたら消す
  const API = document.body.dataset.api;
  const acct = () => (window.JLAccount && window.JLAccount.active() ? window.JLAccount : null);

  // 記録のフォームの写真（公開している人だけ。記録してから送る）。
  // 編集のときは今の写真（oldPhoto）を出し、「消す」で消す・新しく選ぶと差しかえる
  const photoIn = document.querySelector("[data-photo-file]"), photoPrev = document.querySelector("[data-photo-preview]");
  const photoClear = document.querySelector("[data-photo-clear]");
  let pendingPhoto = null, oldPhoto = "", dropOld = false;
  function showPreview(src) { photoPrev.src = src; photoPrev.hidden = false; photoClear.hidden = false; }
  function clearPhoto() {
    if (pendingPhoto && photoPrev.src) URL.revokeObjectURL(photoPrev.src);
    pendingPhoto = null;
    if (oldPhoto) dropOld = true;
    photoPrev.removeAttribute("src"); photoPrev.hidden = true; photoClear.hidden = true;
  }
  function resetPhoto() { clearPhoto(); oldPhoto = ""; dropOld = false; }
  photoIn.addEventListener("change", () => {
    const f = photoIn.files && photoIn.files[0];
    photoIn.value = "";
    if (!f) return;
    clearPhoto();
    pendingPhoto = f;
    showPreview(URL.createObjectURL(f));
  });
  photoClear.addEventListener("click", clearPhoto);

  // 店の選択肢（エリアごと）。閉店した店は新しく記録しない（過去の記録は残る）
  const groups = {};
  for (const s of J.stores) {
    if (s.status === "upcoming" || s.status === "closed") continue;
    (groups[sarea(s)] = groups[sarea(s)] || []).push(s);
  }
  F.store.innerHTML = `<option value="">${t("選んでください", "Choose a shop")}</option>` + Object.entries(groups).map(([area, ss]) =>
    `<optgroup label="${esc(area)}">${ss.map((s) => `<option value="${esc(s.id)}">${esc(sname(s))}${s.status === "temporarily_closed" ? t("（休業中）", " (on break)") : ""}</option>`).join("")}</optgroup>`
  ).join("");

  // 店ごとのメニュー（ラーメン類は選択肢、追加券・トッピングはチェック）
  const yen = (p) => (EN ? `¥${p.toLocaleString()}` : `${p.toLocaleString()}円`);
  const mname = (m) => (EN && m.e) || m.n;
  const freeBox = form.querySelector("[data-free]");
  const addonBox = form.querySelector("[data-addons]");
  const addonList = form.querySelector("[data-addon-list]");
  const totalEl = form.querySelector("[data-total]");
  let mains = [], addons = [];

  function fillMenu() {
    const s = byId[F.store.value];
    const menu = (s && s.menu) || [];
    mains = menu.filter((m) => m.k === "main");
    addons = menu.filter((m) => m.k === "add");
    F.pick.innerHTML = mains.map((m, i) => `<option value="${i}">${esc(mname(m))}${m.p != null ? ` ${yen(m.p)}` : ""}</option>`).join("") +
      `<option value="free">${t("その他（自由入力）", "Other (type it in)")}</option>`;
    addonList.innerHTML = addons.map((m, i) =>
      `<label><input type="checkbox" name="addon" value="${i}"> ${esc(mname(m))}${m.p != null ? ` ${yen(m.p)}` : ""}</label>`).join("");
    addonBox.hidden = !addons.length;
    syncMenu();
  }
  function picked() {
    const main = F.pick.value === "free" ? null : mains[Number(F.pick.value)];
    const adds = [...addonList.querySelectorAll("input:checked")].map((c) => addons[Number(c.value)]);
    const items = [main, ...adds].filter(Boolean);
    const priced = items.filter((m) => m.p != null);
    const total = main && priced.length === items.length ? priced.reduce((a, m) => a + m.p, 0) : null;
    return { main, adds, total };
  }
  // 編集のとき、店・メニューを触らなければ、記録したときのメニューと価格をそのまま残す
  let editing = null, menuTouched = false, editPrice = null;
  function syncMenu() {
    freeBox.hidden = F.pick.value !== "free";
    const total = editing && !menuTouched ? editPrice : picked().total;
    totalEl.textContent = total != null ? t(`合計 ${yen(total)}（記録時点の価格）`, `Total ${yen(total)} (price at the time)`) : "";
  }
  const touch = () => { menuTouched = true; };
  F.store.addEventListener("change", () => { touch(); fillMenu(); });
  F.pick.addEventListener("change", () => { touch(); syncMenu(); });
  addonList.addEventListener("change", () => { touch(); syncMenu(); });
  F.menu.addEventListener("input", touch);

  const params = new URLSearchParams(location.search);
  if (params.get("store") && groups && byId[params.get("store")] && byId[params.get("store")].status !== "closed") F.store.value = params.get("store");
  fillMenu();
  F.date.value = window.JL.iso(new Date(Date.now() + 9 * 3600e3));
  // 「記録する」の欄は頭の赤いボタンで開く。店のページから来たとき（?store=）・#add・記録がまだないときは開いておく
  const addBox = document.querySelector("[data-add-box]"), addBtn = document.querySelector("[data-add-btn]");
  function openAdd(open, scroll) {
    if (!addBox) return;
    addBox.hidden = !open;
    if (open) notes.clear();
    if (addBtn) addBtn.setAttribute("aria-expanded", String(open));
    if (open && scroll) { addBox.scrollIntoView({ block: "start", behavior: "smooth" }); F.store.focus({ preventScroll: true }); }
  }
  // 頭の「記録する」: 編集の途中なら新しい記録に切りかえて開く
  if (addBtn) addBtn.addEventListener("click", () => { if (editing) { toAddMode(); openAdd(true, true); } else openAdd(addBox.hidden, true); });
  const addClose = document.querySelector("[data-add-close]");
  if (addClose) addClose.addEventListener("click", () => { if (editing) toAddMode(); openAdd(false); if (addBtn) addBtn.focus(); });
  const fromAddHash = () => { if (location.hash === "#add") openAdd(true, true); };
  window.addEventListener("hashchange", fromAddHash);
  // 記録の欄を最初から開くのは、記録しに来たとき（店のページの「この店を記録する」= ?store=、ひろばの「記録する」= #add）だけ。
  // 記録がまだない人にも、最初は閉じたまま（開いたとたんに入力欄が並ぶとわかりにくい）
  if (params.get("store")) openAdd(true);
  fromAddHash();

  // 公開のコメントに入れられないもの（Worker の okComment と同じ決まり）: URL・@・ひどい言葉
  const COMMENT_NG = ["死ね", "しね", "氏ね", "殺す", "ころす", "糞", "くそ", "うんこ", "ちんこ", "ちんぽ", "まんこ", "せっくす", "セックス",
    "sex", "fuck", "shit", "bitch", "porn", "nigger", "レイプ", "エロ", "やくざ", "ヤクザ", "在日", "チョン", "ガイジ", "害児", "きちがい", "キチガイ", "気違い"];
  function badComment(c) {
    if (!c) return false;
    if (/https?:|www\.|\.(com|net|org|jp|io|dev|app|me)\b|@/i.test(c)) return true;
    const x = c.normalize("NFKC").toLowerCase().replace(/[\s_\-・.。、,，!！?？~〜ー]/g, "");
    return COMMENT_NG.some((w) => x.includes(w.toLowerCase()));
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const photoNote = (id, text) => {
    if (text) notes.set(id, text); else notes.delete(id);
    const m = document.querySelector(`[data-log-list] [data-photo-msg="${CSS.escape(id)}"]`);
    if (m) m.textContent = text;
  };
  // 公開プロフィール（account.js）とつないでいるときは、変えたらサーバーにも送る
  const linked = () => !!(window.JLAccount && window.JLAccount.active());
  const changed = () => { if (window.JLAccount) window.JLAccount.changed(); };
  const dateLabel = (d) => {
    const w = WD[new Date(d + "T00:00:00Z").getUTCDay()];
    return EN ? `${w} ${d}` : `${d.replace(/-/g, "/")}(${w})`;
  };

  // ---- 記録の編集: 記録一覧の「記録を編集」で、上の「記録する」の欄をその記録の中身で開く
  const addTitle = document.querySelector("[data-add-title]"), addSubmit = document.querySelector("[data-add-submit]");
  function clearFields() {
    F.menu.value = F.call.value = F.memo.value = F.comment.value = ""; F.rating.value = "";
    addonList.querySelectorAll("input").forEach((c) => { c.checked = false; });
  }
  function toAddMode() {
    editing = null; menuTouched = false; editPrice = null;
    F.store.querySelectorAll("[data-temp]").forEach((o) => o.remove()); // 閉店した店の記録を編集したときに足した選択肢
    F.store.value = "";
    clearFields(); resetPhoto();
    fillMenu();
    F.date.value = window.JL.iso(new Date(Date.now() + 9 * 3600e3));
    addTitle.textContent = t("記録する", "Add a visit");
    addSubmit.textContent = t("記録する", "Save");
    msg.textContent = "";
  }
  function startEdit(id) {
    const e = log.load().entries.find((x) => x.id === id);
    if (!e) return;
    toAddMode();
    editing = id; editPrice = typeof e.price === "number" ? e.price : null;
    if (![...F.store.options].some((o) => o.value === e.store)) {
      const o = document.createElement("option");
      o.value = e.store; o.dataset.temp = "1";
      o.textContent = byId[e.store] ? sname(byId[e.store]) + t("（閉店）", " (closed)") : e.store;
      F.store.appendChild(o);
    }
    F.store.value = e.store;
    fillMenu();
    // 記録したときのメニューを、いまの店のメニューの選択肢に戻す。戻せないときは自由入力に入れる
    const items = e.items || [];
    const mi = items.length ? mains.findIndex((m) => m.n === items[0]) : -1;
    const ai = items.slice(1).map((n) => addons.findIndex((m) => m.n === n));
    if (mi >= 0 && ai.every((i) => i >= 0)) {
      F.pick.value = String(mi);
      ai.forEach((i) => { addonList.querySelector(`input[value="${i}"]`).checked = true; });
    } else {
      F.pick.value = "free"; F.menu.value = e.menu || "";
    }
    syncMenu();
    F.date.value = e.date;
    F.call.value = e.call || ""; F.rating.value = e.rating ? String(e.rating) : ""; F.memo.value = e.memo || ""; F.comment.value = e.comment || "";
    oldPhoto = e.photo || "";
    if (oldPhoto) showPreview(`${API}/api/photo?k=${encodeURIComponent(oldPhoto)}`);
    addTitle.textContent = t("記録を編集", "Edit entry");
    addSubmit.textContent = t("保存する", "Save changes");
    openAdd(true, true);
  }
  // 記録・編集のあと、その記録を記録一覧で開いて見せる（いま選んでいる年・年月に入らなければその月に切りかえ、
  // 50件より後ろなら、そこまで「もっと見る」を押した形にする）
  function showEntry(id, date) {
    const listEl = document.querySelector("[data-log-list]");
    if (!inFilter(date, filter)) { filter = date.slice(0, 7); limit = PAGE; }
    const i = sortedEntries().filter((e) => inFilter(e.date, filter)).findIndex((e) => e.id === id);
    if (i >= limit) limit = Math.ceil((i + 1) / PAGE) * PAGE;
    draw();
    const d = listEl.querySelector(`details[data-id="${CSS.escape(id)}"]`);
    if (!d) return;
    d.open = true;
    const fold = d.closest("details.fold");
    if (fold) fold.open = true;
    d.scrollIntoView({ block: "center", behavior: "smooth" });
  }

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!F.store.value || !F.date.value) return;
    const data = log.load();
    const { main, adds, total } = picked();
    const menu = main ? [mname(main), ...adds.map(mname)].join(" + ")
      : [F.menu.value.trim(), ...adds.map(mname)].filter(Boolean).join(" + ");
    const menuFields = { menu, items: main ? [main.n, ...adds.map((m) => m.n)] : null, price: total };
    const comment = F.comment.value.trim().slice(0, 140);
    if (badComment(comment)) {
      msg.textContent = t("コメントに URL か使えない言葉が入っています。直してからもう一度押してください", "Your comment contains a URL or a word we do not allow. Please edit it and try again");
      F.comment.focus();
      return;
    }
    const fields = { store: F.store.value, date: F.date.value, call: F.call.value.trim(),
      rating: F.rating.value ? Number(F.rating.value) : null, memo: F.memo.value.trim(), comment };
    const editId = editing;
    let id;
    if (editId) {
      const e = data.entries.find((x) => x.id === editId);
      if (!e) { toAddMode(); return; }
      id = editId;
      // edited: ほかの端末の古い記録で上書きされないよう、新しく直した方を残す目印（account.js・Worker）
      Object.assign(e, fields, menuTouched ? menuFields : {}, { edited: new Date().toISOString() });
    } else {
      id = uid();
      data.entries.push({ id, ...fields, ...menuFields, created: new Date().toISOString() });
    }
    if (!log.save(data)) {
      msg.textContent = t("保存できませんでした（プライベートモードでは保存できないことがあります）", "Could not save (private browsing may block storage)");
      return;
    }
    if (editId) {
      const file = pendingPhoto, drop = dropOld && oldPhoto && !file, a = acct();
      toAddMode(); openAdd(false);
      draw(); window.JL.render(); changed();
      showEntry(id, fields.date);
      if (a && (file || drop)) {
        photoNote(id, file ? t("写真を確かめています…", "Checking the photo…") : t("写真を消しています…", "Deleting the photo…"));
        const r = file ? await a.photo.set(id, file) : await a.photo.drop(id);
        photoNote(id, r.ok ? "" : a.photo.msg(r.error));
      }
      return;
    }
    // 記録したら欄を閉じて、一覧のその記録を開いて見せる（「記録しました」と写真の様子はその記録のそばに出す）
    const saved = t(`${sname(byId[F.store.value])} を記録しました`, `Saved: ${sname(byId[F.store.value])}`);
    msg.textContent = "";
    // ブラウザに記録を消さずに残してもらう（対応しているブラウザだけ。断られても何もしない）
    if (navigator.storage && navigator.storage.persist) navigator.storage.persisted().then((p) => p || navigator.storage.persist()).catch(() => {});
    clearFields();
    syncMenu();
    openAdd(false);
    draw();
    window.JL.render();
    changed();
    showEntry(id, fields.date);
    const file = pendingPhoto, a = acct();
    clearPhoto();
    photoNote(id, file && a ? saved + t("。写真を確かめています…", ". Checking the photo…") : saved);
    if (file && a) {
      const r = await a.photo.set(id, file);
      photoNote(id, r.ok ? saved + t("（写真つき）", " (with photo)") : saved + t("。写真は貼れませんでした: ", ". The photo was not added: ") + a.photo.msg(r.error));
    }
  });

  // 記録一覧: 全部の記録を新しい順に50件ずつ出し、「もっと見る」でさらに50件。年・年月を選ぶとその分だけにする
  // （選んだ年・年月と「もっと見る」で広げた件数は、描き直しても残す。選び直したら50件に戻す）
  const monthSel = document.querySelector("[data-log-month]");
  const moreBox = document.querySelector("[data-log-more]");
  const PAGE = 50;
  let filter = "all", limit = PAGE; // filter: "all"、年（"2026"）、年月（"2026-12"）
  monthSel.addEventListener("change", () => { filter = monthSel.value; limit = PAGE; draw(); });
  moreBox.querySelector("button").addEventListener("click", () => { limit += PAGE; draw(); });
  const monthLabel = (m) => t(`${m.slice(0, 4)}年${Number(m.slice(5))}月`, m);
  const inFilter = (date, f) => f === "all" || date.startsWith(f);
  const sortedEntries = () => log.load().entries.slice().sort((a, b) => (b.date + b.created).localeCompare(a.date + a.created));

  function draw() {
    const entries = sortedEntries();
    const counts = log.counts();
    const act = activeStores();
    const done = act.filter((s) => counts[s.id]);

    document.querySelector("[data-periods]").innerHTML = periodsHTML(nowPeriods(entries), entries.length, window.JL.myRanks);
    document.querySelector("[data-stats]").innerHTML = [
      [`${done.length}<small>/${act.length}</small>`, t("訪問 店", "shops visited")],
    ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("");
    document.querySelector("[data-bar]").style.width = (act.length ? (100 * done.length) / act.length : 0) + "%";

    document.querySelector("[data-stamps]").innerHTML = stampHTML(counts);

    document.querySelector("[data-log-count]").textContent = entries.length ? t(`${entries.length} 件`, `${entries.length} entries`) : "";
    // 選ぶ欄: すべて・年月（新しい順）。2年以上にまたがるときは、各年の月の前に「2026年」も入れる
    const months = {}, years = {};
    for (const e of entries) {
      const m = e.date.slice(0, 7), y = e.date.slice(0, 4);
      months[m] = (months[m] || 0) + 1; years[y] = (years[y] || 0) + 1;
    }
    const multiYear = Object.keys(years).length > 1;
    const opt = (v, label, n) => `<option value="${v}">${esc(label)}${t(`（${n}）`, ` (${n})`)}</option>`;
    let opts = opt("all", t("すべて", "All"), entries.length), lastY = "";
    for (const [m, n] of Object.entries(months)) {
      const y = m.slice(0, 4);
      if (multiYear && y !== lastY) opts += opt(y, t(`${y}年`, y), years[y]);
      lastY = y;
      opts += opt(m, monthLabel(m), n);
    }
    monthSel.innerHTML = opts;
    // 消したなどで選んでいた年・年月の記録がなくなったら、すべてに戻す
    if (filter !== "all" && !(months[filter] || (multiYear && years[filter]))) { filter = "all"; limit = PAGE; }
    monthSel.value = filter;
    monthSel.hidden = !entries.length;
    const matched = entries.filter((e) => inFilter(e.date, filter));
    const shown = matched.slice(0, limit);
    const rest = matched.length - shown.length;
    moreBox.hidden = rest <= 0;
    moreBox.querySelector("button").textContent = t(`もっと見る（あと ${rest} 件）`, `Show more (${rest} left)`);
    const listEl = document.querySelector("[data-log-list]");
    const openIds = new Set([...listEl.querySelectorAll("details[open][data-id]")].map((d) => d.dataset.id));
    listEl.innerHTML = shown.map((e) => {
      // 押すと開く: 閉じているときは日付と店だけ。開くとメニュー・コール・満足度・メモと、店のページ・記録を編集・消す
      const s = byId[e.store];
      const name = s ? `${esc(sname(s))}${s.status === "closed" ? `<span class="small muted">${t("（閉店）", " (closed)")}</span>` : ""}` : esc(e.store);
      const rows = [
        [t("メニュー", "Order"), e.menu && (typeof e.price === "number" ? t(`${e.menu}（${yen(e.price)}）`, `${e.menu} (${yen(e.price)})`) : e.menu)],
        [t("コール", "Call"), e.call], [t("コメント", "Comment"), e.comment], [t("満足度", "Rating"), e.rating && "★".repeat(e.rating)], [t("メモ", "Notes"), e.memo],
      ].filter(([, v]) => v);
      const id = esc(e.id);
      // 写真は開いたときに読む（data-src）。写真を貼る・消すは「記録を編集」から
      const pic = e.photo ? `<img class="li-photo" data-src="${API}/api/photo?k=${esc(e.photo)}" alt="${t("写真", "Photo")}">` : "";
      const editBtn = `<button class="btn btn-small" type="button" data-edit="${id}">${t("記録を編集", "Edit")}</button>`;
      return `<li class="log-item log-fold"><details data-id="${id}"><summary><span class="date">${dateLabel(e.date)}</span>` +
        `<span class="li-store">${name}${e.photo ? `<span class="li-tag">${t("写真", "Photo")}</span>` : ""}</span></summary>` + pic +
        (rows.length ? `<dl class="li-more">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "") +
        `<div class="actions">${s ? `<a class="btn btn-small" href="${root}stores/${esc(s.id)}">${t("店のページ", "Shop page")}</a>` : ""}${editBtn}` +
        `<button class="btn btn-small btn-danger" type="button" data-del="${id}">${t("消す", "Delete")}</button><span class="small muted" data-photo-msg="${id}"></span></div></details></li>`;
    }).join("") || `<li class="muted">${entries.length ? t("この期間の記録はありません。", "Nothing in this period.")
      : t("まだ記録がありません。上のフォームから記録しましょう。", "Nothing logged yet. Use the form above to add your first bowl.") +
        (API && !acct() ? " " + t('前に登録していた人や、ほかの端末・アプリで記録していた人は、<a href="#profile">ログイン</a>すると記録が出ます。', 'Signed up before, or logged on another device or app? <a href="#profile">Log in</a> to see your log here.') : "")}</li>`;
    for (const d of listEl.querySelectorAll("details[data-id]")) if (openIds.has(d.dataset.id)) d.open = true;
    notes.forEach((text, id) => { const m = listEl.querySelector(`[data-photo-msg="${CSS.escape(id)}"]`); if (m) m.textContent = text; });
    // フォームの写真の欄: 公開している人は「写真を貼る」、そうでなければ案内
    // コメントと写真は公開している人だけ（公開しない登録の人には「公開すると貼れます」）
    const a = acct(), on = !!a, pub = on && (!a.isPublic || a.isPublic());
    document.querySelector("[data-photo-on]").hidden = !pub;
    document.querySelector("[data-comment-on]").hidden = !pub;
    document.querySelector("[data-photo-off]").hidden = on;
    document.querySelector("[data-photo-private]").hidden = !on || pub;
    if (!pub && (pendingPhoto || oldPhoto)) resetPhoto();
  }

  const listBox = document.querySelector("[data-log-list]");
  listBox.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-edit]");
    if (b) startEdit(b.dataset.edit);
  });
  document.querySelector("[data-log-list]").addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-del]");
    if (!btn) return;
    const data = log.load();
    const e = data.entries.find((x) => x.id === btn.dataset.del);
    const what = e ? `${dateLabel(e.date)} ${byId[e.store] ? sname(byId[e.store]) : e.store}` : "";
    if (!confirm(t(`${what} の記録を消します。本当に消しますか？`, `Delete the entry for ${what}?`))) return;
    data.entries = data.entries.filter((e) => e.id !== btn.dataset.del);
    if (linked()) data.deleted = [...(data.deleted || []), btn.dataset.del]; // ほかの端末からも消す
    log.save(data); draw(); window.JL.render(); changed();
  });

  document.querySelector("[data-export]").addEventListener("click", () => {
    // 公開プロフィールにつないでいれば、合言葉も入れる（忘れたときにここで確かめられ、読み込めばつながる）
    const acc = window.JLAccount && window.JLAccount.backup ? window.JLAccount.backup() : null;
    const out = acc ? { ...log.load(), account: acc } : log.load();
    const blob = new Blob([JSON.stringify(out, null, 1)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `jirolog-${window.JL.iso(new Date())}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  // ほかの記録（書き出した JSON・以前のアドレスの記録）のうち、まだない記録だけを選ぶ。
  // 同じ記録は id か「店・日付・記録した時刻」で見分ける。一度消した記録を読み込み直すときは新しい id にする
  function freshEntries(entries) {
    const data = log.load();
    const sig = (e) => `${e.store}|${e.date}|${e.created || ""}`;
    const ids = new Set(data.entries.map((e) => e.id));
    const sigs = new Set(data.entries.filter((e) => e.created).map(sig));
    const dead = new Set(data.deleted || []);
    const fresh = [];
    for (const e of entries) {
      if (!e || !e.id || !e.store || !e.date || ids.has(e.id) || (e.created && sigs.has(sig(e)))) continue;
      const x = dead.has(e.id) ? { ...e, id: uid() } : e;
      ids.add(x.id); if (x.created) sigs.add(sig(x));
      fresh.push(x);
    }
    return fresh;
  }
  function addEntries(fresh) {
    const data = log.load();
    data.entries.push(...fresh);
    log.save(data);
    draw(); window.JL.render(); changed();
  }

  document.querySelector("[data-import]").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    try {
      const incoming = JSON.parse(await file.text());
      if (!incoming || !Array.isArray(incoming.entries)) throw new Error("format");
      const fresh = freshEntries(incoming.entries);
      addEntries(fresh);
      let note = "";
      const acc = incoming.account;
      if (acc && acc.token && window.JLAccount && !window.JLAccount.active()) {
        note = (await window.JLAccount.restore(acc.token))
          ? t(`。登録（@${acc.handle}）にもつなぎました`, `; connected to your account (@${acc.handle})`)
          : t("。登録にはつなげませんでした（登録を消した可能性があります）", "; could not connect to your account");
      }
      msg.textContent = t(`${fresh.length} 件を読み込みました`, `Imported ${fresh.length} entries`) + note;
    } catch (_) {
      msg.textContent = t("読み込めませんでした（二郎ログで書き出した JSON を選んでください）", "Could not import (choose a JSON file exported from Jiro Log)");
    }
    ev.target.value = "";
  });

  document.querySelector("[data-clear]").addEventListener("click", () => {
    const on = linked(), a = acct();
    if (!confirm(on
      ? (a && a.isPublic && !a.isPublic()
        ? t("すべての記録を消します。サーバーに預けた記録と、つないでいるほかの端末からも消えます。元に戻せません。先に書き出しておくことをおすすめします。消しますか？",
          "This deletes your whole log, including the copy on the server and your other connected devices. It cannot be undone. Export it first if you want a copy. Delete everything?")
        : t("すべての記録を消します。公開ページと、つないでいるほかの端末からも消えます。元に戻せません。先に書き出しておくことをおすすめします。消しますか？",
        "This deletes your whole log, including your public page and your other connected devices. It cannot be undone. Export it first if you want a copy. Delete everything?"))
      : t("すべての記録を消します。元に戻せません。先に書き出しておくことをおすすめします。消しますか？",
        "This deletes your whole log and cannot be undone. Export it first if you want a copy. Delete everything?"))) return;
    const data = log.load();
    log.save(on ? { entries: [], deleted: [...(data.deleted || []), ...data.entries.map((e) => e.id)].slice(-5000) } : { entries: [] });
    draw(); window.JL.render(); changed();
  });

  // 以前のアドレス（jirolog.pages.dev）からの引き継ぎ。引き継ぎページが #migrate=<記録> を付けて戻ってくる。
  // 誰でもこの形のリンクを作れるので、足す前に必ず確かめる
  const mig = location.hash.match(/^#migrate=([A-Za-z0-9_-]+)$/);
  if (mig) {
    history.replaceState(null, "", location.pathname + location.search);
    try {
      const incoming = JSON.parse(decodeURIComponent(escape(atob(mig[1].replace(/-/g, "+").replace(/_/g, "/")))));
      const fresh = freshEntries(Array.isArray(incoming && incoming.entries) ? incoming.entries : []);
      if (!fresh.length) {
        msg.textContent = t("以前のアドレスの記録は、すべてこの端末にあります", "Everything from the old address is already here");
      } else if (confirm(t(`以前のアドレス（jirolog.pages.dev）に保存されていた記録が ${fresh.length} 件あります。この端末の記録に足しますか？`,
        `${fresh.length} entries were saved at the old address (jirolog.pages.dev). Add them to the log on this device?`))) {
        addEntries(fresh);
        msg.textContent = t(`以前のアドレスから ${fresh.length} 件を引き継ぎました`, `Moved ${fresh.length} entries from the old address`);
      }
    } catch (_) {
      msg.textContent = t("以前のアドレスの記録を読み込めませんでした", "Could not read the log from the old address");
    }
  }

  window.JLLog = { draw };
  draw();
})();
