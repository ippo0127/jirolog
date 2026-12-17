#!/usr/bin/env python3
"""二郎ログ 静的サイトジェネレータ（Python 標準ライブラリのみ）

    python3 scripts/build.py          # data/ と content/ -> dist/
    python3 -m http.server -d dist    # http://localhost:8000 で確認

日本語ページを dist/ に、英語ページを dist/en/ に、同じ構成で書き出す。
英語の文言は data/en.json（店舗・ニュース・系譜の翻訳）と content/en/（ガイドなど）から取り、
翻訳がない項目は日本語のまま表示する。
"""
import datetime as dt
import hashlib
import html
import json
import pathlib
import re
import shutil
import sys
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import validate  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
STATIC = ROOT / "static"
CONTENT = ROOT / "content"
DIST = (ROOT / "dist").resolve()  # 手元では dist → dist.nosync（iCloud が同期しない場所）。CI では普通のフォルダ

LANG = "ja"   # 書き出し中の言語。main() が切り替える
OLD_BASE = "https://jirolog.pages.dev"   # 2026-11-26 まで使っていたアドレス（functions/_middleware.js が jirolog.com へ 301）
MOVED_ON = "2026-11-26"
TR = {}       # data/en.json
MERGED = {}   # 移転前の店の id → 今の店の id（superseded な店。ページは作らず、今の店のページの「移転前の店舗」にまとめて 301。main() が埋める）


def L(ja, en):
    """書き出し中の言語の文言を返す。"""
    return en if LANG == "en" else ja


def e(s):
    return html.escape("" if s is None else str(s), quote=True)


def load(name, default=None):
    p = DATA / name
    if not p.exists():
        return default
    return json.loads(p.read_text(encoding="utf-8"))


# ---------------------------------------------------------------- 地域・曜日

DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun", "holiday"]
DAY_JA = {"mon": "月", "tue": "火", "wed": "水", "thu": "木", "fri": "金", "sat": "土", "sun": "日", "holiday": "祝"}
DAY_EN = {"mon": "Mon", "tue": "Tue", "wed": "Wed", "thu": "Thu", "fri": "Fri", "sat": "Sat", "sun": "Sun", "holiday": "Holidays"}

AREA_ORDER = ["北海道", "宮城県", "福島県", "茨城県", "栃木県", "群馬県", "埼玉県", "千葉県", "東京23区", "東京多摩",
              "神奈川県", "新潟県", "長野県", "愛知県", "京都府", "福岡県", "沖縄県"]
AREA_EN = {"北海道": "Hokkaido", "宮城県": "Miyagi", "福島県": "Fukushima", "茨城県": "Ibaraki", "栃木県": "Tochigi",
           "群馬県": "Gunma", "埼玉県": "Saitama", "千葉県": "Chiba", "東京23区": "Tokyo (23 wards)", "東京多摩": "Tokyo (Tama)",
           "東京都": "Tokyo", "神奈川県": "Kanagawa", "新潟県": "Niigata", "長野県": "Nagano", "愛知県": "Aichi",
           "京都府": "Kyoto", "福岡県": "Fukuoka", "沖縄県": "Okinawa"}

STATUS_LABEL = {"open": ("営業", "Open"), "temporarily_closed": ("休業中", "Temporarily closed"),
                "closed": ("閉店", "Closed"), "upcoming": ("開店予定", "Coming soon")}
CLOSED_TYPE = {"close": ("閉店", "Closed"), "move": ("移転", "Moved"), "rename": ("店名変更", "Renamed")}
NEWS_TYPE = {"open": ("開店", "Opened"), "close": ("閉店", "Closed"), "move": ("移転", "Moved"),
             "pause": ("休業", "Paused"), "upcoming": ("予定", "Upcoming"), "resume": ("再開", "Reopened")}

# よくあるメニュー名の英訳（店ごとの訳が data/en.json にあればそちらが優先）
MENU_EN = {
    "小ラーメン": "Small ramen", "大ラーメン": "Large ramen", "小豚ラーメン": "Small ramen + extra pork",
    "大豚ラーメン": "Large ramen + extra pork", "小ぶたラーメン": "Small ramen + extra pork",
    "大ぶたラーメン": "Large ramen + extra pork", "小ブタラーメン": "Small ramen + extra pork",
    "大ブタラーメン": "Large ramen + extra pork", "ラーメン": "Ramen", "豚ラーメン": "Ramen + extra pork",
    "ぶたラーメン": "Ramen + extra pork", "汁なし": "Shiru-nashi (soupless)", "つけ麺": "Tsukemen (dipping noodles)",
    "生卵": "Raw egg", "生たまご": "Raw egg", "うずら": "Quail eggs", "味玉": "Seasoned egg", "紅生姜": "Pickled ginger",
}


def label(pair):
    return pair[1] if LANG == "en" else pair[0]


def area_of(store):
    """東京は23区と多摩で分ける。それ以外は都道府県名（日本語のキー）。"""
    pref = store.get("prefecture") or ""
    if pref == "東京都":
        rest = (store.get("address") or "")[3:]
        return "東京23区" if re.match(r"^[^市町村]{1,4}区", rest) else "東京多摩"
    return pref


def area_label(a):
    return AREA_EN.get(a, a) if LANG == "en" else a


def area_rank(a):
    return (AREA_ORDER.index(a) if a in AREA_ORDER else 99, a)


# ---------------------------------------------------------------- 店舗データの取り出し（言語別）

TODAY = dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).date()


def expired(item):
    """{"text"/"name": ..., "until": "YYYY-MM-DD"} の until を過ぎたら True（期間限定の自動非表示）。"""
    until = item.get("until") if isinstance(item, dict) else None
    try:
        return bool(until) and dt.date.fromisoformat(until) < TODAY
    except ValueError:
        return False


def live_list(store, field):
    """features / rules / hours_notes を期限切れを除いて書き出し中の言語で返す（英訳は同じ順番で並んでいる）。"""
    ja = store.get(field) or []
    en = tr_store(store).get(field) or [] if LANG == "en" else []
    out = []
    for i, item in enumerate(ja):
        if expired(item):
            continue
        if LANG == "en" and i < len(en):
            t = en[i]
            out.append(t.get("text") if isinstance(t, dict) else t)
        else:
            out.append(item.get("text") if isinstance(item, dict) else item)
    return out


def live_menu(store):
    return [m for m in store.get("menu") or [] if m.get("name") and not expired(m)]


def tr_store(store):
    return (TR.get("stores") or {}).get(store["id"], {}) if LANG == "en" else {}


def sv(store, field):
    """店舗の項目を書き出し中の言語で返す。英訳がなければ日本語。"""
    v = tr_store(store).get(field)
    return v if v else store.get(field)


def short_name(store):
    if LANG == "en":
        t = tr_store(store)
        if t.get("short"):
            return t["short"]
        if t.get("name"):
            return re.sub(r"^Ramen Jiro\s*", "", t["name"])
    return re.sub(r"^ラーメン二郎\s*", "", store["name"])


def full_name(store):
    if LANG == "en":
        t = tr_store(store)
        return t.get("name") or f"Ramen Jiro {short_name(store)}"
    return store["name"]


def city_of(store):
    if LANG == "en":
        t = tr_store(store)
        if t.get("city"):
            return t["city"]
        return AREA_EN.get(store.get("prefecture"), store.get("prefecture") or "")
    m = re.match(r"^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)(.+?[市区町村郡])", store.get("address") or "")
    return (m.group(1) + m.group(2)) if m else (store.get("address") or "")


def fmt_time(t):
    h, m = (int(x) for x in t.split(":"))
    if h >= 24:
        return L(f"翌{h - 24}:{m:02d}", f"{h - 24}:{m:02d} (+1)")
    return f"{h}:{m:02d}"


def fmt_ranges(ranges):
    if ranges is None:
        return L("要確認", "Check")
    if not ranges:
        return L("休み", "Closed")
    return " / ".join(f"{fmt_time(a)}{L('〜', '–')}{fmt_time(b)}" for a, b in ranges)


def closed_days(store):
    """定休日の表示。英語は翻訳がなければ営業時間データから組み立てる。"""
    if LANG == "ja":
        return store.get("closed_text") or "要確認"
    t = tr_store(store).get("closed_text")
    if t:
        return t
    hours = store.get("hours") or {}
    if not any(hours.get(k) for k in DAY_KEYS):
        return "Check"
    days = [DAY_EN[k] for k in DAY_KEYS[:7] if hours.get(k) == []]
    hol = hours.get("holiday")
    parts = [", ".join(days)] if days else []
    if hol == []:
        parts.append("public holidays")
    text = " & ".join(parts) if parts else "No regular closing day"
    if hol is None:
        text += " (holidays vary)"
    return text


def yen(price):
    if not isinstance(price, int):
        return e(price or "—")
    return f"¥{price:,}" if LANG == "en" else f"{price:,}円"


def menu_name(store, m):
    if LANG == "ja":
        return m["name"]
    t = (tr_store(store).get("menu") or {}).get(m["name"])
    return t or MENU_EN.get(m["name"]) or m["name"]


def menu_note(store, m):
    note = m.get("note")
    if LANG == "en":
        note = (tr_store(store).get("menu_notes") or {}).get(m["name"]) or (None if note else None)
    return f' <span class="muted small">{e(note)}</span>' if note else ""


def host_label(url):
    host = urllib.parse.urlparse(url).netloc.replace("www.", "")
    names = {"x.com": ("X", "X"), "twitter.com": ("X", "X"), "instagram.com": ("Instagram", "Instagram"),
             "youtube.com": ("YouTube", "YouTube"), "youtu.be": ("YouTube", "YouTube"),
             "ramen-scene.com": ("ラーメンシーン", "Ramen Scene"), "tabelog.com": ("食べログ", "Tabelog"),
             "ramendb.supleks.jp": ("ラーメンデータベース", "Ramen Database")}
    return label(names[host]) if host in names else host


def x_search_url(query):
    return "https://x.com/search?" + urllib.parse.urlencode({"q": query, "f": "live"})


def youtube_id(url):
    m = re.search(r"(?:v=|youtu\.be/|/shorts/|/embed/)([\w-]{11})", url or "")
    return m.group(1) if m else None


def src_link(url):
    return f' <a class="muted small" href="{e(url)}" rel="noopener" target="_blank">{L("出典", "source")}</a>' if url else ""


def date_span(date):
    return f' <span class="date">{e(date)}</span>' if date else ""


def ja_mark():
    """英語ページで日本語のままの外部コンテンツに付ける印。"""
    return ' <span class="tag tag-ja">JA</span>' if LANG == "en" else ""


def ext(url, text, cls=""):
    c = f' class="{cls}"' if cls else ""
    return f'<a{c} href="{e(url)}" rel="noopener" target="_blank">{text}</a>'


# ---------------------------------------------------------------- layout

NAV = [
    ("index", "index.html", ("ホーム", "Home")),
    ("stores", "stores/index.html", ("店舗", "Shops")),
    ("log", "log.html", ("マイログ", "My log")),
    ("hiroba", "feed.html", ("ひろば", "Community")),
    ("guide", "guide.html", ("はじめて", "How to order")),
]

LEAFLET_CSS = ('<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" '
               'integrity="sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=" crossorigin="">')
LEAFLET_JS = "https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"
SRI = {LEAFLET_JS: "sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo="}


def pretty(path):
    """Cloudflare Pages の URL の形（index.html と .html を付けない）。"""
    return re.sub(r"\.html$", "", re.sub(r"(^|/)index\.html$", r"\1", path))


class Page:
    """1ページ分の書き出し先と、そこからの相対パス。"""

    def __init__(self, path):
        self.path = path                                   # 言語内のパス（例: stores/mita.html）
        depth = path.count("/")
        self.p = "../" * depth                             # 同じ言語のトップへ
        self.a = "../" * (depth + (1 if LANG == "en" else 0))  # dist/ のトップへ（assets はここ）
        self.out = path if LANG == "ja" else "en/" + path
        self.other = self.a + ("en/" + path if LANG == "ja" else path)


def page_url(site, pg):
    return site["base_url"].rstrip("/") + "/" + pretty(pg.out) if site.get("base_url") else ""


def social_meta(site, pg, full_title, desc, og_image):
    """シェアしたときのカード（X・LINE・Facebook など）。"""
    if not site.get("base_url"):
        return ""
    img = site["base_url"].rstrip("/") + "/" + (og_image or L("assets/og/site.png", "assets/og/site-en.png"))
    return (f'<meta property="og:image" content="{e(img)}"><meta property="og:image:width" content="1200">'
            f'<meta property="og:image:height" content="630"><meta property="og:image:alt" content="{e(full_title)}">'
            f'<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="{e(full_title)}">'
            f'<meta name="twitter:description" content="{e(desc)}"><meta name="twitter:image" content="{e(img)}">')


def share_bar(site, pg, full_title):
    url = page_url(site, pg)
    if not url:
        return ""
    q = urllib.parse.urlencode
    x = "https://x.com/intent/post?" + q({"text": full_title, "url": url, "hashtags": L("ラーメン二郎", "RamenJiro")})
    line = "https://social-plugins.line.me/lineit/share?" + q({"url": url})
    return f"""<aside class="share-bar" data-share data-url="{e(url)}" data-title="{e(full_title)}" aria-label="{L('このページをシェア', 'Share this page')}">
  <span class="share-label">{L('このページをシェア', 'Share this page')}</span>
  <button class="btn btn-small" type="button" data-share-native hidden>{L('共有…', 'Share…')}</button>
  <a class="btn btn-small" href="{e(x)}" target="_blank" rel="noopener">{L('X でポスト', 'Post on X')}</a>
  <a class="btn btn-small" href="{e(line)}" target="_blank" rel="noopener">{L('LINE で送る', 'Send on LINE')}</a>
  <button class="btn btn-small" type="button" data-copy-url>{L('URL をコピー', 'Copy link')}</button>
</aside>"""


_ASSET_V = {}


def asset(path):
    """assets/… の URL に中身の要約（?v=）を付ける。CSS や JS はブラウザに4時間残るので、
    変えたときに古い版が使われ続けないようにする（ビルドで dist/assets に書いたあとの中身で計算）。"""
    if path not in _ASSET_V:
        f = DIST / path
        _ASSET_V[path] = hashlib.sha1(f.read_bytes()).hexdigest()[:10] if f.is_file() else ""
    v = _ASSET_V[path]
    return f"{path}?v={v}" if v else path


def layout(site, pg, *, title, body, page="", description="", scripts=(), head_extra="", ad=False, ja_only=False, og_image=None, share=True, noindex=False, ads_ok=True):
    """ad: 本文の下に広告枠を置く（日本語ページだけ）。ja_only: 英語版のないページ。"""
    p, a = pg.p, pg.a
    other = pg.a + "en/index.html" if ja_only else pg.other
    name = L(site["name"], site.get("name_en", site["name"]))
    if page == "index":
        full_title = L(f"ラーメン二郎 いま営業中の店・全店の営業時間｜{name}", f"Ramen Jiro hours and what's open now | {name}")
    else:
        full_title = f"{title}｜{name}" if LANG == "ja" else f"{title} | {name}"
    desc = description or L(site["description"], site.get("description_en", site["description"]))
    nav = "".join(f'<a href="{p}{href}"{" aria-current=page" if key == page else ""}>{e(label(lab))}</a>'
                  for key, href, lab in NAV)
    script_tags = "".join(
        f'<script src="{s}" integrity="{SRI[s]}" crossorigin="" defer></script>' if s.startswith("http")
        else f'<script src="{a}{asset(s)}" defer></script>' for s in scripts)
    head_links = ""
    if site.get("base_url"):
        base = site["base_url"].rstrip("/") + "/"
        head_links = (f'<meta property="og:url" content="{e(base + pretty(pg.out))}">'
                      f'<link rel="canonical" href="{e(base + pretty(pg.out))}">'
                      + ("" if ja_only else
                         f'<link rel="alternate" hreflang="ja" href="{e(base + pretty(pg.path))}">'
                         f'<link rel="alternate" hreflang="en" href="{e(base + pretty("en/" + pg.path))}">'
                         f'<link rel="alternate" hreflang="x-default" href="{e(base + pretty(pg.path))}">'))
    other_lang = (f'<a class="lang-switch" href="{e(other)}" hreflang="en" lang="en">EN</a>' if LANG == "ja"
                  else f'<a class="lang-switch" href="{e(other)}" hreflang="ja" lang="ja">日本語</a>')
    # 広告は日本語・英語の両方のページに載せる（広告の枠の見出しも言語に合わせる）
    client = site.get("adsense_client") or ""
    # ads_ok=False: 広告を読み込まないページ（いまはない。写真は AI で確かめ、ひとことは使えない言葉を断ってから載せている）
    # 運営者の端末では広告を出さない（自分の広告を押してしまわないため）。https://jirolog.com/?noads=1 を開いた端末に印を付け（?noads=0 で外す）、
    # 印のある端末では AdSense の広告の読み込みを止める（pauseAdRequests。自動広告も止まる）。決まった位置の枠も出さない（html.noads）
    noads_js = ('<script>(function(){var k="jirolog.noads",u=new URL(location.href),q=u.searchParams.get("noads"),s=null;'
                'try{if(q==="1")localStorage.setItem(k,"1");if(q==="0")localStorage.removeItem(k);s=localStorage.getItem(k)}catch(e){}'
                'if(q!==null){u.searchParams.delete("noads");history.replaceState(history.state,"",u.pathname+u.search+u.hash)}'
                'if(s){document.documentElement.classList.add("noads");(window.adsbygoogle=window.adsbygoogle||[]).pauseAdRequests=1}})();</script>')
    # 広告が実際に入った枠にだけ ad-on を付けて開く（入るまでは style.css で畳んでおく。審査中・在庫なしの白い四角を出さないため）
    adon_js = ('<script>new MutationObserver(function(ms){ms.forEach(function(m){var i=m.target,s,w;'
               'if(i.getAttribute("data-ad-status")!=="filled")return;s=i.closest(".ad-slot");if(s)s.classList.add("ad-on");'
               'w=i.closest(".with-side");if(w)w.classList.add("ad-on")})}).observe(document.documentElement,'
               '{subtree:true,attributes:true,attributeFilter:["data-ad-status"]});</script>')
    ad_script = (noads_js + adon_js + f'<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client={e(client)}" crossorigin="anonymous"></script>'
                 if client and ads_ok else "")
    ad_unit = (f'<aside class="ad-slot" aria-label="{L("広告", "Advertisement")}"><p class="ad-label">{L("広告", "Ad")}</p>'
               f'<ins class="adsbygoogle" style="display:block" data-ad-client="{e(client)}" data-ad-slot="{e(site["adsense_slot"])}" '
               f'data-ad-format="auto" data-full-width-responsive="true"></ins>'
               f'<script>if(!document.documentElement.classList.contains("noads"))(adsbygoogle = window.adsbygoogle || []).push({{}});</script></aside>'
               if client and ad and site.get("adsense_slot") else "")
    # 本文の途中の広告（<!--ad--> の所）。読む流れの切れ目にだけ置き、ページあたり多くても2つ（本文の途中1つ＋下1つ）
    mid_unit = (f'<aside class="ad-slot ad-mid" aria-label="{L("広告", "Advertisement")}"><p class="ad-label">{L("広告", "Ad")}</p>'
                f'<ins class="adsbygoogle" style="display:block" data-ad-client="{e(client)}" data-ad-slot="{e(site["adsense_slot"])}" '
                f'data-ad-format="auto" data-full-width-responsive="true"></ins>'
                f'<script>if(!document.documentElement.classList.contains("noads"))(adsbygoogle = window.adsbygoogle || []).push({{}});</script></aside>'
                if client and ads_ok and site.get("adsense_slot") else "")
    body = body.replace("<!--ad-->", mid_unit, 1).replace("<!--ad-->", "")
    # PC の広い画面だけ、本文の右の空いた列に置く広告（<!--side-ad--> の所。いまは ひろば の「みんなの最近の一杯」だけ）。
    # 本文の横に並べるので重ならない。幅 1100px 未満では列ごと出さず、広告も読み込まない（push しない）。下の枠と合わせて1ページ2つまで
    side_unit = (f'<aside class="ad-slot ad-side" aria-label="{L("広告", "Advertisement")}"><p class="ad-label">{L("広告", "Ad")}</p>'
                 f'<ins class="adsbygoogle" style="display:inline-block;width:300px;height:600px" data-ad-client="{e(client)}" data-ad-slot="{e(site["adsense_slot"])}"></ins>'
                 f'<script>(function(){{var s=document.currentScript.parentNode;if(document.documentElement.classList.contains("noads"))return;'
                 f'if(matchMedia("(min-width: 1100px)").matches)(adsbygoogle=window.adsbygoogle||[]).push({{}});else s.remove()}})();</script></aside>'
                 if client and ads_ok and site.get("adsense_slot") else "")
    # 狭い画面では右の列の枠を消す（残すと、下の枠の push がこの見えない枠に広告を入れにいき、下の枠が空のままになる）
    body = body.replace("<!--side-ad-->", side_unit, 1).replace("<!--side-ad-->", "")
    return f"""<!doctype html>
<html lang="{LANG}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
{'<meta name="robots" content="noindex">' if noindex else ''}
<title>{e(full_title)}</title>
<meta name="description" content="{e(desc)}">
<meta property="og:title" content="{e(full_title)}">
<meta property="og:description" content="{e(desc)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="{e(name)}">
<meta property="og:locale" content="{L('ja_JP', 'en_US')}">
<meta name="theme-color" content="#ffd400">
{f'<meta name="google-site-verification" content="{e(site["google_site_verification"])}">' if site.get("google_site_verification") else ""}
{head_links}
{social_meta(site, pg, full_title, desc, og_image)}
<link rel="icon" href="{a}assets/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="{a}assets/apple-touch-icon.png">
<link rel="manifest" href="{a}assets/manifest.webmanifest">
<meta name="apple-mobile-web-app-title" content="{e(name)}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Noto+Sans+JP:wght@400;700;900&display=swap" rel="stylesheet">
<link rel="stylesheet" href="{a}{asset('assets/style.css')}">
{head_extra}
{ad_script}
<script src="{a}{asset('assets/data.js')}" defer></script>
<script src="{a}{asset('assets/app.js')}" defer></script>
{script_tags}
</head>
<body data-root="{p}" data-assets="{a}"{f' data-views="{e(site["views_endpoint"])}"' if site.get("views_endpoint") else ""}{f' data-api="{e(site["api_base"])}"' if site.get("api_base") else ""}>
<a class="skip" href="#main">{L('本文へ', 'Skip to content')}</a>
<header class="site-head">
  <div class="wrap head-row">
    <a class="brand" href="{p}index.html" aria-label="{e(name)} {L('ホーム', 'home')}"><span class="brand-sign"><em>二郎</em>ログ</span><span class="brand-sub">{L('直系ラーメン二郎 情報', 'Jiro Log · Ramen Jiro guide')}</span></a>
    <nav class="site-nav" aria-label="{L('メイン', 'Main')}">{nav}</nav>
    {other_lang}
  </div>
</header>
<main id="main" class="wrap">
{body}
{ad_unit}
{share_bar(site, pg, full_title) if share else ""}
</main>
<footer class="site-foot">
  <div class="wrap">
    <p>{L(f'<strong>{e(name)}</strong> は直系ラーメン二郎の非公式ファンサイトです。ラーメン二郎各店とは関係ありません。',
           f'<strong>{e(name)}</strong> is an unofficial fan site about the Ramen Jiro shops. It is not affiliated with Ramen Jiro.')}</p>
    <p>{L('営業時間・価格は変わります。お出かけ前に各店の公式アカウントを確認してください。', 'Hours and prices change often. Check each shop’s official account before you go.')} {L('データ更新', 'Data updated')}: {e(site['_updated'])}</p>
    {f'<p data-noads-line hidden>{L("この端末では広告を出していません（", "Ads are turned off on this device (")}<a href="?noads=0">{L("元に戻す", "turn back on")}</a>{L("）", ")")}</p>' if ad_script else ""}
    <p class="views" data-views-line hidden>{L('あなたは <b data-visits>–</b> 人目の閲覧者です', 'You are visitor No. <b data-visits>–</b>')}</p>
    <p><a href="{p}report.html?page={e(urllib.parse.quote(pg.out))}">{L('誤りを報告', 'Report a mistake')}</a> · <a href="{p}about.html">{L('このサイトについて・情報源', 'About & sources')}</a> · <a href="{p}stores/closed.html">{L('閉店・移転した店', 'Closed shops')}</a> · <a href="{p}news.html">{L('ニュース', 'News')}</a>{L(f' · <a href="{p}privacy.html">プライバシーポリシー</a>', '')} · <a href="{e(other)}">{L('English', '日本語')}</a></p>
  </div>
</footer>
</body>
</html>
"""


# ---------------------------------------------------------------- 部品

def week_table(store):
    hours = store.get("hours") or {}
    closed = store.get("status") == "closed"
    if closed and not any(hours.get(k) for k in DAY_KEYS):
        return f'<p class="muted">{L("当時の営業時間の記録はありません", "No record of the former hours")}</p>'
    rows = []
    for k in DAY_KEYS:
        r = hours.get(k)
        cls = "off" if r == [] else ("unk" if r is None else "")
        day = DAY_EN[k] if LANG == "en" else DAY_JA[k]
        rows.append(f'<tr data-day="{k}" class="{cls}"><th scope="row">{day}</th><td>{e(fmt_ranges(r))}</td></tr>')
    static = " data-static" if closed else ""  # 閉店した店は「今日」を付けない
    return f'<table class="week" data-week="{e(store["id"])}"{static}><tbody>{"".join(rows)}</tbody></table>'


def map_urls(store, geo=None):
    """地図アプリで店を開く URL（Google マップ, Apple マップ）。app.js の mapsURL と同じ形。
    Apple マップは位置が分かればその点に店の名前でピンを立てる。"""
    google = "https://www.google.com/maps/search/?api=1&query=" + urllib.parse.quote(store["name"] + " " + (store.get("address") or ""))
    q = {"q": store["name"]}
    if geo and geo.get("lat"):
        q["ll"] = f'{geo["lat"]},{geo["lng"]}'
    else:
        q["address"] = store.get("address") or ""
    return google, "https://maps.apple.com/?" + urllib.parse.urlencode(q)


def map_link(store):
    """一覧の行の右下の「マップ」。ふだんは Google マップ。Apple の端末で前に Apple マップを選んだ人は app.js が Apple マップに替える"""
    if store.get("status") == "closed":
        return ""
    return (f'<a class="sc-map" href="{e(map_urls(store)[0])}" rel="noopener" target="_blank" data-maps="{e(store["id"])}">'
            f'{L("マップ", "Map")}</a>')


def store_card(store, p):
    st = store.get("status", "open")
    badge = "" if st == "open" else f'<span class="badge b-{st}">{label(STATUS_LABEL.get(st, (st, st)))}</span>'
    nick = sv(store, "nickname") or ""
    return f"""<li class="store-card" data-id="{e(store['id'])}">
  <a href="{p}stores/{e(store['id'])}.html">
    <span class="sc-line1"><span class="sc-name">{e(short_name(store))}</span><span class="sc-nick">{e(nick if LANG == 'ja' or nick != short_name(store) else '')}</span></span>
    <span class="sc-line2"><span class="sc-area">{e(area_label(area_of(store)))}</span>{badge}<span class="live-badge" data-live="{e(store['id'])}"></span><span class="sc-today" data-today="{e(store['id'])}">{e(store.get('hours_text') or '') if LANG == 'ja' else ''}</span><span class="sc-closed">{L('定休', 'Closed')}: {e(closed_days(store))}</span></span>
  </a>
  <span class="sc-visited" data-visited="{e(store['id'])}" hidden>{L('行った', 'Visited')}</span>
  {map_link(store)}
</li>"""


def link_list(items):
    return '<ul class="links">' + "".join(items) + "</ul>"


def new_badge(date, ctx):
    """60日以内の発信に NEW を付ける。"""
    try:
        recent = (ctx["today"] - dt.date.fromisoformat(date[:10])).days <= 60
    except (TypeError, ValueError):
        recent = False
    return ' <span class="tag tag-new">NEW</span>' if recent else ""


def video_block(v, ctx=None):
    vid = youtube_id(v.get("url"))
    title = e(v.get("title"))
    date = date_span(v.get("date")) + (new_badge(v.get("date"), ctx) if ctx else "")
    if not vid:
        return f'<li>{ext(v["url"], title)}{date}</li>'
    return f"""<li class="yt">
  <button class="yt-load" data-yt="{e(vid)}" aria-label="{L('動画を再生', 'Play video')}: {title}">
    <img src="https://i.ytimg.com/vi/{e(vid)}/mqdefault.jpg" alt="" loading="lazy" width="320" height="180">
    <span class="yt-play" aria-hidden="true">▶</span>
  </button>
  {ext(v['url'], title)}{ja_mark()}{date}
</li>"""


def post_block(post, ctx=None):
    plat = post.get("platform")
    name = "Instagram" if plat == "instagram" else "X"
    summary = post.get("summary") if LANG == "ja" else None
    sum_html = f'<span class="post-sum">{e(summary)}</span>' if summary else ""
    return f"""<li class="post" data-platform="{e(plat)}">
  {ext(post['url'], f'<span class="tag">{name}</span>{L("投稿を開く", "Open post")}')}{date_span(post.get('date'))}{new_badge(post.get('date'), ctx) if ctx else ''} {sum_html}
  <button class="embed-load" data-embed="{e(post['url'])}" data-platform="{e(plat)}">{L('ここに表示', 'Show here')}</button>
  <div class="embed-slot"></div>
</li>"""


def news_text(n, field):
    if LANG == "en":
        key = f"{n.get('date')}:{n.get('store_id')}:{n.get('type')}"
        t = (TR.get("news") or {}).get(key, {}).get(field)
        if t:
            return t
    return n.get(field)


def news_item(n, ctx, p):
    sid = n.get("store_id")
    link = f' <a href="{p}stores/{e(sid)}.html">{L("店舗ページ", "Shop page")}</a>' if sid in ctx["by_id"] else ""
    src = n.get("source") or {}
    src_html = (" " + ext(src["url"], f'{L("出典", "Source")}: {e(src.get("label") or host_label(src["url"]))}', "muted small")) if src.get("url") else ""
    return f"""<li class="news-item t-{e(n.get('type'))}">
  <span class="date">{e(n.get('date'))}</span><span class="tag">{e(label(NEWS_TYPE.get(n.get('type'), ('', ''))))}</span>
  <strong>{e(news_text(n, 'title'))}</strong>
  <p>{e(news_text(n, 'summary'))}{link}{src_html}</p>
</li>"""


def dm_store_chips(v, ctx, p):
    return "".join(f' <a class="chip" href="{p}stores/{e(sid)}.html">{e(short_name(ctx["by_id"][sid]))}</a>'
                   for sid in v.get("store_ids") or [] if sid in ctx["by_id"])


def store_link(sid, ctx, p, fallback=None):
    s = ctx["by_id"].get(sid)
    if s:
        return f'<a href="{p}stores/{e(sid)}.html">{e(short_name(s))}</a>'
    node = ctx["lineage"][0].get(sid) or {}
    return e(fallback or (node.get("name_en") if LANG == "en" else None) or node.get("name") or sid)


# ---------------------------------------------------------------- 閉店・系譜

def closed_summary(store, ctx, p):
    kind = label(CLOSED_TYPE.get(store.get("closed_type"), CLOSED_TYPE["close"]))
    when = store.get("closed")
    opened = store.get("opened")
    period = f"{e(opened)}{L('〜', '–')}{e(when)}" if opened and when else e(when or L("不明", "unknown"))
    succ = store.get("successor_id")
    succ_html = f" → {store_link(succ, ctx, p)}" if succ else ""
    note = sv(store, "closed_note")
    note_html = f'<span class="small">{e(note)}</span>' if note else ""
    head = L(f"{kind}しました", kind)
    return f'<strong>{head}</strong>{succ_html}<br><span class="small">{L("営業期間", "In business")}: {period}</span><br>{note_html}'


def former_block(store, ctx, p):
    """今の店のページに載せる、移転前の店舗の欄（旧店舗のページはここにまとめて 301 で転送している）。"""
    sid = store["id"]
    kind = label(CLOSED_TYPE.get(store.get("closed_type"), CLOSED_TYPE["move"]))
    opened, when = store.get("opened"), store.get("closed")
    period = f"{e(opened)}{L('〜', '–')}{e(when)}" if opened and when else e(when or L("不明", "unknown"))
    addr_en = tr_store(store).get("address") if LANG == "en" else None
    addr = (f'{e(addr_en)} <span class="muted" lang="ja">（{e(store.get("address") or "")}）</span>' if addr_en
            else f'<span{"" if LANG == "ja" else " lang=ja"}>{e(store.get("address") or L("住所未確認", "Address unknown"))}</span>')
    rows = [f'<tr><th scope="row">{L("店名", "Name")}</th><td>{e(full_name(store))}</td></tr>',
            f'<tr><th scope="row">{L("営業期間", "In business")}</th><td>{period}（{e(kind)}）</td></tr>',
            f'<tr><th scope="row">{L("住所", "Address")}</th><td>{addr}</td></tr>']
    prev = [x for x in ctx["stores"] if x.get("successor_id") == sid]
    if prev:
        rows.append(f'<tr><th scope="row">{L("前身", "Previously")}</th><td>' + L("・", ", ").join(store_link(x["id"], ctx, p) for x in prev) + "</td></tr>")
    note = sv(store, "closed_note")
    hours = ""
    if any((store.get("hours") or {}).values()):
        hours = f'<details class="more"><summary>{L("当時の営業時間", "Former hours")}</summary>{week_table(store)}</details>'
    srcs = "".join(f'<li>{ext(x["url"], e(x.get("label") or host_label(x["url"])))}{date_span(x.get("date"))}</li>'
                   for x in store.get("sources") or [] if x.get("url"))
    return (f'<section class="block former" id="former-{e(sid)}">'
            f'<h2>{L("移転前の店舗", "Former location")}: {e(short_name(store))}</h2>'
            f'<table class="week"><tbody>{"".join(rows)}</tbody></table>'
            + (f'<p class="small">{e(note)}</p>' if note else "") + hours
            + (f'<p class="muted small">{L("情報源", "Sources")}</p><ul class="links small">{srcs}</ul>' if srcs else "")
            + "</section>")


def closed_sorted(stores):
    return sorted([s for s in stores if s.get("status") == "closed"], key=lambda s: s.get("closed") or "", reverse=True)


def closed_rows(closed, ctx, p):
    rows = []
    for s in closed:
        kind = s.get("closed_type") or "close"
        succ = s.get("successor_id")
        note = sv(s, "closed_note")
        sub = e(city_of(s))
        if s.get("opened"):
            sub += f" · {L('営業', 'open')} {e(s['opened'])}{L('〜', '–')}"
        if note:
            sub += f" · {e(note)}"
        rows.append(f"""<li class="closed-item">
  <span class="date">{e(s.get('closed') or L('時期不明', 'date unknown'))}</span>
  <span class="tag t-{e(kind)}">{e(label(CLOSED_TYPE.get(kind, CLOSED_TYPE['close'])))}</span>
  <a class="ci-name" href="{p}stores/{e(s['id'])}.html">{e(short_name(s))}</a>
  {f'<span class="ci-succ">→ {store_link(succ, ctx, p)}</span>' if succ else ''}
  <span class="ci-sub">{sub}</span>
</li>""")
    return "".join(rows)


def closed_block(closed, ctx, p):
    closed = closed_sorted(closed)
    return f"""<section class="block closed-block">
  <div class="block-head"><h2>{L('閉店・移転した店', 'Closed & relocated shops')}</h2><span class="small muted">{len(closed)}{L('店', '')}</span></div>
  <ol class="closed-list">{closed_rows(closed, ctx, p) or f'<li class="muted">{L("まだ記録がありません", "None recorded yet")}</li>'}</ol>
</section>"""


def pretty_href(url):
    """サイト内リンクを Cloudflare Pages の URL の形にする（index.html と .html を外す）。転送を挟まないため。"""
    if re.match(r"^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|//|#)", url):
        return url
    path, tail = re.match(r"^([^?#]*)(.*)$", url).groups()
    m = re.search(r"(^|/)stores/([^/]+)\.html$", path)
    if m and m.group(2) in MERGED:   # 移転前の店へのリンクは、今の店のページの「移転前の店舗」の欄へ
        old = m.group(2)
        path = path[: m.start(2)] + MERGED[old] + ".html"
        tail = tail.split("#")[0] + f"#former-{old}"
    if path.endswith("index.html"):
        path = path[: -len("index.html")] or "./"
    elif path.endswith(".html"):
        path = path[:-5]
    return path + tail


def prettify_links(html_text):
    return re.sub(r'(<a\b[^>]*?\shref=")([^"]*)(")', lambda m: m.group(1) + pretty_href(m.group(2)) + m.group(3), html_text)


class AbsPage:
    """404 ページ用。どの深さの URL で出ても崩れないよう、サイトの根からの絶対パスを使う。"""

    def __init__(self):
        self.path = "404.html"
        self.p = "/" if LANG == "ja" else "/en/"
        self.a = "/"
        self.out = "404.html" if LANG == "ja" else "en/404.html"
        self.other = "/en/" if LANG == "ja" else "/"


def page_404(site, stores, ctx):
    pg = AbsPage()
    p = pg.p
    body = f"""
<h1 class="page-title">{L('ページが見つかりません', 'Page not found')}</h1>
<p>{L('お探しのページは見つかりませんでした。URL が変わったか、ページがなくなった可能性があります。', 'We could not find that page. It may have moved or no longer exists.')}</p>
<div class="actions">
  <a class="btn btn-primary" href="{p}index.html">{L('トップへ', 'Home')}</a>
  <a class="btn" href="{p}stores/index.html">{L('店舗一覧', 'All shops')}</a>
  <a class="btn" href="{p}map.html">{L('地図で探す', 'Map')}</a>
</div>"""
    html_text = layout(dict(site, base_url=""), pg, title=L("ページが見つかりません", "Page not found"), body=body, page="", share=False)
    return html_text.replace('<meta name="viewport"', '<meta name="robots" content="noindex">\n<meta name="viewport"', 1)


def lineage_index(lin, stores):
    nodes = {n["id"]: n for n in lin.get("nodes", [])}
    order = {s["id"]: i for i, s in enumerate(stores)}
    children = {}
    for n in nodes.values():
        if n.get("parent") in nodes and n["id"] != n.get("parent"):
            children.setdefault(n["parent"], []).append(n)
    for kids in children.values():
        kids.sort(key=lambda n: (order.get(n["id"], 999), n["id"]))
    return nodes, children


def lineage_chain(sid, nodes):
    chain, seen = [], set()
    cur = nodes.get(sid)
    while cur and cur["id"] not in seen:
        seen.add(cur["id"])
        chain.append(cur)
        cur = nodes.get(cur.get("parent"))
    return list(reversed(chain))


def node_name(n, ctx):
    s = ctx["by_id"].get(n["id"])
    if s:
        return short_name(s)
    if LANG == "en":
        return (TR.get("lineage") or {}).get(n["id"], {}).get("name") or n.get("name") or n["id"]
    return n.get("name") or n["id"]


def node_note(n):
    if LANG == "en":
        return (TR.get("lineage") or {}).get(n["id"], {}).get("note")
    return n.get("note")


def lineage_section(sid, ctx, p):
    nodes, children = ctx["lineage"]
    node = nodes.get(sid)
    if not node:
        return ""
    kids = children.get(sid, [])
    parts = []
    if sid == "mita":
        parts.append(f"<p>{L('すべての直系の本家です。', 'The original shop that every Ramen Jiro branch traces back to.')}</p>")
    elif node.get("parent") in nodes:
        chain = lineage_chain(sid, nodes)
        path = " › ".join(f"<strong>{e(node_name(n, ctx))}</strong>" if n["id"] == sid else store_link(n["id"], ctx, p, node_name(n, ctx))
                          for n in chain)
        conf = "" if node.get("confidence") == "high" else f' <span class="conf-low">{L("要出典", "weakly sourced")}</span>'
        parts.append(f'<p class="lineage-path">{path}{conf}</p>')
        also = node.get("also_trained_at") or []
        if also:
            parts.append(f'<p class="small">{L("ほかの修業先", "Also trained at")}: ' + ", ".join(store_link(x, ctx, p) for x in also) + "</p>")
    else:
        parts.append(f'<p class="muted">{L("修業先は確認できていません。", "We could not confirm where the owner trained.")}</p>')
    note = node_note(node)
    if note:
        parts.append(f'<p class="small">{e(note)}</p>')
    if kids:
        parts.append(f'<p class="small"><strong>{L(f"この店で修業した店（{len(kids)}）", f"Shops whose owners trained here ({len(kids)})")}:</strong></p><div class="chips">' +
                     "".join(f'<span class="chip">{store_link(k["id"], ctx, p, node_name(k, ctx))}</span>' for k in kids) + "</div>")
    srcs = [x for x in node.get("sources") or [] if x.get("url")]
    if srcs:
        parts.append(f'<p class="muted small">{L("出典", "Sources")}: ' + " · ".join(ext(x["url"], e(x.get("label") or host_label(x["url"]))) for x in srcs) + "</p>")
    parts.append(f'<p class="small"><a href="{p}lineage.html#n-{e(sid)}">{L("樹形図で見る", "See the family tree")} →</a></p>')
    return f'<section class="block"><h2>{L("系譜", "Lineage")}</h2>{"".join(parts)}</section>'


def descendants(nid, children):
    return sum(1 + descendants(k["id"], children) for k in children.get(nid, []))


def tree_node(n, ctx, p):
    nid = n["id"]
    s = ctx["by_id"].get(nid)
    status = (s or n).get("status") or "open"
    cls = ["node", f"conf-{n.get('confidence') or 'unknown'}"]
    if status == "closed":
        cls.append("is-closed")
    name = e(node_name(n, ctx))
    link = f'<a href="{p}stores/{e(nid)}.html">{name}</a>' if s else name
    year = (n.get("opened") or (s or {}).get("opened") or "")[:4]
    meta = [e(year)] if year else []
    if status == "closed":
        kind = (s or {}).get("closed_type") or ("move" if (s or n).get("successor_id") else "close")
        meta.append(label(CLOSED_TYPE.get(kind, CLOSED_TYPE["close"])))
    elif status == "upcoming":
        meta.append(label(STATUS_LABEL["upcoming"]))
    meta_html = f'<span class="n-meta">{" · ".join(meta)}</span>' if meta else ""
    q = f'<span class="n-q" title="{L("出典が少ない", "weakly sourced")}">?</span>' if n.get("confidence") == "low" else ""
    return f'<span class="{" ".join(cls)}" title="{e(node_note(n) or "")}">{link}{q}{meta_html}</span>'


def tree_html(n, ctx, p, depth=0):
    _, children = ctx["lineage"]
    kids = children.get(n["id"], [])
    branches = [k for k in kids if children.get(k["id"])]
    leaves = [k for k in kids if not children.get(k["id"])]
    inner = "".join(tree_html(k, ctx, p, depth + 1) for k in branches)
    if leaves:
        lab = f'<span class="leaves-label">{L("ほかに直接修業した店", "Other shops trained here directly")}</span>' if branches else ""
        inner += f'<li class="leaves">{lab}' + "".join(f'<span id="n-{e(k["id"])}">{tree_node(k, ctx, p)}</span>' for k in leaves) + "</li>"
    sub = f"<ul>{inner}</ul>" if inner else ""
    count = descendants(n["id"], children)
    cnt = f'<span class="n-count">{count}{L("店", " shops")}</span>' if count and depth > 0 else ""
    return f'<li id="n-{e(n["id"])}">{tree_node(n, ctx, p)}{cnt}{sub}</li>'


# ---------------------------------------------------------------- ページ

def store_tips(sid, ctx):
    """直系二郎大好きマンが話している、その店ならではのコツ（3店以下に関するものだけ。連食ルートの話は除く）。"""
    tips = (ctx["daisukiman"].get("tips") or [])
    en = ((TR.get("daisukiman") or {}).get("tips") or []) if LANG == "en" else []
    out = []
    for i, t in enumerate(tips):
        ids = t.get("store_ids") or []
        if sid in ids and len(ids) <= 3:
            text = en[i]["text"] if LANG == "en" and i < len(en) and en[i].get("text") else t["text"]
            out.append((text, t.get("source")))
    return out


NOODLE_RE = re.compile(r"(麺|量).*?\d+(?:〜\d+)?\s*g|\d+(?:〜\d+)?\s*g.*?(麺|量)")


def split_noodle(store):
    """features から麺量の目安（グラム数の書いてあるもの）を1つ取り出す → (麺量の文, 残りの features)。書き出し中の言語で。"""
    ja = store.get("features") or []
    en = (tr_store(store).get("features") or []) if LANG == "en" else []
    noodle, rest = None, []
    for i, item in enumerate(ja):
        if expired(item):
            continue
        t_ja = item.get("text") if isinstance(item, dict) else item
        t = t_ja
        if LANG == "en" and i < len(en):
            x = en[i]
            t = x.get("text") if isinstance(x, dict) else x
        if noodle is None and NOODLE_RE.search(t_ja or ""):
            noodle = t
        else:
            rest.append(t)
    return noodle, rest


def days_off_links(store, p):
    """定休日（曜日・祝日）に行ける店の一覧へのリンク。"""
    h = store.get("hours") or {}
    links = [f'<a href="{p}lists/{DAY_SLUG[d]}.html">{e(L(DAY_FULL[d][0] + "に営業している店", "open on " + DAY_FULL[d][1] + "s"))}</a>'
             for d in WEEK if h.get(d) == []]
    if h.get("holiday") is None or h.get("holiday") == []:
        links.append(f'<a href="{p}lists/holiday.html">{L("祝日に営業している店", "open on public holidays")}</a>')
    if not links or not any(h.get(d) for d in WEEK):
        return ""
    return f'<p class="small">{L("休みの日に行くなら", "When this shop is closed")}: {" · ".join(links)}</p>'


def near_block(sid, ctx, p):
    near = ctx["near"].get(sid) or []
    close = [x for x in near if x[1] <= 30]
    near = close if len(close) >= 3 else near[:3]
    if not near:
        return ""
    items = "".join(f'<li><a class="chip chip-link" href="{p}stores/{e(n)}.html">{e(short_name(ctx["by_id"][n]))} '
                    f'<b>{L("約", "")}{km:.1f}km</b> <span class="live-badge" data-live="{e(n)}"></span></a></li>' if km < 10 else
                    f'<li><a class="chip chip-link" href="{p}stores/{e(n)}.html">{e(short_name(ctx["by_id"][n]))} '
                    f'<b>{L("約", "")}{km:.0f}km</b> <span class="live-badge" data-live="{e(n)}"></span></a></li>' for n, km in near)
    return (f'<section class="block" id="near"><h2>{L("近くの直系ラーメン二郎", "Nearby Ramen Jiro shops")}</h2><ul class="chips">{items}</ul>'
            f'<p class="small"><a href="{p}map.html">{L("地図で探す", "See the map")}</a></p></section>')


def nearest(stores, geo, k=5):
    """各店から近い営業中の直系 k 店（直線距離）。"""
    import math
    def km(a, b):
        r = math.pi / 180
        x = math.sin((b["lat"] - a["lat"]) * r / 2) ** 2 + math.cos(a["lat"] * r) * math.cos(b["lat"] * r) * math.sin((b["lng"] - a["lng"]) * r / 2) ** 2
        return 2 * 6371 * math.asin(math.sqrt(x))
    cands = [s["id"] for s in stores if s.get("status") in ("open", "temporarily_closed") and geo.get(s["id"], {}).get("lat")]
    out = {}
    for s in stores:
        g = geo.get(s["id"]) or {}
        if not g.get("lat"):
            continue
        ds = sorted((km(g, geo[c]), c) for c in cands if c != s["id"])
        out[s["id"]] = [(c, d) for d, c in ds[:k]]
    return out


def search_alias(store):
    """ファンが検索で使う呼び名。地名の通称は「〇〇二郎」（三田 → 三田二郎）、スモジのような呼び名はそのまま。"""
    nick = store.get("nickname") or ""
    if not nick:
        return ""
    if nick.endswith("二郎") or re.fullmatch(r"[ァ-ヶー]+", nick):
        return nick
    return nick + "二郎"


def hours_summary(hours):
    """曜日ごとの営業時間を「月〜金 11:00〜14:30、土 11:00〜15:00」の形にまとめる（休みの曜日は除く）。"""
    lab = DAY_EN if LANG == "en" else DAY_JA
    groups = []
    for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]:
        r = (hours or {}).get(d)
        if not r:
            groups.append(None)
        elif groups and groups[-1] and groups[-1][2] == r:
            groups[-1][1] = d
        else:
            groups.append([d, d, r])
    parts = [f"{lab[a] if a == b else lab[a] + L('〜', '–') + lab[b]} {fmt_ranges(r)}" for a, b, r in (g for g in groups if g)]
    return L("、", "; ").join(parts)


def main_price(store):
    mains = [m for m in live_menu(store) if isinstance(m.get("price"), int) and menu_kind(m["name"], m["price"]) == "main"]
    small = [m for m in mains if m["name"].startswith("小") or "小ラーメン" in m["name"]]
    return (small or mains or [None])[0]


MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]


def date_text(d):
    """"1968" → 1968年 / 1968、"2003-12" → 2003年12月 / December 2003、"2025-03-02" → 2025年3月2日 / March 2, 2025"""
    parts = [int(x) for x in str(d).split("-") if x.isdigit()]
    if len(parts) == 3:
        return L(f"{parts[0]}年{parts[1]}月{parts[2]}日", f"{MONTHS_EN[parts[1] - 1]} {parts[2]}, {parts[0]}")
    if len(parts) == 2:
        return L(f"{parts[0]}年{parts[1]}月", f"{MONTHS_EN[parts[1] - 1]} {parts[0]}")
    return L(f"{parts[0]}年", f"{parts[0]}") if parts else str(d)


def store_intro(store, ctx):
    """店の紹介文（データから自動で作る）。検索結果の説明文にも使う。"""
    st = store.get("status", "open")
    name, city, opened = full_name(store), city_of(store), store.get("opened")
    alias = search_alias(store) if LANG == "ja" else ""
    who = f"{name}（{alias}）" if alias else name
    if st == "upcoming":
        return L(f"{who}は、{city}に開店予定の直系ラーメン二郎の店です。開店日や営業時間は分かりしだい載せます。",
                 f"{name} is an upcoming official Ramen Jiro shop in {city}. Opening date and hours will be added once announced.")
    if st == "closed":
        kind = store.get("closed_type") or "close"
        when = store.get("closed")
        succ = ctx["by_id"].get(store.get("successor_id"))
        ja = f"{who}は、{city}にあった直系ラーメン二郎の店です。" + (f"{date_text(opened)}に開店し、" if opened else "")
        ja += f"{date_text(when)}に{ {'move': '移転', 'rename': '店名を変更'}.get(kind, '閉店') }しました。" if when else ""
        ja += f"移転先は{short_name(succ)}です。" if succ and LANG == "ja" else ""
        en = f"{name} was an official Ramen Jiro shop in {city}." + (f" Opened {date_text(opened)}." if opened else "")
        en += f" {({'move': 'Moved', 'rename': 'Renamed'}).get(kind, 'Closed')} {date_text(when)}." if when else ""
        en += f" It continues as {short_name(succ)}." if succ and LANG == "en" else ""
        return L(ja, en)
    summary = hours_summary(store.get("hours"))
    access = ((sv(store, "access") or [None])[0] or "").rstrip("。. ")
    price = main_price(store)
    since = L("創業", "Founded in") if store["id"] == "mita" else L("開店", "Opened in")
    paused = st == "temporarily_closed"
    if LANG == "ja":
        t = f"{who}は、{city}にある直系ラーメン二郎の店です。" + (f"{date_text(opened)}{since}。" if opened else "")
        t += "現在は一時休業中です。" if paused else ""
        t += f"営業時間の目安は{summary}、" if summary and not paused else ""
        t += (f"定休日は{closed_days(store)}。" if not paused else "") + (f"アクセスは{access}。" if access else "")
        if price:
            t += f"{price['name']}は{price['price']:,}円" + (f"（{store['menu_checked']}時点）" if store.get("menu_checked") else "") + "。"
        return t
    t = f"{name} is an official Ramen Jiro shop in {city}." + (f" {since} {date_text(opened)}." if opened else "")
    t += " Currently closed temporarily." if paused else ""
    t += f" Hours (approx.): {summary}." if summary and not paused else ""
    t += (f" Closed: {closed_days(store)}." if not paused else "") + (f" Access: {access}." if access else "")
    if price:
        t += f" {menu_name(store, price)}: ¥{price['price']:,}" + (f" (as of {store['menu_checked']})" if store.get("menu_checked") else "") + "."
    return t


def clip(text, n):
    return text if len(text) <= n else text[: n - 1].rstrip("、。,. ") + "…"


def page_store(site, store, ctx):
    pg = Page(f"stores/{store['id']}.html")
    p = pg.p
    sid = store["id"]
    intro = store_intro(store, ctx)
    st = store.get("status", "open")
    name = short_name(store)
    nick = sv(store, "nickname")
    opened_label = L("創業", "Founded") if sid == "mita" else L("開店", "Opened")
    alias_ja = search_alias(store)
    meta = [(f"通称「{e(alias_ja)}」" if alias_ja else "") if LANG == "ja" else (f"a.k.a. “{e(nick)}”" if nick and nick != name else ""),
            e(city_of(store)), f"{opened_label} {e(store['opened'])}" if store.get("opened") else ""]
    meta = " · ".join(m for m in meta if m)

    status_note = ""
    if st == "closed":
        status_note = f'<div class="status-note b-closed">{closed_summary(store, ctx, p)}</div>'
    elif st != "open":
        status_note = f'<p class="status-note b-{st}">{label(STATUS_LABEL[st])}: {L("最新情報は公式アカウントで確認してください。", "check the official account for the latest.")}</p>'
    formers = []   # このページにまとめた移転前の店舗
    # 店名の下の段落は、全店で「通称・場所」と「営業状況」の2つにそろえる。前身や（英語版の）日本語の店名は、同じ段落の中で改行する。
    # AdSense の除外エリア（営業時間より上に自動広告を入れない）が「レイアウトが似たページ」に効くため（2026-12-18）
    former_lines = ""
    for x in ctx["stores"]:
        if x.get("successor_id") == sid:
            kind = label(CLOSED_TYPE.get(x.get("closed_type"), CLOSED_TYPE["move"]))
            href = f'#former-{e(x["id"])}' if x["id"] in MERGED else f'{p}stores/{e(x["id"])}.html'
            line = f'{L("前身", "Previously")}: <a href="{href}">{e(short_name(x))}</a>（{e(x.get("closed") or "")} {e(kind)}）'
            if st == "closed":
                status_note += f'<p class="small">{line}</p>'
            else:
                former_lines += f'<span class="meta-line small">{line}</span>'
            if x["id"] in MERGED:
                formers.append(x)
    formers.sort(key=lambda x: x.get("closed") or "", reverse=True)
    former_html = "".join(former_block(x, ctx, p) for x in formers)

    geo = ctx["geo"].get(sid) or {}
    if st == "closed" and not re.search(r"[0-9０-９]", store.get("address") or ""):
        geo = {}  # 番地まで分からない旧店舗は地図を出さない（市役所などに立ってしまうため）
    maps, apple = map_urls(store, geo)  # Apple マップは iPhone・iPad・Mac だけに出す（store.js）

    access = "".join(f"<li>{e(x)}</li>" for x in sv(store, "access") or [])
    notes = "".join(f"<li>{e(x)}</li>" for x in live_list(store, "hours_notes"))

    menu = live_menu(store)
    menu_html = f"<p class=muted>{L('情報なし', 'No information')}</p>"
    if menu:
        rows = "".join(f"<tr><th scope=row>{e(menu_name(store, m))}{menu_note(store, m)}</th>"
                       f"<td>{yen(m.get('price'))}{'〜' if m.get('price_from') else ''}</td></tr>" for m in menu)
        checked = f'<p class="muted small">{L("価格の確認時期", "Prices checked")}: {e(store["menu_checked"])}</p>' if store.get("menu_checked") else ""
        menu_html = f'<table class="menu"><tbody>{rows}</tbody></table>{checked}'
    noodle, feats = split_noodle(store)
    nd = store.get("noodle") or {}
    if nd.get("text"):   # 麺量の目安（出典つき）。features のグラム数の記述は重ねて出さない
        src = nd.get("source") or {}
        cite = ""
        if src.get("url"):
            name_en = "Ramen Scene" if "ramen-scene.com" in src["url"] else host_label(src["url"])
            cite = L(f' <span class="muted">出典: {ext(src["url"], e(src.get("label") or host_label(src["url"])))}</span>',
                     f' <span class="muted">(source: {ext(src["url"], e(name_en))}, {e((src.get("date") or "")[:7])})</span>')
        menu_html += f'<p class="small"><strong>{L("麺量の目安", "Noodle portion")}:</strong> {e(sv(store, "noodle") if LANG == "en" and tr_store(store).get("noodle") else nd["text"])}{cite}</p>'
    elif noodle:
        menu_html += f'<p class="small"><strong>{L("麺量の目安", "Noodle portion")}:</strong> {e(noodle)}</p>'
    menu_html += nabe_line(store, p)

    rules = live_list(store, "rules")
    common = f'<a href="{p}guide.html">{L("はじめての二郎", "How to order")}</a>'
    rules_html = ("<ul class=rules>" + "".join(f"<li>{e(r)}</li>" for r in rules) + "</ul>"
                  + f'<p class="muted small">{L("代表待ちの禁止など、どの店でも共通のマナーは", "Manners common to every shop (no saving places in line, etc.) are in ")}{common}{L("へ。", ".")}</p>'
                  if rules else
                  f'<p class=muted>{L("特記事項なし。どの店でも共通の流れとマナーは", "Nothing specific to this shop. For the usual routine and manners, see ")}{common}{L("へ。", ".")}</p>')
    feats_html = "".join(f'<span class="chip">{e(f)}</span>' for f in feats)

    sns = store.get("sns") or {}
    sns_items = []
    if sns.get("x"):
        note = f' <span class="muted small">（{e(sns["x_note"])}）</span>' if sns.get("x_note") and LANG == "ja" else ""
        sns_items.append(f'<li>{ext(sns["x"], "<span class=tag>X</span>" + e(sns["x"].rstrip("/").split("/")[-1]))}{note}</li>')
    if sns.get("instagram"):
        sns_items.append(f'<li>{ext(sns["instagram"], "<span class=tag>Instagram</span>" + e(sns["instagram"].rstrip("/").split("/")[-1]))}</li>')
    if sns.get("web"):
        sns_items.append(f'<li>{ext(sns["web"], "<span class=tag>Web</span>" + e(host_label(sns["web"])))}</li>')
    sns_html = link_list(sns_items) if sns_items else ""

    rs = [x for x in ctx["articles"] if x.get("store_id") == sid or sid in (x.get("covers_store_ids") or [])]
    rs.sort(key=lambda x: x.get("date") or "", reverse=True)
    rs_items = [f'<li>{ext(x["url"], L("ラーメンシーン", "Ramen Scene") + e(x["title"]))}{ja_mark()}{date_span(x.get("date"))}</li>' for x in rs]

    dm = ctx["daisukiman"]
    # 直系二郎大好きマンの発信は新しいものを優先して見せる
    vids = sorted((v for v in ctx["videos"] if sid in (v.get("store_ids") or [])), key=lambda v: v.get("date") or "", reverse=True)
    posts = sorted((x for x in dm.get("posts", []) if sid in (x.get("store_ids") or [])), key=lambda x: x.get("date") or "", reverse=True)
    q = store.get("nickname") or re.sub(r"^ラーメン二郎\s*", "", store["name"]).replace("店", "")
    dm_x = ((dm.get("profile") or {}).get("links") or {}).get("x") or "https://x.com/delicious2626"
    dm_x = dm_x.rstrip("/").split("/")[-1]
    dm_parts = []
    tips = store_tips(sid, ctx)
    if tips:
        dm_parts.append(f'<h3>{L("この店のコツ", "Tips for this shop")}</h3><ul class="tips">' + "".join(
            f'<li>{e(text)}{src_link(src)}</li>' for text, src in tips) + "</ul>")
    if vids:
        more = (f'<details class="more"><summary>{L(f"以前の動画（{len(vids) - 4}本）", f"Older videos ({len(vids) - 4})")}</summary><ul class="videos">' +
                "".join(video_block(v, ctx) for v in vids[4:]) + "</ul></details>") if len(vids) > 4 else ""
        dm_parts.append(f'<h3>{L("動画", "Videos")}</h3><ul class="videos">' + "".join(video_block(v, ctx) for v in vids[:4]) + "</ul>" + more)
    if posts:
        more = (f'<details class="more"><summary>{L(f"以前の投稿（{len(posts) - 3}件）", f"Older posts ({len(posts) - 3})")}</summary><ul class="posts">' +
                "".join(post_block(x, ctx) for x in posts[3:]) + "</ul></details>") if len(posts) > 3 else ""
        dm_parts.append(f'<h3>{L("投稿", "Posts")}</h3><ul class="posts">' + "".join(post_block(x, ctx) for x in posts[:3]) + "</ul>" + more)
    if not vids and not posts:
        dm_parts.append(f'<p class="muted">{L("この店の動画・投稿はまだ収録していません", "No videos or posts indexed for this shop yet")}</p>')
    dm_parts.append(f'<p class="small">{ext(x_search_url(f"from:{dm_x} {q}"), L(f"X で「{e(q)}」の投稿を検索", f"Search their X posts about this shop"))}</p>')

    su_v = sorted((v for v in ctx.get("susuru", []) if sid in (v.get("store_ids") or [])), key=lambda v: v.get("date") or "", reverse=True)
    # みんなの一杯: 二郎ログで記録を公開している人の、この店の新しい記録（profile.js が /api/feed?store= から読む。閉店・開店前の店は出さない）
    bowls_html = "" if st in ("closed", "upcoming") or not site.get("api_base") else (
        f'<section class="block" id="bowls" data-store-feed="{e(sid)}">'
        f'<h2>{L(f"{name}のみんなの一杯", "Recent bowls here")}</h2>'
        f'<p class="small muted">{L("二郎ログで記録を公開している人の、この店での新しい記録です。", "The latest public logs at this shop from Jiro Log users.")}</p>'
        f'<ol class="timeline" data-store-feed-list></ol>'
        f'<p class="actions"><a class="btn btn-primary" href="{p}log.html?store={e(sid)}">{L("この店を記録する", "Log a visit")}</a>'
        f'<a class="btn" href="{p}feed.html">{L("ひろばを見る", "See everyone’s bowls")}</a></p></section>')
    su_html = ""
    if su_v:
        more = (f'<details class="more"><summary>{L(f"以前の回（{len(su_v) - 3}本）", f"Older episodes ({len(su_v) - 3})")}</summary><ul class="videos">' +
                "".join(video_block(v, ctx) for v in su_v[3:]) + "</ul></details>") if len(su_v) > 3 else ""
        su_html = (f'<section class="block" id="videos"><h2>{L("SUSURU TV. の動画", "SUSURU TV. videos")}</h2>'
                   f'<ul class="videos">{"".join(video_block(v, ctx) for v in su_v[:3])}</ul>{more}'
                   f'<p class="small">{ext(ctx["susuru_channel"], L("SUSURU TV. のチャンネル", "SUSURU TV. channel"))}</p></section>')

    near_html = near_block(sid, ctx, p)
    news = [n for n in ctx["news"] if n.get("store_id") == sid]
    news_html = (f'<section class="block"><h2>{L("この店のニュース", "News")}</h2><ul class="news-list">' +
                 "".join(news_item(n, ctx, p) for n in news) + "</ul></section>") if news else ""

    rs_urls = {x["url"].rstrip("/") for x in rs}
    src_html = "".join(rs_items) + "".join(f'<li>{ext(x["url"], e(x.get("label") or host_label(x["url"])))}{date_span(x.get("date"))}</li>'
                       for x in store.get("sources") or [] if x.get("url") and x["url"].rstrip("/") not in rs_urls)
    conflicts = sv(store, "conflicts") or []
    conf_html = ""
    if conflicts and (LANG == "ja" or tr_store(store).get("conflicts")):
        conf_html = (f'<details class="conflicts"><summary>{L("情報源によって食い違う点", "Where sources disagree")}（{len(conflicts)}）</summary><ul>' +
                     "".join(f"<li>{e(c)}</li>" for c in conflicts) + "</ul></details>")

    if st == "closed":
        crumb_tail = f'<a href="{p}stores/closed.html">{L("閉店・移転した店", "Closed shops")}</a>'
    else:
        a = area_of(store)
        crumb_tail = f'<a href="{e(area_href(a, p, ctx))}">{e(area_label(a))}</a>'   # エリアのページがあればそこへ'

    addr_en = tr_store(store).get("address") if LANG == "en" else None
    addr_html = f'<p class="addr">{e(addr_en)}</p><p class="small muted" lang="ja">{e(store.get("address") or "")}</p>' if addr_en else \
        f'<p class="addr"{"" if LANG == "ja" else " lang=ja"}>{e(store.get("address") or L("住所未確認", "Address unknown"))}</p>'

    body = f"""
<nav class="crumb" aria-label="{L('パンくず', 'Breadcrumb')}"><a href="{p}index.html">{L('ホーム', 'Home')}</a> › <a href="{p}stores/index.html">{L('店舗', 'Shops')}</a> › {crumb_tail}</nav>
<article class="store" data-store-page="{e(sid)}">
  <header class="store-head">
    <h1 class="signboard"><span class="sb-ramen">{L('ラーメン', 'Ramen')}</span><span class="sb-jiro">{L('二郎', ' Jiro')}</span> <span class="sb-shop">{e(name)}</span></h1>
    <p class="store-meta">{'' if LANG == 'ja' else f'<span class="meta-name small" lang="ja">{e(store["name"])}</span>'}{meta}{former_lines}</p>
    {status_note}
    {'' if st == 'closed' else f'<p class="live-line" data-live-line="{e(sid)}">{L("営業状況を計算中…", "Checking hours…")}</p>'}
    <div class="actions">
      {'' if st == 'closed' else f'<a class="btn btn-primary" href="{p}log.html?store={e(sid)}">{L("この店をログに記録", "Log a visit")}</a>'}
      {ext(maps, L('地図アプリで開く', 'Open in Google Maps'), 'btn')}
      <span class="visited-pill" data-visited-pill="{e(sid)}" hidden></span>
    </div>
  </header>

  <nav class="store-tabs" aria-label="{L('このページの項目', 'On this page')}" data-store-tabs>
    <a href="#hours">{L('営業時間', 'Hours')}</a><a href="#access">{L('アクセス', 'Access')}</a><a href="#menu">{L('メニュー', 'Menu')}</a><a href="#rules">{L('ルール', 'Rules')}</a><a href="#latest">{L('最新情報', 'Latest')}</a>{'' if not bowls_html else f'<a href="#bowls">{L("みんなの一杯", "Bowls")}</a>'}{f'<a href="#videos">{L("動画", "Videos")}</a>' if su_html else ''}{f'<a href="#near">{L("近くの店", "Nearby")}</a>' if near_html else ''}
  </nav>

  {season_box(store, ctx, p)}

  <div class="grid-2">
    <section class="block" id="hours">
      <h2>{L('当時の営業時間', 'Former hours') if st == 'closed' else L(f'{name}の営業時間', 'Hours')} <span class="muted small">{L('目安', 'approx.')}</span></h2>
      {week_table(store)}
      {'' if st == 'closed' else f"<p class=small><strong>{L('定休日', 'Closed')}:</strong> {e(closed_days(store))}</p>"}
      {'' if st == 'closed' else days_off_links(store, p)}
      {f'<ul class="notes small">{notes}</ul>' if notes else ''}
    </section>
    <section class="block" id="access">
      <h2>{L(f'{name}の場所・アクセス', 'Location & access')}</h2>
      {addr_html}
      {f'<ul class="access small">{access}</ul>' if access else ''}
      {f'<div class="mini-map" data-lat="{geo["lat"]}" data-lng="{geo["lng"]}" data-name="{e(name)}"></div>' if geo.get('lat') else ''}
      <p class="actions map-open"><a class="btn btn-small" href="{e(maps)}" rel="noopener" target="_blank" data-maps-pick="google">{L('Google マップで開く', 'Open in Google Maps')}</a><a class="btn btn-small" href="{e(apple)}" rel="noopener" target="_blank" data-apple-maps data-maps-pick="apple" hidden>{L('Apple マップで開く', 'Open in Apple Maps')}</a></p>
    </section>
    <section class="block" id="menu">
      <h2>{L(f'{name}のメニュー・値段', 'Menu & prices')}</h2>
      {menu_html}
    </section>
    <section class="block" id="rules">
      <h2>{L(f'{name}のルール', 'House rules')}{L(' <span class="muted small">この店ならでは</span>', '')}</h2>
      {rules_html}
      {f'<div class="chips">{feats_html}</div>' if feats_html else ''}
    </section>
  </div>

  <!--ad-->
  <section class="block dm-block" id="latest">
    <h2>{L('直系二郎大好きマンの最新情報', 'Latest from Chokkei Jiro Daisuki Man')}</h2>
    {''.join(dm_parts)}
  </section>

  {bowls_html}

  {su_html}

  {near_html}

  {lineage_section(sid, ctx, p)}

  {former_html}

  {f'<section class="block"><h2>{L("公式アカウント", "Official accounts")}</h2>{sns_html}</section>' if sns_html else ''}

  {news_html}

  <section class="block sources">
    <h2>{L('情報源', 'Sources')}</h2>
    <ul class="links small">{src_html}</ul>
    {conf_html}
    <p class="muted small">{L('最終確認', 'Last checked')}: {e(store.get('checked') or '—')}</p>
    <p class="small"><a class="btn btn-small" href="{p}report.html?store={e(sid)}&amp;page={e(urllib.parse.quote(pg.out))}">{L('この店の情報の誤りを報告', 'Report a mistake on this page')}</a></p>
  </section>
</article>"""
    # 小さな地図の Leaflet は、store.js が地図に近づいてから読む（店のページの表示を待たせない）
    head_extra, scripts = "", ["assets/store.js"] + (["assets/profile.js"] if bowls_html else [])
    alias = search_alias(store)
    if st == "closed":
        kind = CLOSED_TYPE.get(store.get("closed_type"), CLOSED_TYPE["close"])
        year = (store.get("closed") or "")[:4]
        # 通称（新橋二郎など）を付ける。店名がかっこで終わる店（「高田馬場店（旧店舗）」）や「赤羽（初代）二郎」のような呼び名には付けない
        head = store["name"] + (f"（{alias}）" if store["name"].startswith("ラーメン二郎") and alias and "（" not in alias + store["name"] else "")
        when_ja = f"{year}年{kind[0]}" if year else kind[0]
        when_en = f"{kind[1].lower()} {year}".strip()
        fn = full_name(store)
        title = L(head + ("" if head.endswith("）") else " ") + when_ja,
                  f"{fn[:-1]}, {when_en})" if fn.endswith(")") else f"{fn} ({when_en})")
    elif st == "upcoming":
        title = L(f"ラーメン二郎 {name}（開店予定）", f"Ramen Jiro {name} (coming soon)")
    else:
        title = L(f"ラーメン二郎 {name}（{alias}）営業時間・定休日・メニュー" if alias else f"ラーメン二郎 {name} 営業時間・定休日・メニュー",
                  f"Ramen Jiro {name}: hours, closing days and menu")
    head_extra += store_jsonld(site, store, pg, geo) + breadcrumb_jsonld(site, store, ctx)
    desc = clip(intro, L(120, 160))
    og = f"assets/og/stores/{sid}.png" if (STATIC / "og" / "stores" / f"{sid}.png").exists() else None
    return pg, layout(site, pg, title=title, body=body, page="stores", description=desc, scripts=scripts, head_extra=head_extra, ad=True, og_image=og)


SCHEMA_DAYS = {"mon": "Monday", "tue": "Tuesday", "wed": "Wednesday", "thu": "Thursday", "fri": "Friday", "sat": "Saturday", "sun": "Sunday"}


def jsonld(obj):
    return '<script type="application/ld+json">' + json.dumps(obj, ensure_ascii=False).replace("</", "<\\/") + "</script>"


def city_key(store):
    """市区町村（言語によらない比較用）。"""
    m = re.match(r"^(東京都|北海道|(?:京都|大阪)府|.{2,3}県)(.+?[市区町村郡])", store.get("address") or "")
    return (m.group(1) + m.group(2)) if m else ""


def superseded(store, by_id):
    """移転・改名して、同じ市区町村に後継の店がある閉店店舗。
    店名の検索で後継の店のページと競合していたので、ページは作らず、後継の店のページの「移転前の店舗」にまとめる
    （旧 URL は _redirects で 301。リンクは pretty_href が後継の店の #former-◯◯ へ向ける）。"""
    succ = by_id.get(store.get("successor_id") or "")
    return store.get("status") == "closed" and succ is not None and city_key(store) != "" and city_key(store) == city_key(succ)


def store_jsonld(site, store, pg, geo):
    """検索エンジン向けの店舗情報（schema.org の Restaurant）。営業中・休業中の店だけ。"""
    if store.get("status") not in ("open", "temporarily_closed") or not site.get("base_url"):
        return ""
    url = site["base_url"].rstrip("/") + "/" + pretty(pg.out)
    hours = []
    for k, day in SCHEMA_DAYS.items():
        for a, b in (store.get("hours") or {}).get(k) or []:
            hb = int(b[:2])
            hours.append({"@type": "OpeningHoursSpecification", "dayOfWeek": f"https://schema.org/{day}",
                          "opens": a, "closes": f"{hb - 24:02d}{b[2:]}" if hb >= 24 else b})
    prices = [m["price"] for m in live_menu(store) if is_bowl(m)]
    sns = store.get("sns") or {}
    obj = {"@context": "https://schema.org", "@type": "Restaurant", "name": full_name(store), "url": url,
           "servesCuisine": L("ラーメン", "Ramen"),
           "address": {"@type": "PostalAddress", "streetAddress": store.get("address"), "addressRegion": store.get("prefecture"), "addressCountry": "JP"}}
    alias = search_alias(store)
    if LANG == "en":
        obj["alternateName"] = [store["name"]] + ([alias] if alias else [])
    elif alias:
        obj["alternateName"] = alias
    if geo.get("lat"):
        obj["geo"] = {"@type": "GeoCoordinates", "latitude": geo["lat"], "longitude": geo["lng"]}
    if hours and store.get("status") == "open":
        obj["openingHoursSpecification"] = hours
    if prices:
        obj["priceRange"] = f"¥{min(prices):,}" if min(prices) == max(prices) else f"¥{min(prices):,}–{max(prices):,}"
    same = [u for u in (sns.get("x"), sns.get("instagram"), sns.get("web")) if u]
    if same:
        obj["sameAs"] = same
    return jsonld(obj)


def breadcrumb_jsonld(site, store, ctx):
    if not site.get("base_url"):
        return ""
    base = site["base_url"].rstrip("/") + "/" + ("en/" if LANG == "en" else "")
    items = [(L("ホーム", "Home"), base), (L("店舗", "Shops"), base + "stores/")]
    if store.get("status") == "closed":
        items.append((L("閉店・移転した店", "Closed shops"), base + "stores/closed"))
    elif ctx["area_pages"].get(area_of(store)):   # 画面のパンくずと同じく、エリアのページがあれば挟む
        items.append((area_label(area_of(store)), base + f"areas/{ctx['area_pages'][area_of(store)]}"))
    items.append((full_name(store), base + f"stores/{store['id']}"))
    return jsonld({"@context": "https://schema.org", "@type": "BreadcrumbList",
                   "itemListElement": [{"@type": "ListItem", "position": i + 1, "name": n, "item": u} for i, (n, u) in enumerate(items)]})


AREA_SLUG = {"北海道": "hokkaido", "宮城県": "miyagi", "福島県": "fukushima", "茨城県": "ibaraki", "栃木県": "tochigi",
             "群馬県": "gunma", "埼玉県": "saitama", "千葉県": "chiba", "東京23区": "tokyo-23ku", "東京多摩": "tokyo-tama",
             "神奈川県": "kanagawa", "新潟県": "niigata", "長野県": "nagano", "愛知県": "aichi", "京都府": "kyoto",
             "福岡県": "fukuoka", "沖縄県": "okinawa"}
AREA_PAGE_MIN = 3  # これ以上の店があるエリアだけ専用ページを作る


def area_pages(stores):
    counts = {}
    for s in stores:
        if s.get("status") in ("open", "temporarily_closed"):
            counts[area_of(s)] = counts.get(area_of(s), 0) + 1
    return {a: AREA_SLUG[a] for a in sorted(counts, key=area_rank) if a in AREA_SLUG and counts[a] >= AREA_PAGE_MIN}


def area_href(a, p, ctx):
    slug = ctx["area_pages"].get(a)
    return f"{p}areas/{slug}.html" if slug else f"{p}stores/index.html#area={urllib.parse.quote(a)}"


def area_row(s, p):
    alias = search_alias(s) if LANG == "ja" else ""
    alias_html = f' <span class="muted small">{e(alias)}</span>' if alias else ""
    access = (sv(s, "access") or [""])[0]
    hours = hours_summary(s.get("hours")) or L("要確認", "Check")
    closed = closed_days(s) if s.get("status") == "open" else label(STATUS_LABEL.get(s.get("status"), ("", "")))
    return (f'<tr><th scope="row"><a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a>{alias_html}</th>'
            f'<td>{e(hours)}</td><td>{e(closed)}</td><td>{e(access)}</td></tr>')


def page_area(site, stores, ctx, a, slug):
    pg = Page(f"areas/{slug}.html")
    p = pg.p
    items = [s for s in stores if area_of(s) == a and s.get("status") in ("open", "temporarily_closed")]
    n, name = len(items), area_label(a)
    intro = L(f"{name}にある直系ラーメン二郎は {n} 店です。各店の営業時間の目安・定休日・アクセスを一覧にしました。いま営業中かどうかは、上のカードで確かめられます。店名を押すと、メニューや店ごとのルールも見られます。",
              f"There are {n} official Ramen Jiro shops in {name}. Here are their approximate hours, closing days and access. The cards show which are open right now; open a shop for its menu and house rules.")
    others = "".join(f'<a class="chip chip-link" href="{p}areas/{sl}.html">{e(area_label(ar))}</a>' for ar, sl in ctx["area_pages"].items() if ar != a)
    body = f"""
<nav class="crumb" aria-label="{L('パンくず', 'Breadcrumb')}"><a href="{p}index.html">{L('ホーム', 'Home')}</a> › <a href="{p}stores/index.html">{L('店舗', 'Shops')}</a> › {e(name)}</nav>
<h1 class="page-title">{L(f'{name}の直系ラーメン二郎', f'Ramen Jiro in {name}')}</h1>
<p class="muted small">{L(f'{n} 店', f'{n} shops')}</p>
<ul class="store-grid">{''.join(store_card(s, p) for s in items)}</ul>
<section class="block" style="margin-top:20px">
  <h2>{L('営業時間・定休日の一覧', 'Hours and closing days')}</h2>
  <div class="table-scroll"><table class="area-table">
    <thead><tr><th>{L('店', 'Shop')}</th><th>{L('営業時間（目安）', 'Hours (approx.)')}</th><th>{L('定休日', 'Closed')}</th><th>{L('アクセス', 'Access')}</th></tr></thead>
    <tbody>{''.join(area_row(s, p) for s in items)}</tbody>
  </table></div>
  <p class="muted small">{L('営業時間は目安です。麺切れ・臨時休業はよくあるので、公式アカウントを確認してから行きましょう。', 'Hours are approximate. Check the official account before you go.')}</p>
</section>
<section class="block">
  <h2>{L('ほかのエリア・条件で探す', 'Other areas and lists')}</h2>
  <div class="chips">{others}{list_links(p)}<a class="chip chip-link" href="{p}stores/index.html">{L('全店舗', 'All shops')}</a></div>
</section>"""
    crumbs = ""
    if site.get("base_url"):
        base = site["base_url"].rstrip("/") + "/" + ("en/" if LANG == "en" else "")
        crumbs = jsonld({"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": 1, "name": L("ホーム", "Home"), "item": base},
            {"@type": "ListItem", "position": 2, "name": L("店舗", "Shops"), "item": base + "stores/"},
            {"@type": "ListItem", "position": 3, "name": name, "item": base + f"areas/{slug}"}]})
    title = L(f"ラーメン二郎 {name}の直系{n}店 営業時間・定休日一覧", f"Ramen Jiro shops in {name} ({n}): hours and closing days")
    return pg, layout(site, pg, title=title, body=body, page="stores", description=clip(intro, L(120, 160)), head_extra=crumbs, ad=True)


def first_open(hours, d):
    r = (hours or {}).get(d) or []
    return toMin(r[0][0]) if r else None


def last_close(hours, d):
    r = (hours or {}).get(d) or []
    return toMin(r[-1][1]) if r else None


def toMin(t):
    h, m = t.split(":")
    return int(h) * 60 + int(m)


def fmt_min(n):
    return fmt_time(f"{n // 60:02d}:{n % 60:02d}")


def day_groups(values):
    """{曜日: 値} を、同じ値が続く曜日でまとめる → [(月〜金, 値), ...]"""
    lab = DAY_EN if LANG == "en" else DAY_JA
    out = []
    for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]:
        v = values.get(d)
        if v is None:
            out.append(None)
        elif out and out[-1] and out[-1][2] == v:
            out[-1][1] = d
        else:
            out.append([d, d, v])
    return [(lab[a] if a == b else lab[a] + L("〜", "–") + lab[b], v) for a, b, v in (g for g in out if g)]


DAY_FULL = {"mon": ("月曜", "Monday"), "tue": ("火曜", "Tuesday"), "wed": ("水曜", "Wednesday"), "thu": ("木曜", "Thursday"),
            "fri": ("金曜", "Friday"), "sat": ("土曜", "Saturday"), "sun": ("日曜", "Sunday")}
DAY_SLUG = {"mon": "monday", "tue": "tuesday", "wed": "wednesday", "thu": "thursday", "fri": "friday", "sat": "saturday", "sun": "sunday"}


def list_day(day):
    """その曜日に営業している店（一覧の1行: 「月 11:00〜14:00 / 17:00〜21:00」）。"""
    def fn(s):
        r = (s.get("hours") or {}).get(day)
        return (L(DAY_JA[day], DAY_EN[day]) + " " + fmt_ranges(r), 0) if r else None
    return fn


def list_morning(s):
    vals = {d: first_open(s.get("hours"), d) for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]}
    vals = {d: v for d, v in vals.items() if v is not None and v < 11 * 60}
    if not vals:
        return None
    text = L("、", "; ").join(f"{days} {fmt_min(v)}{L('〜', '–')}" for days, v in day_groups(vals))
    return text, min(vals.values())


def list_late(s):
    vals = {d: last_close(s.get("hours"), d) for d in ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]}
    vals = {d: v for d, v in vals.items() if v is not None and v > 20 * 60}
    if not vals:
        return None
    text = L("、", "; ").join(f"{days} {L('〜', '–')}{fmt_min(v)}" for days, v in day_groups(vals))
    return text, -max(vals.values())


WEEK = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


def list_holiday(s):
    r = (s.get("hours") or {}).get("holiday")
    return (L("祝", "Holidays") + " " + fmt_ranges(r), 0) if r else None


def nobreak_span(r):
    """その日の営業が1つの時間帯だけで、14時までに開いて17時以降まで続くなら (開店, 閉店)（分）。"""
    if r and len(r) == 1:
        a, b = toMin(r[0][0]), toMin(r[0][1])
        if a <= 14 * 60 and b >= 17 * 60:
            return a, b
    return None


def list_nobreak(s):
    h = s.get("hours") or {}
    vals = {d: nobreak_span(h.get(d)) for d in WEEK}
    vals = {d: v for d, v in vals.items() if v}
    if not vals:
        return None
    dash = L("〜", "–")
    text = L("、", "; ").join(f"{days} {fmt_min(v[0])}{dash}{fmt_min(v[1])}" for days, v in day_groups(vals))
    hol = nobreak_span(h.get("holiday"))
    if hol:
        text += L("、祝 ", "; holidays ") + f"{fmt_min(hol[0])}{dash}{fmt_min(hol[1])}"
    return text, 0


def takeout_text(ent, field):
    return (ent.get(field + "_en") if LANG == "en" else ent.get(field)) or ""


def list_nabe(s):
    ent = TAKEOUT.get(s["id"]) or {}
    if ent.get("nabe") != "yes":
        return None
    return takeout_text(ent, "conditions") or L("できる", "Yes"), 0


def nabe_line(store, p):
    """店舗ページのメニューの下に出す、鍋二郎と持ち帰りの1行。"""
    ent = TAKEOUT.get(store["id"]) or {}
    if store.get("status") == "closed" or not ent:
        return ""
    link = f'<a href="{p}lists/nabe.html">{L("鍋二郎ができる店", "All shops")}</a>'
    parts = []
    if ent.get("nabe") == "yes":
        cond = takeout_text(ent, "conditions")
        parts.append(f'<strong>{L("鍋二郎", "Pot takeout")}:</strong> {L("できる", "yes")}' + (f"（{e(cond)}）" if LANG == "ja" and cond else (f" ({e(cond)})" if cond else "")))
    elif ent.get("nabe") == "no":
        parts.append(f'<strong>{L("鍋二郎", "Pot takeout")}:</strong> {L("できない", "no")}')
    other = takeout_text(ent, "other")
    if other:
        parts.append(f'<strong>{L("持ち帰り", "Takeout")}:</strong> {e(other)}')
    if not parts:
        return ""
    when = ""
    if ent.get("as_of"):
        y, m = int(ent["as_of"][:4]), int(ent["as_of"][5:7])
        when = f' <span class="muted">{L(f"{y}年{m}月時点", f"as of {MONTH_EN[m - 1]} {y}")}</span>'
    return f'<p class="small">{" · ".join(parts)}{when} · {link}</p>'


def extra_nabe(stores, ctx, p):
    act = [s for s in stores if s.get("status") == "open"]
    order = lambda s: (area_rank(area_of(s)), stores.index(s))
    parts = []
    other = [s for s in act if (TAKEOUT.get(s["id"]) or {}).get("nabe") != "yes" and takeout_text(TAKEOUT.get(s["id"]) or {}, "other")]
    if other:
        rows = "".join(f'<tr><th scope="row"><a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a></th>'
                       f'<td>{e(takeout_text(TAKEOUT[s["id"]], "other"))}</td><td>{e(closed_days(s))}</td></tr>' for s in sorted(other, key=order))
        parts.append(f'<section class="block"><h2>{L(f"鍋がなくても持ち帰れるものがある店（{len(other)}店）", f"Other takeout without a pot ({len(other)})")}</h2>'
                     f'<div class="table-scroll"><table class="area-table"><thead><tr><th>{L("店", "Shop")}</th><th>{L("持ち帰れるもの", "Takeout")}</th>'
                     f'<th>{L("定休日", "Closed")}</th></tr></thead><tbody>{rows}</tbody></table></div></section>')
    no = [s for s in act if (TAKEOUT.get(s["id"]) or {}).get("nabe") == "no"]
    if no:
        parts.append(f'<section class="block"><h2>{L(f"鍋二郎はできない店（{len(no)}店）", f"No pot takeout ({len(no)})")}</h2><p>{store_links(sorted(no, key=order), p)}</p></section>')
    unk = [s for s in act if (TAKEOUT.get(s["id"]) or {}).get("nabe") not in ("yes", "no")]
    if unk:
        parts.append(f'<section class="block"><h2>{L(f"鍋二郎ができるか、まだ確かめられていない店（{len(unk)}店）", f"Pot takeout not confirmed yet ({len(unk)})")}</h2>'
                     f'<p>{store_links(sorted(unk, key=order), p)}</p>'
                     f'<p class="small muted">{L("各店の公式 X で確かめてください。分かりしだい載せます。", "Check each shop’s official X account; we add them as we confirm.")}</p></section>')
    srcs = []
    for s in sorted(act, key=order):
        for x in (TAKEOUT.get(s["id"]) or {}).get("sources") or []:
            if x.get("url"):
                srcs.append(f'<li>{e(short_name(s))}: {ext(x["url"], e(x.get("label") or host_label(x["url"])))}{date_span(x.get("date"))}</li>')
    if srcs:
        parts.append(f'<section class="block"><details><summary>{L("情報源", "Sources")}（{len(srcs)}）</summary><ul class="links small">{"".join(srcs)}</ul></details></section>')
    return "".join(parts)


def store_links(items, p):
    return L("・", ", ").join(f'<a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a>' for s in items)


def holiday_notes(s):
    """hours_notes のうち祝日についての項目（書き出し中の言語で）。"""
    ja = s.get("hours_notes") or []
    en = (tr_store(s).get("hours_notes") or []) if LANG == "en" else []
    out = []
    for i, item in enumerate(ja):
        t = item.get("text") if isinstance(item, dict) else item
        if expired(item) or "祝" not in (t or ""):
            continue
        if LANG == "en" and i < len(en):
            x = en[i]
            t = x.get("text") if isinstance(x, dict) else x
        out.append(t)
    return out


def hol_label(d):
    dd = dt.date.fromisoformat(d)
    wd = WEEKDAY_KEYS[dd.weekday()]
    name = HOLIDAYS[d] if LANG == "ja" else HOLIDAY_EN.get(HOLIDAYS[d], "public holiday")
    return L(f"{dd.month}/{dd.day}（{DAY_JA[wd]}）{name}", f"{DAY_EN[wd]} {dd.day} {MONTH_EN[dd.month - 1]} ({name})")


def season_links(p):
    return L("・", ", ").join(f'<a href="{p}lists/{SEASON_KINDS[k]["slug"]}.html">{e(label(SEASON_KINDS[k]["short"]))}</a>' for k in season_kinds_built())


def extra_day(day):
    """曜日の一覧の補足: その曜日が定休日の店と、祝日に当たったときの案内。"""
    ja, en = DAY_FULL[day]

    def fn(stores, ctx, p):
        off = [s for s in stores if s.get("status") == "open" and (s.get("hours") or {}).get(day) == []]
        if not off:
            return ""
        return (f'<section class="block"><h2>{L(f"{ja}が定休日の店（{len(off)}店）", f"Closed on {en}s ({len(off)})")}</h2>'
                f'<p>{store_links(off, p)}</p>'
                f'<p class="small muted">{L(f"{ja}が祝日の日の営業は", f"For {en}s that are public holidays, see ")}'
                f'<a href="{p}lists/holiday.html">{L("祝日に営業している店", "shops open on public holidays")}</a>{L("を見てください。", ".")}</p></section>')
    return fn


def extra_holiday(stores, ctx, p):
    today = TODAY.isoformat()
    nxt = [d for d in sorted(HOLIDAYS) if d >= today][:4]
    parts = []
    if nxt:
        seasons = season_links(p)
        tip = (L("年末年始・GW・お盆は特別な予定になる店が多いので、", "Many shops change plans over the New Year, Golden Week and Obon: ") + seasons
               + L("も見てください。", ".")) if seasons else ""
        parts.append(f'<section class="block"><h2>{L("次の祝日", "Next public holidays")}</h2>'
                     f'<p>{L(" · ", " · ").join(e(hol_label(d)) for d in nxt)}</p><p class="small muted">{tip}</p></section>')
    act = [s for s in stores if s.get("status") == "open" and any((s.get("hours") or {}).get(d) for d in WEEK)]
    varies = [s for s in act if (s.get("hours") or {}).get("holiday") is None]
    if varies:
        rows = "".join(f'<tr><th scope="row"><a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a></th>'
                       f'<td>{e(" / ".join(holiday_notes(s)) or L("公式 X で告知", "Posted on X"))}</td><td>{e(closed_days(s))}</td></tr>'
                       for s in sorted(varies, key=lambda s: (area_rank(area_of(s)), stores.index(s))))
        parts.append(f'<section class="block"><h2>{L(f"祝日は日によって違う店（{len(varies)}店）", f"Varies by holiday ({len(varies)})")}</h2>'
                     f'<p class="small">{L("祝日に開けるかどうかを、その都度、公式 X で知らせる店です。出かける前に確認してください。", "These shops decide each holiday and post it on X. Check before you go.")}</p>'
                     f'<div class="table-scroll"><table class="area-table"><thead><tr><th>{L("店", "Shop")}</th><th>{L("祝日について", "On public holidays")}</th>'
                     f'<th>{L("定休日", "Closed")}</th></tr></thead><tbody>{rows}</tbody></table></div></section>')
    off = [s for s in act if (s.get("hours") or {}).get("holiday") == []]
    if off:
        parts.append(f'<section class="block"><h2>{L(f"祝日は休みの店（{len(off)}店）", f"Closed on public holidays ({len(off)})")}</h2><p>{store_links(off, p)}</p></section>')
    return "".join(parts)


def extra_nobreak(stores, ctx, p):
    """通しではないが、昼の部が15時を過ぎても続く店（昼過ぎに食べたい人向け）。"""
    hits = []
    for s in stores:
        if s.get("status") != "open" or list_nobreak(s):
            continue
        h = s.get("hours") or {}
        vals = {d: fmt_ranges(h[d]) for d in WEEK if h.get(d) and toMin(h[d][0][0]) <= 13 * 60 and toMin(h[d][0][1]) > 15 * 60}
        if vals:
            hits.append((s, L("、", "; ").join(f"{days} {v}" for days, v in day_groups(vals))))
    if not hits:
        return ""
    hits.sort(key=lambda x: (area_rank(area_of(x[0])), stores.index(x[0])))
    rows = "".join(f'<tr><th scope="row"><a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a></th><td>{e(t)}</td><td>{e(closed_days(s))}</td></tr>'
                   for s, t in hits)
    return (f'<section class="block"><h2>{L(f"15時過ぎまで休まず営業する店（{len(hits)}店）", f"Open past 15:00 without a lunch break ({len(hits)})")}</h2>'
            f'<p class="small">{L("昼の部が15時を過ぎても続く店です。夕方に一度閉まる店も含みます。", "Their lunch service runs past 15:00; some close before the evening.")}</p>'
            f'<div class="table-scroll"><table class="area-table"><thead><tr><th>{L("店", "Shop")}</th><th>{L("営業時間（その曜日）", "Hours on those days")}</th>'
            f'<th>{L("定休日", "Closed")}</th></tr></thead><tbody>{rows}</tbody></table></div></section>')


# 月〜土はほとんどの店が開いているので、その曜日が休みの店を先に出す
OFF_FIRST_LISTS = {DAY_SLUG[d] for d in ["mon", "tue", "wed", "thu", "fri", "sat"]}
# 月〜金の一覧はほかの曜日と中身がほぼ同じで（8割以上）、検索もほぼない（2026-11〜12 の28日で各2〜3回の表示）ので検索に出さない。
# 土日と祝日は検索から来ているので出す
NOINDEX_LISTS = {DAY_SLUG[d] for d in ["mon", "tue", "wed", "thu", "fri"]}
LISTS = {
    DAY_SLUG[d]: (list_day(d), (f"{DAY_FULL[d][0]}に営業しているラーメン二郎", f"Ramen Jiro shops open on {DAY_FULL[d][1]}s"),
                  (f"{DAY_FULL[d][0]}の営業時間", f"{DAY_FULL[d][1]} hours"),
                  (f"{DAY_FULL[d][0]}に営業している直系ラーメン二郎の一覧です。{DAY_FULL[d][0]}の営業時間（目安）と定休日を載せています。{DAY_FULL[d][0]}が祝日の日は、祝日の営業になる店があります。",
                   f"Official Ramen Jiro shops that open on {DAY_FULL[d][1]}s, with their {DAY_FULL[d][1]} hours (approx.) and closing days. When a {DAY_FULL[d][1]} is a public holiday, some shops keep holiday hours instead."),
                  extra_day(d))
    for d in WEEK
}
LISTS.update({
    "holiday": (list_holiday, ("祝日に営業しているラーメン二郎", "Ramen Jiro shops open on public holidays"), ("祝日の営業時間", "Holiday hours"),
                ("祝日も営業している直系ラーメン二郎の一覧です。祝日の営業時間（目安）と定休日を載せています。祝日に開けるかどうかをその都度決める店も多いので、下にまとめています。",
                 "Official Ramen Jiro shops that open on public holidays, with their holiday hours (approx.). Many other shops decide holiday by holiday; they are listed further down."),
                extra_holiday),
    "morning": (list_morning, ("朝から食べられるラーメン二郎（11時前に開店）", "Ramen Jiro shops that open before 11:00"), ("朝の開店時刻", "Morning opening"),
                ("11時より前に開店する直系ラーメン二郎の一覧です。開店の早い順に並べています。", "Official Ramen Jiro shops that open before 11:00, earliest first.")),
    "nabe": (list_nabe, ("鍋二郎ができるラーメン二郎（鍋を持参して持ち帰り）", "Ramen Jiro shops that fill your own pot to take home (nabe Jiro)"), ("鍋二郎の決まり", "How it works"),
             ("自分で持って行った鍋や容器にラーメンを入れてもらい、家に持ち帰る「鍋二郎」ができる直系ラーメン二郎の一覧です。できるかどうかや決まり（何人前から・鍋の種類・並び方）は店ごとに違い、時期によって変わることもあります。",
              "Official Ramen Jiro shops where you can bring your own pot or container and take the ramen home (\u201cnabe Jiro\u201d). Whether it is allowed and how it works (minimum servings, the kind of pot, how to queue) differs by shop and can change."),
             extra_nabe),
    "no-break": (list_nobreak, ("昼休みなし（通し営業）のラーメン二郎", "Ramen Jiro shops open all afternoon (no midday break)"), ("通しで営業する日と時間", "Days and hours without a break"),
                 ("昼の部と夜の部の間に休みを取らず、昼から夕方（17時以降）まで続けて営業している直系ラーメン二郎の一覧です。15〜17時ごろに食べたいときの目安にしてください。",
                  "Official Ramen Jiro shops that stay open from lunchtime into the evening (past 17:00) without an afternoon break, handy if you want to eat around 15:00–17:00."),
                 extra_nobreak),
    "late": (list_late, ("夜遅くまで営業しているラーメン二郎（20時以降も営業）", "Ramen Jiro shops open after 20:00"), ("閉店時刻（遅い日）", "Latest closing"),
             ("20時を過ぎても営業している直系ラーメン二郎の一覧です。閉店の遅い順に並べています。", "Official Ramen Jiro shops still open after 20:00, latest first.")),
})


# 一覧へのリンクに出す短い名前（ページの見出しは LISTS の長い名前）
LIST_SHORT = {"holiday": ("祝日", "Holidays"), "morning": ("朝営業", "Morning"), "late": ("夜遅くまで", "Late night"),
              "no-break": ("昼休みなし", "No break"), "nabe": ("鍋二郎", "Nabe Jiro")}
DAY_SHORT_EN = {"mon": "Mon", "tue": "Tue", "wed": "Wed", "thu": "Thu", "fri": "Fri", "sat": "Sat", "sun": "Sun"}


def list_items(p, skip=None):
    """曜日・条件・季節の一覧へのリンク（短い名前）を (曜日・祝日, 条件・季節) に分けて返す。表示期間中の季節は先頭に。"""
    a = lambda href, text, cls="": (href, text, cls)
    days = [a(f"{p}lists/{DAY_SLUG[d]}.html", L(DAY_FULL[d][0], DAY_SHORT_EN[d])) for d in WEEK if DAY_SLUG[d] != skip]
    if skip != "holiday":
        days.append(a(f"{p}lists/holiday.html", label(LIST_SHORT["holiday"])))
    conds = [a(f"{p}lists/{k}.html", label(LIST_SHORT[k])) for k in ("morning", "late", "no-break", "nabe") if k != skip and k in LISTS]
    shown = shown_season()
    now = season_kind(shown) if shown else None
    seasons = [a(f"{p}lists/{SEASON_KINDS[k]['slug']}.html", label(SEASON_KINDS[k]["tiny"]), "chip-season" if k == now else "")
               for k in ([now] if now else []) + [k for k in season_kinds_built() if k != now] if SEASON_KINDS[k]["slug"] != skip]
    if now and seasons and seasons[0][2]:
        return days, [seasons[0]] + conds + seasons[1:]
    return days, conds + seasons


def list_links(p, skip=None):
    days, conds = list_items(p, skip)
    return "".join(f'<a class="chip chip-link{" " + c if c else ""}" href="{h}">{e(t)}</a>' for h, t, c in days + conds)


def page_list(site, stores, ctx, key):
    fn, (title_ja, title_en), (col_ja, col_en), (intro_ja, intro_en), *rest = LISTS[key]
    pg = Page(f"lists/{key}.html")
    p = pg.p
    extra = rest[0](stores, ctx, p) if rest else ""
    hits = []
    for i, s in enumerate(stores):
        if s.get("status") != "open":
            continue
        r = fn(s)
        if r:
            hits.append((r[1], area_rank(area_of(s)), i, s, r[0]))
    hits.sort(key=lambda x: (x[0], x[1], x[2]))
    n = len(hits)
    title = L(f"{title_ja} 直系{n}店", f"{title_en} ({n})")
    rows = "".join(f'<tr><th scope="row"><a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a></th><td>{e(detail)}</td>'
                   f'<td>{e(closed_days(s))}</td><td><a href="{e(area_href(area_of(s), p, ctx))}">{e(area_label(area_of(s)))}</a></td></tr>'
                   for _, _, _, s, detail in hits)
    body = f"""
<nav class="crumb" aria-label="{L('パンくず', 'Breadcrumb')}"><a href="{p}index.html">{L('ホーム', 'Home')}</a> › <a href="{p}stores/index.html">{L('店舗', 'Shops')}</a> › {e(L(title_ja, title_en))}</nav>
<h1 class="page-title">{e(L(title_ja, title_en))}</h1>
<p>{e(L(intro_ja, intro_en))} {L('営業時間は目安です。出かける前に各店の公式アカウントを確認してください。', 'Hours are approximate; check the official account before you go.')}</p>
{extra if key in OFF_FIRST_LISTS else ''}
<section class="block">
  <div class="table-scroll"><table class="area-table">
    <thead><tr><th>{L('店', 'Shop')}</th><th>{e(L(col_ja, col_en))}</th><th>{L('定休日', 'Closed')}</th><th>{L('エリア', 'Area')}</th></tr></thead>
    <tbody>{rows}</tbody>
  </table></div>
</section>
{'' if key in OFF_FIRST_LISTS else extra}
<ul class="store-grid">{''.join(store_card(s, p) for _, _, _, s, _ in hits)}</ul>
<section class="block" style="margin-top:20px">
  <h2>{L('ほかの条件・エリアで探す', 'More ways to browse')}</h2>
  <div class="chips">{list_links(p, key)}{''.join(f'<a class="chip chip-link" href="{p}areas/{sl}.html">{e(area_label(ar))}</a>' for ar, sl in ctx["area_pages"].items())}<a class="chip chip-link" href="{p}stores/index.html">{L('全店舗', 'All shops')}</a></div>
</section>"""
    og = f"assets/og/lists/{key}.png" if LANG == "ja" and (STATIC / "og" / "lists" / f"{key}.png").exists() else None
    return pg, layout(site, pg, title=title, body=body, page="stores", description=clip(L(intro_ja, intro_en), L(120, 160)), ad=True, og_image=og,
                      noindex=key in NOINDEX_LISTS)


# ---------------------------------------------------------------- 年末年始などの特別営業（data/special_hours.json）

SEASONS = []   # main() が読み込む
WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]   # date.weekday() の順
MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
DAY_NAMES = {"12-31": ("大晦日", "New Year's Eve"), "01-01": ("元日", "New Year's Day")}
HOLIDAYS = {}  # data/holidays.json（main() が読み込む）
TAKEOUT = {}   # data/takeout.json の stores（鍋二郎と持ち帰り。main() が読み込む）
HOLIDAY_EN = {"元日": "New Year's Day", "成人の日": "Coming of Age Day", "建国記念の日": "National Foundation Day",
              "天皇誕生日": "Emperor's Birthday", "春分の日": "Vernal Equinox Day", "昭和の日": "Showa Day",
              "憲法記念日": "Constitution Day", "みどりの日": "Greenery Day", "こどもの日": "Children's Day", "海の日": "Marine Day",
              "山の日": "Mountain Day", "敬老の日": "Respect for the Aged Day", "秋分の日": "Autumnal Equinox Day",
              "スポーツの日": "Sports Day", "文化の日": "Culture Day", "勤労感謝の日": "Labour Thanksgiving Day", "休日": "substitute holiday"}

# 季節の種類ごとのページと文言（special_hours.json の seasons[].kind。書いていなければ年末年始）
SEASON_KINDS = {
    "newyear": {
        "slug": "new-year",
        "noun": ("年末年始", "New Year"),
        "short": ("年末年始の営業", "New Year hours"),
        "tiny": ("年末年始", "New Year"),
        "title": ("ラーメン二郎 年末年始の営業 {yrs}（直系全店カレンダー）", "Ramen Jiro New Year opening hours {yrs} (all shops)"),
        "lead": ("直系ラーメン二郎の年末年始（{span}）の営業予定です。", "Opening plans of every official Ramen Jiro shop over the New Year holidays ({span})."),
        "when": ("例年、12月中旬〜下旬に各店の公式 X で発表されます。", "Shops usually post their schedule on X in mid-to-late December. "),
        "desc": ("直系ラーメン二郎全店の年末年始（{span}）の営業予定。大晦日・元日・三が日に開いている店を日付ごとにまとめています。",
                 "New Year opening plans of every official Ramen Jiro shop ({span}): which shops open on New Year's Eve and the first days of January."),
    },
    "gw": {
        "slug": "golden-week",
        "noun": ("GW", "Golden Week"),
        "short": ("GWの営業", "Golden Week hours"),
        "tiny": ("GW", "Golden Week"),
        "title": ("ラーメン二郎 GW（ゴールデンウィーク）の営業 {yrs}（直系全店カレンダー）", "Ramen Jiro Golden Week opening hours {yrs} (all shops)"),
        "lead": ("直系ラーメン二郎のゴールデンウィーク（{span}）の営業予定です。", "Opening plans of every official Ramen Jiro shop over Golden Week ({span})."),
        "when": ("", ""),
        "hint": ("ふだんの祝日の営業は「{link}」にまとめています。", "For usual public-holiday hours, see {link}."),
        "desc": ("直系ラーメン二郎全店のゴールデンウィーク（{span}）の営業予定。祝日と連休中に開いている店を日付ごとにまとめています。",
                 "Golden Week opening plans of every official Ramen Jiro shop ({span}): which shops open on each day of the holidays."),
    },
    "obon": {
        "slug": "obon",
        "noun": ("お盆", "Obon"),
        "short": ("お盆の営業", "Obon hours"),
        "tiny": ("お盆", "Obon"),
        "title": ("ラーメン二郎 お盆の営業・夏休み {yrs}（直系全店カレンダー）", "Ramen Jiro Obon opening hours and summer breaks {yrs} (all shops)"),
        "lead": ("直系ラーメン二郎のお盆（{span}）の営業予定と夏休みです。", "Opening plans and summer breaks of every official Ramen Jiro shop around Obon ({span})."),
        "when": ("例年、7月下旬〜8月中旬に各店の公式 X で発表されます。", "Shops usually post their plans on X between late July and mid-August. "),
        "desc": ("直系ラーメン二郎全店のお盆（{span}）の営業予定と夏休み。お盆に開いている店を日付ごとにまとめています。",
                 "Obon opening plans and summer breaks of every official Ramen Jiro shop ({span}), day by day."),
    },
}


def season_kind(season):
    return season.get("kind") or "newyear"


def season_kinds_built():
    """カレンダーのページを作る季節の種類（データがあるものだけ）。"""
    return [k for k in SEASON_KINDS if any(season_kind(x) == k for x in SEASONS)]


def season_dates(season, start="from", end="to"):
    d0, d1 = dt.date.fromisoformat(season[start]), dt.date.fromisoformat(season[end])
    return [(d0 + dt.timedelta(days=i)).isoformat() for i in range((d1 - d0).days + 1)]


def shown_season():
    """トップや店舗ページで案内する季節（表示期間中のもの）。"""
    today = TODAY.isoformat()
    return next((x for x in SEASONS if x["show_from"] <= today <= x["show_to"]), None)


def latest_season(kind=None):
    xs = [x for x in SEASONS if kind is None or season_kind(x) == kind]
    return max(xs, key=lambda x: x["from"]) if xs else None


def season_years(season):
    a, b = season["from"][:4], season["to"][:4]
    return a if a == b else L(f"{a}→{b}", f"{a}–{b[2:]}")


def regular_ranges(store, date, holidays):
    """その日のふだんの営業（祝日は祝日の扱いが先）。"""
    h = store.get("hours") or {}
    if date in holidays:
        return h.get("holiday")
    return h.get(WEEKDAY_KEYS[dt.date.fromisoformat(date).weekday()])


def season_day(season, store, date, holidays):
    """その日の営業を (種類, 時間) で返す。
    種類: unknown 未発表 / check 要確認 / special 特別な営業・休み / normal ふだんどおり
    partial（一部の日だけ分かっている店。例: 「明日営業している店」の一覧から）は、書いていない日を未発表として扱う。"""
    ent = (season.get("stores") or {}).get(store["id"])
    days = (ent or {}).get("days") or {}
    if not ent or (ent.get("partial") and date not in days):
        return "unknown", None
    v = days.get(date, "normal")
    if v == "normal":
        r = regular_ranges(store, date, holidays)
        return ("check", None) if r is None else ("normal", r)
    return ("check", None) if v is None else ("special", v)


def data_season():
    """「いま営業中」の判定に使う季節（終わっていないもののうち、いちばん近いもの）。"""
    today = TODAY.isoformat()
    return next((x for x in sorted(SEASONS, key=lambda x: x["from"]) if today <= x["to"]), None)


def season_sp(store):
    """data.js 用: 「いま営業中」の判定で、ふだんの営業より優先する日（null は要確認）。"""
    season = data_season()
    if not season or store.get("status") != "open":
        return None
    ent = (season.get("stores") or {}).get(store["id"])
    if ent and not ent.get("partial"):
        return {d: v for d, v in (ent.get("days") or {}).items() if v != "normal"} or None
    # まだ発表していない店（一部の日だけ分かっている店の、書いていない日も）は、休む店の多い日を「要確認」にする
    sp = {d: None for d in season_dates(season, "core_from", "core_to")}
    for d, v in ((ent or {}).get("days") or {}).items():
        if v == "normal":
            sp.pop(d, None)
        else:
            sp[d] = v
    return sp


def day_label(date):
    d = dt.date.fromisoformat(date)
    wd = WEEKDAY_KEYS[d.weekday()]
    name = DAY_NAMES.get(date[5:])
    if not name and date in HOLIDAYS:
        name = (HOLIDAYS[date], HOLIDAY_EN.get(HOLIDAYS[date], "public holiday"))
    text = L(f"{d.month}/{d.day}（{DAY_JA[wd]}）", f"{DAY_EN[wd]} {d.day} {MONTH_EN[d.month - 1]}")
    return text + (f" {label(name)}" if name else "")


def day_head(date):
    d = dt.date.fromisoformat(date)
    wd = WEEKDAY_KEYS[d.weekday()]
    return f"{d.month}/{d.day}<br>{DAY_JA[wd] if LANG == 'ja' else DAY_EN[wd]}"


def short_time(t):
    h, m = (int(x) for x in t.split(":"))
    if h >= 24:
        return fmt_time(t)
    return f"{h}" if m == 0 else f"{h}:{m:02d}"


def cal_cell(kind, r):
    if kind in ("unknown", "check"):
        tip = L("未発表", "Not announced") if kind == "unknown" else L("要確認", "Check")
        return f'<td class="c-unk" title="{tip}">?</td>'
    if not r:
        return f'<td class="c-off">{L("休", "off")}</td>'
    hours = "<br>".join(f"{short_time(a)}–{short_time(b)}" for a, b in r)
    return f'<td class="{"c-sp" if kind == "special" else "c-norm"}">{hours}</td>'


def season_note(ent):
    return (ent.get("note_en") if LANG == "en" else ent.get("note")) or ""


def season_source(ent):
    src = ent.get("source") or {}
    return f'{ext(src["url"], e(src.get("label") or host_label(src["url"])))}{ja_mark()}{date_span(src.get("date"))}' if src.get("url") else ""


def season_box(store, ctx, p):
    """店舗ページの「年末年始の営業」（表示期間中だけ）。"""
    season = shown_season()
    if not season or store.get("status") != "open":
        return ""
    ent = (season.get("stores") or {}).get(store["id"])
    K = SEASON_KINDS[season_kind(season)]
    if not ent:
        when_ja, when_en = K["when"]
        body = f'<p>{L(f"まだ発表されていません。{when_ja}分かりしだい載せます。", f"Not announced yet. {when_en}We add it once it is out.")}</p>'
    else:
        hol = ctx["holidays"]
        partial = ent.get("partial")
        days = sorted(d for d, v in (ent.get("days") or {}).items() if partial or v != "normal")
        items = "".join(f'<li><strong>{e(day_label(d))}</strong> {e(fmt_ranges(season_day(season, store, d, hol)[1]))}</li>' for d in days)
        note = season_note(ent)
        rest = (L("ほかの日はまだ分かりません", "Other days: not announced yet") if partial else L("ほかの日はふだんどおり", "Other days: usual hours")) + (f" · {e(note)}" if note else "")
        body = (f'<ul class="season-days">{items}</ul><p class="small">{rest}</p>'
                f'<p class="small muted">{L("出典", "Source")}: {season_source(ent)}</p>')
    yrs = season_years(season)
    head = L(f"{K['noun'][0]}の営業（{yrs}）", f"{K['short'][1]} ({yrs})")
    return (f'<section class="block season-box"><div class="block-head"><h2>{e(head)}</h2>'
            f'<a class="small" href="{p}lists/{K["slug"]}.html">{L("全店のカレンダー", "All shops")} →</a></div>{body}</section>')


def page_season(site, stores, ctx, kind):
    season = latest_season(kind)
    K = SEASON_KINDS[kind]
    pg = Page(f"lists/{K['slug']}.html")
    p, hol = pg.p, ctx["holidays"]
    shops = sorted((s for s in stores if s.get("status") == "open"), key=lambda s: (area_rank(area_of(s)), stores.index(s)))
    dates = season_dates(season)
    ents = season.get("stores") or {}
    announced = [s for s in shops if s["id"] in ents]
    full = sum(1 for s in announced if not ents[s["id"]].get("partial"))
    part = len(announced) - full
    yrs = season_years(season)
    title = L(K["title"][0].format(yrs=yrs), K["title"][1].format(yrs=yrs))
    d0, d1 = dt.date.fromisoformat(season["from"]), dt.date.fromisoformat(season["to"])
    span = L(f"{d0.month}月{d0.day}日〜{d1.month}月{d1.day}日", f"{d0.day} {MONTH_EN[d0.month - 1]} – {d1.day} {MONTH_EN[d1.month - 1]}")
    status = L(f"発表済み <strong>{full}</strong> 店" + (f" · 一部の日だけ判明 {part} 店" if part else "") + f"（全 {len(shops)} 店） · 最終更新 {e(season['checked'])}",
               f"Announced: <strong>{full}</strong>" + (f", partly known: {part}" if part else "") + f" (of {len(shops)} shops) · updated {e(season['checked'])}")
    notice = ""
    if TODAY.isoformat() > season["to"]:
        noun_ja = K["noun"][0]
        notice = f'<p class="status-note">{L(f"このシーズンは終わりました。次の{noun_ja}の予定は、発表されしだい載せます。", "This season is over. The next schedule will be added once it is announced.")}</p>'
    elif not announced:
        when_ja, when_en = K["when"]
        notice = f'<p class="status-note">{L(f"まだ発表した店はありません。{when_ja}発表されしだい載せます。", f"No shop has announced its schedule yet. {when_en}We add it as soon as it is out.")}</p>'
    if K.get("hint"):
        link = f'<a href="{p}lists/holiday.html">{L("祝日に営業しているラーメン二郎", "Ramen Jiro shops open on public holidays")}</a>'
        notice += f'<p class="small">{L(K["hint"][0], K["hint"][1]).format(link=link)}</p>'

    # 日付ごと: その日に開いている店（発表済みの店だけ。未発表の店は数だけ）。店名は左、時間は右にそろえ、
    # 特別な営業は赤字（「ふだんどおり」を行ごとに書くと読みにくいので、色で分ける）。休む店は1行にまとめる
    def shop_link(s):
        return f'<a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a>'
    jump, day_parts = [], []
    for d in dates:
        opened, closed, check, unknown = [], [], 0, 0
        for s in shops:
            kind, r = season_day(season, s, d, hol)
            if kind == "unknown":
                unknown += 1
            elif kind == "check":
                check += 1
            elif not r:
                closed.append(s)
            else:
                opened.append((s, kind, r))
        counts = L(f"営業 {len(opened)} 店 · 休み {len(closed)} 店" + (f" · 要確認 {check} 店" if check else "") + (f" · 未発表 {unknown} 店" if unknown else ""),
                   f"open {len(opened)} · closed {len(closed)}" + (f" · check {check}" if check else "") + (f" · not announced {unknown}" if unknown else ""))
        items = "".join(f'<li>{shop_link(s)}<span class="day-hours{" c-sp" if kind == "special" else ""}">'
                        + " ".join(f'<span class="nw">{e(fmt_ranges([x]))}</span>' for x in r) + '</span></li>'
                        for s, kind, r in opened)
        empty = L("営業を発表した店はまだありません。", "No shop has announced opening on this day yet.") if unknown else L("営業する店はありません。", "No shop opens on this day.")
        off = (f'<p class="small muted day-off">{L("休み", "Closed")}: {L("・", ", ").join(shop_link(s) for s in closed)}</p>' if closed else "")
        jump.append(f'<a class="chip chip-link" href="#d-{d}">{e(day_label(d))}</a>')
        day_parts.append(f'<h3 id="d-{d}">{e(day_label(d))} <span class="muted small">{counts}</span></h3>'
                         + (f'<ul class="day-list">{items}</ul>' if items else f'<p class="muted small">{empty}</p>') + off)

    # 店ごとのカレンダー（エリアごと）。表には発表のあった店だけを載せ、まだの店は表の下に名前だけ並べる（「?」だけの行が続くと読みにくい）
    head = "".join(f'<th scope="col"{" class=wkend" if dt.date.fromisoformat(d).weekday() >= 5 or d in hol else ""}>{day_head(d)}</th>' for d in dates)
    rows, cur = [], None
    waiting = [s for s in shops if s["id"] not in ents]
    waiting_html = (f'<p class="small">{L(f"まだ発表のない店（{len(waiting)} 店）", f"Not announced yet ({len(waiting)} shops)")}: '
                    f'{L("・", ", ").join(shop_link(s) for s in waiting)}</p>' if waiting else "")
    for s in announced:
        if area_of(s) != cur:
            cur = area_of(s)
            rows.append(f'<tr class="cal-area"><th scope="rowgroup" colspan="{len(dates) + 1}">{e(area_label(cur))}</th></tr>')
        cells = "".join(cal_cell(*season_day(season, s, d, hol)) for d in dates)
        rows.append(f'<tr><th scope="row">{shop_link(s)}</th>{cells}</tr>')
    legend = L(f'<span class="c-sp">11–15</span> {K["noun"][0]}の特別な営業 · <span class="c-norm">11–15</span> ふだんどおり · <span class="c-off">休</span> 休み · <span class="c-unk">?</span> 未発表・要確認',
               '<span class="c-sp">11–15</span> special hours · <span class="c-norm">11–15</span> usual hours · <span class="c-off">off</span> closed · <span class="c-unk">?</span> not announced / check')

    notes = "".join(f'<li><a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a>'
                    f'{": " + e(season_note(ents[s["id"]])) if season_note(ents[s["id"]]) else ""} · {season_source(ents[s["id"]])}</li>'
                    for s in announced)
    notes_html = (f'<section class="block"><h2>{L("各店の発表", "Each shop’s announcement")}</h2><ul class="links small">{notes}</ul></section>' if notes else "")
    trend = season.get("trend_en") if LANG == "en" else season.get("trend")
    srcs = "".join(f'<li>{ext(x["url"], e(x.get("label") or host_label(x["url"])))}{ja_mark()}{date_span(x.get("date"))}</li>' for x in season.get("sources") or [])
    trend_html = (f'<section class="block"><h2>{L("例年の傾向", "What usually happens")}</h2><p>{e(trend)}</p><ul class="links small">{srcs}</ul></section>' if trend else "")

    # 発表した店が1つもないうちは、日付ごとの一覧とカレンダーを出さない（空の表になるため）
    calendar = f"""
<section class="block">
  <h2>{L('日付で探す', 'By date')}</h2>
  <div class="chips day-jump">{''.join(jump)}</div>
  <p class="small muted"><span class="c-sp">{L('赤字', 'Red')}</span> {L(f'は{K["noun"][0]}の特別な営業、黒字はふだんどおりの時間です。', 'marks special hours; black is the usual hours.')}</p>
  {''.join(day_parts)}
</section>
<section class="block">
  <h2>{L('店ごとのカレンダー', 'Calendar by shop')}</h2>
  <p class="small muted">{legend}</p>
  <div class="table-scroll"><table class="cal-table">
    <thead><tr><th scope="col">{L('店', 'Shop')}</th>{head}</tr></thead>
    <tbody>{''.join(rows)}</tbody>
  </table></div>
  {waiting_html}
</section>"""
    body = f"""
<nav class="crumb" aria-label="{L('パンくず', 'Breadcrumb')}"><a href="{p}index.html">{L('ホーム', 'Home')}</a> › <a href="{p}stores/index.html">{L('店舗', 'Shops')}</a> › {e(label(K['short']))}</nav>
<h1 class="page-title">{e(title)}</h1>
<p>{L(K['lead'][0].format(span=span) + '各店の公式 X と直系二郎大好きマンの発信をもとに、発表されしだい更新します。営業時間は目安で、材料切れで早く終わることもあります。',
      K['lead'][1].format(span=span) + ' Based on each shop’s posts on X and Jiro Daisuki Man’s updates. Hours are approximate; shops may close early when they run out.')}</p>
<p class="small">{status}</p>
{notice}
{calendar if announced else ''}
{notes_html}
{trend_html}
<section class="block">
  <h2>{L('ほかの条件・エリアで探す', 'More ways to browse')}</h2>
  <div class="chips">{list_links(p, K['slug'])}{''.join(f'<a class="chip chip-link" href="{p}areas/{sl}.html">{e(area_label(ar))}</a>' for ar, sl in ctx["area_pages"].items())}<a class="chip chip-link" href="{p}stores/index.html">{L('全店舗', 'All shops')}</a></div>
</section>"""
    desc = L(K["desc"][0].format(span=span), K["desc"][1].format(span=span))
    return pg, layout(site, pg, title=title, body=body, page="stores", description=desc, ad=True)


def page_index(site, stores, ctx):
    pg = Page("index.html")
    p = pg.p
    active = [s for s in stores if s.get("status") in ("open", "temporarily_closed")]
    paused = sum(1 for s in active if s.get("status") == "temporarily_closed")
    paused_ja = f"（うち休業中 {paused} 店）" if paused else ""
    paused_en = f" ({paused} temporarily closed)" if paused else ""
    news = ctx["news"][:5]
    news_html = ('<ul class="news-list">' + "".join(news_item(n, ctx, p) for n in news) + "</ul>") if news else f"<p class=muted>{L('ニュースはまだありません', 'No news yet')}</p>"
    areas = {}
    for s in stores:
        if s.get("status") in ("open", "temporarily_closed"):
            areas[area_of(s)] = areas.get(area_of(s), 0) + 1
    # 全店舗へのリンク（トップから直接たどれるように）
    all_rows = []
    for a in sorted(areas, key=area_rank):
        links = " · ".join(f'<a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a>'
                           for s in stores if area_of(s) == a and s.get("status") in ("open", "temporarily_closed"))
        all_rows.append(f'<p class="all-row"><a class="all-area" href="{e(area_href(a, p, ctx))}">{e(area_label(a))}</a>{links}</p>')
    n_closed = sum(1 for s in stores if s.get("status") == "closed")
    if n_closed:
        all_rows.append(f'<p class="all-row"><a class="all-area" href="{p}stores/closed.html">{L("閉店・移転した店", "Closed shops")}</a>{n_closed} {L("店", "shops")}</p>')
    all_html = "".join(all_rows)
    upcoming = [s for s in stores if s.get("status") == "upcoming"]
    up_html = ""
    if upcoming:
        up_html = f'<p class="small">{L("開店予定", "Coming soon")}: ' + ", ".join(f'<a href="{p}stores/{e(s["id"])}.html">{e(short_name(s))}</a>' for s in upcoming) + "</p>"
    rs = ctx["ramenscene"].get("site", {})
    dml = (ctx["daisukiman"].get("profile") or {}).get("links") or {}
    dm_links = " · ".join(ext(dml[k], n) for k, n in (("youtube", "YouTube"), ("x", "X")) if dml.get(k))
    credits = " · ".join([
        ext(rs.get("url", "https://ramen-scene.com"), L("ラーメンシーン", "Ramen Scene")) + ja_mark(),
        L("直系二郎大好きマン", "Chokkei Jiro Daisuki Man") + (f"（{dm_links}）" if LANG == "ja" else f" ({dm_links})") * bool(dm_links) + ja_mark(),
        ext(ctx["susuru_channel"], "SUSURU TV.") + ja_mark(),
    ])
    shown = shown_season()
    sk = SEASON_KINDS[season_kind(shown)] if shown else None
    season_btn = (f'<a class="btn btn-season" href="{p}lists/{sk["slug"]}.html">{e(label(sk["short"]))}</a>' if sk else "")
    hero_h1 = L('<span class="hero-brand">二郎ログ</span>いま開いてるラーメン<em>二郎</em>は<span class="hero-count" data-open-count>—</span>店',
                '<span class="hero-brand">Jiro Log</span><span class="hero-count" data-open-count>—</span> <em>Jiro</em> shops are open now')
    body = f"""
<section class="hero">
  <div class="hero-text">
    <h1>{hero_h1}</h1>
    <p class="hero-sub">{L(f'<strong>二郎ログ</strong>（Jiro Log）は、全国 <strong>{len(active)}</strong> 店{paused_ja}の直系ラーメン二郎の営業時間・定休日・ルール・系譜をまとめた非公式の情報サイトです。食べた店を記録して全店制覇も目指せます。時刻は日本時間 <span data-clock>--:--</span> で計算。',
                            f'<strong>Jiro Log</strong> is an unofficial guide to all <strong>{len(active)}</strong> official Ramen Jiro shops in Japan{paused_en}: hours, closing days, house rules and lineage. You can also log the shops you eat at and work toward visiting them all. Now in Japan: <span data-clock>--:--</span>.')}</p>
    <div class="actions">
      <a class="btn btn-primary" href="{p}stores/index.html#open=1">{L('営業中の店を見る', 'Shops open now')}</a>
      <a class="btn" href="{p}map.html">{L('地図で探す', 'Map')}</a>
      <a class="btn" href="{p}guide.html">{L('はじめての二郎', 'How to order')}</a>
      {season_btn}
    </div>
    {up_html}
  </div>
</section>

<section class="block">
  <div class="block-head"><h2>{L('いま営業中', 'Open now')}</h2><a class="small" href="{p}stores/index.html#open=1">{L('一覧で見る', 'See list')} →</a></div>
  <ul class="store-grid" data-open-list></ul>
  <p class="muted small" data-open-empty hidden>{L('いま営業中の直系はありません（または営業時間が要確認です）。', 'No shops are open right now (or their hours need checking).')}<a href="{p}stores/index.html">{L('今日の営業を一覧で見る', 'See today’s hours')}</a></p>
  <noscript><p>{L('営業中の判定には JavaScript が必要です。', 'JavaScript is needed to show what is open.')}<a href="{p}stores/index.html">{L('店舗一覧', 'Shop list')}</a></p></noscript>
</section>
<!--ad-->


<section class="block">
  <h2>{L('条件で探す', 'Browse by time')}</h2>
  <div class="chips">{list_links(p)}</div>
</section>

<div class="grid-2">
  <section class="block">
    <div class="block-head"><h2>{L('ニュース', 'News')}</h2><a class="small" href="{p}news.html">{L('すべて', 'All')} →</a></div>
    {news_html}
  </section>
  <section class="block">
    <h2>{L('マイ二郎ログ', 'My Jiro log')}</h2>
    <div class="progress" data-progress><div class="bar"><span style="width:0%"></span></div><p class="small" data-progress-text></p></div>
    <div class="actions"><a class="btn" href="{p}log.html">{L('マイログを開く', 'Open my log')}</a><a class="btn" href="{p}feed.html">{L('ひろば', 'Community')}</a></div>
  </section>
</div>


<section class="block">
  <div class="block-head"><h2>{L('全店舗', 'All shops')}</h2><a class="small" href="{p}stores/index.html">{L('一覧で見る', 'See list')} →</a></div>
  {all_html}
</section>

<section class="block credits">
  <p class="small"><strong>{L('参考・出典', 'Sources')}</strong>: {credits}</p>
</section>"""
    site_ld = ""
    if site.get("base_url") and LANG == "ja":
        # 検索結果のサイト名に使われる（サイトの根のトップページにだけ置く）
        root_url = site["base_url"].rstrip("/") + "/"
        site_ld = jsonld({"@context": "https://schema.org", "@type": "Organization", "name": site["name"], "alternateName": site.get("name_en", ""),
                          "url": root_url, "logo": root_url + "assets/icon-512.png"})
        site_ld += jsonld({"@context": "https://schema.org", "@type": "WebSite", "name": site["name"],
                          "alternateName": [site.get("name_en", ""), "JiroLog", "jirolog"], "url": site["base_url"].rstrip("/") + "/",
                          "inLanguage": "ja"})
    return pg, layout(site, pg, title=L("ホーム", "Home"), body=body, page="index", head_extra=site_ld)


def lists_line(p):
    return tuple(" · ".join(f'<a href="{h}">{e(t)}</a>' for h, t, _ in part) for part in list_items(p))


def page_stores(site, stores, ctx):
    pg = Page("stores/index.html")
    p = pg.p
    active = [s for s in stores if s.get("status") != "closed"]
    areas = sorted({area_of(s) for s in active}, key=area_rank)
    opts = "".join(f'<option value="{e(a)}">{e(area_label(a))}</option>' for a in areas)
    groups = []
    for a in areas:
        items = [s for s in active if area_of(s) == a]
        head = f'<a href="{e(area_href(a, p, ctx))}">{e(area_label(a))}</a>' if a in ctx["area_pages"] else e(area_label(a))
        groups.append(f'<section class="area-group" data-area="{e(a)}"><h2>{head} <span class="muted small">{len(items)}</span></h2>'
                      f'<ul class="store-grid">{"".join(store_card(s, p) for s in items)}</ul></section>')
    body = f"""
<h1 class="page-title">{L('ラーメン二郎 直系全店舗一覧', 'All Ramen Jiro shops')}</h1>
{stores_tabs(p, "list")}
<p class="muted small">{L(f'全 {len([s for s in active if s.get("status") != "upcoming"])} 店（休業中を含む）', f'{len([s for s in active if s.get("status") != "upcoming"])} shops (including temporarily closed)')}</p>
<p class="small">{L('曜日別', 'By day')}: {lists_line(p)[0]}<br>{L('条件別', 'Lists')}: {lists_line(p)[1]}</p>
<form class="filters" data-filters onsubmit="return false">
  <label class="f-search"><span class="sr">{L('店名で探す', 'Search')}</span><input type="search" name="q" placeholder="{L('店名・通称・駅で探す', 'Search by shop or station')}" autocomplete="off"></label>
  <label><span class="sr">{L('エリア', 'Area')}</span><select name="area"><option value="">{L('すべてのエリア', 'All areas')}</option>{opts}</select></label>
  <fieldset class="toggles"><legend class="sr">{L('条件', 'Filters')}</legend>
    <label><input type="checkbox" name="open"> {L('いま営業中', 'Open now')}</label>
    <label><input type="checkbox" name="today"> {L('今日営業', 'Open today')}</label>
    <label><input type="checkbox" name="sun"> {L('日曜営業', 'Open Sundays')}</label>
    <label><input type="checkbox" name="morning"> {L('朝（10時台までに開店）', 'Opens before 11:00')}</label>
    <label><input type="checkbox" name="night"> {L('夜（20時以降も営業）', 'Open after 20:00')}</label>
    <label><input type="checkbox" name="unvisited"> {L('未訪問', 'Not visited')}</label>
  </fieldset>
  <p class="small muted" data-result-count></p>
</form>
{''.join(groups)}
<p class="muted small">{L('営業時間は目安です。麺切れ・臨時休業はよくあるので、公式アカウントを確認してから行きましょう。', 'Hours are approximate. Shops often close early when noodles run out, or close for the day without notice — check the official account first.')}</p>"""
    n_shops = len([s for s in active if s.get("status") != "upcoming"])
    return pg, layout(site, pg, title=L(f"ラーメン二郎 直系全店舗一覧（全{n_shops}店）営業時間・定休日", f"All {n_shops} Ramen Jiro shops: hours and closing days"), body=body, page="stores", ad=True,
                      description=L("直系ラーメン二郎の全店舗一覧。いま営業中・日曜営業・朝営業などで絞り込めます。",
                                    "Every official Ramen Jiro shop, filterable by open now, Sunday hours, morning or late opening."),
                      scripts=["assets/stores.js"])


def page_closed(site, stores, ctx):
    pg = Page("stores/closed.html")
    p = pg.p
    closed = closed_sorted(stores)
    moves = sum(1 for s in closed if s.get("closed_type") in ("move", "rename"))
    intro = L(f"これまでに閉店・移転・店名変更した直系ラーメン二郎の記録です（{len(closed)}店。うち移転・店名変更 {moves}店）。新しい順に並べています。確かな出典がある店だけを載せています。",
              f"Ramen Jiro shops that have closed, moved or been renamed ({len(closed)} shops, {moves} of them moved or renamed), newest first. Only shops with reliable sources are listed.")
    body = f"""
<nav class="crumb" aria-label="{L('パンくず', 'Breadcrumb')}"><a href="{p}index.html">{L('ホーム', 'Home')}</a> › <a href="{p}stores/index.html">{L('店舗', 'Shops')}</a> › {L('閉店・移転した店', 'Closed shops')}</nav>
<h1 class="page-title">{L('閉店・移転した店', 'Closed & relocated shops')}</h1>
{stores_tabs(p, "closed")}
<p>{intro}</p>
{closed_block(closed, ctx, p)}"""
    return pg, layout(site, pg, title=L("閉店・移転した店", "Closed shops"), body=body, page="stores",
                      description=L("閉店・移転・店名変更した直系ラーメン二郎の一覧。営業期間と移転先。",
                                    "Ramen Jiro shops that have closed or moved: when they operated and where they went."))


def stores_tabs(p, current):
    """「店舗」の中の切り替え（一覧・地図・系譜・閉店・移転した店）。地図と系譜は上のメニューに出さず、ここから開く。"""
    items = [("list", f"{p}stores/index.html", L("一覧", "All shops")), ("map", f"{p}map.html", L("地図", "Map")),
             ("lineage", f"{p}lineage.html", L("系譜", "Lineage")),
             ("closed", f"{p}stores/closed.html", L("閉店・移転した店", "Closed shops"))]
    return ('<nav class="tabs" aria-label="' + L("店舗", "Shops") + '">' +
            "".join(f'<a href="{href}"{" class=on aria-current=page" if k == current else ""}>{label}</a>' for k, href, label in items) + "</nav>")


def page_lineage(site, stores, ctx):
    pg = Page("lineage.html")
    p = pg.p
    nodes, children = ctx["lineage"]
    root = nodes.get("mita")
    title = L("系譜", "Lineage")
    if not root:
        body = f'<h1 class="page-title">{title}</h1><p class="muted">{L("系譜データはまだありません。", "No lineage data yet.")}</p>'
        return pg, layout(site, pg, title=title, body=body, page="lineage")
    known = [n for n in nodes.values() if n["id"] != "mita" and n.get("parent") in nodes]
    unknown = [n for n in nodes.values() if n["id"] != "mita" and n.get("parent") not in nodes]
    order = {s["id"]: i for i, s in enumerate(stores)}
    unknown.sort(key=lambda n: order.get(n["id"], 999))
    direct = len(children.get("mita", []))
    depth = max((len(lineage_chain(n["id"], nodes)) - 1 for n in known), default=0)
    sub_roots = [n for n in unknown if children.get(n["id"])]
    lone = [n for n in unknown if not children.get(n["id"])]
    unk_html = ""
    if sub_roots:
        unk_html += (f'<section class="block tree-wrap"><h2>{L("三田本店までたどれない系統", "Branches we cannot trace back to Mita")}</h2>'
                     f'<p class="small muted">{L("いちばん上の店の修業先が分からないため、別の木として描いています。", "The top shop’s training origin is unknown, so each branch is drawn as its own tree.")}</p>' +
                     "".join(f'<ul class="tree tree-sub">{tree_html(n, ctx, p)}</ul>' for n in sub_roots) + "</section>")
    if lone:
        unk_html += (f'<section class="block"><h2>{L("修業先が分からない店", "Training shop unknown")}</h2>'
                     f'<p class="small muted">{L("確かな出典が見つからなかった店です。", "We found no reliable source for these shops.")}</p><div class="chips">' +
                     "".join(f'<span id="n-{e(n["id"])}">{tree_node(n, ctx, p)}</span>' for n in lone) + "</div></section>")
    body = f"""
<h1 class="page-title">{title}</h1>
{stores_tabs(p, "lineage")}
<div class="tree-legend small"><span class="node conf-high">{L('出典あり', 'Sourced')}</span><span class="node conf-low">{L('出典が少ない', 'Weakly sourced')}<span class="n-q">?</span></span><span class="node is-closed conf-high">{L('閉店・移転', 'Closed / moved')}</span></div>
<section class="block tree-wrap">
  <ul class="tree">{tree_html(root, ctx, p)}</ul>
</section>
{unk_html}
<p class="muted small">{L('修業先は店や報道、記事で公表されている範囲でまとめています。店と店の関係だけを載せ、個人名は載せていません。出典は各店のページの「系譜」にあります。',
                         'Compiled from what shops, news reports and articles have made public. We record links between shops only, not people’s names. Sources are on each shop page.')}</p>"""
    return pg, layout(site, pg, title=title, body=body, page="stores",
                      description=L("直系ラーメン二郎の系譜。各店の店主がどの店で修業したかを三田本店からたどる樹形図。",
                                    "The Ramen Jiro family tree: which shop each owner trained at, traced back to the original Mita shop."))


def page_map(site, stores, ctx):
    pg = Page("map.html")
    body = f"""
<h1 class="page-title">{L('地図で探す', 'Map')}</h1>
{stores_tabs(pg.p, "map")}
<div class="map-tools small">
  <label><input type="checkbox" data-map-open> {L('いま営業中だけ', 'Open now only')}</label>
  <button class="btn btn-small" data-locate>{L('現在地から近い順', 'Sort by distance from me')}</button>
  <span class="legend"><i class="dot d-open"></i>{L('営業中', 'Open')} <i class="dot d-soon"></i>{L('まもなく', 'Opening soon')} <i class="dot d-closed"></i>{L('営業時間外', 'Closed now')} <i class="dot d-unk"></i>{L('要確認', 'Check')}</span>
</div>
<div class="map-layout">
  <div id="map" class="map" role="region" aria-label="{L('店舗の地図', 'Map of shops')}"></div>
  <ol class="map-list" data-map-list></ol>
</div>
<p class="muted small">{L('地図: 国土地理院（地理院タイル）。現在地は端末内で距離の計算にだけ使い、どこにも送りません。', 'Map tiles: Geospatial Information Authority of Japan. Your location is used only on your device to sort by distance and is never sent anywhere.')}</p>"""
    return pg, layout(site, pg, title=L("地図", "Map"), body=body, page="stores", head_extra=LEAFLET_CSS,
                      description=L("直系ラーメン二郎の地図。営業中の店や現在地から近い店を探せます。", "Map of Ramen Jiro shops — find what is open and what is near you."),
                      scripts=[LEAFLET_JS, "assets/map.js"], ad=True)


def hiroba_tabs(p, current):
    """「ひろば」の中の切り替え（みんなの最近の一杯・ランキング）。"""
    items = [("feed", f"{p}feed.html", L("最近の一杯", "Recent bowls")), ("ranking", f"{p}ranking.html", L("ランキング", "Ranking"))]
    return ('<nav class="tabs" aria-label="' + L("ひろば", "Community") + '">' +
            "".join(f'<a href="{href}"{" class=on aria-current=page" if k == current else ""}>{label}</a>' for k, href, label in items) + "</nav>")


def profile_guest(p, a):
    """マイログ右上の「登録・ログイン」で開く欄（ニックネーム＋合言葉。メールアドレスは使わない）。"""
    return f"""  <div class="profile-guest" data-profile-off hidden>
    <div data-guest-register>
    <p>{L('登録すると、記録がサーバーにも保存され、機種変更やブラウザの中身が消えたときも戻せます。公開すると、公開ページ・ひろば・ランキングに載ります。メールアドレスは要りません。登録のあと、指紋・顔でログインできるようにします（パスキー）。', 'Sign up and your log is also saved on our server, so you can get it back on a new phone or after your browser data is cleared. If you publish it, you get your own page and appear in the ranking. No email needed. After signing up, you can log in with your fingerprint or face (passkey).')}</p>
    <form class="log-form" data-register>
      <label>{L('ニックネーム', 'Nickname')}<input name="name" maxlength="20" required placeholder="{L('例: 野猿の民', 'e.g. Jiro Fan')}"></label>
      <label>{L('ID（ページの URL になる。英数字と _）', 'ID for your page URL (a–z, 0–9, _)')}<input name="handle" maxlength="20" required pattern="[A-Za-z0-9_]{{3,20}}" title="{L('英字・数字・_ で3〜20文字', '3–20 letters, digits or _')}" placeholder="{L('例: yaen_tami', 'e.g. jirofan')}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
      <fieldset class="full vis-choice"><legend>{L('公開', 'Visibility')}</legend>
        <label class="check"><input type="radio" name="vis" value="public" checked> {L('公開する（公開ページ・ひろば・ランキングに載る）', 'Public (your page, recent bowls and the ranking)')}</label>
        <label class="check"><input type="radio" name="vis" value="private"> {L('公開しない（記録をサーバーに預けるだけ。あとから公開できる）', 'Private (just keep my log safe on the server; you can publish later)')}</label>
      </fieldset>
      <label class="full check" data-vis-public><input type="checkbox" name="show_dates"> {L('日付まで公開する', 'Show exact dates')}</label>
      <label class="hp" aria-hidden="true">website<input type="text" name="website" tabindex="-1" autocomplete="off"></label>
      <p class="full small muted">{L('メモと満足度は公開されません。', 'Notes and ratings stay private.')} <a href="{a}privacy.html">{L('プライバシーポリシー', 'Privacy policy (in Japanese)')}</a></p>
      <div class="full actions"><button class="btn btn-primary" type="submit">{L('登録する', 'Sign up')}</button><span class="small muted" data-register-msg></span></div>
    </form>
    </div>
    <h3 data-login-head>{L('登録済みの人', 'Already signed up')}</h3>
    <div class="actions" data-pk-login hidden><button class="btn" type="button" data-pk-login-btn>{L('パスキーでログイン', 'Log in with a passkey')}</button><span class="small muted" data-pk-login-msg></span></div>
    <details class="restore">
      <summary>{L('合言葉でログイン', 'Log in with your passphrase')}</summary>
      <form class="log-form" data-restore>
        <label>{L('ID（分かれば）', 'ID (if you know it)')}<input name="username" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="{L('例: yaen_tami', 'e.g. jirofan')}"></label>
        <label>{L('合言葉', 'Passphrase')}<input name="token" type="password" required placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX" autocapitalize="characters" autocomplete="current-password" spellcheck="false"></label>
        <label class="full check"><input type="checkbox" data-token-reveal> {L('合言葉を表示する', 'Show passphrase')}</label>
        <p class="full small muted">{L('忘れたときは、ログインしたままの端末か、書き出した JSON で確かめられます。', 'Forgot it? Check a device that is still logged in, or your JSON backup.')}</p>
        <div class="full actions"><button class="btn" type="submit">{L('ログイン', 'Log in')}</button><span class="small muted" data-restore-msg></span></div>
      </form>
    </details>
  </div>
"""


def profile_notices():
    """登録した直後のパスキーのすすめと合言葉。マイログの名前の下に出す。
    パスキーを作れる端末では、パスキーを先に大きく出し、合言葉は「予備」として下に出す（account.js の render）。"""
    return f"""<div class="profile-notices" data-profile hidden>
  <div data-profile-on hidden>
    <div class="token-box" data-pk-offer hidden>
      <p><strong>{L('指紋・顔でログインできるようにする', 'Log in with your fingerprint or face')}</strong></p>
      <p class="small">{L('パスキーを作ると、合言葉を覚えなくても、指紋・顔・画面ロックで、この端末からもほかの端末からもログインできます。機種変更や、ブラウザの中身が消えたときも、これで記録を戻せます。', 'Create a passkey and there is no passphrase to remember: log in on this or any other device with your fingerprint, face or screen lock. If you change phones or your browser data is cleared, this brings your log back.')}</p>
      <div class="actions"><button class="btn btn-primary" type="button" data-pk-create>{L('パスキーを作る', 'Create a passkey')}</button><button class="btn btn-small" type="button" data-pk-later>{L('あとで', 'Later')}</button><span class="small muted" data-pk-msg></span></div>
    </div>
    <div class="token-box" data-token-new hidden>
      <p><strong data-token-new-head>{L('合言葉', 'Your passphrase')}</strong>: <code data-token-new-value></code></p>
      <p class="small" data-token-new-note>{L('別の端末でログインするときに使います。なくすと戻せないので、いま控えてください。', 'Used to log in on another device. It cannot be recovered, so save it now.')}</p>
      <div class="actions"><button class="btn btn-small" type="button" data-token-copy>{L('コピー', 'Copy')}</button><button class="btn btn-small" type="button" data-token-pw hidden>{L('パスワードとして保存', 'Save as password')}</button><button class="btn btn-small" type="button" data-token-send>{L('自分に送る', 'Send to myself')}</button><button class="btn btn-small btn-primary" type="button" data-token-done>{L('控えた', 'Saved it')}</button></div>
    </div>
    <a data-profile-link href="#" hidden></a>
  </div>
</div>
"""


def page_profile(site, stores, ctx):
    pg = Page("u/index.html")
    p = pg.p
    body = f"""
<div data-user-page>
  <p class="muted" data-user-status>{L('読み込み中…', 'Loading…')}</p>
  <div data-user-body hidden>
    <header class="u-head">
      <span data-user-icon></span>
      <div class="u-id"><h1 class="u-name" data-user-name></h1><p class="u-handle" data-user-handle></p></div>
      <a class="btn btn-small" href="{p}log.html#profile" data-self-only hidden>{L('プロフィールを編集', 'Edit profile')}</a>
    </header>
    <p class="u-bio" data-user-bio hidden></p>
    <div class="u-row">
      <ul class="u-facts small" data-user-facts hidden></ul>
      <a class="btn btn-primary btn-post" href="{p}log.html#add" data-self-only hidden>{L('記録する', 'Add a visit')}</a>
    </div>
    <p class="small muted" data-user-since></p>
    <p class="u-counts" data-user-periods></p>
    <details class="block fold">
      <summary class="block-head"><h2>{L('制覇状況', 'Progress')}</h2></summary>
      <div class="stats" data-user-stats></div>
      <div class="progress"><div class="bar"><span data-user-bar style="width:0%"></span></div></div>
      <div class="stamp-box" data-user-stamps></div>
    </details>
    <details class="block fold">
      <summary class="block-head"><h2>{L('記録一覧', 'Visits')}</h2></summary>
      <p class="log-filter"><select data-user-month aria-label="{L('表示する期間', 'Period to show')}" hidden></select></p>
      <ol class="log-list" data-user-recent></ol>
      <p class="log-more" data-user-more hidden><button class="btn" type="button"></button></p>
    </details>
    <details class="block fold" id="more">
      <summary class="block-head"><h2>{L('その他', 'More')}</h2></summary>
      <h3>{L('シェア', 'Share')}</h3>
      {share_bar(site, pg, L(f"公開プロフィール｜{site['name']}", f"Public profile | {site['name']}"))}
      <p class="small" data-other-only><a data-user-report href="{p}report.html">{L('このページを報告', 'Report this page')}</a></p>
    </details>
    <p class="small" data-guest-only><a href="{p}log.html#profile">{L('自分の記録も公開する', 'Publish your own log')}</a></p>
  </div>
</div>"""
    return pg, layout(site, pg, title=L("公開プロフィール", "Public profile"), body=body, page="log", scripts=["assets/profile.js"], noindex=True, ad=True, share=False)


def page_ranking(site, stores, ctx):
    pg = Page("ranking.html")
    p = pg.p
    body = f"""
<h1 class="page-title">{L('ランキング', 'Ranking')}</h1>
{hiroba_tabs(p, "ranking")}
<nav class="tabs subtabs" aria-label="{L('期間', 'Period')}" data-rank-tabs>
  <a href="#week" data-period="week" class="on">{L('週間', 'Week')}</a><a href="#month" data-period="month">{L('月間', 'Month')}</a><a href="#year" data-period="year">{L('年間', 'Year')}</a><a href="#all" data-period="all">{L('通算', 'All time')}</a>
</nav>
<section class="block">
  <div class="table-scroll"><table class="area-table rank-table">
    <tbody data-ranking><tr><td colspan="3" class="muted">{L('読み込み中…', 'Loading…')}</td></tr></tbody>
  </table></div>
  <p class="log-more" data-rank-more hidden><button class="btn" type="button"></button></p>
  <p class="small muted" data-ranking-total></p>
</section>
<div class="actions"><a class="btn btn-primary" href="{p}log.html#profile" data-guest-only>{L('自分の記録を公開してランキングに参加する', 'Publish your log and join')}</a></div>"""
    return pg, layout(site, pg, title=L("ランキング", "Ranking"), body=body, page="hiroba", scripts=["assets/profile.js"], noindex=True, ad=True,
                      og_image=L("assets/og/pages/ranking.png", None))


def page_feed(site, stores, ctx):
    pg = Page("feed.html")
    p = pg.p
    body = f"""
<h1 class="page-title">{L('みんなの最近の一杯', 'Recent bowls from everyone')}</h1>
{hiroba_tabs(p, "feed")}
<div class="with-side"><div class="with-side-main">
<a class="tl-compose" href="{p}log.html#add"><img class="u-photo" src="{pg.a}{asset('assets/avatar.svg')}" alt="" width="40" height="40"><span class="tl-compose-text">{L('今日の一杯を記録する', 'Log today’s bowl')}</span><span class="btn btn-primary btn-post">{L('記録する', 'Log')}</span></a>
<p class="small muted tl-compose-note" data-guest-only>{L('記録を公開すると、あなたの一杯もここに並びます。', 'Publish your log and your bowls show up here too.')} <a href="{p}log.html#profile">{L('公開する', 'Publish')}</a></p>
<ol class="timeline" data-feed><li class="muted">{L('読み込み中…', 'Loading…')}</li></ol>
<p class="small muted tl-more" data-feed-more hidden></p>
</div><div class="side-col"><!--side-ad--></div></div>"""
    return pg, layout(site, pg, title=L("みんなの最近の一杯", "Recent bowls from everyone"), body=body, page="hiroba", scripts=["assets/profile.js"], noindex=True, ad=True,
                      og_image=L("assets/og/pages/feed.png", None))


def page_log(site, stores, ctx):
    pg = Page("log.html")
    presets = L(["小ラーメン", "小豚ラーメン", "大ラーメン", "大豚ラーメン", "小ラーメン 麺少なめ", "汁なし", "つけ麺"],
                ["Small ramen", "Small ramen + extra pork", "Large ramen", "Large ramen + extra pork", "Small ramen, less noodles", "Shiru-nashi", "Tsukemen"])
    p, a = pg.p, pg.a  # a: 設定の欄の画像（assets）
    body = f"""
<header class="u-head">
  <a data-me-photo-link href="#" hidden><img class="u-photo u-photo-lg" data-me-photo src="{pg.a}{asset('assets/avatar.svg')}" alt="" width="64" height="64"></a>
  <div class="u-id"><h1 class="u-name" data-me-name>{L('マイ二郎ログ', 'My Jiro log')}</h1><p class="u-handle" data-me-handle-line hidden><a data-me-handle href="#"></a></p></div>
  <button class="btn btn-small" type="button" data-settings-btn aria-expanded="false" aria-controls="profile">{L('登録・ログイン', 'Sign up / Log in')}</button>
</header>
<p class="u-bio" data-me-bio hidden></p>
<div class="u-row">
  <ul class="u-facts small" data-me-facts hidden></ul>
  <button class="btn btn-primary btn-post" type="button" data-add-btn aria-expanded="false" aria-controls="add">{L('記録する', 'Add a visit')}</button>
</div>
<p class="small muted u-keep" data-keep-line hidden>{L('記録は非公開でサーバーにも預けています（', 'Your log is privately kept on our server (')}<button class="text-btn" type="button" data-keep-off>{L('預けない', 'stop')}</button>{L('）', ')')}</p>
<p class="small muted u-keep" data-keep-local hidden>{L('記録はこの端末の中だけです（', 'Your log is only on this device (')}<button class="text-btn" type="button" data-keep-on>{L('サーバーに預ける', 'keep it on the server')}</button>{L('）', ')')}</p>
<p class="small muted u-sync"><span data-sync-status></span></p>
<div class="token-box" data-where hidden></div>

{profile_notices()}
</div>
<section class="settings-panel" id="profile" data-settings hidden>
  <div class="block-head settings-head"><h2 data-settings-title>{L('登録・ログイン', 'Sign up / Log in')}</h2><button class="text-btn" type="button" data-settings-close>{L('閉じる', 'Close')}</button></div>
{profile_guest(p, a)}  <div data-settings-profile hidden>
    <div class="profile-edit" data-profile-edit>
      <label class="check public-switch"><input type="checkbox" data-public> {L('記録を公開する（公開ページ・ひろば・ランキングに載る）', 'Publish my log (your page, recent bowls and the ranking)')}</label>
      <p class="small muted" data-private-note hidden>{L('いまは公開していません。記録はサーバーに預けてあり、ほかの端末でログインすると戻せます。', 'Your log is private. It is kept on the server, so you can get it back by logging in on another device.')}</p>
      <p class="small" data-auto-note hidden>{L('記録は非公開でサーバーに預けてあります。この端末のデータが消えても、次に開いたときに自動で戻ります。機種変更に備えるなら、下のパスキーを作っておいてください。', 'Your log is privately kept on our server. If this browser’s data is cleared, it comes back automatically the next time you open the site. To keep it when you change phones, create a passkey below.')}</p>
      <div class="publish-box" data-publish-box hidden>
        <h3>{L('公開する（任意）', 'Publish (optional)')}</h3>
        <p class="small">{L('ニックネームと ID を決めると、公開ページ・ひろば・ランキングに載ります。', 'Pick a nickname and an ID to get your own page and appear in recent bowls and the ranking.')}</p>
        <form class="log-form" data-publish-form>
          <label>{L('ニックネーム', 'Nickname')}<input name="name" maxlength="20" required placeholder="{L('例: 野猿の民', 'e.g. Jiro Fan')}"></label>
          <label>{L('ID（ページの URL になる。英数字と _）', 'ID for your page URL (a–z, 0–9, _)')}<input name="handle" maxlength="20" required pattern="[A-Za-z0-9_]{{3,20}}" title="{L('英字・数字・_ で3〜20文字', '3–20 letters, digits or _')}" placeholder="{L('例: yaen_tami', 'e.g. jirofan')}" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
          <label class="full check"><input type="checkbox" name="show_dates"> {L('日付まで公開する', 'Show exact dates')}</label>
          <div class="full actions"><button class="btn btn-primary" type="submit">{L('公開する', 'Publish')}</button><span class="small muted" data-publish-msg></span></div>
        </form>
      </div>
      <div class="avatar-edit" data-avatar data-public-only>
        <img class="u-photo u-photo-lg" data-avatar-img src="{a}{asset('assets/avatar.svg')}" alt="" width="64" height="64">
        <div>
          <div class="actions"><label class="btn btn-small">{L('写真を選ぶ', 'Choose a photo')}<input type="file" accept="image/*" data-avatar-file hidden></label><button class="btn btn-small" type="button" data-avatar-remove hidden>{L('写真を消す', 'Delete photo')}</button><span class="small muted" data-avatar-msg></span></div>
          <div class="avatar-crop" data-avatar-crop hidden>
            <canvas width="480" height="480" data-avatar-canvas aria-label="{L('写真の切り抜き', 'Photo crop')}"></canvas>
            <label class="small avatar-zoom">{L('拡大', 'Zoom')}<input type="range" min="1" max="4" step="0.01" value="1" data-avatar-zoom></label>
            <p class="small muted">{L('ドラッグで移動・2本指で拡大', 'Drag to move, pinch to zoom')}</p>
            <div class="actions"><button class="btn btn-small btn-primary" type="button" data-avatar-ok>{L('この写真にする', 'Use this photo')}</button><button class="btn btn-small" type="button" data-avatar-cancel>{L('やめる', 'Cancel')}</button></div>
          </div>
        </div>
      </div>
      <form class="log-form" data-profile-form data-public-only>
        <label>{L('ニックネーム', 'Nickname')}<input name="name" maxlength="20" required></label>
        <label>{L('ホーム二郎', 'Home Jiro')}<select name="fav0" data-fav></select></label>
        <label>{L('X の ID', 'X handle')}<input name="x" maxlength="16" placeholder="@jirolog_fan" autocapitalize="off" spellcheck="false"></label>
        <label class="full">{L('ひとこと', 'Bio')}<textarea name="bio" rows="2" maxlength="80" placeholder="{L('例: 週3で三田。目標は全店制覇', 'e.g. Mita three times a week; aiming for every shop')}"></textarea></label>
        <div class="full actions profile-actions"><button class="btn btn-primary" type="submit">{L('保存する', 'Save')}</button><button class="btn" type="button" data-settings-close>{L('閉じる', 'Close')}</button><span class="small muted" data-profile-msg></span></div>
      </form>
      <details class="settings-more">
      <summary>{L('その他の設定', 'More settings')}<span class="small muted">{L('パスキー・合言葉・ログアウト', 'Passkeys, passphrase, log out')}</span></summary>
      <label class="check" data-public-only><input type="checkbox" data-show-dates> {L('日付まで公開する', 'Show exact dates')}</label>
      <div class="profile-settings">
      <div data-pk-manage hidden>
        <h3>{L('パスキー', 'Passkeys')}</h3>
        <ul class="pk-list small" data-pk-list></ul>
        <div class="actions"><button class="btn btn-small" type="button" data-pk-create>{L('この端末でパスキーを作る', 'Create a passkey on this device')}</button><span class="small muted" data-pk-msg></span></div>
      </div>
      <h3>{L('合言葉', 'Passphrase')}</h3>
      <p class="small"><code data-token hidden></code> <button class="btn btn-small" type="button" data-token-show>{L('表示', 'Show')}</button> <button class="btn btn-small" type="button" data-token-copy2>{L('コピー', 'Copy')}</button></p>
      <div class="actions"><button class="btn btn-small" type="button" data-unlink>{L('ログアウト', 'Log out')}</button>
        <button class="btn btn-small btn-danger" type="button" data-unpublish>{L('登録を消す', 'Delete account')}</button></div>
      </div>
      </details>
    </div>
  </div>
</section>

<section class="block add-box" id="add" data-add-box hidden>
  <div class="block-head"><h2 data-add-title>{L('記録する', 'Add a visit')}</h2><button class="text-btn" type="button" data-add-close>{L('閉じる', 'Close')}</button></div>
  <form class="log-form" data-log-form>
    <label>{L('店', 'Shop')}<select name="store" required></select></label>
    <label>{L('日付', 'Date')}<input type="date" name="date" required></label>
    <label>{L('メニュー', 'What you ordered')}<select name="pick"></select></label>
    <label data-free hidden>{L('メニュー（自由入力）', 'Your order')}<input type="text" name="menu" placeholder="{e(presets[0])}" list="menu-presets"></label>
    <datalist id="menu-presets">{''.join(f'<option value="{e(x)}">' for x in presets)}</datalist>
    <fieldset class="full addons" data-addons hidden><legend>{L('追加・トッピング', 'Add-ons & toppings')}</legend><div class="toggles" data-addon-list></div></fieldset>
    <p class="full small muted" data-total></p>
    <label>{L('コール', 'Call (toppings)')}<input type="text" name="call" placeholder="{L('ヤサイニンニクアブラ', 'yasai ninniku abura')}"></label>
    <label>{L('満足度', 'Rating')}<select name="rating"><option value="">—</option><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select></label>
    <label class="full" data-comment-on hidden>{L('コメント（ひろばと公開ページに出ます。140字まで）', 'Comment (shown publicly, up to 140 characters)')}<textarea name="comment" rows="2" maxlength="140" placeholder="{L('今日の一杯をひとこと', 'A word about this bowl')}"></textarea></label>
    <label class="full">{L('メモ（自分だけ。公開されません）', 'Private notes (never shown publicly)')}<textarea name="memo" rows="2" placeholder="{L('乳化具合、豚、並び時間など', 'Soup, pork, how long you queued…')}"></textarea></label>
    <div class="full photo-field">
      <div data-photo-on hidden>
        <div class="actions"><label class="btn btn-small">{L('写真を貼る', 'Add a photo')}<input type="file" accept="image/*" data-photo-file hidden></label><img class="photo-preview" data-photo-preview alt="" hidden><button class="text-btn" type="button" data-photo-clear hidden>{L('消す', 'Remove')}</button></div>
        <p class="small muted">{L('写真は公開ページと「みんなの最近の一杯」に出ます。', 'Photos appear on your public page and in recent bowls.')}</p>
      </div>
      <p class="small muted" data-photo-off>{L('写真は<a href="#profile">登録</a>すると貼れます。', 'Sign up to add photos (<a href="#profile">Sign up / Log in</a>).')}</p>
      <p class="small muted" data-photo-private hidden>{L('写真は<a href="#profile">記録を公開</a>すると貼れます。', 'Publish your log to add photos (<a href="#profile">settings</a>).')}</p>
    </div>
    <div class="full actions"><button class="btn btn-primary" type="submit" data-add-submit>{L('記録する', 'Save')}</button><span class="small muted" data-log-msg></span></div>
  </form>
</section>

<p class="u-counts" data-periods></p>

<details class="block fold">
  <summary class="block-head"><h2>{L('制覇状況', 'Progress')}</h2></summary>
  <div class="stats" data-stats></div>
  <div class="progress"><div class="bar"><span data-bar style="width:0%"></span></div></div>
  <div class="stamp-box" data-stamps></div>
</details>



<details class="block fold">
  <summary class="block-head"><h2>{L('記録一覧', 'Your visits')}</h2><span class="small muted" data-log-count></span></summary>
  <p class="log-filter"><select data-log-month aria-label="{L('表示する期間', 'Period to show')}" hidden></select></p>
  <ol class="log-list" data-log-list></ol>
  <p class="log-more" data-log-more hidden><button class="btn" type="button"></button></p>
</details>

<details class="block fold" id="more">
  <summary class="block-head"><h2>{L('その他', 'More')}</h2></summary>
  <div data-share-box hidden>
    <h3>{L('シェア', 'Share')}</h3>
    <div class="actions"><button class="btn btn-small" type="button" data-profile-copy>{L('公開ページのリンクをコピー', 'Copy your page link')}</button><a class="btn btn-small" data-profile-x href="#" target="_blank" rel="noopener">{L('X でシェア', 'Share on X')}</a></div>
  </div>
  <h3>{L('バックアップ', 'Backup')}</h3>
  <div class="actions">
    <button class="btn btn-small" data-export>{L('JSON で書き出す', 'Export JSON')}</button>
    <label class="btn btn-small">{L('JSON を読み込む', 'Import JSON')}<input type="file" accept="application/json" data-import hidden></label>
    <button class="btn btn-small btn-danger" data-clear>{L('すべて消す', 'Delete all')}</button>
  </div>
  <p class="muted small">{L('書き出した JSON には合言葉も入るので、人に渡さないでください。', 'The exported JSON contains your passphrase. Do not share it.')}</p>
</details>
"""
    return pg, layout(site, pg, title=L("マイ二郎ログ（二郎の記録・全店制覇スタンプ）", "My Jiro log: record your Ramen Jiro visits"), body=body, page="log", scripts=["assets/log.js", "assets/account.js"], share=False,
                      description=L("食べた直系ラーメン二郎を記録する無料のログ。登録なしですぐ使え、行った店がスタンプで埋まって全店制覇を目指せる。記録を公開すると、ランキングやひろばにも載る。", "A free log for your Ramen Jiro visits. No sign-up needed: each shop you visit fills a stamp as you work toward visiting them all. Publish your log to join the ranking and the recent bowls feed."), ad=True)


def page_news(site, stores, ctx):
    pg = Page("news.html")
    p = pg.p
    items = ctx["news"]
    news_html = ('<ul class="news-list">' + "".join(news_item(n, ctx, p) for n in items) + "</ul>") if items else f"<p class=muted>{L('まだありません', 'Nothing yet')}</p>"
    body = f"""
<h1 class="page-title">{L('ニュース', 'News')}</h1>
<p class="muted small">{L('直系二郎の開店・閉店・移転・休業のできごと。日付と出典が確かなものだけ載せています。', 'Openings, closings, moves and long breaks. Only items with a firm date and source are listed.')}</p>
<div class="block">{news_html}</div>"""
    return pg, layout(site, pg, title=L("ニュース", "News"), body=body, page="news", ad=True,
                      description=L("直系ラーメン二郎の開店・閉店・移転・休業ニュース。", "Ramen Jiro openings, closings and moves."))


def content_file(name):
    if LANG == "en" and (CONTENT / "en" / name).exists():
        return (CONTENT / "en" / name).read_text(encoding="utf-8")
    return (CONTENT / name).read_text(encoding="utf-8")


def guide_tabs(p, current):
    """「はじめて」の中の切り替え（流れ・用語集）。別々のページにして、押した方だけを出す。"""
    items = [("flow", f"{p}guide.html", L("流れ", "Step by step")), ("glossary", f"{p}glossary.html", L("用語集", "Glossary"))]
    return ('<nav class="tabs" aria-label="' + L("はじめて", "How to order") + '">' +
            "".join(f'<a href="{href}"{" class=on aria-current=page" if k == current else ""}>{label}</a>' for k, href, label in items) + "</nav>")


def page_guide(site, stores, ctx):
    """はじめての二郎（流れ）。用語集は glossary.html に分けている。"""
    pg = Page("guide.html")
    guide = markdown(content_file("guide.md")).replace("</h1>", "</h1>" + guide_tabs(pg.p, "flow"), 1)
    return pg, layout(site, pg, title=L("はじめての二郎", "How to order at Ramen Jiro"), body=f'<article class="prose">{guide}</article>', page="guide",
                      description=L("初めて直系ラーメン二郎に行く人向けの、食券からコール、食べ終わりまでの流れ。",
                                    "A step-by-step guide to your first Ramen Jiro: tickets, the topping call and etiquette."),
                      ad=True)


def page_glossary(site, stores, ctx):
    pg = Page("glossary.html")
    gl = markdown(content_file("glossary.md")).replace("</h1>", "</h1>" + guide_tabs(pg.p, "glossary"), 1)
    return pg, layout(site, pg, title=L("二郎用語集", "Jiro glossary"), body=f'<article class="prose">{gl}</article>', page="guide",
                      description=L("ニンニク・ヤサイ・アブラ・カラメ・ロット・天地返しなど、ラーメン二郎でよく使われる言葉の意味。",
                                    "What Jiro words like ninniku, yasai, abura, karame and lot mean."),
                      ad=True)


def page_md(site, stores, ctx, key, title, desc, md_name, ja_only=False):
    pg = Page(f"{key}.html")
    return pg, layout(site, pg, title=title, body=f'<article class="prose">{markdown(content_file(md_name))}</article>', page=key, description=desc,
                      ja_only=ja_only, ad=True)


REPORT_KINDS = [("typo", "誤植・表記の誤り", "Typo or wording"), ("hours", "営業時間・定休日", "Hours or closing days"),
                ("menu", "メニュー・価格", "Menu or prices"), ("status", "閉店・移転・休業・再開", "Closed, moved, paused or reopened"),
                ("access", "住所・アクセス・地図", "Address, access or map"), ("lineage", "系譜", "Lineage"),
                ("english", "英語の表記", "English wording"),
                ("profile", "公開プロフィール（不適切な名前など）", "Public profile (e.g. offensive name)"), ("other", "その他", "Other")]


def page_report(site, stores, ctx):
    pg = Page("report.html")
    endpoint = site.get("report_endpoint") or ""
    opts = "".join(f'<option value="{e(s["id"])}">{e(short_name(s))}{L("（閉店）", " (closed)") if s.get("status") == "closed" else ""}</option>' for s in stores)
    kinds = "".join(f'<option value="{k}">{e(L(ja, en))}</option>' for k, ja, en in REPORT_KINDS)
    send = (f'<button class="btn btn-primary" type="submit">{L("送信する", "Send")}</button>' if endpoint else "")
    how = (L("「送信する」でサイト運営者に届きます。", "Press Send and it goes to the site owner.") if endpoint else
           L("下の「報告文」をコピーして、サイト運営者に送ってください。", "Copy the report below and send it to the site owner."))
    body = f"""
<h1 class="page-title">{L('誤りを報告', 'Report a mistake')}</h1>
<p>{L('誤植や、営業時間・価格などの情報の誤りを見つけたら教えてください。分かる範囲で大丈夫です。', 'Found a typo or wrong information (hours, prices…)? Let us know — fill in whatever you can.')} {how}</p>
<section class="block">
  <form class="log-form report-form" data-report-form data-endpoint="{e(endpoint)}">
    <label>{L('店', 'Shop')}<select name="store"><option value="">{L('（店以外のページ）', '(not about a shop)')}</option>{opts}</select></label>
    <label>{L('種類', 'Type')}<select name="kind" required>{kinds}</select></label>
    <label class="full">{L('ページ', 'Page')}<input type="text" name="page" placeholder="stores/mita.html"></label>
    <label class="full">{L('いまの表記（間違っているところ）', 'What it says now')}<textarea name="current" rows="2" required></textarea></label>
    <label class="full">{L('正しい内容', 'What it should say')}<textarea name="correct" rows="2" required></textarea></label>
    <label class="hp" aria-hidden="true">website<input type="text" name="website" tabindex="-1" autocomplete="off"></label>
    <label class="full">{L('情報源（URL・日付）', 'Source (URL and date)')}<input type="text" name="source" placeholder="{L('例: 公式X 2026-10-01 の告知', 'e.g. official X post, 2026-10-01')}"></label>
    <div class="full actions">{send}<button class="btn" type="button" data-copy>{L('報告文をコピー', 'Copy report')}</button><span class="small muted" data-report-msg></span></div>
  </form>
</section>
<section class="block">
  <h2>{L('報告文', 'Report')}</h2>
  <pre class="report-preview" data-report-preview></pre>
</section>"""
    return pg, layout(site, pg, title=L("誤りを報告", "Report a mistake"), body=body, page="report", scripts=["assets/report.js"],
                      description=L("二郎ログの誤植・情報の誤りを報告するフォーム。", "Report a typo or wrong information on Jiro Log."))


def page_about(site, stores, ctx):
    pg = Page("about.html")
    dm = ctx["daisukiman"]
    prof = dm.get("profile") or {}
    if LANG == "en":
        facts_src = (TR.get("daisukiman") or {}).get("facts") or []
        tips_src = (TR.get("daisukiman") or {}).get("tips") or []
    else:
        facts_src, tips_src = prof.get("facts") or [], dm.get("tips") or []
    facts = "".join(f"<li>{e(f['text'])}{src_link(f.get('source'))}{date_span(f.get('date'))}</li>" for f in facts_src)
    tips = "".join(f"<li>{e(t['text'])}{src_link(t.get('source'))}</li>" for t in tips_src)
    n_articles = sum(1 for a in ctx["articles"] if a.get("store_id"))
    counts = L(f"収録: ラーメンシーンの記事 {n_articles} 本、直系二郎大好きマンの動画 {len(ctx['videos'])} 本・投稿 {len(dm.get('posts', []))} 件へのリンク。",
               f"Indexed: {n_articles} Ramen Scene articles, {len(ctx['videos'])} videos and {len(dm.get('posts', []))} posts by Chokkei Jiro Daisuki Man.")
    extra = f"""
<h2>{L('直系二郎大好きマンについて（公開プロフィールより）', 'About Chokkei Jiro Daisuki Man (from their public profile)')}</h2>
<ul>{facts or f'<li class=muted>{L("未収録", "Not yet added")}</li>'}</ul>
{f'<h3>{L("本人が語っている楽しみ方", "Their tips")}</h3><ul>{tips}</ul>' if tips else ''}
<p class="small">{counts}</p>"""
    return pg, layout(site, pg, title=L("このサイトについて", "About"),
                      body=f'<article class="prose">{markdown(content_file("about.md"))}{extra}</article>', page="about",
                      description=L("二郎ログの情報源・方針・免責事項。", "Sources, policies and disclaimer for Jiro Log."))


# ---------------------------------------------------------------- 簡易 Markdown

def inline(s):
    s = e(s)
    s = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", s)
    s = re.sub(r"`(.+?)`", r"<code>\1</code>", s)
    s = re.sub(r"\[(.+?)\]\((.+?)\)", lambda m: f'<a href="{m.group(2)}"' + (' rel="noopener" target="_blank"' if m.group(2).startswith("http") else "") + f">{m.group(1)}</a>", s)
    return s


def term_id(term):
    return re.sub(r"[\s*（）()？?]+", "", term.split(" / ")[0])


def markdown(src):
    """見出し・段落・箇条書き・番号リスト・定義リスト（「用語 :: 説明」）・引用だけ対応。"""
    out, para, lst = [], [], None

    def end_para():
        nonlocal para
        if para:
            out.append("<p>" + inline(" ".join(para)) + "</p>")
            para = []

    def flush():
        nonlocal lst
        end_para()
        if lst:
            tag, items = lst
            if tag == "dl":
                out.append('<dl class="terms">' + "".join(f'<div id="{e(term_id(k))}"><dt>{inline(k)}</dt><dd>{inline(v)}</dd></div>' for k, v in items) + "</dl>")
            else:
                out.append(f"<{tag}>" + "".join(f"<li>{inline(i)}</li>" for i in items) + f"</{tag}>")
            lst = None

    for line in src.splitlines():
        s = line.rstrip()
        if not s.strip():
            flush()
            continue
        m = re.match(r"^(#{1,3})\s+(.*)$", s)
        if m:
            flush()
            lvl, text = len(m.group(1)), m.group(2)
            anchor = re.sub(r"\s+", "-", text)
            out.append(f'<h{lvl} id="{e(anchor)}">{inline(text)}</h{lvl}>')
            continue
        m = re.match(r"^\s*[-*]\s+(.*)$", s)
        n = re.match(r"^\s*\d+\.\s+(.*)$", s)
        d = re.match(r"^(.+?)\s::\s(.+)$", s)
        kind, val = (("ul", m.group(1)) if m else ("ol", n.group(1)) if n else ("dl", (d.group(1), d.group(2))) if d else (None, None))
        if kind:
            end_para()
            if not lst or lst[0] != kind:
                flush()
                lst = (kind, [])
            lst[1].append(val)
            continue
        if s.startswith("> "):
            flush()
            out.append('<p class="callout">' + inline(s[2:]) + "</p>")
            continue
        if lst:
            flush()
        para.append(s.strip())
    flush()
    return "\n".join(out)


# ---------------------------------------------------------------- フィード（scripts/fetch_feeds.py が作る data/feeds.json）

def merge_feeds(ctx, feeds):
    """フィードの新着を、手作業の索引（ramenscene.json / daisukiman.json）に足す。URL が同じものは索引を優先。"""
    exclude = ctx.get("feed_exclude") or []
    feeds = {k: [x for x in v if not any(w in x.get("title", "") for w in exclude)] if isinstance(v, list) else v
             for k, v in feeds.items()}
    known = {a["url"].rstrip("/") for a in ctx["articles"]}
    for it in feeds.get("ramenscene", []):
        if it["url"].rstrip("/") not in known:
            ctx["articles"].append({"url": it["url"], "title": it["title"], "date": it.get("date"),
                                    "store_id": (it.get("store_ids") or [None])[0], "kind": "jiro" if it.get("store_ids") else "other"})
    known_v = {youtube_id(v["url"]) for v in ctx["videos"]}
    for it in feeds.get("youtube", []):
        if youtube_id(it["url"]) not in known_v:
            ctx["videos"].append({"url": it["url"], "title": it["title"], "date": it.get("date"), "store_ids": it.get("store_ids") or []})
    known_s = {youtube_id(v["url"]) for v in ctx.get("susuru", [])}
    for it in feeds.get("susuru", []):
        if it.get("store_ids") and youtube_id(it["url"]) not in known_s:
            ctx.setdefault("susuru", []).append({"url": it["url"], "title": it["title"], "date": it.get("date"), "store_ids": it["store_ids"]})
    feed = ([dict(x, kind="article", source=L("ラーメンシーン", "Ramen Scene")) for x in feeds.get("ramenscene", [])] +
            [dict(x, kind="video", source="YouTube") for x in feeds.get("youtube", [])])
    feed.sort(key=lambda x: x.get("date") or "", reverse=True)
    return feed


# ---------------------------------------------------------------- 書き出し

TAKEOUT_RE = re.compile(r"持ち帰り|テイクアウト|お土産|豚一本")
ADDON_RE = re.compile(r"変更|追加|増し|増券|トッピング|たまご|玉子|卵|味玉|うずら|ネギ|ねぎ|キムチ|生姜|しょうが|ショウガ|チーズ|マヨ|ニラ|海苔|のり|ライス|ドリンク|飲料")


BOWL_RE = re.compile(r"ラーメン|つけ麺|つけめん|汁なし|まぜそば|沖縄そば|プチ二郎|^(?:小|大|中|並|ミニ|少なめ|半分|プチ|特盛|大盛|豚|ぶた|ブタ|麺少なめ)")
# ADDON_RE をそのまま使うと「ミニラーメン」が「ニラ」に当たるので、ここでは別に書く
NOT_BOWL_RE = re.compile(r"鍋|ビール|茶|エプロン|マシ|脂|学割|学生|県民|変更|追加|増し|増券|トッピング|たまご|玉子|卵|味玉|うずら|ネギ|ねぎ|"
                         r"キムチ|生姜|しょうが|ショウガ|チーズ|マヨ|(?<!ミ)ニラ|海苔|のり|ライス|ドリンク|飲料|" + TAKEOUT_RE.pattern)


def is_bowl(m):
    """検索結果用の値段の幅に入れてよい、ふつうに頼める一杯か。追加券・トッピング・飲み物・鍋・持ち帰り・学割などの限られた値段は入れない。
    名前のかっこの中（「ヤサイの代わりにネギ」などの説明）は見ない。"""
    price = m.get("price")
    core = re.sub(r"（[^）]*）|\([^)]*\)", "", m["name"]).strip()
    return isinstance(price, int) and price >= 500 and bool(BOWL_RE.search(core)) and not NOT_BOWL_RE.search(core)


def menu_kind(name, price):
    """記録フォーム用の分類: main（ラーメン類）/ add（追加券・トッピング）/ take（持ち帰り）"""
    if TAKEOUT_RE.search(name):
        return "take"
    if "変更" in name or "追加" in name:
        return "add"
    if "ラーメン" in name or "つけ麺" in name or "汁なし" in name or "そば" in name or re.match(r"^(小|大|少なめ|ミニ|麺)", name):
        return "main"
    if ADDON_RE.search(name):
        return "add"
    return "add" if isinstance(price, int) and price < 300 else "main"


def js_store(s, geo):
    global LANG
    g = geo.get(s["id"]) or {}
    out = {"id": s["id"], "pref": s.get("prefecture"), "area": area_of(s), "status": s.get("status", "open"),
           "hours": s.get("hours") or {}, "lat": g.get("lat"), "lng": g.get("lng")}
    if s.get("status") != "closed":
        out["fn"], out["ad"] = s["name"], s.get("address") or ""
    menu = live_menu(s)
    out["menu"] = [{"n": m["name"], "p": m.get("price") if isinstance(m.get("price"), int) else None,
                    "k": menu_kind(m["name"], m.get("price"))} for m in menu]
    for lang in ("ja", "en"):
        LANG = lang
        sfx = "" if lang == "ja" else "_en"
        if lang == "en":
            for item, m in zip(out["menu"], menu):
                item["e"] = menu_name(s, m)
        out["name" + sfx] = short_name(s)
        out["nick" + sfx] = sv(s, "nickname")
        out["area_label" + sfx] = area_label(area_of(s))
        out["access" + sfx] = (sv(s, "access") or [])[:1]
        out["closed_text" + sfx] = closed_days(s)
    LANG = "ja"
    sp = season_sp(s)
    if sp:
        out["sp"] = sp
    return out


# 古いアドレス（jirolog.pages.dev）のブラウザに保存されたマイ二郎ログを、jirolog.com へ持っていくページ。
# 記録を base64url にして jirolog.com/log の #migrate= に付けて移る（log.js が確認してから取り込む）
BRIDGE_HTML = r"""<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>記録を引き継いでいます｜二郎ログ</title></head>
<body style="font-family:system-ui,sans-serif;padding:24px;line-height:1.7">
<p>マイ二郎ログの記録を、新しいアドレス（jirolog.com）に引き継いでいます…</p>
<p><a href="https://jirolog.com/log">進まないときはこちら</a></p>
<script>
(function () {
  var back = new URLSearchParams(location.search).get("back");
  if (back !== "/log" && back !== "/en/log") back = "/log";
  var target = "https://jirolog.com" + back, raw = null;
  try { raw = localStorage.getItem("jirolog.v1"); } catch (e) { /* 読めない環境 */ }
  if (location.hostname === "jirolog.pages.dev" && raw) {
    try {
      var data = JSON.parse(raw);
      if (data && data.entries && data.entries.length) {
        var b64 = btoa(unescape(encodeURIComponent(JSON.stringify({ entries: data.entries }))));
        if (b64.length < 1500000) target += "#migrate=" + b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      }
    } catch (e) { /* 壊れた記録は送らない */ }
  }
  location.replace(target);
})();
</script>
</body></html>
"""


def main():
    global LANG, TR
    stores = load("stores.json", [])
    special = load("special_hours.json", {}) or {}
    problems = validate.check_stores(stores) + validate.check_special(special, {s["id"] for s in stores})
    for msg in problems:
        print("  warn:", msg)
    SEASONS[:] = special.get("seasons") or []
    TR = load("en.json", {}) or {}
    missing_en = [s["id"] for s in stores if s["id"] not in (TR.get("stores") or {})]
    if missing_en:
        print(f"  note: 英訳のない店 {len(missing_en)} 件（日本語で表示）: {' '.join(missing_en[:10])}{' …' if len(missing_en) > 10 else ''}")

    geo = load("geo.json", {})
    holidays = load("holidays.json", {})
    TAKEOUT.clear()
    TAKEOUT.update((load("takeout.json", {}) or {}).get("stores") or {})
    HOLIDAYS.clear()
    HOLIDAYS.update(holidays)
    feeds = load("feeds.json", {}) or {}
    rs = load("ramenscene.json", {"articles": []})
    dm = load("daisukiman.json", {}) or {}
    su = load("susuru.json", {}) or {}
    ctx = {
        "geo": geo,
        "news": sorted(load("news.json", []), key=lambda n: n.get("date") or "", reverse=True),
        "ramenscene": rs,
        "daisukiman": dm,
        "articles": list(rs.get("articles", [])),
        "videos": list(dm.get("videos", [])),
        "susuru": list(su.get("videos", [])),
        "susuru_channel": (su.get("channel") or {}).get("url") or "https://www.youtube.com/channel/UCXcjvt8cOfwtcqaMeE7-hqA",
        "stores": stores,
        "by_id": {s["id"]: s for s in stores},
        "lineage": lineage_index(load("lineage.json", {}) or {}, stores),
        "feed_fetched": feeds.get("fetched"),
        "holidays": holidays,
        "today": dt.datetime.now(dt.timezone(dt.timedelta(hours=9))).date(),
        "near": nearest(stores, geo),
        "area_pages": area_pages(stores),
    }
    MERGED.clear()
    MERGED.update({s["id"]: s["successor_id"] for s in stores if superseded(s, ctx["by_id"])})
    site = load("site.json")
    ctx["feed_exclude"] = site.get("feed_exclude") or []
    site["_updated"] = max([s.get("checked") or "" for s in stores] + [""]) or dt.date.today().isoformat()

    if DIST.exists():
        shutil.rmtree(DIST)
    DIST.mkdir(parents=True)
    shutil.copytree(STATIC, DIST / "assets")
    payload = {"stores": [js_store(s, geo) for s in stores], "holidays": holidays, "updated": site["_updated"]}
    if data_season():
        payload["season"] = {"label": data_season().get("label") or "特別営業", "label_en": data_season().get("label_en") or "special hours"}
    (DIST / "assets" / "data.js").write_text(
        "window.JIRO=" + json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf-8")

    written = []
    lastmod = {}
    for lang in ("ja", "en"):
        LANG = lang
        # 店舗ページなどで使う索引にもフィード分を足す（言語に依存しない）
        base = dict(ctx)
        base["articles"], base["videos"], base["susuru"] = list(ctx["articles"]), list(ctx["videos"]), list(ctx["susuru"])
        merge_feeds(base, feeds)
        jobs = [(page_index,), (page_stores,), (page_closed,), (page_lineage,), (page_map,), (page_log,), (page_news,), (page_about,), (page_report,),
                (page_profile,), (page_ranking,), (page_feed,),
                (page_guide,), (page_glossary,)]
        for kind in season_kinds_built():
            jobs.append((page_season, kind))
        if lang == "ja":   # プライバシーポリシーは日本語版だけ
            jobs.append((page_md, "privacy", "プライバシーポリシー", "二郎ログの広告・Cookie・外部サービスへの送信・お問い合わせについて。", "privacy.md", True))
        pages = [fn(site, stores, base, *args) for fn, *args in jobs]
        pages += [page_store(site, s, base) for s in stores if s["id"] not in MERGED]
        pages += [page_area(site, stores, base, a, slug) for a, slug in base["area_pages"].items()]
        pages += [page_list(site, stores, base, key) for key in LISTS]
        for pg, text in pages:
            out = DIST / pg.out
            out.parent.mkdir(parents=True, exist_ok=True)
            out.write_text(prettify_links(text), encoding="utf-8")
            written.append(pg.out)
            lastmod[pg.out] = next((s.get("checked") for s in stores if pg.path == f"stores/{s['id']}.html" and s.get("checked")), None)
            for kind in season_kinds_built():
                if pg.path == f"lists/{SEASON_KINDS[kind]['slug']}.html":
                    lastmod[pg.out] = latest_season(kind)["checked"]
        out404 = DIST / ("404.html" if lang == "ja" else "en/404.html")
        out404.write_text(prettify_links(page_404(site, stores, base)), encoding="utf-8")
    LANG = "ja"

    # マイ二郎ログの引き継ぎページ（functions/_middleware.js が古いアドレス jirolog.pages.dev でだけ開かせる）
    (DIST / "bridge.html").write_text(BRIDGE_HTML, encoding="utf-8")
    # 移転前の店舗の旧 URL → 今の店のページ（301）。_redirects は Pages Functions を通る URL には効かないので、
    # その URL だけ _routes.json で Functions から外す（Cloudflare の決まりで include と exclude は合わせて100件まで）
    moved = []
    for old, new in sorted(MERGED.items()):
        for pre in ("", "/en"):
            moved += [(f"{pre}/stores/{old}", f"{pre}/stores/{new}"), (f"{pre}/stores/{old}.html", f"{pre}/stores/{new}")]
    to = (site.get("base_url") or "").rstrip("/")   # 絶対 URL にして、古いアドレス jirolog.pages.dev から来ても転送1回で着くように
    (DIST / "_redirects").write_text("".join(f"{a} {to}{b} 301\n" for a, b in moved), encoding="utf-8")
    # Pages Functions（転送）を通すのはページだけ。画像などは通さない
    exclude = ["/assets/*"] + [a for a, _ in moved]
    assert len(exclude) + 1 <= 100, "_routes.json の件数が Cloudflare の上限（100）を超える"
    (DIST / "_routes.json").write_text(json.dumps({"version": 1, "include": ["/*"], "exclude": exclude}), encoding="utf-8")

    # 公開プロフィールの集計で使う店 id の一覧（report-worker が読む。閉店した店も含む）
    (DIST / "store-ids.json").write_text(json.dumps({"ids": [s["id"] for s in stores]}, separators=(",", ":")), encoding="utf-8")
    # オフライン対応: Service Worker はサイトの一番上に置く（/sw.js）。初めて入ったときに保存するページの一覧も書く
    shutil.copy(STATIC / "sw.js", DIST / "sw.js")
    core = ["/", "/stores/", "/log", "/map", "/guide", "/glossary", "/ranking", "/feed", "/news", "/lineage", "/stores/closed"] + [f"/lists/{k}" for k in LISTS]
    shop_pages = [f"/stores/{s['id']}" for s in stores if s.get("status") in ("open", "temporarily_closed", "upcoming")]
    (DIST / "offline.json").write_text(json.dumps({"core": core, "pages": shop_pages}, separators=(",", ":")), encoding="utf-8")

    if site.get("indexnow_key"):
        # IndexNow（Bing など）に更新を知らせるときの確認用ファイル
        (DIST / f"{site['indexnow_key']}.txt").write_text(site["indexnow_key"], encoding="utf-8")

    if site.get("base_url"):
        b = site["base_url"].rstrip("/")
        noindex = {"u/index.html", "ranking.html", "feed.html", "en/u/index.html", "en/ranking.html", "en/feed.html"}
        noindex |= {f"{pre}lists/{k}.html" for k in NOINDEX_LISTS for pre in ("", "en/")}
        # 更新日はビルドした日ではなくデータの日付（ページの「データ更新」と同じ）。トップとニュースは新しいニュースの日付も見る
        news_day = max([n["date"][:10] for n in ctx["news"] if len(n.get("date") or "") >= 10] + [""])
        for path in ("index.html", "news.html", "en/index.html", "en/news.html"):
            lastmod[path] = max(lastmod.get(path) or "", site["_updated"], news_day)
        urls = "".join(f"<url><loc>{e(b + '/' + pretty(path))}</loc><lastmod>{lastmod.get(path) or site['_updated']}</lastmod></url>" for path in written if path not in noindex)
        (DIST / "sitemap.xml").write_text(
            f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{urls}</urlset>\n', encoding="utf-8")
        (DIST / "robots.txt").write_text(f"User-agent: *\nAllow: /\nSitemap: {b}/sitemap.xml\n", encoding="utf-8")
        # 移転前のアドレスの一覧（jirolog.pages.dev/sitemap-old.xml でだけ開く。Search Console の旧プロパティに出して、
        # 旧 URL の読み直しと 301 の発見を早める。移転の評価が移りきったら消してよい）
        old_urls = "".join(f"<url><loc>{e(OLD_BASE + '/' + pretty(path))}</loc><lastmod>{MOVED_ON}</lastmod></url>" for path in written)
        (DIST / "sitemap-old.xml").write_text(
            f'<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">{old_urls}</urlset>\n', encoding="utf-8")
    if site.get("adsense_client"):
        pub = site["adsense_client"].removeprefix("ca-")
        (DIST / "ads.txt").write_text(f"google.com, {pub}, DIRECT, f08c47fec0942fa0\n", encoding="utf-8")

    print(f"built {len(written)} pages ({len(stores)} stores × ja/en), {len(problems)} warnings -> {DIST}")


if __name__ == "__main__":
    main()
