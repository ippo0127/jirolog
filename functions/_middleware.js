// 以前のアドレス jirolog.pages.dev に来た人を jirolog.com へ転送する（301。パスとクエリはそのまま。.html は外す）。
// 移転前の旧店舗の URL は _routes.json でここを通らず、dist/_redirects が jirolog.com の今の店へ直接転送する。
// ただし、マイ二郎ログの引き継ぎページ（/bridge）だけは古いアドレスのまま開く。
// 記録はアドレスごとにブラウザに保存されるので、古いアドレスの記録はそこでしか読めないため。
// 古いアドレスのマイログ（/log・/en/log）を開いた人は、引き継ぎページに回す。
// 画像や CSS（/assets/*）は、build.py が書き出す dist/_routes.json の指定でここを通らない。
const OLD = "jirolog.pages.dev";
const NEW = "https://jirolog.com";

export async function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (url.hostname !== OLD) return next();
  const path = url.pathname.replace(/\.html$/, "");
  if (path === "/bridge") return next();
  // 移転前の URL の一覧（Search Console の旧プロパティに出して、Google が旧 URL を読み直して転送に気づくのを早める）
  if (url.pathname === "/sitemap-old.xml") return next();
  if (path === "/log" || path === "/en/log") {
    return Response.redirect(`https://${OLD}/bridge?back=${encodeURIComponent(path)}`, 302);
  }
  // 転送先は jirolog.com での正しい形（.html と index.html を外す）にして、転送が1回で済むようにする
  // （そのままだと jirolog.com 側でもう一度 .html を外す転送が入って2回になる）
  const clean = url.pathname.replace(/(^|\/)index\.html$/, "$1").replace(/\.html$/, "");
  return Response.redirect(NEW + clean + url.search, 301);
}
