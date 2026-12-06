// マイ二郎ログの「預けた記録」を、ブラウザの保存場所が消えても戻せるようにする（/api/keep）。
// Safari は、しばらく開かないサイトの localStorage など（ページのスクリプトが書く保存場所）を消す。
// サーバーが付けた Cookie はその対象ではないので、ログイン用の鍵（端末の localStorage にあるものと同じ）を
// このサイト自身の Cookie にも入れておき、localStorage が空になったときにここから読み直す（account.js）。
// Cookie は HttpOnly・Secure・SameSite=Strict で、この URL にだけ送られる。ほかのページの読み込みには付かない。
//   GET              → {token} か {off: true} か {}（読むたびに期限を延ばす）
//   POST   {token}   → 鍵を覚える（「預けない」の印は消す）
//   DELETE {off}     → 鍵を忘れる。off: true なら「預けない」の印を付ける（自動で預け直さないため）
const KEY = "jl_keep", OFF = "jl_keep_off", AGE = 400 * 86400; // Chrome は 400 日より長い期限を受け付けない
const TOKEN = /^[A-Z0-9]{4}(?:-[A-Z0-9]{4}){6}$/; // Worker の合言葉・ログイン鍵と同じ形

const cookie = (name, value, age) => `${name}=${value}; Max-Age=${age}; Path=/api/keep; Secure; HttpOnly; SameSite=Strict`;
const reply = (body, status = 200, cookies = []) => {
  const headers = new Headers({ "Content-Type": "application/json", "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(body === null ? null : JSON.stringify(body), { status, headers });
};
function read(request) {
  const out = {};
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
// 書きかえは、このサイトのページからだけ受け付ける
const sameSite = (request) => request.headers.get("Origin") === new URL(request.url).origin;
async function body(request) {
  try { const b = await request.json(); return b && typeof b === "object" ? b : {}; } catch (_) { return {}; }
}

export function onRequestGet({ request }) {
  const c = read(request);
  if (TOKEN.test(c[KEY] || "")) return reply({ token: c[KEY] }, 200, [cookie(KEY, c[KEY], AGE)]);
  if (c[OFF] === "1") return reply({ off: true }, 200, [cookie(OFF, "1", AGE)]);
  return reply({});
}

export async function onRequestPost({ request }) {
  if (!sameSite(request)) return reply({ error: "origin" }, 403);
  const token = String((await body(request)).token || "");
  if (!TOKEN.test(token)) return reply({ error: "format" }, 400);
  return reply(null, 204, [cookie(KEY, token, AGE), cookie(OFF, "", 0)]);
}

export async function onRequestDelete({ request }) {
  if (!sameSite(request)) return reply({ error: "origin" }, 403);
  const off = (await body(request)).off === true;
  return reply(null, 204, [cookie(KEY, "", 0), off ? cookie(OFF, "1", AGE) : cookie(OFF, "", 0)]);
}
