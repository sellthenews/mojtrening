// MójTrening — fotorealistyczny model ciała (v48)
// Zastępuje dawny manekin 3D écorché (WebGL) zdjęciami studyjnymi nowego modelu (przód + tył)
// z maskami partii mięśniowych. Zachowuje dotychczasowe API: mountAvatar3D / unmount3D,
// sesja z setPreset / setMorphs / setRecovery / refreshTheme.
// Bez WebGL — działa na każdym telefonie, bez pobierania Three.js i modelu GLB.

const BASE = "./assets/body-model/";
const VER = "?v=48";

const FRONT_GROUPS = ["barki", "klatka", "biceps", "brzuch", "czworoglowe", "lydki"];
const BACK_GROUPS = ["plecy", "barki", "triceps", "biceps", "dwuglowe", "lydki"];

// Klucze mięśni ćwiczeń -> grupa maski
const KEY_TO_GROUP = {
  klatka: "klatka",
  barki: "barki",
  biceps: "biceps",
  przedramiona: "biceps",
  triceps: "triceps",
  brzuch: "brzuch",
  plecy: "plecy",
  czworoboczny: "plecy",
  czworoglowe: "czworoglowe",
  dwuglowe: "dwuglowe",
  posladki: "dwuglowe",
  lydki: "lydki",
};

const GROUP_SIDE = {
  klatka: "front", barki: "front", biceps: "front", brzuch: "front", czworoglowe: "front",
  plecy: "back", triceps: "back", dwuglowe: "back", lydki: "back",
};

const imgCache = new Map();
function loadImg(src) {
  if (imgCache.has(src)) return imgCache.get(src);
  const p = new Promise((resolve, reject) => {
    const im = new Image();
    im.decoding = "async";
    im.onload = () => resolve(im);
    im.onerror = () => { imgCache.delete(src); reject(new Error("load " + src)); };
    im.src = src;
  });
  imgCache.set(src, p);
  return p;
}

export function isWebGLAvailable() { return true; }

export function preloadModel() {
  const jobs = [loadImg(BASE + "front.webp" + VER), loadImg(BASE + "back.webp" + VER)];
  FRONT_GROUPS.forEach((g) => jobs.push(loadImg(BASE + "mask-front-" + g + ".webp" + VER)));
  BACK_GROUPS.forEach((g) => jobs.push(loadImg(BASE + "mask-back-" + g + ".webp" + VER)));
  return Promise.all(jobs);
}


// Maska ubrania (czarne szorty + buty): kolorowanie zmęczenia/mięśni tylko na skórze,
// szorty i buty zostają w naturalnym kolorze. Liczona raz z pikseli zdjęcia modelu.
const clothCache = new Map();
function clothMask(img, side) {
  if (clothCache.has(side)) return clothCache.get(side);
  const w = img.naturalWidth, h = img.naturalHeight;
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true });
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, w, h).data;
  const raw = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let xx = 0; xx < w; xx++) {
      const i = (y * w + xx) * 4;
      if (d[i + 3] < 100) continue;
      if (y >= 946) { raw[y * w + xx] = 1; continue; } // buty i skarpetki
      const lum = (d[i] + d[i + 1] + d[i + 2]) / 3;
      if (y > 425 && y < 700 && xx > 74 && xx < 306 && lum < 72) raw[y * w + xx] = 1; // szorty
    }
  }
  // domknięcie morfologiczne (wypełnia jaśniejsze przeszycia i fałdy tkaniny)
  const morph = (src, rad, isMax) => {
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
      let v = isMax ? 0 : 1;
      for (let k = -rad; k <= rad; k++) {
        const q = xx + k; if (q < 0 || q >= w) continue;
        const s = src[y * w + q];
        v = isMax ? Math.max(v, s) : Math.min(v, s);
      }
      tmp[y * w + xx] = v;
    }
    for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
      let v = isMax ? 0 : 1;
      for (let k = -rad; k <= rad; k++) {
        const q = y + k; if (q < 0 || q >= h) continue;
        const s = tmp[q * w + xx];
        v = isMax ? Math.max(v, s) : Math.min(v, s);
      }
      out[y * w + xx] = v;
    }
    return out;
  };
  let m = morph(raw, 3, true);
  m = morph(m, 3, false);
  // lekkie rozmycie krawędzi
  const bl = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
    let s = 0, n = 0;
    for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) {
      const q = y + j, p = xx + k;
      if (q < 0 || q >= h || p < 0 || p >= w) continue;
      s += m[q * w + p]; n++;
    }
    bl[y * w + xx] = s / n;
  }
  const out = document.createElement("canvas");
  out.width = w; out.height = h;
  const ox = out.getContext("2d", { willReadFrequently: true });
  const id = ox.createImageData(w, h);
  for (let k = 0; k < w * h; k++) {
    const y = Math.floor(k / w);
    let v = bl[k];
    if (y <= 420 || (y >= 740 && y < 946)) v = 0;
    if (y >= 946) v = d[k * 4 + 3] >= 100 ? 1 : 0;
    id.data[k * 4] = 255; id.data[k * 4 + 1] = 255; id.data[k * 4 + 2] = 255;
    id.data[k * 4 + 3] = Math.round(Math.max(0, Math.min(1, v)) * 255);
  }
  ox.putImageData(id, 0, 0);
  clothCache.set(side, out);
  return out;
}

let activeSession = null;

export function unmount3D() {
  if (!activeSession) return;
  const s = activeSession;
  activeSession = null;
  try { s.destroy(); } catch (e) {}
}

function hexToRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// recovery: 90–100% gotowe = naturalny wygląd (bez nakładki), 50–89% pomarańcz, <50% czerwień
function recoveryStyle(pct) {
  if (pct >= 90) return null;
  if (pct >= 50) return { color: "#FB923C", alpha: 0.58 };
  return { color: "#EF4444", alpha: 0.66 };
}

function morphScaleX(morphs) {
  const m = morphs || {};
  const som = m.somatotype || "mezomorfik";
  let sx = som === "ektomorfik" ? 0.93 : som === "endomorfik" ? 1.08 : 1;
  return sx;
}

export async function mountAvatar3D(container, opts = {}) {
  if (!container) return null;
  unmount3D();
  const mountToken = Symbol("mtbody");
  container._mt3dToken = mountToken;

  let loaderEl = container.querySelector(".mt3d-loading");
  if (!loaderEl) {
    loaderEl = document.createElement("div");
    loaderEl.className = "mt3d-loading";
    loaderEl.textContent = "Ładowanie modelu…";
    container.appendChild(loaderEl);
  }

  let assets;
  try {
    const all = await preloadModel();
    assets = { front: all[0], back: all[1], masks: { front: {}, back: {} } };
    FRONT_GROUPS.forEach((g, i) => { assets.masks.front[g] = all[2 + i]; });
    BACK_GROUPS.forEach((g, i) => { assets.masks.back[g] = all[2 + FRONT_GROUPS.length + i]; });
  } catch (err) {
    if (loaderEl) loaderEl.textContent = "Nie udało się załadować modelu.";
    console.error("[MTBody] load error:", err);
    return null;
  }
  if (container._mt3dToken !== mountToken || !container.isConnected) return null;
  if (loaderEl && loaderEl.parentNode) loaderEl.parentNode.removeChild(loaderEl);

  const canvas = document.createElement("canvas");
  canvas.className = "mt-body-canvas";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "pan-y";
  container.appendChild(canvas);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const mode = opts.mode || "avatar";
  let currentOpts = { ...opts };
  let side = opts.initialSide || "front";
  if (!opts.initialSide) {
    if (mode === "exercise") {
      const k = (opts.primary && opts.primary[0]) || "";
      const g = KEY_TO_GROUP[k];
      if (g && GROUP_SIDE[g] === "back") side = "back";
    } else if (mode === "recovery" && opts.selectedGroup && GROUP_SIDE[opts.selectedGroup]) {
      side = GROUP_SIDE[opts.selectedGroup];
    }
  }
  let scaleX = morphScaleX(opts.morphs);
  let view = null; // {dx, dy, dw, dh, W, H}
  const tintCache = new Map();

  function tinted(maskImg, color) {
    const key = maskImg.src + "|" + color;
    if (tintCache.has(key)) return tintCache.get(key);
    const c = document.createElement("canvas");
    c.width = maskImg.naturalWidth; c.height = maskImg.naturalHeight;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(maskImg, 0, 0);
    x.globalCompositeOperation = "source-in";
    x.fillStyle = color;
    x.fillRect(0, 0, c.width, c.height);
    tintCache.set(key, c);
    return c;
  }

  // Zwraca listę {group, color, alpha, selected}
  function overlays() {
    const list = [];
    const groups = side === "back" ? BACK_GROUPS : FRONT_GROUPS;
    if (mode === "recovery") {
      const rec = currentOpts.recovery || {};
      groups.forEach((g) => {
        const info = rec[g];
        const pct = info && typeof info.pct === "number" ? info.pct : (typeof info === "number" ? info : 100);
        const st = recoveryStyle(pct);
        const sel = currentOpts.selectedGroup === g;
        if (st) list.push({ group: g, color: st.color, alpha: sel ? Math.min(0.85, st.alpha + 0.14) : st.alpha, selected: sel });
        else if (sel) list.push({ group: g, color: "#2DD4BF", alpha: 0.42, selected: true });
      });
    } else if (mode === "exercise") {
      const pri = new Set((currentOpts.primary || []).map((k) => KEY_TO_GROUP[k]).filter(Boolean));
      const sec = new Set((currentOpts.secondary || []).map((k) => KEY_TO_GROUP[k]).filter(Boolean));
      groups.forEach((g) => {
        if (pri.has(g)) list.push({ group: g, color: "#DC2626", alpha: 0.7 });
        else if (sec.has(g)) list.push({ group: g, color: "#FB923C", alpha: 0.55 });
      });
    }
    return list;
  }

  function draw() {
    const cw = Math.max(120, container.clientWidth || 320);
    const ch = Math.max(160, container.clientHeight || 340);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    if (canvas.width !== Math.round(cw * dpr) || canvas.height !== Math.round(ch * dpr)) {
      canvas.width = Math.round(cw * dpr);
      canvas.height = Math.round(ch * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    const img = assets[side];
    const iw = img.naturalWidth, ih = img.naturalHeight;
    const pad = mode === "recovery" ? 4 : 10;
    const fit = Math.min((cw - pad * 2) / (iw * Math.max(1, scaleX)), (ch - pad * 2) / ih);
    const dh = ih * fit;
    const dw = iw * fit * scaleX;
    const dx = (cw - dw) / 2;
    const dy = (ch - dh) / 2;
    view = { dx, dy, dw, dh, iw, ih };
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, dx, dy, dw, dh);

    const ov = overlays();
    if (ov.length) {
      // Kompozycja pikselowa: na skórze multiply (zachowuje definicję mięśni),
      // na ciemnych szortach zwykłe mieszanie (multiply na czerni nic nie daje).
      const W = canvas.width, H = canvas.height;
      const base = ctx.getImageData(0, 0, W, H);
      const bd = base.data;
      const cc = document.createElement("canvas");
      cc.width = W; cc.height = H;
      const cx = cc.getContext("2d", { willReadFrequently: true });
      cx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cx.drawImage(clothMask(assets[side], side), dx, dy, dw, dh);
      const cd = cx.getImageData(0, 0, W, H).data;
      ov.forEach((o) => {
        const mask = assets.masks[side][o.group];
        if (!mask) return;
        const mc = document.createElement("canvas");
        mc.width = W; mc.height = H;
        const mx = mc.getContext("2d", { willReadFrequently: true });
        mx.setTransform(dpr, 0, 0, dpr, 0, 0);
        mx.drawImage(mask, dx, dy, dw, dh);
        const md = mx.getImageData(0, 0, W, H).data;
        const [cr, cg, cb] = hexToRgb(o.color);
        for (let i = 0; i < bd.length; i += 4) {
          const m = md[i + 3] / 255;
          if (m < 0.01 || bd[i + 3] < 8) continue;
          const r = bd[i], g = bd[i + 1], b = bd[i + 2];
          const cloth = cd ? cd[i + 3] / 255 : 0;
          if (cloth > 0.99) continue; // szorty/buty bez kolorowania
          const a = o.alpha * m * (1 - cloth);
          // multiply — zachowuje definicję mięśni
          const mr = r * (cr / 255), mg = g * (cg / 255), mb = b * (cb / 255);
          bd[i] = r * (1 - a) + mr * a;
          bd[i + 1] = g * (1 - a) + mg * a;
          bd[i + 2] = b * (1 - a) + mb * a;
        }
      });
      ctx.putImageData(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ov.forEach((o) => {
        if (!o.selected) return;
        const mask = assets.masks[side][o.group];
        if (mask) drawOutline(mask, dx, dy, dw, dh);
      });
    }
  }

  function skinOnlyMask(mask) {
    // maska bez szortów i butów — obrys zaznaczenia tylko na widocznych mięśniach
    const c = document.createElement("canvas");
    c.width = mask.naturalWidth; c.height = mask.naturalHeight;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(mask, 0, 0);
    x.globalCompositeOperation = "destination-out";
    x.drawImage(clothMask(assets[side], side), 0, 0);
    return c;
  }

  function drawOutline(maskIn, dx, dy, dw, dh) {
    // Obrys liczony z pełnej maski partii, a dopiero potem wycinany z szortów i butów.
    // Gdyby najpierw wyciąć ubranie, obrys biegłby wzdłuż krawędzi szortów.
    const mask = maskIn;
    const w = mask.naturalWidth || mask.width, h = mask.naturalHeight || mask.height;
    const c = document.createElement("canvas");
    c.width = w; c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    const r = 3;
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      x.drawImage(mask, Math.cos(ang) * r, Math.sin(ang) * r);
    }
    x.globalCompositeOperation = "destination-out";
    x.drawImage(mask, 0, 0);
    x.globalCompositeOperation = "source-in";
    const light = document.documentElement.getAttribute("data-theme") === "jasny";
    x.fillStyle = light ? "#0F766E" : "#5EEAD4";
    x.fillRect(0, 0, w, h);
    x.globalCompositeOperation = "destination-out";
    const cloth = clothMask(assets[side], side);
    // poszerzona maska ubrania: obrys nie może biec tuż przy krawędzi szortów ani butów
    const grow = r + 4;
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      x.drawImage(cloth, Math.cos(ang) * grow, Math.sin(ang) * grow);
    }
    x.drawImage(cloth, 0, 0);
    ctx.drawImage(c, dx, dy, dw, dh);
  }

  function resize() { draw(); }
  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => resize()) : null;
  if (ro) ro.observe(container);

  // Dotknięcie partii mięśniowej na Regeneracji (działa jak kliknięcie pozycji na liście)
  let downPt = null;
  function onDown(e) { downPt = { x: e.clientX, y: e.clientY }; }
  function onUp(e) {
    if (!downPt || mode !== "recovery") { downPt = null; return; }
    const moved = Math.hypot(e.clientX - downPt.x, e.clientY - downPt.y);
    downPt = null;
    if (moved > 10 || !view) return;
    const rect = canvas.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    const ix = ((px - view.dx) / view.dw) * view.iw;
    const iy = ((py - view.dy) / view.dh) * view.ih;
    if (ix < 0 || iy < 0 || ix >= view.iw || iy >= view.ih) return;
    const groups = side === "back" ? BACK_GROUPS : FRONT_GROUPS;
    let best = null, bestA = 0.35;
    groups.forEach((g) => {
      const mask = assets.masks[side][g];
      if (!mask) return;
      const c = document.createElement("canvas");
      c.width = 1; c.height = 1;
      const x = c.getContext("2d", { willReadFrequently: true });
      x.drawImage(mask, -Math.floor(ix), -Math.floor(iy));
      const a = x.getImageData(0, 0, 1, 1).data[3] / 255;
      if (a > bestA) { bestA = a; best = g; }
    });
    if (!best) return;
    if (typeof currentOpts.onPick === "function") { currentOpts.onPick(best); return; }
    const listBtn = document.querySelector('[data-recg="' + best + '"]');
    if (listBtn) listBtn.click();
  }
  if (mode === "recovery") {
    canvas.style.cursor = "pointer";
    canvas.addEventListener("pointerdown", onDown);
    canvas.addEventListener("pointerup", onUp);
  }

  // Przesunięcie palcem w bok przełącza przód/tył
  let swipe = null;
  canvas.addEventListener("pointerdown", (e) => { swipe = { x: e.clientX, y: e.clientY }; });
  canvas.addEventListener("pointerup", (e) => {
    if (!swipe) return;
    const ddx = e.clientX - swipe.x, ddy = e.clientY - swipe.y;
    swipe = null;
    if (Math.abs(ddx) > 50 && Math.abs(ddx) > Math.abs(ddy) * 1.5) {
      side = side === "front" ? "back" : "front";
      draw();
      if (typeof currentOpts.onSideChange === "function") currentOpts.onSideChange(side);
    }
  });

  const session = {
    canvas,
    destroy() {
      if (ro) try { ro.disconnect(); } catch (e) {}
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
    getSide() { return side; },
    setPreset(s) {
      side = s === "back" ? "back" : "front";
      draw();
      if (typeof currentOpts.onSideChange === "function") currentOpts.onSideChange(side);
    },
    setMorphs(morphState) {
      scaleX = morphScaleX(morphState);
      draw();
    },
    setRecovery(recMap, selectedGroup) {
      currentOpts.recovery = recMap;
      currentOpts.selectedGroup = selectedGroup || null;
      if (selectedGroup && GROUP_SIDE[selectedGroup]) side = GROUP_SIDE[selectedGroup];
      draw();
    },
    refreshTheme() { draw(); },
  };
  activeSession = session;
  draw();
  return session;
}

export { mountAvatar3D as mountRecovery3D };
