#!/usr/bin/env python3
"""把示範畫面排成一頁給 Francis 看：python3 design/mahjong/online/page.py  → index.html（圖都包在裡面，單檔）"""
import base64, pathlib, subprocess, tempfile
H = pathlib.Path(__file__).parent; S = H / "shots"
def run(*a): subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *a], check=True)
if (S / "mac-game-col.png").exists():        # 乙案＝窄一點的桌子＋右欄，拼成一張
    run("-i", str(S / "mac-game-col.png"), "-i", str(S / "mac-col.png"), "-filter_complex", "[0][1]hstack", str(S / "mac-game-b.png"))
    (S / "mac-game-col.png").unlink(); (S / "mac-col.png").unlink()
def img(n, w, alt):
    with tempfile.TemporaryDirectory() as t:
        o = pathlib.Path(t) / "a.jpg"; run("-i", str(S / f"{n}.png"), "-q:v", "3", str(o)); d = base64.b64encode(o.read_bytes()).decode()
    return f'<div class="w-{w}"><img class="{w}" alt="{alt}" src="data:image/jpeg;base64,{d}"></div>'
mac = lambda n, a: img(n, "mac", a); ph = lambda n, a: img(n, "ph", a)
out = f'''<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>台灣麻將 連線示範</title>
<meta name="claude:search" content="台灣麻將連線：大廳、開房、牌局、聊天的示範畫面">
<style>:root{{color-scheme:light}}body{{margin:0;background:#f4f2ee;color:#1d1b18;font:17px/1.7 -apple-system,"PingFang TC","Noto Sans TC",sans-serif}}main{{max-width:1480px;margin:auto;padding:56px 20px 120px}}
h1{{font-size:34px;line-height:1.3;margin:0 0 40px}}h2{{font-size:25px;line-height:1.35;margin:88px 0 20px}}h3{{font-size:19px;margin:44px 0 4px}}p{{margin:0 0 16px;max-width:44em}}img{{display:block;height:auto;border-radius:14px}}.mac{{width:100%}}.ph{{width:393px;max-width:100%;border-radius:26px}}
.w-ph{{max-width:100%}}@media (max-width:760px){{main{{display:flex;flex-direction:column}}h1{{order:-2}}.phone{{order:-1;margin-bottom:88px}}.mac{{border-radius:6px}}}}.phone h2{{margin-top:0}}@media (min-width:761px){{.phone{{margin-top:88px}}}}.duo{{display:flex;flex-wrap:wrap;gap:24px;margin-top:24px}}</style></head><body><main>
<h1>台灣麻將，進房間跟朋友打</h1>
<h2 style="margin-top:0">大廳</h2>{mac("mac-lobby", "電腦版大廳：輸入房號、開一桌、一個人打")}
<h2>開一桌，等朋友進來</h2>{mac("mac-room", "電腦版房間：房號、四個座位、規則、聊天")}
<h2>房主改規則</h2>{mac("mac-set", "房主改打多久與底台")}
<section class="phone"><h2>手機</h2><div class="duo">{ph("ph-lobby", "手機版大廳")}{ph("ph-room", "手機版房間")}{ph("ph-guest", "朋友看到的房間：規則不能改、等房主開始")}{ph("ph-game", "手機版牌局：朋友的名字、聊天、碰的倒數")}{ph("ph-game-open", "手機打字聊天")}</div></section>
<h2>要挑的：電腦版聊天放哪裡</h2>
<h3>甲　字幕在左上角</h3><p>桌子維持現在的大小。平常只看得到最近兩句，點開才看得到前面的，打開時會蓋住左邊那家。</p>{mac("mac-game", "甲：左上角兩行字幕")}
<div style="height:20px"></div>{mac("mac-game-open", "甲：點開之後")}
<h3>乙　右邊一欄，跟 11 一樣</h3><p>計分和聊天一直看得到。手牌會小兩成多，桌子兩側的桌框、椅子、地毯被切掉。</p>{mac("mac-game-b", "乙：右欄上面計分、下面聊天")}
</main></body></html>'''
(H / "index.html").write_text(out, encoding="utf-8"); print("index.html", len(out) // 1024, "KB")
