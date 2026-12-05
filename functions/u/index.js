// 公開プロフィール（/u/?h=ID）をシェアしたときのカード（題・説明・画像）を、その人のものにする。
// 画面の中身は静的な u/index.html のまま（profile.js が作る）。X や LINE のカードを読むしくみは JavaScript を動かさないため、ここで書き換える。
// 読めなかったときや、おかしな ID のときは、何もせずにそのまま返す。
const API = "https://jirolog-report.jirolog.workers.dev";

export async function personalize({ request, next }, lang) {
  const res = await next();
  try {
    const url = new URL(request.url);
    const h = String(url.searchParams.get("h") || "").toLowerCase();
    if (!/^[a-z0-9_]{3,20}$/.test(h) || !(res.headers.get("content-type") || "").includes("text/html")) return res;
    const r = await fetch(`${API}/api/user?h=${h}`, { headers: { Origin: "https://jirolog.com" }, cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) return res;
    const u = await r.json();
    if (!u || !u.handle) return res;
    const en = lang === "en";
    const shops = Number(u.shops) || 0, bowls = Number(u.bowls) || 0;
    const pr = u.profile || {};
    const title = en ? `${u.name} (@${u.handle}) | Jiro Log` : `${u.name}（@${u.handle}）｜二郎ログ`;
    const desc = (en ? `Ramen Jiro: ${shops} shops, ${bowls} bowls.` : `ラーメン二郎 直系 ${shops} 店・通算 ${bowls} 杯。`) + (pr.bio ? ` ${pr.bio}` : "");
    const page = `${url.origin}${url.pathname}?h=${h}`;
    const attr = (name, value) => ({ element(el) { el.setAttribute(name, value); } });
    let rw = new HTMLRewriter()
      .on("title", { element(el) { el.setInnerContent(title); } })
      .on('meta[name="description"]', attr("content", desc))
      .on('meta[property="og:title"]', attr("content", title))
      .on('meta[name="twitter:title"]', attr("content", title))
      .on('meta[property="og:description"]', attr("content", desc))
      .on('meta[name="twitter:description"]', attr("content", desc))
      .on('meta[property="og:image:alt"]', attr("content", title))
      .on('meta[property="og:url"]', attr("content", page));
    // 写真があれば、それをカードの画像にする（正方形なので小さいカード）
    if (Number.isInteger(pr.av) && pr.av > 0) {
      const img = `${API}/api/avatar?h=${h}&v=${pr.av}`;
      rw = rw.on('meta[property="og:image"]', attr("content", img))
        .on('meta[name="twitter:image"]', attr("content", img))
        .on('meta[name="twitter:card"]', attr("content", "summary"))
        .on('meta[property="og:image:width"]', attr("content", "256"))
        .on('meta[property="og:image:height"]', attr("content", "256"));
    }
    return rw.transform(res);
  } catch (_) {
    return res;
  }
}

export const onRequestGet = (ctx) => personalize(ctx, "ja");
