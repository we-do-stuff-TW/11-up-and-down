// 麻將連線的示範畫面：deno run -A design/mahjong/online/shoot.ts
// 大廳、房間：comp.html ＋ 從 docs/index.html 現抄的 11.css。牌局：真的在跑的麻將桌，只往上疊朋友的名字、聊天、倒數。
import { Page, sleep } from "../../../scripts/_mahjong.ts";
const HERE = new URL(".", import.meta.url), OUT = new URL("shots/", HERE);
const src = await Deno.readTextFile(new URL("../../../docs/index.html", HERE)), a = src.indexOf("\n<style>\n", src.indexOf("<body>")) + 9, b = src.indexOf("\n</style>", a);
if (a < 9 || b < a) throw new Error("找不到 11 的樣式");
const css = await Deno.makeTempFile({ dir: "/private/tmp", suffix: ".css" }); await Deno.writeTextFile(css, src.slice(a, b));
const extra = { "/c/": "../design/mahjong/online/comp.html", "/c/11.css": css };
const MAC = { w: 1440, h: 900, dpr: 1.5 }, PH = { w: 393, h: 852, dpr: 2, mobile: true };
async function still(v: string, o: typeof MAC, tag: string) { const p = await Page.start({ ...o, extra }); try { await p.go(`/c/?v=${v}`); await p.until("document.querySelector('.lobby,.room,.side')", "畫面"); await p.eval("document.fonts.ready.then(()=>1)"); await sleep(700); await p.shot(new URL(`${tag}-${v}.png`, OUT)); if (p.logs.length) console.log(tag, v, p.logs.join("|")); } finally { await p.close(); } }
const CSS = await Deno.readTextFile(new URL("online.css", HERE));
// 塞進頁面的 HTML 一律走 JSON.stringify，不手動跳脫引號
const KB = `<div class="dim"></div><div class="kb"></div>`;
const PAD = `<div class="pad"><button aria-label="收起"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button><div><small>小圓</small><p>等一下我接個電話</p><small>阿哲</small><p>你今天手氣也太好</p><p class="me">哪有，才剛開始</p></div><input placeholder="說點什麼"></div>`;
async function game(o: typeof MAC, tag: string, col = false) {
  const p = await Page.start({ ...o, w: col ? o.w - 340 : o.w, extra });
  try {
    await p.go("/mahjong/?seed=9"); await p.until("window.MJ&&MJ.G", "開局", 15000); await p.eval("MJ.TB.setRate(9)");
    for (let i = 0; i < 90; i++) { await p.until("MJ.mine||MJ.G.phase==='over'", "輪到我", 15000); if (await p.eval("MJ.G.phase==='over'||!MJ.mine.own&&MJ.G.p[0].river.length>3")) break; if (await p.eval("MJ.mine.own")) await p.eval("MJ.toss(MJ.E.think(MJ.G,0).id)"); else await p.eval("MJ.press('過')"); await sleep(40); }
    await p.eval("MJ.TB.setRate(1)"); await sleep(1500);
    await p.eval(`(()=>{const st=document.createElement('style');st.textContent=${JSON.stringify(CSS)};document.head.append(st);
      const N=['Francis','阿哲','子良',${JSON.stringify(Deno.env.get('LONG') ?? '小圓')}];[...document.querySelectorAll('.seat')].forEach((s,i)=>{s.querySelector('b').textContent=N[i];s.querySelector('i').textContent=['720','−240','−240','−240'][i];s.insertAdjacentHTML('afterbegin','<u class="av">'+N[i][0]+'</u>');});
      document.querySelectorAll('.seat')[2].classList.add('bot');document.querySelectorAll('.seat')[2].querySelector('b').insertAdjacentHTML('afterend','<em><span>電腦</span>代打</em>');
      ${col ? "document.body.classList.add('narrow');" : `document.body.insertAdjacentHTML('beforeend','<div class="talk"><div class="lines"><p><b>阿哲</b>你今天手氣也太好</p><p class="new"><b>你</b>哪有，才剛開始</p></div><button aria-label="聊天"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"><path d="M4 5.5h16v10H9.5L5.5 19v-3.5H4z"/></svg></button></div>');`}
      document.getElementById('act').classList.add('timed');document.getElementById('nowStreak').textContent='連1';document.getElementById('nowStreak').hidden=false;dispatchEvent(new Event('resize'));MJ.TB.lift(MJ.TB.view().hand[0][0],false);return 1})()`);
    await sleep(700); await p.shot(new URL(`${tag}-game${col ? "-col" : ""}.png`, OUT)); if (!col) { await p.eval(`document.querySelector('.talk').remove();document.body.insertAdjacentHTML('beforeend',(innerWidth<760?${JSON.stringify(KB)}:'')+${JSON.stringify(PAD)})`); await sleep(200); await p.shot(new URL(`${tag}-game-open.png`, OUT)); }
    console.log(tag, col, await p.eval("MJ.mine&&!MJ.mine.own?document.getElementById('act').innerText:'沒等到吃碰'"), p.logs.join("|"));
  } catch (e) { console.log(tag, String(e)); Deno.exitCode = 1; } finally { await p.close(); }
}
// 只重拍幾張：後面列名字，例如 shoot.ts ph-room mac-game
const want = (n: string) => !Deno.args.length || Deno.args.includes(n);
const jobs = [
  ...([["lobby", MAC, "mac"], ["lobby", PH, "ph"], ["room", MAC, "mac"], ["room", PH, "ph"], ["guest", PH, "ph"], ["set", MAC, "mac"], ["col", { w: 340, h: 900, dpr: 1.5 }, "mac"]] as [string, typeof MAC, string][]).filter((x) => want(`${x[2]}-${x[0]}`)).map((x) => () => still(...x)),
  ...([[MAC, "mac", false], [PH, "ph", false], [MAC, "mac", true]] as [typeof MAC, string, boolean][]).filter((x) => want(`${x[1]}-game${x[2] ? "-col" : ""}`)).map((x) => () => game(...x)),
];
await Promise.all([0, 1, 2, 3].map(async () => { for (let j; (j = jobs.shift());) await j(); }));   // 一次最多四個 Chrome
await Deno.remove(css);
