/* 店舗ページ: 小さな地図、YouTube と SNS 投稿のクリック読み込み */
(function () {
  "use strict";

  const GSI = "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png";
  const GSI_ATTR = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';

  // 小さな地図: Leaflet は地図が見える所に近づいてから読む（店のページの表示を待たせない）
  const LEAFLET = "https://unpkg.com/leaflet@1.9.4/dist/leaflet";
  function loadLeaflet() {
    if (window.L) return Promise.resolve();
    const css = new Promise((res) => {
      const l = document.createElement("link");
      l.rel = "stylesheet"; l.href = LEAFLET + ".css"; l.crossOrigin = "";
      l.integrity = "sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=";
      l.onload = res; l.onerror = res;
      document.head.appendChild(l);
    });
    const js = new Promise((res, rej) => {
      const s = document.createElement("script");
      s.src = LEAFLET + ".js"; s.crossOrigin = ""; s.integrity = "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=";
      s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
    return Promise.all([css, js]);
  }
  function lazyMiniMap() {
    const el = document.querySelector(".mini-map");
    if (!el) return;
    const go = () => loadLeaflet().then(miniMap).catch(() => { /* 地図なしで続ける */ });
    if (!("IntersectionObserver" in window)) { go(); return; }
    const io = new IntersectionObserver((es) => { if (es.some((x) => x.isIntersecting)) { io.disconnect(); go(); } }, { rootMargin: "400px 0px" });
    io.observe(el);
  }

  function miniMap() {
    const el = document.querySelector(".mini-map");
    if (!el || !window.L) return;
    const lat = parseFloat(el.dataset.lat), lng = parseFloat(el.dataset.lng);
    const map = L.map(el, { scrollWheelZoom: false, attributionControl: true }).setView([lat, lng], 16);
    L.tileLayer(GSI, { attribution: GSI_ATTR, maxZoom: 18 }).addTo(map);
    L.marker([lat, lng], {
      icon: L.divIcon({ className: "", html: '<div class="pin" style="background:#ffd400"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
      title: el.dataset.name,
    }).addTo(map);
  }

  // 押されるまで YouTube には接続しない
  document.addEventListener("click", (ev) => {
    const btn = ev.target.closest(".yt-load");
    if (!btn) return;
    const f = document.createElement("iframe");
    f.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(btn.dataset.yt)}?autoplay=1`;
    f.allow = "autoplay; encrypted-media; picture-in-picture";
    f.allowFullscreen = true;
    f.title = btn.getAttribute("aria-label") || "YouTube";
    btn.replaceWith(f);
  });

  const loaded = {};
  function loadScript(src) {
    if (!loaded[src]) {
      loaded[src] = new Promise((res, rej) => {
        const s = document.createElement("script");
        s.src = src; s.async = true; s.onload = res; s.onerror = rej;
        document.head.appendChild(s);
      });
    }
    return loaded[src];
  }

  // 公式の埋め込みを、押されたときだけ読み込む
  document.addEventListener("click", async (ev) => {
    const btn = ev.target.closest(".embed-load");
    if (!btn) return;
    const slot = btn.parentElement.querySelector(".embed-slot");
    const url = btn.dataset.embed;
    btn.disabled = true;
    try {
      if (btn.dataset.platform === "instagram") {
        slot.innerHTML = `<blockquote class="instagram-media" data-instgrm-permalink="${window.JL.esc(url)}" data-instgrm-version="14"><a href="${window.JL.esc(url)}">Instagram</a></blockquote>`;
        await loadScript("https://www.instagram.com/embed.js");
        if (window.instgrm) window.instgrm.Embeds.process();
      } else {
        slot.innerHTML = `<blockquote class="twitter-tweet" data-dnt="true" lang="${window.JL.EN ? "en" : "ja"}"><a href="${window.JL.esc(url.replace("x.com", "twitter.com"))}">${window.JL.t("X の投稿", "Post on X")}</a></blockquote>`;
        await loadScript("https://platform.twitter.com/widgets.js");
        if (window.twttr && window.twttr.widgets) window.twttr.widgets.load(slot);
      }
      btn.remove();
    } catch (_) {
      slot.textContent = window.JL.t("読み込めませんでした。リンクから開いてください。", "Could not load it. Open the link instead.");
      btn.disabled = false;
    }
  });

  // 区切りのタブ: ヘッダーのすぐ下に残し、いま読んでいる項目に下線を付ける
  const tabs = document.querySelector("[data-store-tabs]");
  if (tabs) {
    const head = document.querySelector(".site-head");
    const links = [...tabs.querySelectorAll("a[href^='#']")];
    const targets = links.map((a) => document.getElementById(a.getAttribute("href").slice(1)));
    const setHead = () => document.documentElement.style.setProperty("--head-h", (head ? head.offsetHeight : 0) + "px");
    let ticking = false;
    const mark = () => {
      ticking = false;
      const line = (head ? head.offsetHeight : 0) + tabs.offsetHeight + 24;
      let cur = -1;
      targets.forEach((el, i) => { if (el && el.getBoundingClientRect().top <= line) cur = i; });
      links.forEach((a, i) => a.classList.toggle("on", i === cur));
      // 下線の付いたタブが見えるように横へ送る（スマホで項目がはみ出すとき）
      if (cur >= 0 && tabs.scrollWidth > tabs.clientWidth) {
        const a = links[cur];
        if (a.offsetLeft < tabs.scrollLeft || a.offsetLeft + a.offsetWidth > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = a.offsetLeft - 16;
      }
    };
    setHead();
    mark();
    addEventListener("resize", () => { setHead(); mark(); });
    addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(mark); } }, { passive: true });
  }

  lazyMiniMap();
  // 地図の下の「Apple マップで開く」は Apple の端末だけ（iPad は Macintosh を名乗る）
  const appleMaps = document.querySelector("[data-apple-maps]");
  if (appleMaps && /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent)) appleMaps.hidden = false;
})();
