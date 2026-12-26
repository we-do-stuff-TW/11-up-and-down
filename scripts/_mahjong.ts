// 開麻將那一頁用的無頭 Chrome：起 docs/ 的靜態伺服器、開頁、求值、點、拍照。
// 跟 _browser.ts 分開：那支綁著 index.html 的登入接縫；這裡只要一個乾淨的分頁。
// 用真顯卡（metal）：軟體算圖一張要一分鐘，真顯卡一兩秒。
const DOCS = new URL("../docs/", import.meta.url);
const CHROME = Deno.env.get("CHROME") ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const MIME: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript", css: "text/css", svg: "image/svg+xml", webp: "image/webp", png: "image/png", jpg: "image/jpeg", json: "application/json" };
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Page {
  #sock!: WebSocket; #id = 0; #waits = new Map<number, [(v: any) => void, (e: Error) => void]>(); #proc!: Deno.ChildProcess; #prof!: string; #srv!: Deno.HttpServer;
  #s = ""; port = 0; logs: string[] = [];
  static async start(o: { w?: number; h?: number; dpr?: number; mobile?: boolean; reduced?: boolean; extra?: Record<string, string> } = {}) {
    const p = new Page();
    p.#srv = Deno.serve({ port: 0, onListen: () => {} }, async (req) => {
      const path = decodeURIComponent(new URL(req.url).pathname);
      const f = o.extra?.[path] ?? (path.endsWith("/") ? path + "index.html" : path);
      try { return new Response(await Deno.readFile(f.startsWith("/private/") ? f : new URL(f.startsWith("..") ? f : "." + f, DOCS)), { headers: { "content-type": MIME[f.split(".").pop() ?? ""] ?? "text/plain", "cache-control": "no-store" } }); }
      catch { return new Response("404", { status: 404 }); }
    });
    p.port = (p.#srv.addr as Deno.NetAddr).port;
    p.#prof = await Deno.makeTempDir({ prefix: "mj-" });
    p.#proc = new Deno.Command(CHROME, { args: ["--headless=new", "--no-first-run", "--disable-extensions", "--mute-audio", "--hide-scrollbars", "--remote-debugging-port=0", `--user-data-dir=${p.#prof}`,
      "--autoplay-policy=no-user-gesture-required", "--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"], stdout: "null", stderr: "null" }).spawn();
    let ws = "";
    for (let i = 0; i < 150 && !ws; i++) { await sleep(100); try { const [a, b] = (await Deno.readTextFile(`${p.#prof}/DevToolsActivePort`)).trim().split("\n"); if (a && b) ws = `ws://127.0.0.1:${a}${b}`; } catch { /* 還沒 */ } }
    p.#sock = new WebSocket(ws); await new Promise((r, j) => { p.#sock.onopen = r; p.#sock.onerror = () => j(new Error("連不上 Chrome")); });
    p.#sock.onmessage = (e) => { const m = JSON.parse(e.data);
      if (m.id && p.#waits.has(m.id)) { const [ok, no] = p.#waits.get(m.id)!; p.#waits.delete(m.id); m.error ? no(new Error(m.error.message)) : ok(m.result ?? {}); }
      if (m.method === "Runtime.exceptionThrown") p.logs.push("例外 " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 600));
      if (m.method === "Runtime.consoleAPICalled" && /error|warn|log/.test(m.params.type)) p.logs.push(m.params.type + " " + m.params.args.map((a: any) => a.value ?? a.description).join(" ").slice(0, 400));
      if (m.method === "Network.loadingFailed") p.logs.push("載不到 " + m.params.errorText); };
    const t = await p.#send("Target.createTarget", { url: "about:blank" }); p.#s = (await p.#send("Target.attachToTarget", { targetId: t.targetId, flatten: true })).sessionId;
    await p.cdp("Page.enable"); await p.cdp("Runtime.enable"); await p.cdp("Network.enable");
    await p.size(o.w ?? 1440, o.h ?? 900, o.dpr ?? 1, !!o.mobile);
    if (o.mobile) { await p.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }); await p.cdp("Emulation.setEmitTouchEventsForMouse", { enabled: false }); }
    if (o.reduced) await p.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    return p;
  }
  #send(method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<any> { const id = ++this.#id; return new Promise((ok, no) => { this.#waits.set(id, [ok, no]); this.#sock.send(JSON.stringify({ id, method, params, sessionId })); }); }
  cdp(m: string, p: Record<string, unknown> = {}) { return this.#send(m, p, this.#s); }
  size(w: number, h: number, dpr = 1, mobile = false) { return this.cdp("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: dpr, mobile, screenWidth: w, screenHeight: h }); }
  go(path: string) { return this.cdp("Page.navigate", { url: `http://127.0.0.1:${this.port}${path}` }); }
  async eval<T = any>(expr: string): Promise<T> { const r = await this.cdp("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error("頁面裡出錯：" + (r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)); return r.result.value; }
  async until(expr: string, what: string, ms = 20000) { const t0 = Date.now(); for (;;) { let v = false; try { v = await this.eval<boolean>(`!!(${expr})`); } catch { /* 頁面還沒好 */ } if (v) return Date.now() - t0; if (this.logs.some((l) => l.startsWith("例外"))) throw new Error(`頁面出錯，不等了：${what}`); if (Date.now() - t0 > ms) throw new Error(`等不到：${what}\n${this.logs.slice(-6).join("\n")}`); await sleep(40); } }
  async shot(file: string | URL, clip?: { x: number; y: number; width: number; height: number; scale?: number }) { const r = await this.cdp("Page.captureScreenshot", { format: "png", ...(clip ? { clip: { scale: 1, ...clip } } : {}) }); await Deno.writeFile(file, Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))); }
  async click(x: number, y: number) { for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) await this.cdp("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: 1 }); }
  move(x: number, y: number) { return this.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }); }
  async tap(x: number, y: number) { await this.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] }); await sleep(30); await this.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); }
  async key(k: string, code = k) { await this.cdp("Input.dispatchKeyEvent", { type: "keyDown", key: k, code }); await this.cdp("Input.dispatchKeyEvent", { type: "keyUp", key: k, code }); }
  async close() { try { this.#sock.close(); } catch { /* */ } try { this.#proc.kill(); await this.#proc.status; } catch { /* */ } await this.#srv.shutdown(); try { await Deno.remove(this.#prof, { recursive: true }); } catch { /* */ } }
}
