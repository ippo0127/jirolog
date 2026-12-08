/* マイ二郎ログの公開プロフィール（ニックネーム＋合言葉。メールアドレスは使わない）
   同期: この端末の記録と「消した記録の id」を送り、サーバーでほかの端末の分と合わせた結果を受け取る */
(function () {
  "use strict";
  const box = document.querySelector("[data-profile]");
  const API = document.body.dataset.api;
  if (!box || !API) return;
  const { t, log, activeStores, root } = window.JL;
  const KEY = "jirolog.account.v1";
  const $ = (sel) => box.querySelector(sel) || document.querySelector(sel); // 登録・ログイン・編集の欄は、右上のボタンで開く（この枠の外）
  box.hidden = false;

  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch (_) { return null; } };
  const store = (a) => { try { if (a) localStorage.setItem(KEY, JSON.stringify(a)); else localStorage.removeItem(KEY); } catch (_) { /* 保存できない環境 */ } };
  let account = load();
  // 公開しているか（「公開しない」で登録した人は false。前からの登録には public がないので公開とみなす）
  const isPub = () => !!account && account.public !== false;
  // 自動で預けた人（記録したときに、何も押さずに「公開しない」で登録した人。名前と ID はまだ決めていない）
  const AUTO_NAME = "(名前なし)";
  const isAuto = () => !!account && account.name === AUTO_NAME;
  // 「預けない」を選んだ（またはログアウトした・登録を消した）端末では、自動で預けない
  const OFF_KEY = "jirolog.keep.off", KEEP_AT = "jirolog.keep.at";
  const keepOff = () => { try { return localStorage.getItem(OFF_KEY) === "1"; } catch (_) { return true; } };
  const setOff = (off) => { try { if (off) localStorage.setItem(OFF_KEY, "1"); else localStorage.removeItem(OFF_KEY); } catch (_) { /* 保存できない環境 */ } };

  async function call(path, { method = "GET", body, token } = {}) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    try {
      const r = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      let data = null;
      try { data = await r.json(); } catch (_) { /* 中身なし */ }
      return { ok: r.ok, status: r.status, data: data || {} };
    } catch (_) {
      return { ok: false, status: 0, data: { error: "network" } };
    }
  }

  const ERR = {
    handle: t("ID は英小文字・数字・_ の3〜20文字にしてください（使えない言葉が入った ID もあります）", "Use 3–20 lowercase letters, digits or _ for the ID (some words are not allowed)"),
    taken: t("その ID はもう使われています。別の ID にしてください", "That ID is already taken. Try another one"),
    name: t("ニックネームが長すぎるか、使えない言葉が入っています", "The nickname is too long or contains a word that is not allowed"),
    bio: t("ひとことは80文字までで、使えない言葉や URL は書けません", "The bio can be up to 80 characters, without links or words that are not allowed"),
    image: t("画像として読めませんでした。JPEG・PNG などの写真を選んでください", "Could not read that as an image. Choose a JPEG, PNG or similar photo"),
    "too-large": t("写真が大きすぎます。別の写真で試してください", "That photo is too large. Try another one"),
    "slow-down": t("少し待ってからもう一度試してください", "Please wait a moment and try again"),
    "photo-ng": t("この写真は使えません（不適切な写真の可能性があると判断されました）。別の写真を選んでください",
      "This photo cannot be used (it may be inappropriate). Please choose another one"),
    "photo-check": t("いまは写真を確かめられません。時間をおいてもう一度試してください", "We cannot check photos right now. Please try again later"),
    x: t("X の ID は英数字と _ の15文字までです", "The X handle can be up to 15 letters, digits or _"),
    busy: t("混み合っています。時間をおいて試してください", "Too busy right now. Please try again later"),
    "photo-day": t("写真は1日30枚までです。明日また貼ってください", "Up to 30 photos a day. Please try again tomorrow"),
    "photo-full": t("いまは写真の置き場がいっぱいで貼れません", "Photo storage is full right now"),
    "no-entry": t("記録をまだ送れていません。少し待ってからもう一度試してください", "The entry has not been synced yet. Please try again shortly"),
    private: t("写真は記録を公開すると貼れます", "Publish your log to add photos"),
    network: t("通信できませんでした。電波のよいところで試してください", "Could not connect. Please try again with a better connection"),
  };
  const pageUrl = (h) => new URL(`${root}u/?h=${encodeURIComponent(h)}`, location.href).href;
  const fmtToken = (s) => (String(s).toUpperCase().replace(/[^A-Z0-9]/g, "").match(/.{1,4}/g) || []).join("-");
  const hhmm = () => new Date().toTimeString().slice(0, 5);
  const setStatus = (text) => { $("[data-sync-status]").textContent = text; };

  // 消した記録の id は、端末をつないでいる間だけ覚える（つなぎ直したときに、ほかの端末の記録を消さないため）
  function dropDeleted() {
    const data = log.load();
    if (data.deleted) { delete data.deleted; log.save(data); }
  }
  function forget(note) {
    account = null; passkeys = null; store(null); dropDeleted(); keepForget(true); setStatus(""); render(); drawPasskeys();
    $("[data-register-msg]").textContent = note || "";
    openSettings(!!note); // 知らせがあるときは、登録・ログインの欄を開いて見せる
  }

  // サーバーで合わせた結果を、この端末の記録に取り込む（送ったあとに足した記録・消した記録も生かす）。
  // 同じ記録が両方にあるときは、あとで直した方（edited が新しい方。同じならこの端末の方）を残す
  function absorb(srv) {
    const data = log.load();
    const dead = new Set([...(data.deleted || []), ...(srv.deleted || [])]);
    const ok = (e) => e && e.id && e.store && e.date && !dead.has(e.id);
    const merged = new Map();
    for (const e of srv.entries || []) if (ok(e)) merged.set(e.id, e);
    let newer = 0;
    for (const e of data.entries) {
      if (!ok(e)) continue;
      const s = merged.get(e.id);
      if (!s || (e.edited || "") >= (s.edited || "")) merged.set(e.id, e);
      else newer++; // ほかの端末で直した記録
    }
    const before = new Set(data.entries.map((e) => e.id));
    const entries = [...merged.values()];
    const added = entries.filter((e) => !before.has(e.id)).length;
    const removed = data.entries.length + added - entries.length;
    log.save({ ...data, entries, deleted: [...dead].slice(-5000) });
    if (added || removed || newer) {
      if (window.JLLog) window.JLLog.draw();
      window.JL.render();
    }
    return added;
  }

  // ---- 同期（変えてから少し待ってまとめて送る）
  let timer = null, running = null, again = false, lastSync = 0;
  function schedule(delay = 1500) {
    if (!account) return;
    clearTimeout(timer);
    timer = setTimeout(sync, delay);
    setStatus(t("同期待ち…", "Waiting to sync…"));
  }
  async function sync() {
    if (!account) return -1;
    if (running) { again = true; return running; }
    running = (async () => {
      const data = log.load();
      const r = await call("/api/me/log", { method: "PUT", body: { entries: data.entries, deleted: data.deleted || [] }, token: account.token });
      if (r.ok) {
        lastSync = Date.now();
        const added = absorb(r.data);
        setStatus(t(`同期済み ${hhmm()}`, `Synced ${hhmm()}`));
        return added;
      }
      if (r.status === 429 || r.status === 503) { again = true; return -1; } // 少し待ってもう一度
      if (r.status === 401) {
        forget(t("登録が見つかりませんでした（ほかの端末で登録を消した可能性があります）。このブラウザの記録は残っています。",
          "Your account was not found (it may have been deleted on another device). The log in this browser is kept."));
        return -1;
      }
      setStatus(t("同期できませんでした。つながったらもう一度送ります", "Could not sync; will retry when you are back online"));
      return -1;
    })();
    const res = await running;
    running = null;
    if (again && account) { again = false; schedule(3500); }
    return res;
  }
  addEventListener("online", () => schedule(500));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && account && Date.now() - lastSync > 60000) schedule(500);
  });

  // マイログの頭（公開プロフィールと同じ形: アイコン・名前・@ID・ひとこと・ホーム二郎・X）。登録していないときは題名だけ
  let myAv = 0;
  function drawMe() {
    const nameEl = document.querySelector("[data-me-name]");
    if (!nameEl) return;
    const on = !!account && !isAuto(); // 自動で預けた人は、まだ名前がないので「マイ二郎ログ」のまま
    const q = (sel) => document.querySelector(sel);
    nameEl.textContent = on ? account.name : t("マイ二郎ログ", "My Jiro log");
    q("[data-me-photo-link]").hidden = !isPub();
    q("[data-me-handle-line]").hidden = !on;
    const pr = (isPub() && account.profile) || {};
    const bio = q("[data-me-bio]");
    bio.textContent = pr.bio || "";
    bio.hidden = !pr.bio;
    const J = window.JL, facts = [];
    const home = (pr.fav || []).find((id) => J.byId[id]);
    if (home) facts.push(`<li><strong>${t("ホーム二郎", "Home Jiro")}</strong> <a href="${J.root}stores/${J.esc(home)}">${J.esc(J.sname(J.byId[home]))}</a></li>`);
    if (/^[A-Za-z0-9_]{1,15}$/.test(pr.x || "")) facts.push(`<li><strong>X</strong> <a href="https://x.com/${J.esc(pr.x)}" rel="noopener" target="_blank">@${J.esc(pr.x)}</a></li>`);
    const fl = q("[data-me-facts]");
    fl.innerHTML = facts.join("");
    fl.hidden = !facts.length;
    if (!on) return;
    const hl = q("[data-me-handle]");
    if (!isPub()) { // 公開していない人には公開ページがない
      hl.textContent = "@" + account.handle + t("（非公開）", " (private)");
      hl.removeAttribute("href");
      return;
    }
    const url = pageUrl(account.handle);
    q("[data-me-photo]").src = myAv ? `${API}/api/avatar?h=${encodeURIComponent(account.handle)}&v=${myAv}` : window.JL.DEFAULT_AVATAR;
    hl.textContent = "@" + account.handle;
    hl.href = url;
    q("[data-me-photo-link]").href = url;
  }
  // サーバーのプロフィール（ひとこと・ホーム二郎・X・写真）を覚えて頭に出す。次に開いたときもすぐ出るよう端末にも残す
  function keepProfile(pr) {
    if (!account || !pr) return;
    myAv = pr.av || 0;
    const keep = { bio: pr.bio || "", x: pr.x || "", fav: Array.isArray(pr.fav) ? pr.fav : [] };
    if (JSON.stringify(keep) !== JSON.stringify(account.profile || {})) { account.profile = keep; store(account); }
    drawMe();
  }

  let loadProfileForm = async () => {};
  const settings = document.querySelector("[data-settings]"), settingsBtn = document.querySelector("[data-settings-btn]");
  function drawSettings() {
    if (!settings || !settingsBtn) return;
    settingsBtn.textContent = !account ? t("登録・ログイン", "Sign up / Log in") : isAuto() ? t("設定・ログイン", "Settings / Log in")
      : isPub() ? t("プロフィールを編集", "Edit profile") : t("設定", "Settings");
    const prof = settings.querySelector("[data-settings-profile]");
    if (prof) prof.hidden = !account;
    // 公開していない人には、公開の切り替え・パスキー・合言葉だけを出す
    const pub = isPub();
    settings.querySelectorAll("[data-public-only]").forEach((el) => { el.hidden = !pub; });
    const auto = isAuto();
    const sw = settings.querySelector("[data-public]");
    if (sw) { sw.checked = pub; sw.closest("label").hidden = auto; } // 自動で預けた人は、下の「公開する（任意）」で名前と ID を決めて公開する
    const note = settings.querySelector("[data-private-note]");
    if (note) note.hidden = !account || pub || auto;
    // 自動で預けた人には、ログイン（ほかの端末で登録していた人向け）を一番下に出す
    settings.classList.toggle("is-auto", auto);
    const head = settings.querySelector("[data-login-head]");
    if (head) head.textContent = auto ? t("前に登録した人（ログインすると、この端末の記録とあわせます）", "Signed up before? (Logging in merges this device’s log)") : t("登録済みの人", "Already signed up");
    const autoNote = settings.querySelector("[data-auto-note]"), pubBox = settings.querySelector("[data-publish-box]");
    if (autoNote) autoNote.hidden = !auto;
    if (pubBox) pubBox.hidden = !auto;
    const unlink = settings.querySelector("[data-unlink]"), del = settings.querySelector("[data-unpublish]");
    if (unlink) unlink.hidden = auto;
    if (del) del.textContent = auto ? t("サーバーの記録を消す（預けない）", "Delete the copy on the server") : t("登録を消す", "Delete account");
  }
  function openSettings(open) {
    if (!settings) return;
    settings.hidden = !open;
    if (settingsBtn) settingsBtn.setAttribute("aria-expanded", String(open));
    if (open) { if (account && !isAuto()) loadProfileForm(); settings.scrollIntoView({ block: "nearest" }); }
  }
  if (settingsBtn) settingsBtn.addEventListener("click", () => openSettings(settings.hidden));
  // ほかのページの「自分の記録も公開する」（log.html#profile）から来たときは開いておく
  const fromHash = () => { if (location.hash === "#profile") openSettings(true); };
  window.addEventListener("hashchange", fromHash);
  const settingsClose = document.querySelector("[data-settings-close]");
  if (settingsClose) settingsClose.addEventListener("click", () => openSettings(false));

  function tidyBox() {
    box.hidden = ![...box.querySelectorAll(".token-box")].some((b) => !b.hidden);
  }

  function render(newToken) {
    const on = !!account;
    if (window.JLLog) window.JLLog.draw(); // 記録の「写真を貼る」は公開している人だけ
    drawSettings();
    tidyBox();
    $("[data-profile-off]").hidden = on && !isAuto();
    const reg = $("[data-guest-register]");
    if (reg) reg.hidden = on;
    $("[data-profile-on]").hidden = !on;
    drawMe();
    drawKeep();
    drawWhere();
    $("[data-share-box]").hidden = !isPub();
    if (!on) return;
    const url = pageUrl(account.handle);
    const link = $("[data-profile-link]");
    link.href = url;
    link.textContent = `${account.name} (@${account.handle})`;
    const counts = log.counts();
    const act = activeStores();
    const done = act.filter((s) => counts[s.id]).length;
    const bowls = log.load().entries.length;
    const text = t(`二郎ログでラーメン二郎の記録を公開中！ 直系 ${done}/${act.length} 店・通算 ${bowls} 杯`,
      `My Ramen Jiro log on Jiro Log: ${done}/${act.length} shops, ${bowls} bowls`);
    $("[data-profile-x]").href = "https://x.com/intent/post?" + new URLSearchParams({ text, url, hashtags: t("ラーメン二郎", "RamenJiro") });
    $("[data-share-box]").hidden = !isPub();
    $("[data-show-dates]").checked = !!account.show_dates;
    $("[data-token]").textContent = account.token;
    if (newToken) {
      const box = $("[data-token-new]");
      box.hidden = false;
      $("[data-token-new-value]").textContent = newToken;
      // パスキーを作れる端末では、合言葉は「予備」（パスキーのすすめを上に大きく出す）
      if (window.PublicKeyCredential && navigator.credentials && navigator.credentials.create) {
        box.classList.add("is-spare");
        $("[data-token-new-head]").textContent = t("予備の合言葉", "Backup passphrase");
        $("[data-token-new-note]").textContent = t("パスキーが使えない端末でログインするときに使います。なくすと戻せないので、念のため控えておいてください。",
          "For logging in where a passkey can’t be used. It cannot be recovered, so keep a copy just in case.");
      }
    }
    tidyBox();
  }

  // ---- 合言葉を控える（ブラウザのパスワード管理・自分に送る）。サーバーには合言葉そのものを置かない
  const canStorePw = "PasswordCredential" in window && navigator.credentials && navigator.credentials.store;
  document.querySelectorAll("[data-token-pw]").forEach((b) => { b.hidden = !canStorePw; });
  document.querySelectorAll("[data-token-pw]").forEach((b) => b.addEventListener("click", async () => {
    if (!account) return;
    try {
      await navigator.credentials.store(new window.PasswordCredential({ id: account.handle, password: account.token, name: `二郎ログ ${account.name}` }));
      b.textContent = t("保存を確かめてください", "Confirm in your browser");
    } catch (_) { b.textContent = t("保存できませんでした", "Could not save"); }
  }));
  document.querySelectorAll("[data-token-send]").forEach((b) => b.addEventListener("click", async () => {
    if (!account) return;
    const title = t("二郎ログの合言葉", "Jiro Log passphrase");
    const text = t(`二郎ログ（@${account.handle}）の合言葉: ${account.token}\n別の端末では、マイログ右上の「登録・ログイン」→「合言葉でログイン」に入れてください。`,
      `Jiro Log (@${account.handle}) passphrase: ${account.token}\nOn another device, enter it under “Move a published log to this device” on My log.`);
    const url = new URL(`${root}log.html`, location.href).href;
    if (navigator.share) {
      try { await navigator.share({ title, text, url }); return; } catch (e) { if (e && e.name === "AbortError") return; }
    }
    location.href = "mailto:?" + new URLSearchParams({ subject: title, body: `${text}\n${url}` }).toString().replace(/\+/g, "%20");
  }));

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); btn.textContent = t("コピーしました", "Copied"); }
    catch (_) { prompt(t("コピーしてください", "Copy this"), text); }
  }

  // ---- 登録する（公開する・しないを選ぶ。公開しないときは「日付まで公開する」を出さない）
  const regForm = $("[data-register]");
  regForm.addEventListener("change", (ev) => {
    if (ev.target.name === "vis") regForm.querySelector("[data-vis-public]").hidden = ev.target.value === "private";
  });
  regForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.currentTarget.elements;
    const msg = $("[data-register-msg]");
    const priv = !!f.vis && f.vis.value === "private";
    msg.textContent = t("登録しています…", "Signing up…");
    const r = await call("/api/register", { method: "POST", body: {
      handle: f.handle.value.trim().toLowerCase(), name: f.name.value, show_dates: !priv && f.show_dates.checked, private: priv, website: f.website.value } });
    if (!r.ok) { msg.textContent = ERR[r.data.error] || (r.status === 0 ? ERR.network : t("登録できませんでした", "Could not sign up")); return; }
    dropDeleted();
    account = { handle: r.data.handle, name: r.data.name, token: r.data.token, show_dates: !!r.data.show_dates, public: r.data.public !== false };
    store(account);
    keepToken();
    msg.textContent = "";
    openSettings(false);
    render(r.data.token);
    $("[data-token-new]").scrollIntoView({ block: "center" });
    sync();
    // 登録した直後は、パスキーのすすめを一番上に出してそこへ送る（作れない端末では合言葉のまま）
    await loadPasskeys();
    const offer = $("[data-pk-offer]");
    if (offer && !offer.hidden) offer.scrollIntoView({ block: "center" });
  });

  // ---- 別の端末から引き継ぐ（この端末の記録とあわせる）
  $("[data-restore]").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = ev.currentTarget;
    const msg = $("[data-restore-msg]");
    const token = fmtToken(form.elements.token.value);
    msg.textContent = t("確かめています…", "Checking…");
    const me = await call("/api/me", { token });
    if (!me.ok) { msg.textContent = me.status === 401 ? t("合言葉が違います", "Wrong passphrase") : ERR.network; return; }
    form.elements.username.value = me.data.handle;
    const prevAuto = isAuto() ? account.token : null;
    dropDeleted();
    account = { handle: me.data.handle, name: me.data.name, token, show_dates: !!me.data.show_dates, public: me.data.public !== false };
    store(account);
    keepToken();
    msg.textContent = "";
    openSettings(false);
    render();
    loadPasskeys();
    setTimeout(() => form.reset(), 3000);
    const added = await sync();
    if (added >= 0) setStatus(t(`ログインしました（${added} 件を同期）`, `Logged in (${added} entries synced)`));
    dropAuto(prevAuto);
  });

  const reveal = $("[data-token-reveal]");
  if (reveal) reveal.addEventListener("change", () => { $("[data-restore]").elements.token.type = reveal.checked ? "text" : "password"; });

  // バックアップ（log.js の「JSON で書き出す・読み込む」から使う）
  async function restoreWith(raw) {
    const token = fmtToken(raw);
    const me = await call("/api/me", { token });
    if (!me.ok) return false;
    const prevAuto = isAuto() ? account.token : null;
    dropDeleted();
    account = { handle: me.data.handle, name: me.data.name, token, show_dates: !!me.data.show_dates, public: me.data.public !== false };
    store(account);
    keepToken();
    render();
    sync().then(() => dropAuto(prevAuto));
    loadPasskeys();
    return true;
  }

  // ---- プロフィールの編集（開いたときにサーバーの内容を読む）
  const pform = $("[data-profile-form]");
  if (pform) {
    const opts = `<option value="">${t("選ばない", "None")}</option>` +
      activeStores().map((s) => `<option value="${window.JL.esc(s.id)}">${window.JL.esc(window.JL.sname(s))}</option>`).join("");
    pform.querySelectorAll("[data-fav]").forEach((sel) => { sel.innerHTML = opts; });
    let loaded = false;
    loadProfileForm = async () => {
      if (loaded || !account) return;
      const msg = $("[data-profile-msg]");
      msg.textContent = t("読み込んでいます…", "Loading…");
      const r = await call("/api/me", { token: account.token });
      if (!r.ok) { msg.textContent = ERR.network; return; }
      const pr = r.data.profile || {};
      keepProfile(r.data.profile);
      const f = pform.elements;
      f.name.value = r.data.name || account.name; f.bio.value = pr.bio || ""; f.x.value = pr.x ? "@" + pr.x : "";
      f.fav0.value = (pr.fav || [])[0] || "";
      showAvatar(pr.av || 0);
      loaded = true;
      msg.textContent = "";
    };
    pform.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const f = pform.elements;
      const msg = $("[data-profile-msg]");
      const profile = { bio: f.bio.value, x: f.x.value, fav: [f.fav0.value].filter(Boolean) };
      msg.textContent = t("保存しています…", "Saving…");
      const r = await call("/api/me", { method: "PATCH", body: { name: f.name.value, profile }, token: account.token });
      if (!r.ok) { msg.textContent = ERR[r.data.error] || ERR.network; return; }
      if (r.data.name) { account.name = r.data.name; store(account); render(); }
      if (!r.data.profile) { msg.textContent = t("この機能はまもなく使えるようになります。もう少しお待ちください", "Coming soon. Please try again a little later"); return; }
      keepProfile(r.data.profile);
      msg.innerHTML = `${t("保存しました。", "Saved.")} <a href="${pageUrl(account.handle)}">${t("公開ページで見る", "View my page")}</a>`;
    });
  }

  // ---- 写真のアイコン
  // 写真を選ぶ → 丸い枠の中で拡大（スライダー・2本指・ホイール）と位置（ドラッグ）を決める → 256px の JPEG にして送る
  // 端末の中で描き直すので、撮った場所などの情報は消える。サーバーでは AI が不適切な写真でないか確かめる
  const avatarUrl = (h, av) => `${API}/api/avatar?h=${encodeURIComponent(h)}&v=${av}`;
  function showAvatar(av) {
    const img = $("[data-avatar-img]"), rm = $("[data-avatar-remove]");
    if (!img || !account) return;
    img.hidden = false;
    img.src = av ? avatarUrl(account.handle, av) : window.JL.DEFAULT_AVATAR;
    if (rm) rm.hidden = !av;
    myAv = av || 0;
    drawMe();
  }
  async function decodeImage(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file); } catch (_) { /* 下の方法で */ }
    }
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      return img;
    } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }

  const ZOOM_MAX = 4;
  const crop = { src: null, w: 0, h: 0, zoom: 1, x: 0, y: 0 }; // x, y: 枠の真ん中に来る元の写真の点
  const cropBox = $("[data-avatar-crop]"), cv = $("[data-avatar-canvas]"), zoomIn = $("[data-avatar-zoom]");
  const avMsg = (text) => { const m = $("[data-avatar-msg]"); if (m) m.textContent = text; };
  function clampCrop() {
    crop.zoom = Math.min(ZOOM_MAX, Math.max(1, crop.zoom));
    const view = Math.min(crop.w, crop.h) / crop.zoom; // 枠に入る元の写真の幅
    crop.x = Math.min(Math.max(crop.x, view / 2), crop.w - view / 2);
    crop.y = Math.min(Math.max(crop.y, view / 2), crop.h - view / 2);
    return view;
  }
  function drawCrop(target, N) {
    const view = clampCrop();
    const g = target.getContext("2d");
    g.fillStyle = "#fff";
    g.fillRect(0, 0, N, N);
    g.imageSmoothingQuality = "high";
    g.drawImage(crop.src, crop.x - view / 2, crop.y - view / 2, view, view, 0, 0, N, N);
  }
  const redraw = () => { if (crop.src) { drawCrop(cv, cv.width); zoomIn.value = String(crop.zoom); } };
  function openCrop(src) {
    crop.src = src;
    crop.w = src.width || src.naturalWidth;
    crop.h = src.height || src.naturalHeight;
    crop.zoom = 1; crop.x = crop.w / 2; crop.y = crop.h / 2;
    cropBox.hidden = false;
    redraw();
    avMsg(t("枠の中がアイコンになります。拡大と位置を決めて「この写真にする」を押してください",
      "The circle becomes your icon. Adjust the zoom and position, then press “Use this photo”"));
  }
  if (cv && zoomIn) {
    zoomIn.max = String(ZOOM_MAX);
    zoomIn.addEventListener("input", () => { crop.zoom = Number(zoomIn.value) || 1; redraw(); });
    // ドラッグで動かす・2本指で拡大
    const pts = new Map();
    let pinch = 0;
    const gap = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    cv.addEventListener("pointerdown", (e) => {
      if (!crop.src) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { cv.setPointerCapture(e.pointerId); } catch (_) { /* 古いブラウザ */ }
      if (pts.size === 2) pinch = gap();
    });
    cv.addEventListener("pointermove", (e) => {
      const prev = pts.get(e.pointerId);
      if (!prev || !crop.src) return;
      const cur = { x: e.clientX, y: e.clientY };
      pts.set(e.pointerId, cur);
      if (pts.size >= 2) {
        const d = gap();
        if (pinch) crop.zoom *= d / pinch;
        pinch = d;
      } else {
        const view = Math.min(crop.w, crop.h) / crop.zoom;
        const k = view / cv.getBoundingClientRect().width; // 画面の 1px が元の写真の何 px か
        crop.x -= (cur.x - prev.x) * k;
        crop.y -= (cur.y - prev.y) * k;
      }
      redraw();
    });
    const lift = (e) => { pts.delete(e.pointerId); pinch = pts.size === 2 ? gap() : 0; };
    cv.addEventListener("pointerup", lift);
    cv.addEventListener("pointercancel", lift);
    cv.addEventListener("wheel", (e) => {
      if (!crop.src) return;
      e.preventDefault();
      crop.zoom *= e.deltaY < 0 ? 1.08 : 1 / 1.08;
      redraw();
    }, { passive: false });
  }
  async function cropBlob() {
    const out = document.createElement("canvas");
    out.width = out.height = 256;
    drawCrop(out, 256);
    for (const q of [0.86, 0.75, 0.6, 0.45]) {
      const b = await new Promise((res) => out.toBlob(res, "image/jpeg", q));
      if (b && b.size <= 100000) return b;
    }
    throw new Error("too-large");
  }
  async function upload(blob) {
    avMsg(t("送って確かめています…", "Uploading and checking…"));
    let r;
    try {
      const res = await fetch(API + "/api/me/avatar", { method: "PUT", headers: { "Content-Type": "image/jpeg", Authorization: "Bearer " + account.token }, body: blob });
      let data = {};
      try { data = await res.json(); } catch (_) { /* 中身なし */ }
      r = { ok: res.ok, status: res.status, data };
    } catch (_) { r = { ok: false, status: 0, data: { error: "network" } }; }
    if (!r.ok) {
      avMsg(r.status === 404 ? t("写真はまもなく使えるようになります", "Photos are coming soon") : (ERR[r.data.error] || ERR.network));
      return false;
    }
    showAvatar(r.data.av);
    avMsg(t("写真を変えました", "Photo updated"));
    return true;
  }
  const avFile = $("[data-avatar-file]");
  if (avFile) avFile.addEventListener("change", async () => {
    const file = avFile.files && avFile.files[0];
    avFile.value = "";
    if (!file || !account) return;
    avMsg(t("写真を読み込んでいます…", "Loading the photo…"));
    try { openCrop(await decodeImage(file)); } catch (_) { avMsg(ERR.image); }
  });
  const avOk = $("[data-avatar-ok]");
  if (avOk) avOk.addEventListener("click", async () => {
    if (!crop.src || !account) return;
    let blob;
    try { blob = await cropBlob(); } catch (e) { avMsg(ERR[e && e.message] || ERR.image); return; }
    avOk.disabled = true;
    const done = await upload(blob);
    avOk.disabled = false;
    if (done) { cropBox.hidden = true; crop.src = null; }
  });
  const avCancel = $("[data-avatar-cancel]");
  if (avCancel) avCancel.addEventListener("click", () => { cropBox.hidden = true; crop.src = null; avMsg(""); });
  const avRemove = $("[data-avatar-remove]");
  if (avRemove) avRemove.addEventListener("click", async () => {
    const r = await call("/api/me/avatar", { method: "DELETE", token: account.token });
    if (!r.ok) { avMsg(ERR[r.data.error] || ERR.network); return; }
    showAvatar(0);
    avMsg(t("写真を消しました（いつものアイコンに戻ります）", "Photo removed (the default icon is used instead)"));
  });

  // ---- 0タップで預ける（記録したら、何も押さずに「公開しない」で登録して、記録をサーバーにも置く）
  // ログイン用の鍵は、このサイト自身の Cookie にも預ける（functions/api/keep.js）。Safari は、しばらく開かないサイトの
  // localStorage を消すことがあるが、サーバーが付けた Cookie は消さないので、次に開いたときにそこから戻せる
  const KEEP = "/api/keep";
  async function keepCall(method, body) {
    try {
      const r = await fetch(KEEP, { method, credentials: "same-origin", cache: "no-store",
        headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
      if (method !== "GET") return r.ok;
      return r.ok ? await r.json() : {};
    } catch (_) { return method === "GET" ? {} : false; }
  }
  function keepToken() {
    if (!account) return;
    setOff(false);
    keepCall("POST", { token: account.token }).then((ok) => { if (ok) try { localStorage.setItem(KEEP_AT, String(Date.now())); } catch (_) { /* 保存できない環境 */ } });
  }
  function keepForget(off) {
    setOff(off);
    try { localStorage.removeItem(KEEP_AT); } catch (_) { /* 保存できない環境 */ }
    keepCall("DELETE", { off: !!off });
  }
  let keepReady = Promise.resolve();
  // 開いたとき: この端末に登録がなければ、Cookie に預けた鍵でログインし直して記録を戻す
  async function restoreKept() {
    if (account) {
      let at = 0;
      try { at = Number(localStorage.getItem(KEEP_AT)) || 0; } catch (_) { /* 読めない環境 */ }
      if (Date.now() - at > 7 * 864e5) keepToken(); // Cookie の期限を延ばす
      return;
    }
    const k = await keepCall("GET");
    if (k.off) { setOff(true); drawKeep(); return; }
    if (!k.token || account) return;
    const me = await call("/api/me", { token: k.token });
    if (me.status === 401) { keepCall("DELETE", {}); return; } // 消した登録の鍵
    if (!me.ok || account) return;
    dropDeleted();
    account = { handle: me.data.handle, name: me.data.name, token: k.token, show_dates: !!me.data.show_dates, public: me.data.public !== false };
    store(account);
    render();
    loadPasskeys();
    const added = await sync();
    if (added >= 0) setStatus(t(`記録を戻しました（${added} 件）`, `Your log is back (${added} entries)`));
  }
  const rand = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => "abcdefghijkmnpqrstuvwxyz23456789"[b & 31]).join("");
  let autoBusy = false;
  async function autoKeep() {
    if (account || autoBusy || keepOff() || !log.load().entries.length) return;
    autoBusy = true;
    try {
      await keepReady;
      if (account || keepOff() || !log.load().entries.length) return;
      for (let i = 0; i < 3; i++) {
        const r = await call("/api/register", { method: "POST", body: { handle: "u" + rand(11), name: AUTO_NAME, show_dates: false, private: true, website: "" } });
        if (r.ok) {
          if (account) return; // 待っている間にログインした
          dropDeleted();
          // here: この端末（このアプリ）で自動で作った登録。ホーム画面のアプリの案内に使う（ログインし直すと消える）
          account = { handle: r.data.handle, name: r.data.name, token: r.data.token, show_dates: false, public: false, here: true };
          store(account);
          keepToken();
          render();
          sync();
          loadPasskeys();
          return;
        }
        if (!(r.status === 409 || r.data.error === "handle")) return; // 通信できない・混んでいる: 次に記録したとき・開いたときにもう一度
      }
    } finally { autoBusy = false; }
  }
  // 自動で預けた人がほかの登録にログインしたら、自動の分は消す（記録はログインした方に合わせてある）
  function dropAuto(token) {
    if (token && account && account.token !== token) call("/api/me", { method: "DELETE", token });
  }
  function drawKeep() {
    const line = document.querySelector("[data-keep-line]"), local = document.querySelector("[data-keep-local]");
    if (line) line.hidden = !isAuto();
    if (local) local.hidden = !!account || !keepOff() || !API || !log.load().entries.length;
  }
  async function stopKeeping() {
    if (!account) return;
    if (!confirm(t("サーバーに預けた記録を消して、この端末の中だけにします。ブラウザのデータが消えると、記録も戻せなくなります。よろしいですか？",
      "Delete the copy on the server and keep your log only on this device? If this browser’s data is cleared, your log cannot be recovered. Continue?"))) return;
    const r = await call("/api/me", { method: "DELETE", token: account.token });
    if (!r.ok && r.status !== 401) { alert(ERR.network); return; }
    forget();
  }
  const keepOffBtn = document.querySelector("[data-keep-off]"), keepOnBtn = document.querySelector("[data-keep-on]");
  if (keepOffBtn) keepOffBtn.addEventListener("click", stopKeeping);
  if (keepOnBtn) keepOnBtn.addEventListener("click", () => {
    setOff(false);
    keepCall("DELETE", {}); // 「預けない」の印を消す
    drawKeep();
    autoKeep();
  });
  // 自動で預けた人が、名前と ID を決めて公開する
  const pubForm = $("[data-publish-form]");
  if (pubForm) pubForm.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!account) return;
    const f = pubForm.elements, msg = $("[data-publish-msg]");
    msg.textContent = t("公開しています…", "Publishing…");
    const r = await call("/api/me", { method: "PATCH", token: account.token,
      body: { name: f.name.value, handle: f.handle.value.trim().toLowerCase(), show_dates: f.show_dates.checked, public: true } });
    if (!r.ok || typeof r.data.public !== "boolean" || !r.data.handle) {
      msg.textContent = ERR[r.data.error] || (r.ok ? t("この機能はまもなく使えるようになります。もう少しお待ちください", "Coming soon. Please try again a little later") : ERR.network);
      return;
    }
    Object.assign(account, { name: r.data.name, handle: r.data.handle, show_dates: !!r.data.show_dates, public: r.data.public });
    store(account);
    msg.textContent = "";
    pubForm.reset();
    render();
    loadProfileForm();
  });

  // ---- 設定
  const pubSw = $("[data-public]");
  if (pubSw) pubSw.addEventListener("change", async () => {
    if (!account) return;
    const want = pubSw.checked;
    if (!want && !confirm(t("公開をやめます。公開ページ・ひろば・ランキングから消えます（記録はサーバーに預けたままで、あとからまた公開できます）。よろしいですか？",
      "Make your log private? It disappears from your page, recent bowls and the ranking (it stays on the server, and you can publish again later)."))) { pubSw.checked = true; return; }
    pubSw.disabled = true;
    const r = await call("/api/me", { method: "PATCH", body: { public: want }, token: account.token });
    pubSw.disabled = false;
    if (!r.ok || typeof r.data.public !== "boolean") {
      pubSw.checked = !want;
      alert(r.ok ? t("この機能はまもなく使えるようになります。もう少しお待ちください", "Coming soon. Please try again a little later") : ERR[r.data.error] || ERR.network);
      return;
    }
    account.public = r.data.public;
    store(account);
    render();
    if (account.public) loadProfileForm();
  });
  // 同じページの「登録」へのリンク（#profile がもう付いていても開く）
  document.addEventListener("click", (ev) => {
    const a = ev.target.closest && ev.target.closest('a[href="#profile"]');
    if (!a) return;
    ev.preventDefault();
    openSettings(true);
  });
  $("[data-show-dates]").addEventListener("change", async (ev) => {
    const cb = ev.target;
    const r = await call("/api/me", { method: "PATCH", body: { show_dates: cb.checked }, token: account.token });
    if (r.ok) { account.show_dates = r.data.show_dates; store(account); } else { cb.checked = !cb.checked; alert(ERR.network); }
  });
  $("[data-token-show]").addEventListener("click", () => { $("[data-token]").hidden = !$("[data-token]").hidden; });
  $("[data-token-copy]").addEventListener("click", (ev) => copy(account.token, ev.currentTarget));
  $("[data-token-copy2]").addEventListener("click", (ev) => copy(account.token, ev.currentTarget));
  $("[data-token-done]").addEventListener("click", () => { $("[data-token-new]").hidden = true; tidyBox(); });
  $("[data-profile-copy]").addEventListener("click", (ev) => copy(pageUrl(account.handle), ev.currentTarget));
  $("[data-unlink]").addEventListener("click", () => {
    if (!confirm(t("この端末からログアウトします。サーバーに預けた記録はそのまま残り、パスキーか合言葉でまたログインできます。このブラウザの記録も残ります。よろしいですか？",
      "Log out on this device? The copy on the server stays, and you can log in again with a passkey or your passphrase. The log in this browser stays too."))) return;
    forget();
  });
  $("[data-unpublish]").addEventListener("click", async () => {
    if (isAuto()) { stopKeeping(); return; }
    if (!confirm(t("登録を消します。サーバーに預けた記録・ニックネーム・写真・パスキーを消し、公開ページもなくなります。元に戻せません。このブラウザの記録は残ります。よろしいですか？",
      "Delete your account? This removes the copy of your log on the server, your nickname, photos, passkeys and public page. It cannot be undone. The log in this browser stays. Continue?"))) return;
    const r = await call("/api/me", { method: "DELETE", token: account.token });
    if (!r.ok && r.status !== 401) { alert(ERR.network); return; }
    forget();
  });

  // ---- パスキー（指紋・顔・画面ロックでログイン。サーバーに置くのは公開鍵だけ）
  const pkSupported = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create && navigator.credentials.get);
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = (s) => { const x = s.replace(/-/g, "+").replace(/_/g, "/"); return Uint8Array.from(atob(x + "===".slice((x.length + 3) % 4)), (c) => c.charCodeAt(0)); };
  const PK_DISMISS = "jirolog.passkey.later";
  const PK_ERR = {
    expired: t("時間切れになりました。もう一度押してください", "That took too long. Please try again"),
    passkey: t("パスキーを確かめられませんでした。もう一度試してください", "Could not verify the passkey. Please try again"),
    "passkey-unknown": t("このパスキーは登録されていません（消したパスキーか、登録を消したアカウントのものです）。合言葉でログインしてください",
      "This passkey is not registered (it was removed, or the account was deleted). Use your passphrase instead"),
    "passkey-max": t("パスキーは10個までです。使っていないものを消してください", "You can have up to 10 passkeys. Remove one you no longer use"),
    "passkey-taken": t("このパスキーはもう登録されています", "This passkey is already registered"),
    unsupported: t("このブラウザではパスキーを作れません。新しい Safari・Chrome・Edge・Firefox で試してください",
      "This browser cannot create passkeys. Try a recent Safari, Chrome, Edge or Firefox"),
    soon: t("パスキーはまもなく使えるようになります。もう少しお待ちください", "Passkeys are coming soon. Please try again a little later"),
  };
  const pkError = (r) => PK_ERR[r.data.error] || ERR[r.data.error] || (r.status === 404 ? PK_ERR.soon : ERR.network);
  function deviceLabel() {
    const ua = navigator.userAgent;
    const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "Mac"
      : /Windows/.test(ua) ? "Windows" : /CrOS/.test(ua) ? "ChromeOS" : /Linux/.test(ua) ? "Linux" : "";
    const br = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
    return [os, br].filter(Boolean).join(" · ");
  }
  // 端末側で押すのをやめた・時間切れ・すでにある、は静かに伝える
  function ceremonyError(e) {
    if (e && e.name === "InvalidStateError") return PK_ERR["passkey-taken"];
    if (e && (e.name === "NotAllowedError" || e.name === "AbortError")) return t("取りやめました", "Cancelled");
    if (e && e.name === "NotSupportedError") return PK_ERR.unsupported;
    return PK_ERR.passkey;
  }

  let passkeys = null; // null = まだ読んでいない・サーバーが対応していない
  function drawPasskeys() {
    const manage = $("[data-pk-manage]"), offer = $("[data-pk-offer]");
    if (!manage || !offer) return;
    const usable = !!account && Array.isArray(passkeys);
    manage.hidden = !usable;
    let later = false;
    try { later = localStorage.getItem(PK_DISMISS) === (account && account.handle); } catch (_) { /* 読めない環境 */ }
    const enough = !isAuto() || log.load().entries.length >= 5; // 自動で預けた人には、記録が5件たまってから（「あとで」でもう出さない）
    offer.hidden = !(usable && pkSupported && passkeys.length === 0 && !later && enough);
    document.querySelectorAll("[data-pk-create]").forEach((b) => { b.hidden = !pkSupported; });
    tidyBox();
    if (!usable) return;
    const list = $("[data-pk-list]");
    list.innerHTML = passkeys.length
      ? passkeys.map((k) => `<li><span>${window.JL.esc(k.label || t("名前なし", "Unnamed"))} <span class="muted">${t("作成", "added")} ${window.JL.esc(k.created)}${k.last_used ? ` · ${t("最後に使った日", "last used")} ${window.JL.esc(k.last_used)}` : ""}</span></span> <button class="btn btn-small" type="button" data-pk-remove="${window.JL.esc(k.id)}">${t("消す", "Remove")}</button></li>`).join("")
      : `<li class="muted">${pkSupported ? t("まだありません", "None yet") : t("このブラウザではパスキーを作れません", "This browser cannot create passkeys")}</li>`;
  }
  async function loadPasskeys() {
    if (!account) return;
    const r = await call("/api/me", { token: account.token });
    passkeys = r.ok && Array.isArray(r.data.passkeys) ? r.data.passkeys : null;
    if (r.ok && typeof r.data.public === "boolean" && r.data.public !== isPub()) { account.public = r.data.public; store(account); render(); }
    if (r.ok && r.data.profile) keepProfile(r.data.profile);
    drawPasskeys();
  }

  async function createPasskey(btn) {
    const msg = btn.parentElement.querySelector("[data-pk-msg]");
    const say = (s) => { if (msg) msg.textContent = s; };
    if (!account) return;
    say(t("準備しています…", "Preparing…"));
    const o = await call("/api/me/passkey/options", { method: "POST", body: {}, token: account.token });
    if (!o.ok) { say(pkError(o)); return; }
    const opt = o.data;
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: {
        ...opt, challenge: unb64u(opt.challenge), user: { ...opt.user, id: unb64u(opt.user.id) },
        excludeCredentials: (opt.excludeCredentials || []).map((c) => ({ ...c, id: unb64u(c.id) })) } });
    } catch (e) { say(ceremonyError(e)); return; }
    const res = cred && cred.response;
    if (!res || typeof res.getPublicKey !== "function" || typeof res.getAuthenticatorData !== "function" || !res.getPublicKey()) { say(PK_ERR.unsupported); return; }
    const r = await call("/api/me/passkey", { method: "POST", token: account.token, body: {
      challenge: opt.challenge, id: b64u(cred.rawId), clientDataJSON: b64u(res.clientDataJSON), authenticatorData: b64u(res.getAuthenticatorData()),
      publicKey: b64u(res.getPublicKey()), alg: res.getPublicKeyAlgorithm(), label: deviceLabel() } });
    if (!r.ok) { say(pkError(r)); return; }
    passkeys = r.data.passkeys;
    drawPasskeys();
    // すすめる枠から作ったときは、枠を残して「作りました」を見せる
    const offer = $("[data-pk-offer]");
    if (offer && offer.contains(btn)) {
      offer.hidden = false;
      btn.hidden = true;
      const l = $("[data-pk-later]");
      if (l) l.textContent = t("閉じる", "Close");
    }
    say(t("パスキーを作りました。次からは別の端末でも「パスキーでログイン」で入れます", "Passkey created. Next time, use “Sign in with a passkey” on any device"));
  }
  document.querySelectorAll("[data-pk-create]").forEach((b) => b.addEventListener("click", () => createPasskey(b)));
  const later = $("[data-pk-later]");
  if (later) later.addEventListener("click", () => {
    try { localStorage.setItem(PK_DISMISS, account ? account.handle : ""); } catch (_) { /* 保存できない環境 */ }
    $("[data-pk-offer]").hidden = true;
    tidyBox();
  });
  const pkList = $("[data-pk-list]");
  if (pkList) pkList.addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-pk-remove]");
    if (!b || !account) return;
    if (!confirm(t("このパスキーを消します。このパスキーではログインできなくなります（端末に残ったパスキーは、端末のパスワード管理から消せます）。よろしいですか？",
      "Remove this passkey? You will no longer be able to sign in with it (you can delete it from your device’s password manager too)."))) return;
    const r = await call("/api/me/passkey?id=" + encodeURIComponent(b.dataset.pkRemove), { method: "DELETE", token: account.token });
    if (!r.ok) { alert(pkError(r)); return; }
    passkeys = r.data.passkeys;
    drawPasskeys();
  });

  // 別の端末で: パスキーでログインして、この端末の記録とあわせる
  const pkLogin = $("[data-pk-login]");
  if (pkLogin) {
    pkLogin.hidden = !pkSupported;
    $("[data-pk-login-btn]").addEventListener("click", async () => {
      const msg = $("[data-pk-login-msg]");
      msg.textContent = t("準備しています…", "Preparing…");
      const o = await call("/api/passkey/options", { method: "POST", body: {} });
      if (!o.ok) { msg.textContent = pkError(o); return; }
      let cred;
      try {
        cred = await navigator.credentials.get({ publicKey: { challenge: unb64u(o.data.challenge), rpId: o.data.rpId, timeout: o.data.timeout,
          userVerification: o.data.userVerification || "preferred", allowCredentials: [] } });
      } catch (e) { msg.textContent = ceremonyError(e); return; }
      const res = cred.response;
      msg.textContent = t("確かめています…", "Checking…");
      const r = await call("/api/passkey/login", { method: "POST", body: { challenge: o.data.challenge, id: b64u(cred.rawId),
        clientDataJSON: b64u(res.clientDataJSON), authenticatorData: b64u(res.authenticatorData), signature: b64u(res.signature) } });
      if (!r.ok) {
        msg.textContent = pkError(r);
        // 消したパスキーが端末に残っていれば、端末のパスワード管理に知らせる（対応しているブラウザだけ）
        if (r.data.error === "passkey-unknown" && PublicKeyCredential.signalUnknownCredential) {
          PublicKeyCredential.signalUnknownCredential({ rpId: o.data.rpId, credentialId: b64u(cred.rawId) }).catch(() => {});
        }
        return;
      }
      const prevAuto = isAuto() ? account.token : null;
      dropDeleted();
      account = { handle: r.data.handle, name: r.data.name, token: r.data.token, show_dates: !!r.data.show_dates, public: r.data.public !== false };
      store(account);
      keepToken();
      msg.textContent = "";
      openSettings(false);
      render();
      loadPasskeys();
      const added = await sync();
      if (added >= 0) setStatus(t(`ログインしました（${added} 件を同期）`, `Logged in (${added} entries synced)`));
      dropAuto(prevAuto);
    });
  }

  // ---- マイログの上の入口に、自分の順位といちばん新しい記録を出す
  async function drawHub() {
    const rankEl = document.querySelector("[data-hub-rank]"), feedEl = document.querySelector("[data-hub-feed]");
    if (!rankEl || !feedEl) return;
    const [rk, fd] = await Promise.all([call("/api/ranking?period=week"), call("/api/feed")]);
    if (rk.ok && Array.isArray(rk.data.users)) {
      const users = rk.data.users;
      const total = Number(rk.data.total) || users.length;
      let pos = 0;
      if (account) {
        // 同じ杯数なら同じ順位（ランキングのページと同じ数え方）
        let rank = 0, prev = null;
        users.forEach((u, i) => { if (u.bowls !== prev) { rank = i + 1; prev = u.bowls; } if (u.handle === account.handle) pos = rank; });
      }
      rankEl.innerHTML = pos ? t(`あなたは今週 <strong>${pos}位</strong>・${total}人中`, `You are <strong>#${pos}</strong> this week (of ${total})`)
        : total ? t(`今週 ${total}人が記録中`, `${total} logging this week`) : t("今週の記録はまだありません", "No bowls this week yet");
    }
    if (fd.ok && Array.isArray(fd.data.items)) {
      const x = fd.data.items.find((it) => window.JL.byId[it.store]);
      if (x) feedEl.textContent = t(`新着: ${x.name}・${window.JL.sname(window.JL.byId[x.store])}`, `New: ${x.name} at ${window.JL.sname(window.JL.byId[x.store])}`);
    }
  }
  drawHub();

  // ---- 記録の写真（公開している人だけ。端末で長い辺 800px ほどに縮め、位置情報などは落としてから送る）
  async function shrinkPhoto(file) {
    const src = await decodeImage(file);
    const w0 = src.width || src.naturalWidth, h0 = src.height || src.naturalHeight;
    for (const side of [800, 640]) {
      const k = Math.min(1, side / Math.max(w0, h0));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
      c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
      for (const q of [0.8, 0.7, 0.6, 0.5]) {
        const b = await new Promise((res) => c.toBlob(res, "image/jpeg", q));
        if (b && b.size <= 120000) return b;
      }
    }
    throw new Error("too-large");
  }
  function patchEntry(id, change) {
    const data = log.load();
    const e = data.entries.find((x) => x.id === id);
    if (!e) return;
    Object.assign(e, change, { edited: new Date().toISOString() });
    log.save(data);
    if (window.JLLog) window.JLLog.draw();
    schedule();
  }
  async function setPhoto(id, file) {
    if (!account) return { error: "auth" };
    let blob;
    try { blob = await shrinkPhoto(file); } catch (e) { return { error: e && e.message === "too-large" ? "too-large" : "image" }; }
    let r;
    for (let i = 0; i < 3; i++) { // 記録を先にサーバーへ送る（送ったばかりなら少し待つ）
      await sync();
      try {
        const res = await fetch(`${API}/api/me/photo?e=${encodeURIComponent(id)}`, { method: "PUT",
          headers: { "Content-Type": "image/jpeg", Authorization: "Bearer " + account.token }, body: blob });
        let data = {};
        try { data = await res.json(); } catch (_) { /* 中身なし */ }
        r = { ok: res.ok, status: res.status, data };
      } catch (_) { r = { ok: false, status: 0, data: { error: "network" } }; }
      if (!(r.status === 404 && r.data.error === "no-entry")) break;
      await new Promise((res) => setTimeout(res, 3500));
    }
    if (!r.ok) return { error: r.status === 404 && r.data.error !== "no-entry" ? "soon" : r.data.error || "network" };
    patchEntry(id, { photo: r.data.key });
    return { ok: true };
  }
  async function dropPhoto(id) {
    if (!account) return { error: "auth" };
    const r = await call(`/api/me/photo?e=${encodeURIComponent(id)}`, { method: "DELETE", token: account.token });
    if (!r.ok) return { error: r.data.error || "network" };
    patchEntry(id, { photo: "" });
    return { ok: true };
  }

  // ---- アプリの中のブラウザ・ホーム画面のアプリで開いたときの案内（どこで開いているかは app.js の where）。
  // どちらも Safari・Chrome とは記録の保存場所が別。アプリの中では「ブラウザで開いてから記録する」か「合言葉をコピーしてブラウザでログインする」へ、
  // ホーム画面のアプリ（まだログインしていない・自動で預けただけ）では「Safari の記録にログインする」へ送る。「このまま使う」でその端末では出さない
  const WHERE_OK = "jirolog.where.ok";
  let whereReady = false; // Cookie から登録を戻せるか確かめるまでは出さない（戻ったら中身が変わるので）
  function drawWhere() {
    const el = document.querySelector("[data-where]"), w = window.JL.where;
    if (!el || !w) return;
    if (!whereReady) { el.hidden = true; return; }
    let ok = false;
    try { ok = localStorage.getItem(WHERE_OK) === "1"; } catch (_) { /* 読めない環境 */ }
    const homeNew = w.homeApp && (!account || (isAuto() && account.here));
    el.hidden = ok || !(w.inApp || homeNew);
    if (el.hidden) return;
    const later = `<button class="btn btn-small" type="button" data-where-ok>${t("このまま使う", "Keep using this")}</button>`;
    if (w.inApp) {
      const app = w.inApp === "app" ? t("アプリ", "an app") : w.inApp === "Google" ? t("Google アプリ", "the Google app") : t(`${w.inApp} のアプリ`, w.inApp);
      const u = new URL(location.href);
      u.searchParams.set("openExternalBrowser", "1");
      const line = w.inApp === "LINE";
      const open = line ? `<a class="btn${account ? "" : " btn-primary"}" href="${window.JL.esc(u.pathname + u.search + u.hash)}">${t("ブラウザで開く", "Open in your browser")}</a>` : "";
      const browser = w.ios ? "Safari" : t("ブラウザ", "browser");
      const sep = t("ここでつけた記録は、Safari・Chrome などのブラウザで二郎ログを開いても出てきません（記録が保存される場所が別のため）。",
        "Entries you add here won’t show up when you open Jiro Log in Safari, Chrome or another browser (they are stored separately). ");
      let body, acts;
      if (account) {
        body = sep + t("ブラウザに移すときは、「合言葉をコピー」を押してから、ブラウザで二郎ログのマイログを開き、右上のボタンから「合言葉でログイン」に貼り付けてください。ブラウザにある記録とあわせて1つになります。",
          "To move them, tap “Copy passphrase”, open My log in your browser, and paste it under “Log in with your passphrase” (top-right button). Both logs are combined.");
        acts = `<button class="btn btn-primary" type="button" data-where-copy>${t("合言葉をコピー", "Copy passphrase")}</button>${open}${later}`;
      } else {
        body = sep + t("ブラウザで開いてから記録してください。", "Please open this page in your browser before logging.") +
          (line ? "" : t(`画面の「…」などのメニューから「${browser}で開く」を選びます。`, ` Use the app’s menu (“…”) and choose “Open in ${browser}”.`));
        acts = open + (line ? "" : `<button class="btn" type="button" data-where-link>${t("リンクをコピー", "Copy link")}</button>`) + later;
      }
      el.innerHTML = `<p><strong>${t(`${app}の中で開いています`, `You are in ${app}’s built-in browser`)}</strong></p><p class="small">${body}</p><div class="actions">${acts}</div>`;
      return;
    }
    el.innerHTML = `<p><strong>${t("Safari でつけた記録は、ここには出てきません", "Entries from Safari don’t show up here")}</strong></p>` +
      `<p class="small">${t("ホーム画面の二郎ログは、Safari とは記録の保存場所が別です。Safari でも記録していたときは、ログインすると、ここでつけた記録とあわせて1つになります。パスキーを作っていないときは、Safari で二郎ログのマイログを開き、右上のボタンから「合言葉」の「コピー」を押してから、ここの「合言葉でログイン」に貼り付けてください。",
        "The Jiro Log on your Home Screen stores entries separately from Safari. If you also logged in Safari, log in here and both logs are combined. Without a passkey, open My log in Safari, tap the top-right button, copy your passphrase, then paste it here under “Log in with your passphrase”.")}</p>` +
      `<div class="actions">${pkSupported ? `<button class="btn btn-primary" type="button" data-where-pk>${t("パスキーでログイン", "Log in with a passkey")}</button>` : ""}` +
      `<button class="btn" type="button" data-where-token>${t("合言葉でログイン", "Log in with your passphrase")}</button>${later}</div>`;
  }
  const whereEl = document.querySelector("[data-where]");
  if (whereEl) whereEl.addEventListener("click", (ev) => {
    const b = ev.target.closest && ev.target.closest("button");
    if (!b) return;
    if (b.matches("[data-where-ok]")) {
      try { localStorage.setItem(WHERE_OK, "1"); } catch (_) { /* 保存できない環境 */ }
      drawWhere();
    } else if (b.matches("[data-where-copy]")) {
      if (account) copy(account.token, b);
    } else if (b.matches("[data-where-link]")) {
      copy(location.href, b);
    } else if (b.matches("[data-where-pk]")) {
      openSettings(true);
      const pk = $("[data-pk-login-btn]");
      if (pk) pk.click();
    } else if (b.matches("[data-where-token]")) {
      openSettings(true);
      const d = $("details.restore");
      if (d) { d.open = true; d.scrollIntoView({ block: "center" }); d.querySelector("input[name=token]").focus({ preventScroll: true }); }
    }
  });

  window.JLAccount = {
    photo: { set: setPhoto, drop: dropPhoto, url: (key) => `${API}/api/photo?k=${encodeURIComponent(key)}`,
      msg: (err) => (err === "soon" ? t("写真はまもなく貼れるようになります", "Photos are coming soon") : ERR[err] || ERR.network) },
    changed: () => { if (account) schedule(); else autoKeep(); drawKeep(); drawWhere(); },
    active: () => !!account,
    isPublic: isPub,
    backup: () => (account ? { handle: account.handle, token: account.token } : null),
    restore: restoreWith,
  };
  render();
  fromHash();
  if (account) { schedule(800); loadPasskeys(); }
  keepReady = restoreKept();
  keepReady.then(() => { whereReady = true; drawWhere(); }).then(autoKeep);
})();
