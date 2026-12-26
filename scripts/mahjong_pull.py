#!/usr/bin/env python3
"""把 11 正在跑的東西抄給麻將用：
  · 書房、桌布、木紋、骰子、後處理 → docs/mahjong/stage11.js（麻將桌擺在同一間房裡）
  · 大廳、開房頁、聊天的樣式 → docs/mahjong/room11.css（兩個遊戲的門面是同一套）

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
CSS = ROOT / "docs/mahjong/room11.css"
# 樣式不整份抄：11 的 .seat、.btn、.table、.opts 跟麻將的撞名。只抄 lb-／rm-／ch- 開頭那幾段
STYLES = [
    ("/* ================= 大廳 =================",   "/* 手機的計分表浮層從底下升上來用的 */"),
    ("/* ================= 開房頁 =================", "/* ================= 帳號 · 設定 · 規則 ================="),
    (".ch[hidden],.ch-cap[hidden]",                    "/* ---- 牌局：計分表下半。"),
    (".rm-part,.rm-rules{display:contents}",           "@media (max-width:960px){\n  .ledger .ch{display:none}"),
    ("/* ---- 手機：桌角字幕。",                       "@media (max-width:960px){\n  body:not(.is3d) .table"),
    ("/* ---- 手機開房頁：字幕和打字框",               ".ch-sheet ::selection"),
]
top = SRC.find("\n<style>\n", SRC.find("<body>")); sty = SRC[top:SRC.find("\n</style>", top)]
css = []
for a, b in STYLES:
    i = sty.find(a); j = sty.find(b, i + 1)
    if i < 0 or j < 0: sys.exit(f"抄不到樣式「{a if i < 0 else b}」——docs/index.html 改過了，邊界要跟著改")
    css.append(sty[i:j].rstrip())
sheet = "/* ⚠️ 由 scripts/mahjong_pull.py 從 docs/index.html 抄出來，不要手改。麻將自己的差別寫在 lobby.css、chat.css */\n" + "\n\n".join(css) + "\n"
FILES = [(OUT, text, "書房"), (CSS, sheet, "大廳與房間的樣式")]
if "--check" in sys.argv:
    for f, t, n in FILES:
        if not f.exists() or f.read_text() != t: sys.exit(f"✗ {f.relative_to(ROOT)} 跟 11 對不上：跑一次 python3 scripts/mahjong_pull.py")
        print(f"✓ {n}跟 11 是同一份")
    sys.exit(0)
for f, t, n in FILES: f.write_text(t); print(f"{f.name}  {t.count(chr(10))} 行")
