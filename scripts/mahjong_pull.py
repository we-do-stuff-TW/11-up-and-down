#!/usr/bin/env python3
"""把 11 正在跑的書房、桌布、木紋、骰子、後處理抄進 docs/mahjong/stage11.js——麻將桌擺在同一間房裡。

  python3 scripts/mahjong_pull.py          重抄一次
  python3 scripts/mahjong_pull.py --check  只比對：11 改了、這裡沒跟上就回錯（mahjong_test 會跑）

為什麼用抄的而不是把 11 拆成共用檔：11 是線上正在玩的單檔頁面，拆它要整套重測；抄的這份由腳本產生、不准手改，
所以不會長出「兩份各改各的」。靠函式名找邊界、不寫行號；找不到就停（同 design/fidelity/pull.py）。"""
import pathlib, sys
ROOT = pathlib.Path(__file__).resolve().parents[1]
SRC = (ROOT / "docs/index.html").read_text()
OUT = ROOT / "docs/mahjong/stage11.js"
BLOCKS = [
    ("function mulberry32(a){",          "/* ================= 書房 ================= */"),
    ("const ROOM_RX = 14,",              "/* 每個座位一張椅子"),
    ("const DIE_A = .34, DIE_R = .075;", "function bidRing(r0, r1"),
    ("const FX_REFINE_MAX = 24;",        "/* console 摸得到：UD.fx()"),
]
parts = []
for a, b in BLOCKS:
    i = SRC.find(a); j = SRC.find(b, i + 1)
    if i < 0 or j < 0: sys.exit(f"抄不到「{a if i < 0 else b}」——docs/index.html 改過了，邊界要跟著改")
    parts.append(SRC[i:j].rstrip())
HEAD = '''/* ⚠️ 由 scripts/mahjong_pull.py 從 docs/index.html 抄出來，不要手改——改 11 那邊，再跑一次腳本。
   裡面的 S 是「現在這個場景」、UD 是 11 的全域物件：這裡只給後處理用得到的那幾格。 */
import * as THREE from "three";
let S = null;
const CARD_W = 1, CARD_H = 1.4146;
const CANVAS = document.getElementById("stage");
const UD = {REDUCED: matchMedia("(prefers-reduced-motion: reduce)").matches};
const dieFaceMats = {}; let dieGeo = null;
export const bind = s => { S = s; };
'''
TAIL = '''
export { mulberry32, noiseField, sampler, feltTex, woodTex, aoTex, makeEnv, heightToNormal, napHeight, poreHeight, hcv,
  TABLE_H, buildRoom, dieMesh, DIE_A, DIE_UP, FX, fxTier, fxRefine, fxLoad, fxBuild, fxPending, fxReset, fxResize, fxRender, fxPoll, fxMark, fxFps };
'''
text = HEAD + "\n" + "\n\n".join(parts) + "\n" + TAIL
if "--check" in sys.argv:
    if not OUT.exists() or OUT.read_text() != text: sys.exit("✗ docs/mahjong/stage11.js 跟 11 對不上：跑一次 python3 scripts/mahjong_pull.py")
    print("✓ 書房跟 11 是同一份"); sys.exit(0)
OUT.write_text(text); print(f"stage11.js  {text.count(chr(10))} 行")
