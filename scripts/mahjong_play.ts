// 真的開瀏覽器把麻將打完：deno run -A scripts/mahjong_play.ts [match|resume|panels|reduced] [存圖的資料夾]
//   match   電腦代打整整一圈，每一步都對帳「畫面上的牌」跟「引擎裡的牌」一模一樣，打到總結算
//   resume  打到一半、剛打完各重新整理一次，接回來要跟離開時一模一樣，而且還能繼續打
//   panels  設定、規則、計分、選吃哪一組
//   reduced 減少動態：打得完，而且不會卡住
// 抓不到的：手感、真手機的發燙與幀率、聲音好不好聽。
import { Page, sleep } from "./_mahjong.ts";
const what = Deno.args[0] ?? "match", OUT = Deno.args[1]; let bad = 0;
const ok = (c: unknown, m: string) => { console.log((c ? "  ✓ " : "  ✗ ") + m); if (!c) bad++; };
const shot = (p: Page, n: string) => OUT ? p.shot(`${OUT}/${n}.png`) : Promise.resolve();
const quiet = (p: Page) => ok(!p.logs.some((l) => /^(例外|error|載不到)/.test(l)), "主控台零錯誤" + (p.logs.length ? "：" + [...new Set(p.logs)].join(" | ").slice(0, 400) : ""));
const over = "MJ.G.phase==='over'&&!document.getElementById('res').hidden";
if (what === "match" || what === "reduced") {
  const p = await Page.start({ reduced: what === "reduced" });
  try {
    await p.go(`/mahjong/?auto=60&audit&seed=${what === "match" ? 41 : 5}&rate=40`); await p.until("window.MJ&&MJ.G", "開局");
    if (what === "reduced") { await p.until(over, "打完一局", 40000); ok(true, "減少動態下打完一局"); await shot(p, "reduced"); }
    else { await p.until("document.getElementById('res').dataset.kind==='final'", "打完一圈", 58000); const r = await p.eval("({n:MJ.M.log.length,sum:MJ.M.scores.reduce((a,b)=>a+b,0),fail:!!document.querySelector('.fail')})"); ok(r.n >= 4 && !r.fail, `打完一圈 ${r.n} 局，每一步對帳都過`); ok(r.sum === 0, "四家輸贏加起來是零"); await sleep(300); await shot(p, "final"); await p.eval("MJ.openScore()"); await sleep(350); await shot(p, "score"); }
  } catch (e) { ok(false, String(e)); } quiet(p); await p.close();
}
if (what === "resume") {
  // 牌局用固定種子：隨機的話，剛好打完的那一局會讓「輪到我」永遠等不到
  const snap = "JSON.stringify([MJ.G.p,MJ.G.head,MJ.G.tail,MJ.G.phase,MJ.M.scores])", step = (smart: boolean) => (p: Page) => p.eval(smart ? "(()=>{const m=MJ.mine;m.answer(MJ.E.think(MJ.G,0))})()" : "(()=>{const m=MJ.mine;m.answer(m.own?{t:'discard',id:MJ.G.p[0].hand[0]}:{t:'pass'})})()");
  const back = async (p: Page) => { await p.go("/mahjong/"); await p.until("window.MJ&&!document.getElementById('start').hidden", "重開"); ok(await p.eval("document.getElementById('go').textContent==='回到牌桌'"), "重新整理後給「回到牌桌」"); };
  const mid = async () => { const p = await Page.start(), go = step(false);
    try {
      await p.go("/mahjong/?seed=9&rate=20"); await p.until("window.MJ&&MJ.G", "開頁");
      for (let i = 0; i < 6; i++) { await p.until("MJ.mine", "輪到我"); await go(p); await sleep(50); }
      await p.until("MJ.mine", "又輪到我"); const a = await p.eval(snap); ok(await p.eval("MJ.G.phase!=='over'"), "離開的時候還在打"); await back(p); await shot(p, "back"); await p.eval("document.getElementById('go').click()"); await p.until("MJ.G", "接回"); await sleep(700);
      ok(await p.eval(snap) === a, "打到一半：牌、分數跟離開時一模一樣"); ok((await p.eval<string[]>("MJ.TB.audit(MJ.G)")).length === 0, "打到一半：桌面擺得跟引擎一樣"); await sleep(1400); await shot(p, "resumed");
      await p.until("MJ.mine", "接回來輪到我"); await go(p); await sleep(2500);
      ok(await p.eval(snap) !== a, "接回來還能繼續打"); ok(await p.eval("!document.querySelector('.fail')"), "沒有跳出錯誤頁");
    } catch (e) { ok(false, String(e)); } quiet(p); await p.close(); };
  const end = async () => { const p = await Page.start(), go = step(true);
    try {
      await p.go("/mahjong/?seed=632&rate=20"); await p.until("window.MJ&&MJ.G", "開頁");
      for (;;) { await p.until("MJ.mine||MJ.G.phase==='over'", "有事"); if (await p.eval("MJ.G.phase==='over'")) break; await go(p); await sleep(20); }
      await p.until("!document.getElementById('res').hidden", "結算"); const a = await p.eval(snap); await back(p); await p.eval("document.getElementById('go').click()"); await p.until("!document.getElementById('res').hidden", "接回結算");
      ok(await p.eval(snap) === a, "剛打完：分數沒有多算一次"); const n = await p.eval("MJ.M.log.length"); ok(n === 1, "剛打完：計分只有一列"); await p.eval("MJ.TB.setRate(20);document.querySelector('#res .big').click()");
      await p.until("MJ.mine", "下一局輪到我"); ok(await p.eval("MJ.TB.audit(MJ.G).length===0"), "接回來能打下一局");
    } catch (e) { ok(false, String(e)); } quiet(p); await p.close(); };
  await Promise.all([mid(), end()]);
}
if (what === "panels") {
  const p = await Page.start(), m = await Page.start({ w: 390, h: 844, dpr: 2, mobile: true });
  await Promise.all([[p, "mac"], [m, "phone"]].map(async ([q, t]) => { const x = q as Page;
    try {
      await x.go("/mahjong/?seed=9&rate=30"); await x.until("window.MJ&&MJ.G&&MJ.mine", "輪到我", 25000);
      await x.eval("MJ.openPref()"); await sleep(350); await shot(x, `pref-${t}`); await x.eval("MJ.openRules()"); await sleep(200); await shot(x, `rules-${t}`); await x.eval("document.getElementById('dlg').close()");
      ok(await x.eval("(()=>{const v=[...document.querySelectorAll('.btn,.back')].filter(b=>b.getClientRects().length);return v.length===4&&v.every(b=>b.getBoundingClientRect().height>=44)})()"), `${t} 頂列觸控區 ≥44`);
      ok(await x.eval("document.documentElement.scrollWidth<=innerWidth"), `${t} 沒有橫向捲動`);
    } catch (e) { ok(false, String(e)); } quiet(x); await x.close(); }));
}
console.log(bad ? `✗ ${what}：${bad} 條沒過` : `✓ ${what} 全過`); Deno.exit(bad ? 1 : 0);
