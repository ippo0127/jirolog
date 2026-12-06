/* マイ二郎ログ: 記録の追加・一覧・集計・書き出し */
(function () {
  "use strict";
  const form = document.querySelector("[data-log-form]");
  if (!form) return;
  const { J, EN, t, esc, log, byId, activeStores, stampHTML, nowPeriods, periodsHTML, root, WD, sname, sarea } = window.JL;
  const F = form.elements;
  const msg = document.querySelector("[data-log-msg]");
  const API = document.body.dataset.api;
  const acct = () => (window.JLAccount && window.JLAccount.active() ? window.JLAccount : null);

  // 記録のフォームの写真（公開している人だけ。記録してから送る）
  const photoIn = document.querySelector("[data-photo-file]"), photoPrev = document.querySelector("[data-photo-preview]");
  const photoClear = document.querySelector("[data-photo-clear]");
  let pendingPhoto = null;
  function clearPhoto() {
    pendingPhoto = null;
    if (photoPrev.src) URL.revokeObjectURL(photoPrev.src);
    photoPrev.removeAttribute("src"); photoPrev.hidden = true; photoClear.hidden = true;
  }
  photoIn.addEventListener("change", () => {
    const f = photoIn.files && photoIn.files[0];
    photoIn.value = "";
    if (!f) return;
    clearPhoto();
    pendingPhoto = f;
    photoPrev.src = URL.createObjectURL(f); photoPrev.hidden = false; photoClear.hidden = false;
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
  function syncMenu() {
    freeBox.hidden = F.pick.value !== "free";
    const { total } = picked();
    totalEl.textContent = total != null ? t(`合計 ${yen(total)}（記録時点の価格）`, `Total ${yen(total)} (price at the time)`) : "";
  }
  F.store.addEventListener("change", fillMenu);
  F.pick.addEventListener("change", syncMenu);
  addonList.addEventListener("change", syncMenu);

  const params = new URLSearchParams(location.search);
  if (params.get("store") && groups && byId[params.get("store")] && byId[params.get("store")].status !== "closed") F.store.value = params.get("store");
  fillMenu();
  F.date.value = window.JL.iso(new Date(Date.now() + 9 * 3600e3));
  // 「記録する」の欄は頭の赤いボタンで開く。店のページから来たとき（?store=）・#add・記録がまだないときは開いておく
  const addBox = document.querySelector("[data-add-box]"), addBtn = document.querySelector("[data-add-btn]");
  function openAdd(open, scroll) {
    if (!addBox) return;
    addBox.hidden = !open;
    if (addBtn) addBtn.setAttribute("aria-expanded", String(open));
    if (open && scroll) { addBox.scrollIntoView({ block: "start", behavior: "smooth" }); F.store.focus({ preventScroll: true }); }
  }
  if (addBtn) addBtn.addEventListener("click", () => openAdd(addBox.hidden, true));
  const addClose = document.querySelector("[data-add-close]");
  if (addClose) addClose.addEventListener("click", () => { openAdd(false); if (addBtn) addBtn.focus(); });
  const fromAddHash = () => { if (location.hash === "#add") openAdd(true, true); };
  window.addEventListener("hashchange", fromAddHash);
  if (params.get("store") || !log.load().entries.length) openAdd(true);
  fromAddHash();

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  // 公開プロフィール（account.js）とつないでいるときは、変えたらサーバーにも送る
  const linked = () => !!(window.JLAccount && window.JLAccount.active());
  const changed = () => { if (window.JLAccount) window.JLAccount.changed(); };
  const dateLabel = (d) => {
    const w = WD[new Date(d + "T00:00:00Z").getUTCDay()];
    return EN ? `${w} ${d}` : `${d.replace(/-/g, "/")}(${w})`;
  };

  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!F.store.value || !F.date.value) return;
    const data = log.load();
    const { main, adds, total } = picked();
    const menu = main ? [mname(main), ...adds.map(mname)].join(" + ")
      : [F.menu.value.trim(), ...adds.map(mname)].filter(Boolean).join(" + ");
    const id = uid();
    data.entries.push({
      id, store: F.store.value, date: F.date.value,
      menu, items: main ? [main.n, ...adds.map((m) => m.n)] : null, price: total,
      call: F.call.value.trim(), rating: F.rating.value ? Number(F.rating.value) : null,
      memo: F.memo.value.trim(), created: new Date().toISOString(),
    });
    if (!log.save(data)) {
      msg.textContent = t("保存できませんでした（プライベートモードでは保存できないことがあります）", "Could not save (private browsing may block storage)");
      return;
    }
    const saved = t(`${sname(byId[F.store.value])} を記録しました`, `Saved: ${sname(byId[F.store.value])}`);
    msg.textContent = saved;
    F.menu.value = F.call.value = F.memo.value = ""; F.rating.value = "";
    addonList.querySelectorAll("input").forEach((c) => { c.checked = false; });
    syncMenu();
    monthSel.value = "recent";
    draw();
    window.JL.render();
    changed();
    const file = pendingPhoto, a = acct();
    clearPhoto();
    if (file && a) {
      msg.textContent = saved + t("。写真を確かめています…", ". Checking the photo…");
      const r = await a.photo.set(id, file);
      msg.textContent = r.ok ? saved + t("（写真つき）", " (with photo)") : saved + t("。写真は貼れませんでした: ", ". The photo was not added: ") + a.photo.msg(r.error);
    }
  });

  // 記録一覧: 最初は直近1か月。それより前は年月を選ぶ（その月の分だけ出す）
  const monthSel = document.querySelector("[data-log-month]");
  monthSel.addEventListener("change", () => draw());
  const monthLabel = (m) => t(`${m.slice(0, 4)}年${Number(m.slice(5))}月`, m);

  function draw() {
    const entries = log.load().entries.slice().sort((a, b) => (b.date + b.created).localeCompare(a.date + a.created));
    const counts = log.counts();
    const act = activeStores();
    const done = act.filter((s) => counts[s.id]);

    document.querySelector("[data-periods]").innerHTML = periodsHTML(nowPeriods(entries), entries.length);
    document.querySelector("[data-stats]").innerHTML = [
      [`${done.length}<small>/${act.length}</small>`, t("訪問 店", "shops visited")],
    ].map(([v, l]) => `<div class="stat"><b>${v}</b><span>${l}</span></div>`).join("");
    document.querySelector("[data-bar]").style.width = (act.length ? (100 * done.length) / act.length : 0) + "%";

    document.querySelector("[data-stamps]").innerHTML = stampHTML(counts);

    document.querySelector("[data-log-count]").textContent = entries.length ? t(`${entries.length} 件`, `${entries.length} entries`) : "";
    const since = window.JL.iso(new Date(Date.now() + 9 * 3600e3 - 30 * 864e5)); // 日本時間で30日前
    const recent = entries.filter((e) => e.date >= since);
    const months = {};
    for (const e of entries) months[e.date.slice(0, 7)] = (months[e.date.slice(0, 7)] || 0) + 1;
    const keep = monthSel.value;
    monthSel.innerHTML = `<option value="recent">${t(`直近1か月（${recent.length}）`, `Last 30 days (${recent.length})`)}</option>` +
      Object.entries(months).map(([m, n]) => `<option value="${m}">${esc(monthLabel(m))}（${n}）</option>`).join("");
    // 前に選んでいた月を残す。初めは直近1か月（その間の記録がなければ、いちばん新しい月）
    monthSel.value = keep && (keep === "recent" || months[keep]) ? keep : (recent.length || !entries.length ? "recent" : Object.keys(months)[0]);
    monthSel.hidden = !entries.length;
    const shown = monthSel.value === "recent" ? recent : entries.filter((e) => e.date.startsWith(monthSel.value));
    const listEl = document.querySelector("[data-log-list]");
    const openIds = new Set([...listEl.querySelectorAll("details[open][data-id]")].map((d) => d.dataset.id));
    listEl.innerHTML = shown.map((e) => {
      // 押すと開く: 閉じているときは日付と店だけ。開くとメニュー・コール・満足度・メモと、店のページ・消す
      const s = byId[e.store];
      const name = s ? `${esc(sname(s))}${s.status === "closed" ? `<span class="small muted">${t("（閉店）", " (closed)")}</span>` : ""}` : esc(e.store);
      const rows = [
        [t("メニュー", "Order"), e.menu && (typeof e.price === "number" ? t(`${e.menu}（${yen(e.price)}）`, `${e.menu} (${yen(e.price)})`) : e.menu)],
        [t("コール", "Call"), e.call], [t("満足度", "Rating"), e.rating && "★".repeat(e.rating)], [t("メモ", "Notes"), e.memo],
      ].filter(([, v]) => v);
      const id = esc(e.id), a = acct();
      // 写真は開いたときに読む（data-src）
      const pic = e.photo ? `<img class="li-photo" data-src="${API}/api/photo?k=${esc(e.photo)}" alt="${t("写真", "Photo")}">` : "";
      const picBtn = !a ? "" : e.photo ? `<button class="btn btn-small" type="button" data-photo-rm="${id}">${t("写真を消す", "Delete photo")}</button>`
        : `<label class="btn btn-small">${t("写真を貼る", "Add photo")}<input type="file" accept="image/*" data-photo-add="${id}" hidden></label>`;
      return `<li class="log-item log-fold"><details data-id="${id}"><summary><span class="date">${dateLabel(e.date)}</span>` +
        `<span class="li-store">${name}${e.photo ? `<span class="li-tag">${t("写真", "Photo")}</span>` : ""}</span></summary>` + pic +
        (rows.length ? `<dl class="li-more">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>` : "") +
        `<div class="actions">${s ? `<a class="btn btn-small" href="${root}stores/${esc(s.id)}">${t("店のページ", "Shop page")}</a>` : ""}${picBtn}` +
        `<button class="btn btn-small btn-danger" type="button" data-del="${id}">${t("消す", "Delete")}</button><span class="small muted" data-photo-msg="${id}"></span></div></details></li>`;
    }).join("") || `<li class="muted">${entries.length ? t("この期間の記録はありません。", "Nothing in this period.")
      : t("まだ記録がありません。上のフォームから記録しましょう。", "Nothing logged yet. Use the form above to add your first bowl.")}</li>`;
    for (const d of listEl.querySelectorAll("details[data-id]")) if (openIds.has(d.dataset.id)) d.open = true;
    // フォームの写真の欄: 公開している人は「写真を貼る」、そうでなければ案内
    const on = !!acct();
    document.querySelector("[data-photo-on]").hidden = !on;
    document.querySelector("[data-photo-off]").hidden = on;
    if (!on && pendingPhoto) clearPhoto();
  }

  const listBox = document.querySelector("[data-log-list]");
  const photoNote = (id, text) => { const m = listBox.querySelector(`[data-photo-msg="${CSS.escape(id)}"]`); if (m) m.textContent = text; };
  listBox.addEventListener("change", async (ev) => {
    const inp = ev.target.closest("[data-photo-add]");
    const a = acct();
    if (!inp || !a) return;
    const f = inp.files && inp.files[0], id = inp.dataset.photoAdd;
    inp.value = "";
    if (!f) return;
    photoNote(id, t("写真を確かめています…", "Checking the photo…"));
    const r = await a.photo.set(id, f);
    if (!r.ok) photoNote(id, a.photo.msg(r.error));
  });
  listBox.addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-photo-rm]");
    const a = acct();
    if (!b || !a || !confirm(t("この記録の写真を消しますか？", "Delete the photo from this entry?"))) return;
    const r = await a.photo.drop(b.dataset.photoRm);
    if (!r.ok) photoNote(b.dataset.photoRm, a.photo.msg(r.error));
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
          ? t(`。公開プロフィール（@${acc.handle}）にもつなぎました`, `; connected to your public profile (@${acc.handle})`)
          : t("。公開プロフィールにはつなげませんでした（合言葉が変わったか、公開をやめた可能性があります）", "; could not connect to the public profile");
      }
      msg.textContent = t(`${fresh.length} 件を読み込みました`, `Imported ${fresh.length} entries`) + note;
    } catch (_) {
      msg.textContent = t("読み込めませんでした（二郎ログで書き出した JSON を選んでください）", "Could not import (choose a JSON file exported from Jiro Log)");
    }
    ev.target.value = "";
  });

  document.querySelector("[data-clear]").addEventListener("click", () => {
    const on = linked();
    if (!confirm(on
      ? t("すべての記録を消します。公開ページと、つないでいるほかの端末からも消えます。元に戻せません。先に書き出しておくことをおすすめします。消しますか？",
        "This deletes your whole log, including your public page and your other connected devices. It cannot be undone. Export it first if you want a copy. Delete everything?")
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
