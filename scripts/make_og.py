#!/usr/bin/env python3
"""シェア用の画像（1200×630）とホーム画面用のアイコンを、手元の Google Chrome で作る。

    python3 scripts/make_og.py            # 足りない画像だけ作る
    python3 scripts/make_og.py --force    # 全部作り直す

出力は static/og/（サイト全体用 site.png・各店 stores/<id>.png・条件別の一覧 lists/<key>.png・
ランキングなどのページ pages/<name>.png）と static/icon-*.png。
画像は店名など変わりにくい内容だけなので、店や一覧が増えたときに実行して、できた画像をコミットする。
（Cloudflare Pages のビルドでは Chrome が使えないため、ビルド時には作らない）

見た目はサイトに合わせる: 上に黄色の帯とロゴ、白地に太字の題、右下に既定のアイコン（ヤサイを盛った丼）。
影や太い枠は使わない。
"""
import base64
import html
import json
import pathlib
import re
import subprocess
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
STATIC = ROOT / "static"
CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
FONTS = '<link href="https://fonts.googleapis.com/css2?family=Dela+Gothic+One&family=Noto+Sans+JP:wght@700;900&display=block" rel="stylesheet">'
BOWL = "data:image/svg+xml;base64," + base64.b64encode((STATIC / "avatar.svg").read_bytes()).decode()

BASE_CSS = """
* { box-sizing: border-box; margin: 0; }
html, body { width: %(w)dpx; height: %(h)dpx; overflow: hidden; }
body { background: #ffffff; color: #1a1a1a; font-family: "Noto Sans JP", sans-serif; font-weight: 900; }
.band { position: absolute; left: 0; right: 0; top: 0; height: 132px; background: #ffd400; border-bottom: 6px solid #1a1a1a; }
.logo { position: absolute; left: 64px; top: 30px; font-family: "Dela Gothic One"; font-size: 66px; line-height: 1; }
.logo em { font-style: normal; color: #d40011; }
.url { position: absolute; right: 64px; top: 50px; font-size: 30px; font-weight: 700; }
.main { position: absolute; left: 64px; right: 270px; top: 186px; }
.kicker { color: #d40011; font-size: 38px; line-height: 1.2; }
.title { line-height: 1.18; margin-top: 10px; }
.sub { font-size: 34px; color: #555; font-weight: 700; margin-top: 20px; line-height: 1.35; }
.foot { position: absolute; left: 64px; right: 270px; bottom: 48px; font-size: 28px; font-weight: 700; color: #1a1a1a;
  border-top: 3px solid #1a1a1a; padding-top: 16px; }
.bowl { position: absolute; right: 64px; bottom: 48px; width: 176px; height: 176px; border-radius: 50%%; }
"""


def esc(s):
    return html.escape(s or "", quote=True)


def shoot(markup, out, w, h):
    out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        src = pathlib.Path(tmp) / "card.html"
        src.write_text(f"<!doctype html><meta charset=utf-8>{FONTS}<style>{BASE_CSS % {'w': w, 'h': h}}</style>{markup}", encoding="utf-8")
        cmd = [CHROME, "--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
               f"--window-size={w},{h}", "--virtual-time-budget=8000", f"--screenshot={out}", src.as_uri()]
        # Chrome は画像を書いたあとの終了処理で失敗を返すことがあるので、画像ができたかで判断する（3回まで試す）
        for attempt in range(3):
            out.unlink(missing_ok=True)
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=90)
            if out.exists() and out.stat().st_size > 1000:
                return
        raise RuntimeError(f"Chrome failed: {out}")


def card(kicker, title, size, sub="", foot="", lang="ja"):
    logo = '<em>二郎</em>ログ' if lang == "ja" else 'Jiro <em>Log</em>'
    return f"""<div class="band"></div><div class="logo">{logo}</div><div class="url">jirolog.com</div>
<div class="main">
  <div class="kicker">{kicker}</div>
  <div class="title" style="font-size:{size}px">{title}</div>
  {f'<div class="sub">{sub}</div>' if sub else ''}
</div>
{f'<div class="foot">{foot}</div>' if foot else ''}
<img class="bowl" src="{BOWL}" alt="">"""


def fit(text, width=860, cap=120, lines=1):
    """1行（または lines 行）に収まる文字の大きさ（全角1文字 ≒ 1em として見積もる）。"""
    n = sum(0.55 if ord(c) < 0x2E80 else 1 for c in text)
    return max(44, min(cap, int(width * lines / max(n, 1))))


def site_card(lang):
    if lang == "ja":
        return card("直系ラーメン二郎", "全店の営業時間と<br>いま営業中の店", 84, "地図・ルール・系譜・マイログ",
                    "Jiro Log — Ramen Jiro hours &amp; what's open now")
    return card("Ramen Jiro", "Every official shop:<br>hours &amp; what's open now", 74, "Map, house rules, lineage, your log",
                "二郎ログ — 直系ラーメン二郎の情報サイト", lang="en")


def store_card(name_ja, name_en, alias, place):
    sub = "・".join(x for x in (alias, place) if x)
    return card("ラーメン二郎", esc(name_ja), fit(name_ja, cap=132), esc(sub), "営業時間・定休日・メニュー・ルール" + (f"　<span style='color:#666'>{esc(name_en)}</span>" if name_en else ""))


def list_card(title):
    main, _, note = title.partition("（")
    main = re.sub(r"ラーメン二郎$", "", main)
    return card("直系ラーメン二郎", esc(main), fit(main, cap=104, lines=1), esc(note.rstrip("）")), "営業時間（目安）と定休日の一覧")


def page_card(title, sub):
    return card("二郎ログ", esc(title), fit(title, cap=120), esc(sub), "直系ラーメン二郎の記録をみんなで")


def icon(size):
    return f"""<div style="position:absolute;inset:0;background:#ffd400"></div>
<div style="position:absolute;inset:0;display:grid;place-items:center;font-family:'Dela Gothic One';font-size:{int(size*0.4)}px;line-height:1">
  <div style="text-align:center"><span>二郎</span><div style="font-size:{int(size*0.2)}px;color:#d40011;margin-top:{size*0.03}px">ログ</div></div></div>"""


def place_of(address):
    m = re.match(r"^(.+?[都道府県])(.+?[市区町村])", address or "")
    if not m:
        return ""
    pref, city = m.groups()
    # 政令指定都市の区は市まで（例: 横浜市中区 → 横浜市）
    city = re.sub(r"^(.+?市).+区$", r"\1", city)
    return pref + city


def main():
    force = "--force" in sys.argv
    stores = json.loads((ROOT / "data" / "stores.json").read_text(encoding="utf-8"))
    en = (json.loads((ROOT / "data" / "en.json").read_text(encoding="utf-8")).get("stores") or {})
    jobs = [(STATIC / "og" / "site.png", site_card("ja"), 1200, 630),
            (STATIC / "og" / "site-en.png", site_card("en"), 1200, 630),
            (STATIC / "og" / "pages" / "ranking.png", page_card("ランキング", "通算・週間・月間・年間"), 1200, 630),
            (STATIC / "og" / "pages" / "feed.png", page_card("みんなの最近の一杯", "公開している人の新しい記録"), 1200, 630),
            (STATIC / "icon-512.png", icon(512), 512, 512)]
    for s in stores:
        if s.get("status") not in ("open", "temporarily_closed", "upcoming"):
            continue
        short = re.sub(r"^ラーメン二郎\s*", "", s["name"])
        nick = s.get("nickname") or ""
        alias = nick if (nick.endswith("二郎") or re.fullmatch(r"[ァ-ヶー]+", nick)) else (nick + "二郎" if nick else "")
        name_en = (en.get(s["id"]) or {}).get("name") or ""
        jobs.append((STATIC / "og" / "stores" / f"{s['id']}.png",
                     store_card(short, name_en, f"通称 {alias}" if alias else "", place_of(s.get("address"))), 1200, 630))
    # 条件別の一覧（曜日・祝日・朝など）。題は build.py の LISTS から読む
    sys.path.insert(0, str(ROOT / "scripts"))
    import build  # noqa: E402
    for key, v in build.LISTS.items():
        jobs.append((STATIC / "og" / "lists" / f"{key}.png", list_card(v[1][0]), 1200, 630))
    made = 0
    for out, markup, w, h in jobs:
        if out.exists() and not force:
            continue
        shoot(markup, out, w, h)
        made += 1
        print("  made", out.relative_to(ROOT))
    # 小さいアイコンは 512 から縮めて作る（Chrome は小さすぎる画面幅では崩れるため）
    for size, name in ((192, "icon-192.png"), (180, "apple-touch-icon.png")):
        out = STATIC / name
        if force or not out.exists():
            subprocess.run(["sips", "-z", str(size), str(size), str(STATIC / "icon-512.png"), "--out", str(out)],
                           check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            made += 1
            print("  made", out.relative_to(ROOT))
    print(f"{made} images made, {len(jobs) + 2} total")


if __name__ == "__main__":
    main()
