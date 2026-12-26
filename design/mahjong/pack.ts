// 把麻將併成一個 HTML，給 Francis 在手機或別台電腦打開（artifact 的框不准載同目錄的模組）：
//   deno run -A design/mahjong/pack.ts <輸出的檔>
// 線上的網站不用這一份，網站直接用 docs/mahjong/ 裡的檔。
import * as esbuild from "npm:esbuild@0.25.12";
const here = new URL("../../docs/mahjong/", import.meta.url), out = Deno.args[0]; if (!out) throw new Error("要給輸出的檔名");
const r = await esbuild.build({ entryPoints: [decodeURIComponent(new URL("game.js", here).pathname)], bundle: true, format: "esm", write: false, charset: "utf8", external: ["three", "three/*"], legalComments: "inline" });
await esbuild.stop();
const read = (f: string) => Deno.readTextFile(new URL(f, here)); let h = await read("index.html");
const put = (a: string | RegExp, b: string) => { const n = h.replace(a, () => b); if (n === h) throw new Error("index.html 裡找不到 " + a); h = n; };
put('<link rel="stylesheet" href="mahjong.css">', `<style>\n${await read("mahjong.css")}</style>`);
put('<script type="module" src="game.js"></script>', `<script type="module">\n${r.outputFiles[0].text.replaceAll("</script", "<\\/script")}</script>`);
put("<title>台灣麻將</title>", `<title>台灣麻將</title>\n<meta name="claude:search" content="台灣十六張麻將的網頁遊戲，一個人對三家電腦。立體牌桌、可以吃碰槓胡、算台、打一圈到一將。Taiwanese 16-tile mahjong, playable 3D table against three computer players.">`);
h = h.replace(/<a class="back"[^>]*>.*?<\/a>/g, "");            // 這一份沒有目錄可以回
await Deno.writeTextFile(out, h); console.log(out, (h.length / 1024 | 0) + " KB");
