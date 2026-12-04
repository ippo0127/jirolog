#!/usr/bin/env python3
"""合言葉を忘れた人に、新しい合言葉を出し直す（運営者用）。

    python3 scripts/reissue_token.py <ID>

サーバー（D1 の users）には合言葉のハッシュしかないので、元の合言葉は分からない。
新しい合言葉とそのハッシュを作り、D1（jirolog-views）の Console で実行する UPDATE 文を出す。
実行すると古い合言葉は使えなくなり、記録と公開ページはそのまま残る。
新しい合言葉は本人にだけ伝える（二郎ログはメールアドレスを預かっていないので、本人かどうかは運営者が判断する）。
"""
import hashlib
import re
import secrets
import sys

ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"   # report-worker/worker.js の TOKEN_ALPHABET と同じ
LENGTH = 28                                       # 同じく TOKEN_LEN


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"[A-Za-z0-9_]{3,20}", sys.argv[1]):
        sys.exit("使い方: python3 scripts/reissue_token.py <ID（英小文字・数字・_ の3〜20文字）>")
    handle = sys.argv[1].lower()
    token = "".join(secrets.choice(ALPHABET) for _ in range(LENGTH))
    digest = hashlib.sha256(token.encode()).hexdigest()   # worker は区切りなし・大文字の合言葉の SHA-256 を保存する
    print("新しい合言葉:", "-".join(token[i:i + 4] for i in range(0, LENGTH, 4)))
    print("D1 の Console で実行する SQL:")
    print(f"UPDATE users SET token_hash = '{digest}', rev = rev + 1 WHERE handle = '{handle}';")


if __name__ == "__main__":
    main()
