// 目錄頁的實物圖：deno run -A design/mahjong/bake.ts（要 cwebp）
import { Page } from "../../scripts/_mahjong.ts";
const HERE = decodeURIComponent(new URL(".", import.meta.url).pathname), OUT = decodeURIComponent(new URL("../../docs/mahjong/art/", import.meta.url).pathname);
const extra: Record<string, string> = { "/bake.html": "../design/mahjong/bake.html" };
for (const c of ["H10", "SJ", "DQ", "SK", "CA"]) extra[`/cards/${c}.webp`] = `../design/table/cards/${c}.webp`;
const p = await Page.start({ w: 700, h: 600, extra });
await p.go("/bake.html"); await p.until("document.title==='ready'", "底片好");
const tmp = await Deno.makeTempDir();
for (const n of [...await p.eval<string[]>("NAMES"), "*c", "*t"]) {
  const url = await p.eval<string>(n[0] === "*" ? `whole("${n[1]}")` : `shoot("${n}")`); const f = `${tmp}/${n.replace("*", "all-")}.png`;
  await Deno.writeFile(f, Uint8Array.from(atob(url.split(",")[1]), (c) => c.charCodeAt(0)));
  if (n[0] === "*") { await Deno.copyFile(f, `${HERE}${n.replace("*", "all-")}.png`); continue; }
  const r = await new Deno.Command("cwebp", { args: ["-quiet", "-q", "86", "-alpha_q", "95", f, "-o", `${OUT}${n}.webp`] }).output(); if (!r.success) throw new Error("cwebp 失敗 " + n);
}
console.log(p.logs.join("\n")); await p.close();
