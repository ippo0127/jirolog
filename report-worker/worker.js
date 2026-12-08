// 二郎ログの中継（Cloudflare Workers）
//   POST /                 誤りの報告を、非公開リポジトリの GitHub Issue（ラベル: report）にする
//   POST /view             来訪数を1つ増やして返す（D1 を使う。個人の情報は保存しない）
//   /api/...               公開プロフィール（ニックネーム＋合言葉。メールアドレスは預からない）
//     POST   /api/register   {handle, name, show_dates, private} → {handle, name, public, token}（合言葉はこのときだけ返す）
//                            private: true なら公開しない（記録をサーバーに預けるだけ。hidden = 2。あとから公開できる）
//     GET    /api/user?h=    公開ページ用（店・メニュー・コールと、年月か日付。メモ・満足度は返さない）
//     GET    /api/ranking?period=all|week|month|year  ランキング（通算は訪問店数→杯数、週間・月間・年間はその期間の杯数→店数）
//                            週は月曜はじまり、月・年はカレンダーどおり（日本時間）
//     GET    /api/feed       みんなの最近の一杯（公開している人の新しい記録。公開ページと同じ項目だけ）
//     GET    /api/feed?store=  店のページの「みんなの最近の一杯」（その店の公開記録を新しい順に10件まで）
//     GET    /api/me/log     本人の記録（引き継ぎ用。Authorization: Bearer 合言葉）
//     PUT    /api/me/log     {entries, deleted} 端末の記録をサーバーの記録と合わせて保存し、合わせた結果を返す
//     GET    /api/me         本人の設定（ニックネーム・日付を公開するか・公開しているか・プロフィール）
//     PATCH  /api/me         {name, handle, show_dates, public, profile} ニックネームや設定を変える（public: 公開する・しない）
//                            handle は公開していない間だけ変えられる（自動で預けた人が、公開するときに ID を決めるため）
//                            profile: {icon, fav: [店 id を1つ], bio, x}（ひとことは80字まで、使えない言葉・URL は不可）
//     PUT    /api/me/avatar  写真のアイコン（本文は画像そのもの。JPEG・PNG・WebP、120KB まで。端末で正方形に縮めてから送る）
//                            置く前に Workers AI で不適切な写真でないか確かめる（だめなら photo-ng、確かめられなければ photo-check で断る）
//     DELETE /api/me/avatar  写真を外す
//     GET    /api/avatar?h=  写真を返す（<img> から読むので Origin は見ない。隠した人の写真は返さない）
//     PUT    /api/me/photo?e=  記録に写真を付ける（本文は画像そのもの。160KB まで。端末で縮めてから送る。記録が先にサーバーにあること）
//                            アイコンと同じく Workers AI で確かめる。1人1日30枚まで。返す key で読む（記録の id は出さない）
//     DELETE /api/me/photo?e=  記録の写真を外す（記録を消したときも、同期のときに消える）
//     GET    /api/photo?k=   記録の写真を返す（<img> から読むので Origin は見ない。隠した人の写真は返さない）
//     DELETE /api/me         登録を消す（サーバーから全部消す。パスキー・ログイン鍵・写真も）
//   パスキー（指紋・顔・画面ロックでログイン。サーバーに置くのは公開鍵と鍵の番号だけ）
//     POST   /api/me/passkey/options  作るための問題（challenge）を出す（要ログイン）
//     POST   /api/me/passkey          {challenge, id, clientDataJSON, authenticatorData, publicKey, alg, label} 登録する
//     DELETE /api/me/passkey?id=      消す
//     POST   /api/passkey/options     ログイン用の問題を出す
//     POST   /api/passkey/login       {challenge, id, clientDataJSON, authenticatorData, signature} → {handle, name, token}
//                                    token はその端末用のログイン鍵（合言葉と同じように使える。sessions 表に要約だけ置く）
//
// 設定（Cloudflare のダッシュボード → Workers → この Worker → Settings）
//   GITHUB_REPO      報告用の非公開リポジトリ。例: yourname/jirolog-reports
//   GITHUB_TOKEN     その1リポジトリの Issues: Read and write だけを許可した fine-grained token（Secret として登録）
//   ALLOWED_ORIGINS  例: https://jirolog.com,https://jirolog.pages.dev  （カンマ区切りで複数可。最初のものをサイトの URL として使う）
//   DB               D1 データベースのバインディング（来訪数と公開プロフィール。表は自動で作る）
//   PHOTOS           記録の写真を置く D1 データベースのバインディング（無料枠は1つ 500MB。いっぱいになっても DB には響かない）。
//                    ないときは DB に置く
//   AI               Workers AI のバインディング（写真の確認に使う。無料枠の中で動く。ないと写真は受け付けない）
//
// 運営の操作（D1 の Console で実行）
//   不適切な名前を隠す:   UPDATE users SET hidden = 1 WHERE handle = 'xxx';
//   元に戻す:             UPDATE users SET hidden = 0 WHERE handle = 'xxx';
//   （hidden = 2 は本人が「公開しない」を選んだ人。公開ページ・ひろば・ランキング・写真には出さない）
//   消す:                 DELETE FROM users WHERE handle = 'xxx';
//   写真だけ消す:         DELETE FROM avatars WHERE user_id = (SELECT id FROM users WHERE handle = 'xxx');
//                         UPDATE users SET profile = json_set(profile, '$.av', 0) WHERE handle = 'xxx';
//                         （パスキーとログイン鍵も: DELETE FROM passkeys WHERE user_id = N; DELETE FROM sessions WHERE user_id = N;）
//   記録の写真を消す（PHOTOS の Console）: DELETE FROM photos WHERE key = 'xxx';  （その人の全部: WHERE user_id = N）

const KINDS = {
  typo: "誤植・表記の誤り", hours: "営業時間・定休日", menu: "メニュー・価格", status: "閉店・移転・休業・再開",
  access: "住所・アクセス・地図", lineage: "系譜", english: "英語の表記", profile: "公開プロフィール（不適切な名前など）", other: "その他",
};

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get("Origin") || "";
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const cors = {
      "Access-Control-Allow-Origin": allowed.includes(origin) ? origin : allowed[0] || "",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin",
    };
    const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
      status, headers: { ...cors, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    });

    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (url.pathname === "/api/avatar" && req.method === "GET") return avatar(url, env);
    if (url.pathname === "/api/photo" && req.method === "GET") return photo(url, env);
    if (!allowed.includes(origin)) return json({ error: "origin" }, 403);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(req, env, url, json);
      } catch (_) {
        return json({ error: "server" }, 500);
      }
    }
    if (req.method !== "POST") return json({ error: "method" }, 405);
    if (url.pathname === "/view") return countView(req, env, json);
    return report(req, env, json);
  },
};

// ---------------------------------------------------------------- 誤りの報告
async function report(req, env, json) {
  let form;
  try { form = await req.formData(); } catch (_) { return json({ error: "format" }, 400); }
  if (form.get("website")) return json({ ok: true }); // ボット除けの隠し欄に入力があれば捨てる

  const get = (k, max) => String(form.get(k) || "").replace(/\r/g, "").slice(0, max).trim();
  const store = get("store", 40).replace(/[^a-z0-9_-]/g, "");
  const kind = KINDS[get("kind", 20)] ? get("kind", 20) : "other";
  const page = get("page", 200);
  const current = get("current", 2000);
  const correct = get("correct", 2000);
  const source = get("source", 500);
  if (!current || !correct) return json({ error: "missing" }, 400);

  // 報告文は外から来た文なので、Markdown として解釈されないようコードブロックに入れる
  const fence = (s) => "```text\n" + (s || "-").replace(/```/g, "ˋˋˋ") + "\n```";
  const body = [
    "<!-- jirolog-report v1 -->",
    `- 店: \`${store || "-"}\``,
    `- ページ: \`${page.replace(/`/g, "") || "-"}\``,
    `- 種類: ${KINDS[kind]} (\`${kind}\`)`,
    "", "**いまの表記**", fence(current),
    "", "**正しい内容**", fence(correct),
    "", "**情報源**", fence(source),
    "", "_サイトの報告フォームから自動で作成。内容は未確認の報告です。_",
  ].join("\n");
  const title = `[報告] ${store || page || "サイト全体"}: ${KINDS[kind]}`.slice(0, 120);

  const res = await fetch(`https://api.github.com/repos/${env.GITHUB_REPO}/issues`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "jirolog-report-worker",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ title, body, labels: ["report"] }),
  });
  if (!res.ok) return json({ error: "github", status: res.status }, 502);
  return json({ ok: true });
}

// ---------------------------------------------------------------- 来訪数
async function countView(req, env, json) {
  if (!env.DB) return json({ error: "no-db" }, 503);
  let path = "";
  try { path = String((await req.json()).path || ""); } catch (_) { return json({ error: "format" }, 400); }
  path = path.replace(/\/index(\.html)?$/, "/").replace(/\.html$/, "");
  if (!/^\/[A-Za-z0-9_\-\/]{0,120}$/.test(path)) return json({ error: "path" }, 400);
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS views (path TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)").run();
  const up = "INSERT INTO views (path, n) VALUES (?1, 1) ON CONFLICT(path) DO UPDATE SET n = n + 1 RETURNING n";
  const [page, total] = await env.DB.batch([env.DB.prepare(up).bind(path), env.DB.prepare(up).bind("*")]);
  return json({ page: page.results[0].n, total: total.results[0].n });
}

// ---------------------------------------------------------------- 公開プロフィール
const MAX_ENTRIES = 5000;
const MAX_DELETED = 5000;
const MAX_BODY = 1500000;
const TOKEN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 読み間違えやすい I・O・0・1 を使わない
const TOKEN_LEN = 28; // 140 bit
const RESERVED = new Set(["admin", "root", "api", "jirolog", "jiro", "ramenjiro", "official", "staff", "support", "owner",
  "mod", "moderator", "system", "null", "undefined", "me", "u", "ranking", "help", "info", "test"]);
// 名前に使えない言葉（なりすまし・不適切な言葉）。比べるときは小文字・全角半角をそろえ、空白と記号を取り除く
const NG_WORDS = ["死ね", "しね", "氏ね", "殺す", "ころす", "糞", "くそ", "うんこ", "ちんこ", "ちんぽ", "まんこ", "せっくす", "セックス",
  "sex", "fuck", "shit", "bitch", "porn", "nigger", "レイプ", "エロ", "やくざ", "ヤクザ", "在日", "チョン", "ガイジ", "害児",
  "きちがい", "キチガイ", "気違い", "運営", "公式", "管理人", "店主", "総帥", "二郎ログ", "jirolog", "admin"];
const URLISH = /https?:|www\.|\.(com|net|org|jp|io|dev|app|me)\b|@/i;

let schemaReady = false;
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      handle TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      created TEXT NOT NULL,
      updated TEXT NOT NULL,
      last_sync INTEGER NOT NULL DEFAULT 0,
      hidden INTEGER NOT NULL DEFAULT 0,
      show_dates INTEGER NOT NULL DEFAULT 0,
      shops INTEGER NOT NULL DEFAULT 0,
      bowls INTEGER NOT NULL DEFAULT 0,
      log TEXT NOT NULL DEFAULT '[]',
      rev INTEGER NOT NULL DEFAULT 0
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS users_rank ON users (hidden, shops DESC, bowls DESC)"),
  ]);
  try {
    await env.DB.prepare("ALTER TABLE users ADD COLUMN profile TEXT NOT NULL DEFAULT '{}'").run();
  } catch (_) { /* もうある */ }
  try {
    await env.DB.prepare("ALTER TABLE users ADD COLUMN periods TEXT NOT NULL DEFAULT ''").run();
  } catch (_) { /* もうある */ }
  await env.DB.batch([
    env.DB.prepare("CREATE INDEX IF NOT EXISTS users_recent ON users (hidden, last_sync DESC)"),
    // パスキー: 鍵の番号・公開鍵（SPKI）・方式。生体情報や秘密鍵は端末から出ない
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS passkeys (
      cred_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, pubkey TEXT NOT NULL, alg INTEGER NOT NULL,
      sign_count INTEGER NOT NULL DEFAULT 0, label TEXT NOT NULL DEFAULT '', created TEXT NOT NULL, last_used TEXT NOT NULL DEFAULT ''
    )`),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user_id)"),
    // パスキーでログインした端末の鍵（要約だけ）
    env.DB.prepare("CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, created TEXT NOT NULL)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id, created)"),
    // パスキーの問題（5分で切れる・1回きり）
    env.DB.prepare("CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, kind TEXT NOT NULL, user_id INTEGER, expires INTEGER NOT NULL)"),
    // 写真のアイコン（base64。1人1枚）
    env.DB.prepare("CREATE TABLE IF NOT EXISTS avatars (user_id INTEGER PRIMARY KEY, type TEXT NOT NULL, data TEXT NOT NULL, updated TEXT NOT NULL)"),
  ]);
  // 記録の写真（base64。1件に1枚。key は読み出し用の乱数）
  await pdb(env).batch([
    pdb(env).prepare(`CREATE TABLE IF NOT EXISTS photos (key TEXT PRIMARY KEY, user_id INTEGER NOT NULL, entry TEXT NOT NULL,
      type TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL, UNIQUE (user_id, entry))`),
    pdb(env).prepare("CREATE INDEX IF NOT EXISTS photos_user ON photos (user_id, created)"),
  ]);
  schemaReady = true;
}

async function api(req, env, url, json) {
  if (!env.DB) return json({ error: "no-db" }, 503);
  await ensureSchema(env);
  const path = url.pathname, method = req.method;
  if (path === "/api/feed" && method === "GET" && url.searchParams.has("store")) return storeFeed(url, env, json);
  if (path === "/api/register" && method === "POST") return register(req, env, json);
  if (path === "/api/user" && method === "GET") return publicUser(url, env, json);
  if (path === "/api/ranking" && method === "GET") return ranking(url, env, json);
  if (path === "/api/feed" && method === "GET") return feed(url, env, json);
  if (path === "/api/passkey/options" && method === "POST") return passkeyLoginOptions(req, env, json);
  if (path === "/api/passkey/login" && method === "POST") return passkeyLogin(req, env, json);
  if (path === "/api/me" || path === "/api/me/log" || path === "/api/me/avatar" || path === "/api/me/photo" || path.startsWith("/api/me/passkey")) {
    const me = await auth(req, env);
    if (!me) return json({ error: "auth" }, 401);
    if (path === "/api/me/log" && method === "GET") return getLog(me, env, json);
    if (path === "/api/me/log" && method === "PUT") return putLog(req, me, env, json);
    if (path === "/api/me" && method === "GET") return json({ handle: me.handle, name: me.name, show_dates: !!me.show_dates, public: me.hidden !== 2, profile: parseProfile(me.profile),
      passkeys: await listPasskeys(env, me.id) });
    if (path === "/api/me/passkey/options" && method === "POST") return passkeyCreateOptions(req, me, env, json);
    if (path === "/api/me/passkey" && method === "POST") return addPasskey(req, me, env, json);
    if (path === "/api/me/passkey" && method === "DELETE") return removePasskey(url, me, env, json);
    if (path === "/api/me/avatar" && method === "PUT") return putAvatar(req, me, env, json);
    if (path === "/api/me/avatar" && method === "DELETE") return removeAvatar(me, env, json);
    if (path === "/api/me/photo" && method === "PUT") return putPhoto(req, url, me, env, json);
    if (path === "/api/me/photo" && method === "DELETE") return removePhoto(url, me, env, json);
    if (path === "/api/me" && method === "PATCH") return updateMe(req, me, env, json);
    if (path === "/api/me" && method === "DELETE") return removeMe(me, env, json);
  }
  return json({ error: "not-found" }, 404);
}

const nowIso = () => new Date().toISOString();

async function readBody(req) {
  const text = await req.text();
  if (text.length > MAX_BODY) return { error: "too-large" };
  try { return { body: JSON.parse(text) }; } catch (_) { return { error: "format" }; }
}

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_LEN));
  return [...bytes].map((b) => TOKEN_ALPHABET[b & 31]).join("");
}

const normToken = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
const formatToken = (t) => t.match(/.{1,4}/g).join("-");

function normName(s) {
  // 制御文字・幅のない文字・方向制御文字を取り除き、空白を1つにまとめる
  return String(s || "").normalize("NFKC").replace(/[\u{0}-\u{1f}\u{7f}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2066}-\u{2069}\u{feff}]/gu, "").replace(/\s+/g, " ").trim();
}

function badWord(s, list = NG_WORDS) {
  const t = String(s).normalize("NFKC").toLowerCase().replace(/[\s_\-・.。、,，!！?？~〜ー]/g, "");
  return list.some((w) => t.includes(w.toLowerCase()));
}
// 記録のコメント（公開のひとこと、140字まで）。URL とひどい言葉が入っていたら出さない。
// なりすまし用の言葉（運営・公式・店主・総帥など）はコメントでは普通に使うので除く。サイトの log.js も同じ決まりで先に知らせる
const COMMENT_NG = NG_WORDS.slice(0, NG_WORDS.indexOf("運営"));
function okComment(c) { const s = normName(c).slice(0, 140); return s && !URLISH.test(s) && !badWord(s, COMMENT_NG) ? s : ""; }

const validHandle = (h) => /^[a-z0-9_]{3,20}$/.test(h) && !RESERVED.has(h) && !badWord(h);
const validName = (n) => n.length > 0 && [...n].length <= 20 && !badWord(n) && !URLISH.test(n);

// プロフィール: アイコンは写真か決まった絵柄、推し店はサイトにある店から1つ選ぶ。自由に書けるのは短いひとことだけ
// av は写真を置いた時刻（写真の URL の版に使う。0 なら写真なし）。本人が PATCH で変えることはできない
const ICONS = new Set(["ramen", "buta", "ninniku", "yasai", "abura", "fire", "crown", "muscle", "beer", "cat", "dog", "bird", "star", "moon", "onigiri", "fish"]);
const BIO_MAX = 80;

function parseProfile(text) {
  let v = {};
  try { v = JSON.parse(text || "{}") || {}; } catch (_) { v = {}; }
  return {
    icon: ICONS.has(v.icon) ? v.icon : "",
    fav: Array.isArray(v.fav) ? v.fav.filter((x) => typeof x === "string" && /^[a-z0-9_]{1,40}$/.test(x)).slice(0, 1) : [],
    bio: typeof v.bio === "string" ? v.bio : "",
    x: typeof v.x === "string" ? v.x : "",
    av: Number.isInteger(v.av) && v.av > 0 ? v.av : 0,
  };
}

function cleanProfile(raw, ids) {
  if (!raw || typeof raw !== "object") return { error: "format" };
  const icon = ICONS.has(raw.icon) ? raw.icon : "";
  const fav = [...new Set((Array.isArray(raw.fav) ? raw.fav : []).map(String))]
    .filter((x) => /^[a-z0-9_]{1,40}$/.test(x) && (!ids || ids.has(x))).slice(0, 1);
  const bio = normName(raw.bio);
  if ([...bio].length > BIO_MAX || (bio && (badWord(bio) || URLISH.test(bio)))) return { error: "bio" };
  const x = String(raw.x || "").trim().replace(/^@/, "");
  if (x && !/^[A-Za-z0-9_]{1,15}$/.test(x)) return { error: "x" };
  return { profile: { icon, fav, bio, x } };
}

async function auth(req, env) {
  const m = (req.headers.get("Authorization") || "").match(/^Bearer\s+(.+)$/i);
  if (!m) return null;
  const token = normToken(m[1]);
  if (token.length !== TOKEN_LEN) return null;
  const h = await sha256(token);
  const u = await env.DB.prepare("SELECT id, handle, name, last_sync, show_dates, profile, hidden FROM users WHERE token_hash = ?1").bind(h).first();
  if (u) return u;
  return env.DB.prepare("SELECT u.id, u.handle, u.name, u.last_sync, u.show_dates, u.profile, u.hidden FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?1")
    .bind(h).first();
}

async function register(req, env, json) {
  const { body, error } = await readBody(req);
  if (error || !body || typeof body !== "object") return json({ error: error || "format" }, 400);
  if (body.website) return json({ error: "format" }, 400); // ボット除け
  const handle = String(body.handle || "").trim().toLowerCase();
  const name = normName(body.name);
  if (!validHandle(handle)) return json({ error: "handle" }, 400);
  if (!validName(name)) return json({ error: "name" }, 400);
  // 大量登録よけ：1時間に100件まで
  const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE created > ?1")
    .bind(new Date(Date.now() - 3600e3).toISOString()).first();
  if (recent && recent.n >= 100) return json({ error: "busy" }, 429);
  const token = newToken();
  const now = nowIso();
  const showDates = body.show_dates === true ? 1 : 0;
  const hidden = body.private === true ? 2 : 0; // 2: 公開しない（記録を預けるだけ）
  try {
    await env.DB.prepare("INSERT INTO users (handle, name, token_hash, created, updated, show_dates, hidden) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6)")
      .bind(handle, name, await sha256(token), now, showDates, hidden).run();
  } catch (err) {
    if (String(err && err.message || err).includes("UNIQUE")) return json({ error: "taken" }, 409);
    throw err;
  }
  return json({ handle, name, show_dates: !!showDates, public: !hidden, token: formatToken(token) });
}

function cleanEntry(e) {
  if (!e || typeof e !== "object") return null;
  const id = String(e.id || ""), store = String(e.store || ""), date = String(e.date || "");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !/^[a-z0-9_]{1,40}$/.test(store) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
  const items = Array.isArray(e.items) ? e.items.filter((x) => typeof x === "string").slice(0, 10).map((x) => x.slice(0, 80)) : null;
  return {
    id, store, date,
    menu: str(e.menu, 120),
    items: items && items.length ? items : null,
    price: Number.isInteger(e.price) && e.price >= 0 && e.price < 100000 ? e.price : null,
    call: str(e.call, 80),
    rating: Number.isInteger(e.rating) && e.rating >= 1 && e.rating <= 5 ? e.rating : null,
    memo: str(e.memo, 500),
    created: str(e.created, 40),
    edited: str(e.edited, 40), // 直した時刻。同じ記録が重なったら新しく直した方を残す
    photo: typeof e.photo === "string" && /^[a-z0-9]{20}$/.test(e.photo) ? e.photo : "",
    comment: str(e.comment, 140),
  };
}

// 保存の形: {"entries":[...], "deleted":[どこかの端末で消した記録の id]}
function parseLog(text) {
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v)) return { entries: v, deleted: [] };
    if (v && Array.isArray(v.entries)) return { entries: v.entries, deleted: Array.isArray(v.deleted) ? v.deleted : [] };
  } catch (_) { /* 空のまま */ }
  return { entries: [], deleted: [] };
}

const validId = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(id);

// 集計（ランキング・公開ページ）に使うのは、サイトにある店で、日付がありえる記録だけ。
// 店 id の一覧はサイトの /store-ids.json から読み、1時間ごとに読み直す（読めなければ前の一覧、それもなければ確かめない）
let storeCache = { at: 0, ids: null };
async function storeIds(env) {
  if (storeCache.ids && Date.now() - storeCache.at < 3600e3) return storeCache.ids;
  const site = (env.ALLOWED_ORIGINS || "").split(",")[0].trim();
  try {
    const r = await fetch(`${site}/store-ids.json`, { cf: { cacheTtl: 3600 } });
    const v = r.ok ? await r.json() : null;
    if (v && Array.isArray(v.ids) && v.ids.length) storeCache = { at: Date.now(), ids: new Set(v.ids) };
  } catch (_) { /* 前の一覧を使う */ }
  return storeCache.ids;
}
function countable(e, ids) {
  const tomorrow = new Date(Date.now() + 33 * 3600e3).toISOString().slice(0, 10); // 日本時間の明日
  return (!ids || ids.has(e.store)) && e.date >= "1968-01-01" && e.date <= tomorrow;
}
const newestFirst = (a, b) => (b.date + (b.created || "")).localeCompare(a.date + (a.created || ""));

async function putLog(req, me, env, json) {
  if (Date.now() - (me.last_sync || 0) < 3000) return json({ error: "slow-down" }, 429);
  const { body, error } = await readBody(req);
  if (error) return json({ error }, error === "too-large" ? 413 : 400);
  if (!body || !Array.isArray(body.entries)) return json({ error: "format" }, 400);
  const incoming = new Map(); // 同じ id が重なっていたら最初のものを使う
  for (const raw of body.entries.slice(0, MAX_ENTRIES)) {
    const e = cleanEntry(raw);
    if (e && !incoming.has(e.id)) incoming.set(e.id, e);
  }
  const gone = (Array.isArray(body.deleted) ? body.deleted : []).filter(validId).slice(-MAX_DELETED);
  const ids = await storeIds(env);
  // ほかの端末で足した記録は残し、どこかの端末で消した記録は戻さない。
  // 別の端末と同時に書き込んだときは、読み直してからやり直す
  for (let i = 0; i < 3; i++) {
    const row = await env.DB.prepare("SELECT log, rev FROM users WHERE id = ?1").bind(me.id).first();
    if (!row) return json({ error: "auth" }, 401);
    const saved = parseLog(row.log);
    const deleted = [...new Set([...saved.deleted, ...gone])].slice(-MAX_DELETED);
    const merged = new Map(saved.entries.map((e) => [e.id, e]));
    for (const [id, e] of incoming) { const o = merged.get(id); if (!o || (e.edited || "") >= (o.edited || "")) merged.set(id, e); }
    for (const id of deleted) merged.delete(id);
    const entries = [...merged.values()].sort(newestFirst).slice(0, MAX_ENTRIES);
    const counted = entries.filter((e) => countable(e, ids));
    const shops = new Set(counted.map((e) => e.store)).size;
    const res = await env.DB.prepare(
      "UPDATE users SET log = ?1, shops = ?2, bowls = ?3, updated = ?4, last_sync = ?5, rev = rev + 1, periods = ?8 WHERE id = ?6 AND rev = ?7")
      .bind(JSON.stringify({ entries, deleted }), shops, counted.length, nowIso(), Date.now(), me.id, row.rev, JSON.stringify(periodCounts(counted))).run();
    if (res.meta && res.meta.changes) {
      if (gone.length) await pdb(env).prepare("DELETE FROM photos WHERE user_id = ?1 AND entry IN (SELECT value FROM json_each(?2))")
        .bind(me.id, JSON.stringify(gone)).run();
      return json({ ok: true, count: entries.length, shops, entries, deleted });
    }
  }
  return json({ error: "busy" }, 503);
}

async function getLog(me, env, json) {
  const row = await env.DB.prepare("SELECT log FROM users WHERE id = ?1").bind(me.id).first();
  const { entries, deleted } = parseLog(row && row.log);
  return json({ handle: me.handle, name: me.name, entries, deleted });
}

async function updateMe(req, me, env, json) {
  const { body, error } = await readBody(req);
  if (error || !body) return json({ error: error || "format" }, 400);
  let name = me.name, showDates = me.show_dates ? 1 : 0;
  if (body.name !== undefined) {
    name = normName(body.name);
    if (!validName(name)) return json({ error: "name" }, 400);
  }
  if (body.show_dates !== undefined) showDates = body.show_dates === true ? 1 : 0;
  let hidden = Number(me.hidden) || 0;
  if (typeof body.public === "boolean" && hidden !== 1) hidden = body.public ? 0 : 2; // 運営が隠した人（1）はそのまま
  // ID は公開していない間だけ変えられる（公開ページの URL になるため、公開したあとは変えない）
  let handle = me.handle;
  if (body.handle !== undefined && String(body.handle).trim().toLowerCase() !== me.handle) {
    handle = String(body.handle).trim().toLowerCase();
    if (Number(me.hidden) !== 2) return json({ error: "handle-fixed" }, 400);
    if (!validHandle(handle)) return json({ error: "handle" }, 400);
    if (await env.DB.prepare("SELECT 1 FROM users WHERE handle = ?1").bind(handle).first()) return json({ error: "taken" }, 409);
  }
  let profile = parseProfile(me.profile);
  if (body.profile !== undefined) {
    const c = cleanProfile(body.profile, await storeIds(env));
    if (c.error) return json({ error: c.error }, 400);
    profile = { ...c.profile, av: profile.av }; // 写真はそのまま
  }
  await env.DB.prepare("UPDATE users SET name = ?1, show_dates = ?2, profile = ?3, updated = ?4, hidden = ?6, handle = ?7 WHERE id = ?5")
    .bind(name, showDates, JSON.stringify(profile), nowIso(), me.id, hidden, handle).run();
  return json({ ok: true, handle, name, show_dates: !!showDates, public: hidden !== 2, profile });
}

async function removeMe(me, env, json) {
  await pdb(env).prepare("DELETE FROM photos WHERE user_id = ?1").bind(me.id).run();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM passkeys WHERE user_id = ?1").bind(me.id),
    env.DB.prepare("DELETE FROM sessions WHERE user_id = ?1").bind(me.id),
    env.DB.prepare("DELETE FROM avatars WHERE user_id = ?1").bind(me.id),
    env.DB.prepare("DELETE FROM users WHERE id = ?1").bind(me.id),
  ]);
  return json({ ok: true });
}

async function publicUser(url, env, json) {
  const handle = String(url.searchParams.get("h") || "").toLowerCase();
  if (!/^[a-z0-9_]{3,20}$/.test(handle)) return json({ error: "not-found" }, 404);
  const row = await env.DB.prepare("SELECT id, handle, name, created, shops, bowls, log, show_dates, profile FROM users WHERE handle = ?1 AND hidden = 0")
    .bind(handle).first();
  if (!row) return json({ error: "not-found" }, 404);
  const ids = await storeIds(env);
  const entries = parseLog(row.log).entries.filter((e) => countable(e, ids)).sort(newestFirst);
  // 日付は本人が「日付まで公開する」を選んだときだけ。選んでいなければ年月まで
  const when = (e) => (row.show_dates ? e.date : e.date.slice(0, 7));
  const stores = {};
  for (const e of entries) {
    const month = when(e);
    const s = stores[e.store] || (stores[e.store] = { id: e.store, n: 0, first: month, last: month });
    s.n += 1;
    if (month < s.first) s.first = month;
    if (month > s.last) s.last = month;
  }
  // 月ごとの杯数（記録一覧の年月の選び肢）。?m=YYYY-MM のときは、新しい50件の代わりにその月の記録を出す
  const months = {};
  for (const e of entries) months[e.date.slice(0, 7)] = (months[e.date.slice(0, 7)] || 0) + 1;
  const m = String(url.searchParams.get("m") || "");
  const picked = /^\d{4}-\d{2}$/.test(m) ? entries.filter((e) => e.date.startsWith(m)).slice(0, 300) : entries.slice(0, 50);
  // 公開するのは店・メニュー・コールと、年月か日付だけ（メモ・満足度は出さない）
  const pics = await photoKeys(env, [row.id]);
  const recent = picked.map((e) => ({ store: e.store, when: when(e), items: e.items || null, menu: e.items ? "" : e.menu, call: e.call,
    comment: okComment(e.comment),
    photo: pics[row.id + ":" + e.id] || "" }));
  return json({ handle: row.handle, name: row.name, since: row.created.slice(0, 7), show_dates: !!row.show_dates,
    shops: row.shops, bowls: row.bowls, stores: Object.values(stores), recent, months, periods: nowPeriods(entries), profile: parseProfile(row.profile) });
}

async function ranking(url, env, json) {
  const period = String(url.searchParams.get("period") || "all");
  const face = (u, pr) => ({ handle: u.handle, name: u.name, icon: pr.icon, av: pr.av, fav: pr.fav[0] || "" });
  if (period === "all") {
    const { results } = await env.DB.prepare(
      "SELECT handle, name, shops, bowls, profile FROM users WHERE hidden = 0 AND bowls > 0 ORDER BY bowls DESC, created ASC LIMIT 50").all();
    const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE hidden = 0 AND bowls > 0").first();
    const users = results.map((u) => ({ ...face(u, parseProfile(u.profile)), shops: u.shops, bowls: u.bowls }));
    return json({ period, users, total: total ? total.n : users.length });
  }
  const today = jstToday();
  const key = { week: ["w", mondayOf(today)], month: ["m", today.slice(0, 7)], year: ["y", today.slice(0, 4)] }[period];
  if (!key) return json({ error: "period" }, 400);
  const { results } = await env.DB.prepare(
    "SELECT handle, name, created, profile, periods, log FROM users WHERE hidden = 0 AND bowls > 0").all();
  let ids = null;
  const rows = [];
  for (const u of results) {
    let pc = null;
    try { pc = u.periods ? JSON.parse(u.periods) : null; } catch (_) { pc = null; }
    if (!pc) { // まだ同期していない人は記録から数える
      ids = ids || await storeIds(env);
      pc = periodCounts(parseLog(u.log).entries.filter((e) => countable(e, ids)));
    }
    const c = pc[key[0]] && pc[key[0]][key[1]];
    if (c && c[0] > 0) rows.push({ ...face(u, parseProfile(u.profile)), bowls: c[0], shops: c[1], created: u.created });
  }
  rows.sort((a, b) => b.bowls - a.bowls || a.created.localeCompare(b.created));
  const since = key[0] === "w" ? key[1] : key[0] === "m" ? key[1] + "-01" : key[1] + "-01-01";
  return json({ period, since, users: rows.slice(0, 50).map(({ created, ...u }) => u), total: rows.length });
}

// 期間ごとの杯数と店数: { y: {"2026": [杯, 店]}, m: {"2026-12": [...]}, w: {"2026-11-30": [...]} }（週は月曜の日付）
// 大きくしないよう、年は去年から、月は13か月前から、週は9週前からだけ残す
const jstToday = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
function mondayOf(date) {
  const d = new Date(date + "T00:00:00Z");
  return new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86400e3).toISOString().slice(0, 10);
}
function periodCounts(entries) {
  const today = jstToday();
  const minY = String(Number(today.slice(0, 4)) - 1);
  const t = new Date(today + "T00:00:00Z");
  const minM = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 13, 1)).toISOString().slice(0, 7);
  const minW = mondayOf(new Date(t.getTime() - 63 * 86400e3).toISOString().slice(0, 10));
  const acc = { y: {}, m: {}, w: {} };
  const add = (kind, key, store) => {
    const a = acc[kind][key] || (acc[kind][key] = { n: 0, s: new Set() });
    a.n += 1; a.s.add(store);
  };
  for (const e of entries) {
    const y = e.date.slice(0, 4), m = e.date.slice(0, 7), w = mondayOf(e.date);
    if (y >= minY) add("y", y, e.store);
    if (m >= minM) add("m", m, e.store);
    if (w >= minW) add("w", w, e.store);
  }
  const out = {};
  for (const kind of ["y", "m", "w"]) {
    out[kind] = {};
    for (const [k, a] of Object.entries(acc[kind])) out[kind][k] = [a.n, a.s.size];
  }
  return out;
}

// ひろば: 公開している人の記録を新しい順に50件ずつ（?offset= で続きを読む。最近同期した300人から。人が増えたら記録の索引に替える）。
// id は、続きを読む間に新しい記録が増えて同じ記録がもう一度来たときに、画面で除くための印（記録の id そのものは出さない）
async function feed(url, env, json) {
  const ids = await storeIds(env), off = Math.min(Math.max(parseInt(url.searchParams.get("offset"), 10) || 0, 0), 1000);
  const { results } = await env.DB.prepare(
    "SELECT id, handle, name, log, show_dates, profile FROM users WHERE hidden = 0 AND bowls > 0 ORDER BY last_sync DESC LIMIT 300").all();
  const all = [];
  for (const u of results) for (const e of parseLog(u.log).entries) if (countable(e, ids)) all.push({ u, e });
  all.sort((a, b) => newestFirst(a.e, b.e) || a.u.id - b.u.id || String(a.e.id).localeCompare(String(b.e.id)));
  const page = all.slice(off, off + 50), pics = await photoKeys(env, [...new Set(page.map((x) => x.u.id))]);
  const items = await Promise.all(page.map(async ({ u, e }) => {
    const { icon, av } = parseProfile(u.profile);
    return { id: (await sha256(u.id + ":" + e.id)).slice(0, 16), handle: u.handle, name: u.name, icon, av, store: e.store,
      when: u.show_dates ? e.date : e.date.slice(0, 7), items: e.items || null, menu: e.items ? "" : e.menu, call: e.call, comment: okComment(e.comment),
      photo: pics[u.id + ":" + e.id] || "" };
  }));
  return json({ items, more: all.length > off + 50 });
}

// 店のページの「みんなの最近の一杯」: その店の公開記録を新しい順に10件まで（最近同期した300人から。人が増えたら店ごとの索引に替える）
async function storeFeed(url, env, json) {
  const store = url.searchParams.get("store") || "", ids = await storeIds(env);
  if (!/^[a-z0-9_-]{1,40}$/.test(store) || (ids && !ids.has(store))) return json({ items: [] });
  const { results } = await env.DB.prepare("SELECT id, handle, name, log, show_dates, profile FROM users WHERE hidden = 0 AND bowls > 0 ORDER BY last_sync DESC LIMIT 300").all();
  const hits = [];
  for (const u of results) for (const e of parseLog(u.log).entries.filter((x) => x.store === store && countable(x, ids)).sort(newestFirst).slice(0, 3)) hits.push({ u, e });
  hits.sort((a, b) => newestFirst(a.e, b.e));
  const top = hits.slice(0, 10), pics = await photoKeys(env, [...new Set(top.map((x) => x.u.id))]);
  return json({ items: top.map(({ u, e }) => { const { icon, av } = parseProfile(u.profile); return { handle: u.handle, name: u.name, icon, av, store: e.store, when: u.show_dates ? e.date : e.date.slice(0, 7), items: e.items || null, menu: e.items ? "" : e.menu, call: e.call, comment: okComment(e.comment), photo: pics[u.id + ":" + e.id] || "" }; }) });
}

// ---------------------------------------------------------------- パスキー（WebAuthn）
// 指紋・顔・画面ロックでログインする。サーバーに置くのは鍵の番号と公開鍵だけで、生体情報や秘密鍵は端末から出ない。
// 鍵の形は、ブラウザが渡す SPKI（getPublicKey()）をそのまま使う。方式は ES256 と RS256
const PK_ALGS = { "-7": { name: "ECDSA", namedCurve: "P-256" }, "-257": { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" } };
const PK_MAX = 10;          // 1人あたりのパスキー
const SESSIONS_MAX = 20;    // 1人あたりのパスキーでログインした端末
const CHALLENGE_TTL = 300e3;
const B64U = /^[A-Za-z0-9_-]+$/;

const b64uEnc = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
function b64uDec(s, max = 2000) {
  if (typeof s !== "string" || !s || s.length > max || !B64U.test(s)) throw new Error("b64u");
  const t = s.replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(t + "===".slice((t.length + 3) % 4)), (c) => c.charCodeAt(0));
}

// rpId はサイトのドメイン（Origin は fetch の入口で許可したものだけが来る）
const rpIdOf = (req) => new URL(req.headers.get("Origin")).hostname;

async function newChallenge(env, kind, userId) {
  const now = Date.now();
  await env.DB.prepare("DELETE FROM challenges WHERE expires < ?1").bind(now).run();
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM challenges").first();
  if (open && open.n >= 2000) return null; // 大量に出させない
  const id = b64uEnc(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare("INSERT INTO challenges (id, kind, user_id, expires) VALUES (?1, ?2, ?3, ?4)").bind(id, kind, userId, now + CHALLENGE_TTL).run();
  return id;
}

// 問題は1回きり（使ったら消す）
async function takeChallenge(env, id, kind) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(id)) return null;
  return env.DB.prepare("DELETE FROM challenges WHERE id = ?1 AND kind = ?2 AND expires > ?3 RETURNING user_id")
    .bind(id, kind, Date.now()).first();
}

function clientOk(bytes, type, challenge, origin) {
  let c;
  try { c = JSON.parse(new TextDecoder().decode(bytes)); } catch (_) { return false; }
  return !!c && c.type === type && c.challenge === challenge && c.origin === origin && c.crossOrigin !== true;
}

// 認証器データ: 先頭32バイトが rpId の SHA-256、次の1バイトの最下位が「本人が触った」
async function authDataOk(ad, rpId) {
  if (ad.length < 37) return false;
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rpId)));
  for (let i = 0; i < 32; i++) if (ad[i] !== h[i]) return false;
  return (ad[32] & 0x01) === 0x01;
}
const signCount = (ad) => ((ad[33] << 24) | (ad[34] << 16) | (ad[35] << 8) | ad[36]) >>> 0;

// ECDSA の署名は DER で来るので、WebCrypto の形（r と s を32バイトずつ）に直す
function derToRaw(der, n = 32) {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let i = der[1] & 0x80 ? 2 + (der[1] & 0x7f) : 2;
  const out = new Uint8Array(2 * n);
  for (let k = 0; k < 2; k++) {
    if (der[i] !== 0x02) return null;
    const len = der[i + 1];
    let v = der.subarray(i + 2, i + 2 + len);
    if (v.length !== len) return null;
    i += 2 + len;
    while (v.length > n && v[0] === 0) v = v.subarray(1);
    if (v.length > n) return null;
    out.set(v, k * n + (n - v.length));
  }
  return out;
}

async function listPasskeys(env, userId) {
  const { results } = await env.DB.prepare("SELECT cred_id, label, created, last_used FROM passkeys WHERE user_id = ?1 ORDER BY created").bind(userId).all();
  return results.map((r) => ({ id: r.cred_id, label: r.label, created: r.created.slice(0, 10), last_used: (r.last_used || "").slice(0, 10) }));
}

async function passkeyCreateOptions(req, me, env, json) {
  const have = await listPasskeys(env, me.id);
  if (have.length >= PK_MAX) return json({ error: "passkey-max" }, 400);
  const challenge = await newChallenge(env, "reg", me.id);
  if (!challenge) return json({ error: "busy" }, 429);
  return json({
    challenge,
    rp: { id: rpIdOf(req), name: "二郎ログ" },
    user: { id: b64uEnc(new TextEncoder().encode("u" + me.id)), name: me.handle, displayName: me.name },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    timeout: CHALLENGE_TTL,
    attestation: "none",
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "preferred" },
    excludeCredentials: have.map((k) => ({ type: "public-key", id: k.id })),
  });
}

async function addPasskey(req, me, env, json) {
  const { body, error } = await readBody(req);
  if (error || !body || typeof body !== "object") return json({ error: error || "format" }, 400);
  const ch = await takeChallenge(env, body.challenge, "reg");
  if (!ch || Number(ch.user_id) !== Number(me.id)) return json({ error: "expired" }, 400);
  let cd, ad, pub, rawId;
  try {
    cd = b64uDec(body.clientDataJSON, 4000); ad = b64uDec(body.authenticatorData, 4000);
    pub = b64uDec(body.publicKey, 1200); rawId = b64uDec(body.id, 1400);
  } catch (_) { return json({ error: "format" }, 400); }
  const fail = () => json({ error: "passkey" }, 400);
  if (!clientOk(cd, "webauthn.create", body.challenge, req.headers.get("Origin"))) return fail();
  if (!(await authDataOk(ad, rpIdOf(req)))) return fail();
  // 認証器データの中の鍵の番号が、送られてきた番号と同じか（flags の AT が立っていること）
  if (!(ad[32] & 0x40) || ad.length < 55) return fail();
  const len = (ad[53] << 8) | ad[54];
  if (len !== rawId.length || ad.length < 55 + len) return fail();
  for (let i = 0; i < len; i++) if (ad[55 + i] !== rawId[i]) return fail();
  const algo = PK_ALGS[String(body.alg)];
  if (!algo) return fail();
  try { await crypto.subtle.importKey("spki", pub, algo, false, ["verify"]); } catch (_) { return fail(); }
  if ((await listPasskeys(env, me.id)).length >= PK_MAX) return json({ error: "passkey-max" }, 400);
  const label = [...normName(body.label)].slice(0, 30).join("");
  const id = b64uEnc(rawId);
  try {
    await env.DB.prepare("INSERT INTO passkeys (cred_id, user_id, pubkey, alg, sign_count, label, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)")
      .bind(id, me.id, b64uEnc(pub), Number(body.alg), signCount(ad), label, nowIso()).run();
  } catch (err) {
    if (String(err && err.message || err).includes("UNIQUE")) return json({ error: "passkey-taken" }, 409);
    throw err;
  }
  return json({ ok: true, passkeys: await listPasskeys(env, me.id) });
}

async function removePasskey(url, me, env, json) {
  const id = String(url.searchParams.get("id") || "");
  if (!id || id.length > 1400 || !B64U.test(id)) return json({ error: "format" }, 400);
  await env.DB.prepare("DELETE FROM passkeys WHERE cred_id = ?1 AND user_id = ?2").bind(id, me.id).run();
  return json({ ok: true, passkeys: await listPasskeys(env, me.id) });
}

async function passkeyLoginOptions(req, env, json) {
  const challenge = await newChallenge(env, "auth", null);
  if (!challenge) return json({ error: "busy" }, 429);
  return json({ challenge, rpId: rpIdOf(req), timeout: CHALLENGE_TTL, userVerification: "preferred" });
}

async function passkeyLogin(req, env, json) {
  const { body, error } = await readBody(req);
  if (error || !body || typeof body !== "object") return json({ error: error || "format" }, 400);
  if (!(await takeChallenge(env, body.challenge, "auth"))) return json({ error: "expired" }, 400);
  let cd, ad, sig;
  try {
    cd = b64uDec(body.clientDataJSON, 4000); ad = b64uDec(body.authenticatorData, 4000); sig = b64uDec(body.signature, 1200);
    b64uDec(body.id, 1400);
  } catch (_) { return json({ error: "format" }, 400); }
  const fail = () => json({ error: "passkey" }, 400);
  if (!clientOk(cd, "webauthn.get", body.challenge, req.headers.get("Origin"))) return fail();
  if (!(await authDataOk(ad, rpIdOf(req)))) return fail();
  const pk = await env.DB.prepare(
    "SELECT p.cred_id, p.user_id, p.pubkey, p.alg, u.handle, u.name, u.show_dates, u.hidden FROM passkeys p JOIN users u ON u.id = p.user_id WHERE p.cred_id = ?1")
    .bind(body.id).first();
  if (!pk) return json({ error: "passkey-unknown" }, 404);
  const alg = Number(pk.alg);
  const algo = PK_ALGS[String(alg)];
  if (!algo) return fail();
  const signed = new Uint8Array(ad.length + 32);
  signed.set(ad, 0);
  signed.set(new Uint8Array(await crypto.subtle.digest("SHA-256", cd)), ad.length);
  const key = await crypto.subtle.importKey("spki", b64uDec(pk.pubkey), algo, false, ["verify"]);
  const s2 = alg === -7 ? derToRaw(sig) : sig;
  if (!s2) return fail();
  const params = alg === -7 ? { name: "ECDSA", hash: "SHA-256" } : { name: "RSASSA-PKCS1-v1_5" };
  if (!(await crypto.subtle.verify(params, key, s2, signed))) return fail();
  // この端末用のログイン鍵を作る（古いものは20台分まで残す）
  const token = newToken();
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare("UPDATE passkeys SET sign_count = ?1, last_used = ?2 WHERE cred_id = ?3").bind(signCount(ad), now, pk.cred_id),
    env.DB.prepare("INSERT INTO sessions (token_hash, user_id, created) VALUES (?1, ?2, ?3)").bind(await sha256(token), pk.user_id, now),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?1 AND token_hash NOT IN
      (SELECT token_hash FROM sessions WHERE user_id = ?1 ORDER BY created DESC LIMIT ${SESSIONS_MAX})`).bind(pk.user_id),
  ]);
  return json({ handle: pk.handle, name: pk.name, show_dates: !!pk.show_dates, public: pk.hidden !== 2, token: formatToken(token) });
}

// ---------------------------------------------------------------- 写真のアイコン
// 端末で正方形に縮めた画像（位置情報などは端末で消える）を受け取り、種類は中身の先頭から判断する（送られてきた種類は信じない）
const AVATAR_MAX = 120000;
function imageType(b) {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b.length > 12 && String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP") return "image/webp";
  return "";
}

async function putAvatar(req, me, env, json) {
  if (me.hidden === 2) return json({ error: "private" }, 403); // 写真は公開している人だけ
  const old = parseProfile(me.profile);
  if (old.av && Date.now() - old.av < 5000) return json({ error: "slow-down" }, 429);
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.length > AVATAR_MAX) return json({ error: "too-large" }, 413);
  const type = imageType(buf);
  if (!type) return json({ error: "image" }, 400);
  let bin = "";
  for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
  const verdict = await moderate(env, type, btoa(bin));
  if (verdict === "ng") return json({ error: "photo-ng" }, 400);
  if (verdict !== "ok") return json({ error: "photo-check" }, 503);
  const av = Date.now();
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO avatars (user_id, type, data, updated) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(user_id) DO UPDATE SET type = ?2, data = ?3, updated = ?4")
      .bind(me.id, type, btoa(bin), now),
    env.DB.prepare("UPDATE users SET profile = ?1, updated = ?2 WHERE id = ?3").bind(JSON.stringify({ ...old, av }), now, me.id),
  ]);
  return json({ ok: true, av });
}

async function removeAvatar(me, env, json) {
  const old = parseProfile(me.profile);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM avatars WHERE user_id = ?1").bind(me.id),
    env.DB.prepare("UPDATE users SET profile = ?1, updated = ?2 WHERE id = ?3").bind(JSON.stringify({ ...old, av: 0 }), nowIso(), me.id),
  ]);
  return json({ ok: true, av: 0 });
}

async function avatar(url, env) {
  const notFound = () => new Response("not found", { status: 404, headers: { "Cache-Control": "public, max-age=300" } });
  const handle = String(url.searchParams.get("h") || "").toLowerCase();
  if (!env.DB || !/^[a-z0-9_]{3,20}$/.test(handle)) return notFound();
  let row = null;
  try {
    row = await env.DB.prepare("SELECT a.type, a.data FROM avatars a JOIN users u ON u.id = a.user_id WHERE u.handle = ?1 AND u.hidden = 0")
      .bind(handle).first();
  } catch (_) { return notFound(); } // 表がまだない
  if (!row) return notFound();
  const bytes = Uint8Array.from(atob(row.data), (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: {
    "Content-Type": row.type, "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'", "Cross-Origin-Resource-Policy": "cross-origin",
  } });
}

// ---------------------------------------------------------------- 記録の写真
// 置き場は PHOTOS（なければ DB）。端末で長い辺 800px ほどに縮めた JPEG を受け取る（位置情報などは端末で消える）
const PHOTO_MAX = 160000;
const PHOTO_DAY = 30; // 1人1日の枚数
const pdb = (env) => env.PHOTOS || env.DB;

// 記録 → 写真の key（"user_id:記録の id" → key）。表がまだなくても動く
async function photoKeys(env, userIds) {
  const out = {};
  if (!userIds.length) return out;
  try {
    const { results } = await pdb(env).prepare("SELECT user_id, entry, key FROM photos WHERE user_id IN (SELECT value FROM json_each(?1))")
      .bind(JSON.stringify(userIds)).all();
    for (const r of results) out[r.user_id + ":" + r.entry] = r.key;
  } catch (_) { /* 写真なし */ }
  return out;
}

async function putPhoto(req, url, me, env, json) {
  if (me.hidden === 2) return json({ error: "private" }, 403);
  const entry = String(url.searchParams.get("e") || "");
  if (!validId(entry)) return json({ error: "format" }, 400);
  const row = await env.DB.prepare("SELECT log FROM users WHERE id = ?1").bind(me.id).first();
  if (!parseLog(row && row.log).entries.some((e) => e && e.id === entry)) return json({ error: "no-entry" }, 404);
  const db = pdb(env);
  const day = await db.prepare("SELECT COUNT(*) AS n, MAX(created) AS last FROM photos WHERE user_id = ?1 AND created > ?2")
    .bind(me.id, Date.now() - 86400e3).first();
  if (day && day.last && Date.now() - day.last < 5000) return json({ error: "slow-down" }, 429);
  if (day && day.n >= PHOTO_DAY) return json({ error: "photo-day" }, 429);
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.length > PHOTO_MAX) return json({ error: "too-large" }, 413);
  const type = imageType(buf);
  if (!type) return json({ error: "image" }, 400);
  let bin = "";
  for (let i = 0; i < buf.length; i += 8192) bin += String.fromCharCode(...buf.subarray(i, i + 8192));
  const b64 = btoa(bin);
  const verdict = await moderate(env, type, b64);
  if (verdict === "ng") return json({ error: "photo-ng" }, 400);
  if (verdict !== "ok") return json({ error: "photo-check" }, 503);
  const key = newToken().toLowerCase().slice(0, 20);
  try {
    await db.prepare(`INSERT INTO photos (key, user_id, entry, type, data, created) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT(user_id, entry) DO UPDATE SET key = ?1, type = ?4, data = ?5, created = ?6`).bind(key, me.id, entry, type, b64, Date.now()).run();
  } catch (_) {
    return json({ error: "photo-full" }, 507); // 置き場がいっぱい（記録やランキングは DB なので動く）
  }
  return json({ ok: true, key });
}

async function removePhoto(url, me, env, json) {
  const entry = String(url.searchParams.get("e") || "");
  if (!validId(entry)) return json({ error: "format" }, 400);
  await pdb(env).prepare("DELETE FROM photos WHERE user_id = ?1 AND entry = ?2").bind(me.id, entry).run();
  return json({ ok: true });
}

async function photo(url, env) {
  const notFound = () => new Response("not found", { status: 404, headers: { "Cache-Control": "public, max-age=300" } });
  const key = String(url.searchParams.get("k") || "");
  if (!env.DB || !/^[a-z0-9]{20}$/.test(key)) return notFound();
  let row = null;
  try {
    row = await pdb(env).prepare("SELECT user_id, type, data FROM photos WHERE key = ?1").bind(key).first();
  } catch (_) { return notFound(); } // 表がまだない
  if (!row) return notFound();
  const u = await env.DB.prepare("SELECT hidden FROM users WHERE id = ?1").bind(row.user_id).first();
  if (!u || u.hidden) return notFound();
  const bytes = Uint8Array.from(atob(row.data), (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: {
    "Content-Type": row.type, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'", "Cross-Origin-Resource-Policy": "cross-origin",
  } });
}

// 写真の確認: 画像の読めるモデルに「OK か NG か」だけ答えさせる。答えが読めない・使えないときは次のモデル、全部だめなら置かない
const MOD_MODELS = ["@cf/meta/llama-4-scout-17b-16e-instruct", "@cf/google/gemma-4-26b-a4b-it"];
const MOD_PROMPT = "You review profile pictures for a family-friendly fan website about ramen. " +
  "Answer NG if the picture contains any of: nudity or sexual content, a focus on underwear or swimwear, violence, blood or gore, " +
  "weapons, hate symbols, drugs, obscene gestures, offensive or hateful text, or anything shocking or disturbing. " +
  "Otherwise answer OK (for example food, ramen, animals, scenery, illustrations, objects, or an ordinary photo of a person). " +
  "Reply with exactly one word: OK or NG.";
async function moderate(env, type, b64) {
  if (!env.AI) return "unavailable";
  const url = `data:${type};base64,${b64}`;
  for (const model of MOD_MODELS) {
    try {
      const r = await env.AI.run(model, {
        messages: [{ role: "user", content: [{ type: "text", text: MOD_PROMPT }, { type: "image_url", image_url: { url } }] }],
        max_tokens: 8, temperature: 0,
      });
      const out = r && (r.response !== undefined ? r.response : r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content);
      const word = String(out || "").trim().toUpperCase();
      if (/^\W*NG/.test(word)) return "ng";
      if (/^\W*OK/.test(word)) return "ok";
    } catch (_) { /* 次のモデルで */ }
  }
  return "unavailable";
}
// 公開ページに出す今週（月曜から）・今月・今年の杯数。ランキングと同じ数え方
function nowPeriods(entries) {
  const today = jstToday(), week = mondayOf(today);
  const out = { week: 0, month: 0, year: 0 };
  for (const e of entries) {
    if (mondayOf(e.date) === week) out.week++;
    if (e.date.slice(0, 7) === today.slice(0, 7)) out.month++;
    if (e.date.slice(0, 4) === today.slice(0, 4)) out.year++;
  }
  return out;
}
