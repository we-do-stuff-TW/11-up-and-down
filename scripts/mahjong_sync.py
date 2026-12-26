#!/usr/bin/env python3
"""把麻將的規則與遮牌複製進伺服器函式的資料夾（supabase/functions/mahjong/）。

  python3 scripts/mahjong_sync.py          重抄一次（改了 docs/mahjong/engine.js 或 veil.js、部署之前跑）
  python3 scripts/mahjong_sync.py --check  只比對：兩份不一樣就回錯（mahjong_server_test 會跑）

本體在 docs/mahjong/。為什麼要複製：函式部署時能不能帶到 functions/ 外面的檔沒有查證過；
帶不到的話是部署當下才壞。複製一份、由腳本比對，跟 stage11.js 同一招。

順便比對麻將頁跟 11 用的是同一個專案、同一把公開金鑰、同一版 supabase-js：各寫各的，換金鑰那天會只換到一邊。"""
import pathlib, re, sys
R = pathlib.Path(__file__).resolve().parents[1]
bad = []
for n in ("engine.js", "veil.js"):
    src = "// ⚠️ 由 scripts/mahjong_sync.py 從 docs/mahjong/%s 複製，不要手改\n" % n + (R / "docs/mahjong" / n).read_text()
    out = R / "supabase/functions/mahjong" / n
    if "--check" in sys.argv:
        if not out.exists() or out.read_text() != src: bad.append(n)
    else: out.write_text(src)
a, b, h = ((R / "docs" / n).read_text() for n in ("index.html", "mahjong/game.js", "mahjong/index.html"))
for what, rx, y in (("SB_URL", r'const SB_URL ?= ?"([^"]+)"', b), ("SB_KEY", r'const SB_KEY ?= ?"([^"]+)"', b), ("supabase-js", r'supabase-js@([\d.]+)', h)):
    m, n = re.search(rx, a), re.search(rx, y)
    if not m or not n or m[1] != n[1]: bad.append(what)
if bad: sys.exit("✗ 伺服器那份跟網頁對不上：%s。跑一次 python3 scripts/mahjong_sync.py" % "、".join(bad))
print("✓ 伺服器跟網頁是同一份規則" if "--check" in sys.argv else "複製好了")
