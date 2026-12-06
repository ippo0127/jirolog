/* 二郎ログのオフライン対応（Service Worker）。build.py がサイトの一番上（/sw.js）に置く。
   - ページ: 電波があれば毎回新しいものを取り、保存しておく。電波がなければ保存したものを出す
   - 初めて入ったとき: 主なページと全店のページ（日本語）を保存しておく（/offline.json の一覧。通信量を節約する設定なら全店は保存しない）
   - CSS・JS・画像（/assets/）: 中身ごとに URL が変わるので、保存したものをそのまま使う。新しい版を取ったら古い版は消す
   - 公開のランキング・みんなの最近の一杯・公開ページ: 電波があれば新しいもの、なければ最後に見たもの
   - 本人だけの情報（合言葉で読むもの）や、送る操作は保存しない。広告にもさわらない
   - 地図の背景: 見たところだけ保存（500枚まで）
   しくみを変えたら VERSION を上げる（古い保存は消える）。 */
const VERSION = "v1";
const PAGES = `jl-pages-${VERSION}`;
const ASSETS = `jl-assets-${VERSION}`;
const DATA = `jl-data-${VERSION}`;
const TILES = `jl-tiles-${VERSION}`;
const FONTS = `jl-fonts-${VERSION}`;
const PHOTOS = `jl-photos-${VERSION}`;
const KEEP = [PAGES, ASSETS, DATA, TILES, FONTS, PHOTOS];
const API_HOST = "jirolog-report.jirolog.workers.dev";
const TILE_MAX = 500;
const FONT_MAX = 150; // 書体は細かいファイルに分かれているので、数を決めておく

const timeout = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), ms));

// /stores/mita.html と /stores/mita、/stores/index.html と /stores/ を同じページとして扱う
function pageKey(url) {
  const path = url.pathname.replace(/index\.html$/, "").replace(/\.html$/, "");
  return new URL(path + url.search, url.origin).href;
}

// リダイレクトのしるしを外して保存する（保存したものをページの表示に使えるように）
async function plain(res) {
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}

async function savePages(urls) {
  const cache = await caches.open(PAGES);
  await Promise.allSettled(urls.map(async (u) => {
    const url = new URL(u, self.location.origin);
    const res = await Promise.race([fetch(url, { credentials: "same-origin" }), timeout(15000)]); // 電波が悪くても保存が止まったままにならないように
    if (res.ok) await cache.put(pageKey(url), await plain(res));
  }));
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try {
      const list = await (await fetch("/offline.json", { cache: "no-store" })).json();
      await savePages(list.core || []);
      const saveData = self.navigator && self.navigator.connection && self.navigator.connection.saveData;
      if (!saveData) await savePages(list.pages || []);
    } catch (_) { /* 保存できなくても動く */ }
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith("jl-") && !KEEP.includes(name)) await caches.delete(name);
    await self.clients.claim();
  })());
});


function offlinePage() {
  const html = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>オフライン｜二郎ログ</title><body style="font-family:system-ui,sans-serif;margin:0;padding:24px;line-height:1.7">
<p style="font-weight:900;font-size:1.2rem">二郎ログ</p><p>オフラインです。このページはまだこの端末に保存されていません。</p>
<p><a href="/">トップ</a> · <a href="/stores/">店舗一覧</a> · <a href="/log">マイログ</a></p></body></html>`;
  return new Response(html, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

// ページ: 電波があれば新しいもの（4秒待っても来なければ保存したもの）
async function page(request) {
  const url = new URL(request.url);
  const cache = await caches.open(PAGES);
  const key = pageKey(url);
  try {
    const res = await Promise.race([fetch(request), timeout(4000)]);
    if (res.ok && res.type === "basic" && !res.redirected) cache.put(key, await plain(res.clone()));
    return res;
  } catch (_) {
    return (await cache.match(key)) || offlinePage();
  }
}

// /assets/: 保存したものを使う。なければ取りに行き、取れなければ同じファイルの前の版を使う
async function asset(request) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(request);
  if (hit) return hit;
  try {
    const res = await fetch(request);
    if (res.ok) {
      await cache.put(request, res.clone());
      const path = new URL(request.url).pathname;
      for (const k of await cache.keys()) {
        const u = new URL(k.url);
        if (u.pathname === path && k.url !== request.url) await cache.delete(k);
      }
    }
    return res;
  } catch (err) {
    const old = await cache.match(request, { ignoreSearch: true });
    if (old) return old;
    throw err;
  }
}

// ほかのサイトのもの（書体・地図の部品・公開のランキングなど）
async function networkFirst(request, name) {
  const cache = await caches.open(name);
  try {
    const res = await fetch(request);
    if (res.ok) cache.put(request, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(request);
    if (hit) return hit;
    throw err;
  }
}

async function cacheFirst(request, name, max) {
  const cache = await caches.open(name);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === "opaque") {
    await cache.put(request, res.clone());
    if (max) {
      const keys = await cache.keys();
      for (const k of keys.slice(0, Math.max(0, keys.length - max))) await cache.delete(k);
    }
  }
  return res;
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    if (url.pathname === "/sw.js" || url.pathname === "/offline.json") return;
    if (req.mode === "navigate") return event.respondWith(page(req));
    if (url.pathname.startsWith("/assets/")) return event.respondWith(asset(req));
    return;
  }
  if (url.hostname === API_HOST) {
    if (req.headers.has("authorization")) return; // 本人だけの情報は保存しない
    if (url.pathname === "/api/avatar") return event.respondWith(cacheFirst(req, DATA, 300));
    if (url.pathname === "/api/photo") return event.respondWith(cacheFirst(req, PHOTOS, 200)); // 記録の写真（key ごとに中身は変わらない）
    if (/^\/api\/(ranking|feed|user)$/.test(url.pathname)) return event.respondWith(networkFirst(req, DATA));
    return;
  }
  if (url.hostname === "cyberjapandata.gsi.go.jp") return event.respondWith(cacheFirst(req, TILES, TILE_MAX));
  if (url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com") return event.respondWith(cacheFirst(req, FONTS, FONT_MAX));
  if (url.hostname === "unpkg.com" || url.hostname === "cdnjs.cloudflare.com") return event.respondWith(cacheFirst(req, ASSETS));
  // 広告などそのほかは、さわらない
});
