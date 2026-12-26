/* ============================================================
   聲音 — 全部當場合成，不載檔（同 11）
   ------------------------------------------------------------
   麻將牌是密實的樹脂塊，相碰是「幾個共振峰很快滅掉」：四個模態＋一小撮高頻雜訊。
   每一下的音高、長短都抖一點——同一個聲音連放三次耳朵就認得出是罐頭。
   pan 左右、far 遠近（遠的悶一點、殘響多一點）由牌桌那邊照座位給。
   ============================================================ */
let ac = null, out = null, wet = null, noise = null, on = true;
const R = (a, b) => a + Math.random() * (b - a);
export function setOn(v){ on = v; if(out) out.gain.setTargetAtTime(v ? 2.3 : 0, ac.currentTime, .02); }
/* 瀏覽器規定要有一次點擊才准出聲 */
export function unlock(){ if(!ac) init(new (window.AudioContext || window.webkitAudioContext)()); if(ac.state === "suspended") ac.resume(); }
export function init(ctx){
  ac = ctx; out = ac.createGain(); out.gain.value = on ? 2.3 : 0;
  const lim = ac.createDynamicsCompressor(); lim.threshold.value = -9; lim.ratio.value = 6; lim.attack.value = .002; lim.release.value = .12; out.connect(lim); lim.connect(ac.destination);
  noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate); const d = noise.getChannelData(0); for(let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  /* 書房的殘響：短、暗（書和地毯都吸音） */
  const ir = ac.createBuffer(2, ac.sampleRate * .42 | 0, ac.sampleRate); for(let c = 0; c < 2; c++){ const x = ir.getChannelData(c); let lp = 0; for(let i = 0; i < x.length; i++){ const t = i / x.length; lp += ((Math.random() * 2 - 1) - lp) * (.5 - .38 * t); x[i] = lp * Math.pow(1 - t, 3.2); } }
  const cv = ac.createConvolver(); cv.buffer = ir; wet = ac.createGain(); wet.gain.value = .5; wet.connect(cv); cv.connect(out);
}
function bus(o, g){
  const a = ac.createGain(); a.gain.value = g * (o.gain === undefined ? 1 : o.gain) * (1 - (o.far || 0) * .45); let n = a;
  const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 13000 - (o.far || 0) * 9500; n.connect(lp); n = lp;
  if(ac.createStereoPanner){ const p = ac.createStereoPanner(); p.pan.value = o.pan || 0; n.connect(p); n = p; }
  n.connect(out); const w = ac.createGain(); w.gain.value = .22 + (o.far || 0) * .5; n.connect(w); w.connect(wet); return a;
}
function hiss(dst, t, dur, f, q, g, type){ const s = ac.createBufferSource(); s.buffer = noise; const b = ac.createBiquadFilter(); b.type = type || "bandpass"; b.frequency.value = f; b.Q.value = q; const e = ac.createGain(); e.gain.setValueAtTime(g, t); e.gain.exponentialRampToValueAtTime(.0004, t + dur); s.connect(b); b.connect(e); e.connect(dst); s.start(t, Math.random() * .8, dur + .02); }
function tone(dst, t, f, dur, g, f2, type){ const s = ac.createOscillator(); s.type = type || "sine"; s.frequency.setValueAtTime(f, t); if(f2) s.frequency.exponentialRampToValueAtTime(f2, t + dur); const e = ac.createGain(); e.gain.setValueAtTime(.0001, t); e.gain.linearRampToValueAtTime(g, t + .0012); e.gain.exponentialRampToValueAtTime(.0003, t + dur); s.connect(e); e.connect(dst); s.start(t); s.stop(t + dur + .02); }
/* 牌碰牌：四個模態。size 大＝低一點、長一點 */
function tile(dst, t, g, pitch, ring){
  const p = pitch * R(.94, 1.07), k = ring || 1;
  tone(dst, t, 1480 * p, .034 * k, .30 * g); tone(dst, t, 2690 * p, .026 * k, .34 * g); tone(dst, t, 4180 * p, .018 * k, .22 * g); tone(dst, t, 6350 * p, .011 * k, .12 * g);
  hiss(dst, t, .007, 5200 * p, .7, .85 * g);
}
/* 隔著絨布敲到木頭：悶悶的一聲 */
const thump = (dst, t, g, f) => { tone(dst, t, f || 168, .085, .62 * g, (f || 168) * .55); hiss(dst, t, .022, 620, .8, .5 * g); };
const pluck = (dst, t, f, g, d) => { tone(dst, t, f, d, .34 * g, 0, "triangle"); tone(dst, t, f * 2.003, d * .55, .13 * g); tone(dst, t, f * 3.01, d * .3, .07 * g); hiss(dst, t, .006, 3200, 1, .3 * g); };
const go = fn => o => { if(!ac || !on || ac.state !== "running" && !ac.startRendering) return; fn(o || {}, ac.currentTime + .004); };
export const sfx = {
  /* 打出來：先拍到布上、牌身響一下，邊角再彈一小下 */
  discard:go((o, t) => { const b = bus(o, .62); thump(b, t, .9); tile(b, t + .001, .95, .92, 1.25); tile(b, t + R(.038, .055), .26, 1.12); }),
  slam:go((o, t) => { const b = bus(o, .85); thump(b, t, 1.25, 140); tile(b, t, 1.2, .82, 1.6); tile(b, t + .045, .4, 1.05); tile(b, t + .082, .18, 1.2); }),
  place:go((o, t) => { const b = bus(o, .42); thump(b, t, .5, 190); tile(b, t, .6, 1.0); tile(b, t + R(.02, .04), .3, 1.1); }),
  clack:go((o, t) => { const b = bus(o, .5); tile(b, t, .9, 1.06, 1.1); tile(b, t + .016, .55, .98); tile(b, t + .034, .4, 1.14); }),
  grab:go((o, t) => { const b = bus(o, .26); tile(b, t, .6, 1.18); tile(b, t + R(.015, .03), .4, 1.3); }),
  stand:go((o, t) => { const b = bus(o, .30); tile(b, t, .7, 1.02); thump(b, t, .25, 230); }),
  fall:go((o, t) => { const b = bus(o, .34); tile(b, t, .8, R(.95, 1.2)); thump(b, t, .35, 210); }),
  hover:go((o, t) => { const b = bus(o, .05); tile(b, t, .5, 1.5, .6); }),
  sort:go((o, t) => { const b = bus(o, .20); for(let i = 0; i < 15; i++) tile(b, t + .05 + i * .026 + R(0, .02), R(.3, .8), R(1, 1.3)); }),
  die:go((o, t) => { const b = bus(o, .20); tone(b, t, 2100 * R(.9, 1.15), .022, .5); tone(b, t, 3900 * R(.9, 1.15), .014, .34); hiss(b, t, .006, 6800, .8, .7); tone(b, t, 640, .05, .16); }),
  tumble:go((o, t) => { const b = bus(Object.assign({}, o, {pan:R(-.4, .4)}), .24); tile(b, t, R(.4, .9), R(.75, 1.25)); tile(b, t + R(.02, .06), R(.2, .5), R(.8, 1.3)); }),
  /* 桌子肚子裡洗牌：一百多下，悶的 */
  shuffle:go((o, t) => { const b = bus({far:.95, gain:1}, .30); for(let i = 0; i < 110; i++){ const x = i / 110; tile(b, t + x * 1.15 + R(0, .02), R(.12, .6) * Math.sin(Math.PI * Math.min(1, x * 1.1 + .06)), R(.55, 1.05)); } hum(b, t, 1.2, .3); }),
  rise:go((o, t) => { const b = bus({far:.5}, .5); hum(b, t, .66, .5); }),
  lift:go((o, t) => { const b = bus({far:.3}, .4); hum(b, t, .36, .45); }),
  seat:go((o, t) => { const b = bus(o, .5); thump(b, t, .9, 104); for(let i = 0; i < 9; i++) tile(b, t + R(0, .045), R(.1, .3), R(.8, 1.1)); }),
  puck:go((o, t) => { const b = bus(o, .45); thump(b, t, .8, 150); tone(b, t, 980, .05, .3); }),
  call:go((o, t) => { const b = bus(o, .34); tone(b, t, 520, .09, .4, 470); tone(b, t, 1330, .05, .2); hiss(b, t, .012, 1800, 1, .4); }),
  /* 胡：五聲音階一路撥上去，最後留一個泛音 */
  win:go((o, t) => { const b = bus({far:0, pan:(o.pan || 0) * .5}, .5); [294, 370, 440, 587, 740, 880].forEach((f, i) => pluck(b, t + .05 + i * .062, f, .75 - i * .04, .9 + i * .12)); pluck(b, t + .50, 1175, .5, 1.9); }),
  tick:go((o, t) => { const b = bus(o, .28); pluck(b, t, [440, 494, 587, 659, 740, 880, 988, 1175][Math.min(7, o.i || 0)], .6, .5); }),
  sum:go((o, t) => { const b = bus(o, .4); pluck(b, t, 294, .7, 1.2); pluck(b, t + .012, 440, .6, 1.2); pluck(b, t + .024, 587, .6, 1.4); }),
  draw:go((o, t) => { const b = bus(o, .32); pluck(b, t, 370, .6, .8); pluck(b, t + .16, 294, .6, 1.1); }),
  tap:go((o, t) => { const b = bus(o, .12); tone(b, t, 1200, .02, .4); hiss(b, t, .006, 3000, 1, .4); })
};
function hum(dst, t, dur, g){ const s = ac.createBufferSource(); s.buffer = noise; s.loop = true; const f = ac.createBiquadFilter(); f.type = "lowpass"; f.frequency.setValueAtTime(110, t); f.frequency.linearRampToValueAtTime(260, t + dur * .6); f.frequency.linearRampToValueAtTime(140, t + dur); const e = ac.createGain(); e.gain.setValueAtTime(.0001, t); e.gain.linearRampToValueAtTime(g * 2.2, t + dur * .25); e.gain.linearRampToValueAtTime(.0001, t + dur); s.connect(f); f.connect(e); e.connect(dst); s.start(t); s.stop(t + dur + .02); tone(dst, t, 58, dur, g * .5, 74); }
