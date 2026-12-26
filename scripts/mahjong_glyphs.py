"""用法：python mahjong_glyphs.py YujiBoku-Regular.ttf（要 fonttools；字型在 github.com/google/fonts 的 ofl/yujiboku）。
把牌面與喊牌要用的字從 Yuji Boku（OFL）取出輪廓，寫成 SVG path。座標正規化成 1000×1000、y 向下，置中在字面框。"""
import json,sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
f=TTFont(sys.argv[1]); gs=f.getGlyphSet(); cm=f.getBestCmap(); upm=f['head'].unitsPerEm
out={}; k=1000/upm
def draw(ch,pen,box=None):
    """把一個字畫進 pen；box＝(中心x, 中心y, 寬, 高)，沒給就是原大置中"""
    g=gs[cm[ord(ch)]]; bp=BoundsPen(gs); g.draw(bp); x0,y0,x1,y1=bp.bounds
    cx,cy,sx,sy=(0,0,k,k) if not box else (box[0],box[1],box[2]/(x1-x0),box[3]/(y1-y0))
    g.draw(TransformPen(pen,(sx,0,0,-sy,cx-(x0+x1)/2*sx,cy+(y0+y1)/2*sy)))
    return round((x1-x0)*sx),round((y1-y0)*sy)
# 這套是日本字型，沒有「碰」：用它自己的「石」「並」拼，筆觸才會跟吃、槓、胡是同一枝筆
MADE={"碰":[("石",(-262,40,400,700)),("並",(190,0,560,860))]}
for ch in "一二三四伍六七八九萬東南西北中發春夏秋冬梅蘭竹菊吃碰槓胡聽莊補":
    p=SVGPathPen(gs,ntos=lambda v:str(int(round(v))))
    if ch in MADE:
        for c,box in MADE[ch]: draw(c,p,box)
        w,h=930,880
    else: w,h=draw(ch,p)
    out[ch]=[p.getCommands(),w,h]
js='''/* 牌面上的字，從 Yuji Boku 取出的輪廓（SIL Open Font License 1.1，https://github.com/Kinutafontfactory/Yuji）。
   存成路徑而不是載字型：一整套字型 8 MB，牌面只用得到三十幾個字；而且字型沒載到時牌會變成別的字體，路徑不會。
   每一筆：[路徑, 寬, 高]，原點在字的正中央，1000 = 一個全形字。由腳本產生，不要手改。 */
export const GLYPH = '''+json.dumps(out,ensure_ascii=False,separators=(',',':')).replace('],"','],\n"')+';\n'
open(str(__import__('pathlib').Path(__file__).resolve().parents[1]/'docs/mahjong/glyphs.js'),'w',encoding='utf-8').write(js); print(len(js))
