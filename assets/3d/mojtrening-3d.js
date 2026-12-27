// MójTrening — interaktywny fotorealistyczny model ciała 360° (v51)
// 36 klatek co 10° w jednym sprite sheecie WebP + 36-klatkowa mapa stref mięśniowych 3D.
// Płynny obrót palcem/myszką 360° z bezwładnością, kolorowanie mięśni pod każdym kątem
// bez barwienia spodenek, butów ani głowy, oraz klikanie partii mięśniowych w 360°.

const BASE = "./assets/body-model/";
const VER = "?v=53";
const STAGE_FILES = {
  1: { sheet: "turntable_360_lvl1.webp", zones: "turntable_zones_lvl1.webp" },
  2: { sheet: "turntable_360.webp",      zones: "turntable_zones.webp" },
  3: { sheet: "turntable_360_lvl3.webp", zones: "turntable_zones_lvl3.webp" },
};
function normStage(s) {
  const n = Number(s);
  if (n === 1) return 1;
  if (n === 3) return 3;
  return 2;
}

const FRAMES = 36;
const COLS = 9;
const ROWS = 4;
const FW = 256;
const FH = 720;
const ZW = 128;
const ZH = 360;

// ID strefy w turntable_zones.webp (R = id * 25) -> klucz grupy mięśniowej
const ID_TO_GROUP = [
  null,
  "klatka",      // 1
  "barki",       // 2
  "biceps",      // 3
  "triceps",     // 4
  "brzuch",      // 5
  "plecy",       // 6
  "czworoglowe", // 7
  "dwuglowe",    // 8
  "lydki",       // 9
];
const GROUP_TO_ID = {};
for (let i = 1; i < ID_TO_GROUP.length; i++) GROUP_TO_ID[ID_TO_GROUP[i]] = i;

// Klucze mięśni ćwiczeń -> grupa strefy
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

const GROUP_ANGLE = {
  klatka: 0,
  barki: 20,
  biceps: 15,
  brzuch: 0,
  czworoglowe: 0,
  plecy: 180,
  triceps: 160,
  dwuglowe: 180,
  lydki: 180,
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

const stageAssetPromises = new Map();
function loadAssets(stage = 2) {
  const st = normStage(stage);
  if (!stageAssetPromises.has(st)) {
    const f = STAGE_FILES[st];
    const p = Promise.all([
      loadImg(BASE + f.sheet + VER),
      loadImg(BASE + f.zones + VER),
    ]).then(([sheet, zImg]) => {
      const zc = document.createElement("canvas");
      zc.width = zImg.naturalWidth;
      zc.height = zImg.naturalHeight;
      const zx = zc.getContext("2d", { willReadFrequently: true });
      zx.drawImage(zImg, 0, 0);
      const zd = zx.getImageData(0, 0, zc.width, zc.height).data;
      const zoneIds = new Uint8Array(zc.width * zc.height);
      for (let i = 0, j = 0; i < zd.length; i += 4, j++) {
        if (zd[i + 3] < 128) continue;
        const id = Math.round(zd[i] / 25);
        if (id >= 1 && id < ID_TO_GROUP.length) zoneIds[j] = id;
      }
      return { stage: st, sheet, zoneIds, zSheetW: zc.width };
    }).catch((err) => {
      stageAssetPromises.delete(st);
      throw err;
    });
    stageAssetPromises.set(st, p);
  }
  return stageAssetPromises.get(st);
}

export function isWebGLAvailable() { return true; }
export function preloadModel(stage = 2) { return loadAssets(stage); }

let activeSession = null;

export function unmount3D() {
  if (!activeSession) return;
  const s = activeSession;
  activeSession = null;
  try { s.destroy(); } catch (e) {}
}

function normDeg(deg) {
  return ((deg % 360) + 360) % 360;
}

function angleToSide(deg) {
  const a = normDeg(deg);
  return (a >= 90 && a <= 270) ? "back" : "front";
}

function angleToSector(deg) {
  const a = normDeg(deg);
  if (a < 45 || a >= 315) return "front";
  if (a >= 135 && a < 225) return "back";
  return "side";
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
  return som === "ektomorfik" ? 0.93 : som === "endomorfik" ? 1.08 : 1;
}

export async function mountAvatar3D(container, opts = {}) {
  if (!container) return null;
  unmount3D();
  const mountToken = Symbol("mtbody360");
  container._mt3dToken = mountToken;

  let loaderEl = container.querySelector(".mt3d-loading");
  if (!loaderEl) {
    loaderEl = document.createElement("div");
    loaderEl.className = "mt3d-loading";
    loaderEl.textContent = (window.MT_I18N && window.MT_I18N.t) ? window.MT_I18N.t("Ładowanie modelu 360°…") : "Ładowanie modelu 360°…";
    container.appendChild(loaderEl);
  }

  let activeStage = normStage(opts.stage || (opts.morphs && opts.morphs.stage) || 2);
  let stageReqId = 0;
  let assets;
  try {
    assets = await loadAssets(activeStage);
  } catch (err) {
    if (loaderEl) loaderEl.textContent = (window.MT_I18N && window.MT_I18N.t) ? window.MT_I18N.t("Nie udało się załadować modelu.") : "Nie udało się załadować modelu.";
    console.error("[MTBody360] load error:", err);
    return null;
  }
  if (container._mt3dToken !== mountToken || !container.isConnected) return null;
  if (loaderEl && loaderEl.parentNode) loaderEl.parentNode.removeChild(loaderEl);

  const canvas = document.createElement("canvas");
  canvas.className = "mt-body-canvas";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  canvas.style.cursor = "grab";
  canvas.style.userSelect = "none";
  canvas.style.webkitUserSelect = "none";
  container.appendChild(canvas);
  const ctx = canvas.getContext("2d");

  const mode = opts.mode || "avatar";
  let currentOpts = { ...opts };
  let angle = 0;
  if (typeof opts.initialAngle === "number" && Number.isFinite(opts.initialAngle)) {
    angle = normDeg(opts.initialAngle);
  } else if (opts.initialSide === "back") {
    angle = 180;
  } else if (!opts.initialSide) {
    if (mode === "exercise") {
      const k = (opts.primary && opts.primary[0]) || "";
      const g = KEY_TO_GROUP[k];
      if (g && typeof GROUP_ANGLE[g] === "number") angle = GROUP_ANGLE[g];
    } else if (mode === "recovery" && opts.selectedGroup && typeof GROUP_ANGLE[opts.selectedGroup] === "number") {
      angle = GROUP_ANGLE[opts.selectedGroup];
    }
  }
  let scaleX = morphScaleX(opts.morphs);
  let view = null; // { dx, dy, dw, dh }
  let destroyed = false;

  // Offscreen reusable buffers for fast 60fps compositing
  const frameCanvas = document.createElement("canvas");
  frameCanvas.width = FW;
  frameCanvas.height = FH;
  const frameCtx = frameCanvas.getContext("2d");

  const tintCanvas = document.createElement("canvas");
  tintCanvas.width = ZW;
  tintCanvas.height = ZH;
  const tintCtx = tintCanvas.getContext("2d");
  const tintImgData = tintCtx.createImageData(ZW, ZH);

  // Per-frame cache keyed by frameIndex, invalidated when overlay signature or theme changes
  let cacheSig = "";
  const frameCache = new Map();

  function buildOverlayLUT() {
    // Returns { lut: Array[10] of {r,g,b,a} | null, selectedId: number, sig: string, hasAny: boolean }
    const lut = new Array(ID_TO_GROUP.length).fill(null);
    let selectedId = 0;
    let hasAny = false;
    const parts = [];

    if (mode === "recovery") {
      const rec = currentOpts.recovery || {};
      for (let id = 1; id < ID_TO_GROUP.length; id++) {
        const g = ID_TO_GROUP[id];
        const info = rec[g];
        const pct = info && typeof info.pct === "number" ? info.pct : (typeof info === "number" ? info : 100);
        const st = recoveryStyle(pct);
        const sel = currentOpts.selectedGroup === g;
        if (sel) selectedId = id;
        if (st) {
          const [r, gr, b] = hexToRgb(st.color);
          const a = sel ? Math.min(0.84, st.alpha + 0.14) : st.alpha;
          lut[id] = { r, g: gr, b, a };
          hasAny = true;
          parts.push(id + ":" + st.color + ":" + a.toFixed(2));
        } else if (sel) {
          const [r, gr, b] = hexToRgb("#2DD4BF");
          lut[id] = { r, g: gr, b, a: 0.42 };
          hasAny = true;
          parts.push(id + ":#2DD4BF:0.42");
        }
      }
    } else if (mode === "exercise") {
      const pri = new Set((currentOpts.primary || []).map((k) => KEY_TO_GROUP[k]).filter(Boolean));
      const sec = new Set((currentOpts.secondary || []).map((k) => KEY_TO_GROUP[k]).filter(Boolean));
      for (let id = 1; id < ID_TO_GROUP.length; id++) {
        const g = ID_TO_GROUP[id];
        if (pri.has(g)) {
          const [r, gr, b] = hexToRgb("#DC2626");
          lut[id] = { r, g: gr, b, a: 0.70 };
          hasAny = true;
          parts.push(id + ":P");
        } else if (sec.has(g)) {
          const [r, gr, b] = hexToRgb("#FB923C");
          lut[id] = { r, g: gr, b, a: 0.54 };
          hasAny = true;
          parts.push(id + ":S");
        }
      }
    }
    const theme = document.documentElement.getAttribute("data-theme") || "sw";
    const sig = theme + "|" + selectedId + "|" + parts.join(",");
    return { lut, selectedId, sig, hasAny };
  }

  function getCompositedFrame(fi, ovInfo) {
    if (ovInfo.sig !== cacheSig) {
      cacheSig = ovInfo.sig;
      frameCache.clear();
    }
    const cached = frameCache.get(fi);
    if (cached) return cached;

    const col = fi % COLS;
    const row = Math.floor(fi / COLS);
    const sx = col * FW;
    const sy = row * FH;

    const out = document.createElement("canvas");
    out.width = FW;
    out.height = FH;
    const ox = out.getContext("2d");
    ox.drawImage(assets.sheet, sx, sy, FW, FH, 0, 0, FW, FH);

    if (ovInfo.hasAny) {
      // Build 128x360 multiply tint map: white (255,255,255) = identity, colored = lerp(255, rgb, alpha)
      const td = tintImgData.data;
      const zIds = assets.zoneIds;
      const zW = assets.zSheetW;
      const zx0 = col * ZW;
      const zy0 = row * ZH;
      const lut = ovInfo.lut;

      for (let y = 0; y < ZH; y++) {
        const zRowOff = (zy0 + y) * zW + zx0;
        const tRowOff = y * ZW * 4;
        for (let x = 0; x < ZW; x++) {
          const id = zIds[zRowOff + x];
          const p = tRowOff + x * 4;
          const c = id ? lut[id] : null;
          if (c) {
            const inv = 1 - c.a;
            td[p] = Math.round(255 * inv + c.r * c.a);
            td[p + 1] = Math.round(255 * inv + c.g * c.a);
            td[p + 2] = Math.round(255 * inv + c.b * c.a);
            td[p + 3] = 255;
          } else {
            td[p] = 255;
            td[p + 1] = 255;
            td[p + 2] = 255;
            td[p + 3] = 255;
          }
        }
      }
      tintCtx.putImageData(tintImgData, 0, 0);

      // Multiply onto model (smooth bilinear upscale = soft anti-aliased muscle borders!)
      ox.save();
      ox.imageSmoothingEnabled = true;
      ox.imageSmoothingQuality = "high";
      ox.globalCompositeOperation = "multiply";
      ox.filter = "blur(3.5px)";
      ox.drawImage(tintCanvas, 0, 0, FW, FH);
      ox.filter = "none";
      // Re-clip strictly to model alpha
      ox.globalCompositeOperation = "destination-in";
      ox.drawImage(assets.sheet, sx, sy, FW, FH, 0, 0, FW, FH);
      ox.restore();

      // Subtle teal outline around selected muscle group in recovery mode
      if (ovInfo.selectedId > 0) {
        const selId = ovInfo.selectedId;
        const isLight = document.documentElement.getAttribute("data-theme") === "jasny";
        const [or, og, ob] = hexToRgb(isLight ? "#0F766E" : "#5EEAD4");
        for (let y = 0; y < ZH; y++) {
          const zRowOff = (zy0 + y) * zW + zx0;
          const tRowOff = y * ZW * 4;
          for (let x = 0; x < ZW; x++) {
            const p = tRowOff + x * 4;
            const id = zIds[zRowOff + x];
            let edge = false;
            if (id === selId) {
              if (
                (x > 0 && zIds[zRowOff + x - 1] !== selId) ||
                (x + 1 < ZW && zIds[zRowOff + x + 1] !== selId) ||
                (y > 0 && zIds[zRowOff - zW + x] !== selId) ||
                (y + 1 < ZH && zIds[zRowOff + zW + x] !== selId)
              ) edge = true;
            }
            if (edge) {
              td[p] = or; td[p + 1] = og; td[p + 2] = ob; td[p + 3] = 220;
            } else {
              td[p] = 0; td[p + 1] = 0; td[p + 2] = 0; td[p + 3] = 0;
            }
          }
        }
        tintCtx.putImageData(tintImgData, 0, 0);
        ox.save();
        ox.imageSmoothingEnabled = true;
        ox.drawImage(tintCanvas, 0, 0, FW, FH);
        ox.restore();
      }
    }

    // Keep cache bounded to 36 frames max
    if (frameCache.size > FRAMES) frameCache.clear();
    frameCache.set(fi, out);
    return out;
  }

  function currentFrameIndex() {
    return Math.round(normDeg(angle) / (360 / FRAMES)) % FRAMES;
  }

  let lastNotifiedSide = angleToSide(angle);
  let lastNotifiedSector = angleToSector(angle);
  function notifyAngle() {
    const a = normDeg(angle);
    const side = angleToSide(a);
    const sector = angleToSector(a);
    if (typeof currentOpts.onAngleChange === "function") {
      currentOpts.onAngleChange(a, sector, side);
    }
    if (side !== lastNotifiedSide || sector !== lastNotifiedSector) {
      lastNotifiedSide = side;
      lastNotifiedSector = sector;
      if (typeof currentOpts.onSideChange === "function") {
        currentOpts.onSideChange(side, a, sector);
      }
    }
  }

  function draw() {
    if (destroyed) return;
    const cw = Math.max(110, container.clientWidth || 300);
    const ch = Math.max(160, container.clientHeight || 340);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const pw = Math.round(cw * dpr);
    const ph = Math.round(ch * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    const pad = mode === "recovery" ? 2 : 8;
    const fit = Math.min((cw - pad * 2) / (FW * Math.max(1, scaleX)), (ch - pad * 2) / FH);
    const dh = FH * fit;
    const dw = FW * fit * scaleX;
    const dx = (cw - dw) / 2;
    const dy = (ch - dh) / 2;
    view = { dx, dy, dw, dh };

    const fi = currentFrameIndex();
    const ovInfo = buildOverlayLUT();
    const img = getCompositedFrame(fi, ovInfo);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, dx, dy, dw, dh);
  }

  // Smooth animation loop (inertia + programmatic spins)
  let rafId = 0;
  let velocity = 0; // deg per ms
  let animTarget = null; // { start, delta, t0, dur }
  let lastTs = 0;

  function stopAnim() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
    velocity = 0;
    animTarget = null;
  }

  function tick(ts) {
    if (destroyed) return;
    if (!lastTs) lastTs = ts;
    const dt = Math.min(48, Math.max(1, ts - lastTs));
    lastTs = ts;

    if (animTarget) {
      const p = Math.min(1, (ts - animTarget.t0) / animTarget.dur);
      const ease = 1 - Math.pow(1 - p, 3);
      angle = normDeg(animTarget.start + animTarget.delta * ease);
      draw();
      notifyAngle();
      if (p < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        animTarget = null;
        rafId = 0;
      }
      return;
    }

    if (Math.abs(velocity) > 0.015) {
      angle = normDeg(angle + velocity * dt);
      velocity *= Math.pow(0.91, dt / 16.67);
      draw();
      notifyAngle();
      rafId = requestAnimationFrame(tick);
    } else {
      velocity = 0;
      rafId = 0;
    }
  }

  function animateTo(targetDeg, dur = 380) {
    stopAnim();
    const start = normDeg(angle);
    let delta = normDeg(targetDeg) - start;
    if (delta > 180) delta -= 360;
    if (delta < -180) delta += 360;
    if (Math.abs(delta) < 0.5) {
      angle = normDeg(targetDeg);
      draw();
      notifyAngle();
      return;
    }
    animTarget = { start, delta, t0: performance.now(), dur };
    lastTs = 0;
    rafId = requestAnimationFrame(tick);
  }

  function spinBy(deltaDeg, dur = 480) {
    stopAnim();
    animTarget = { start: normDeg(angle), delta: deltaDeg, t0: performance.now(), dur };
    lastTs = 0;
    rafId = requestAnimationFrame(tick);
  }

  // Pointer drag 360° + tap muscle hit-testing
  let drag = null;

  function onPointerDown(e) {
    if (e.button && e.button !== 0) return;
    stopAnim();
    drag = {
      id: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastT: performance.now(),
      moved: 0,
      vel: 0,
    };
    canvas.style.cursor = "grabbing";
    try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  }

  function onPointerMove(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const now = performance.now();
    const dx = e.clientX - drag.lastX;
    const dt = Math.max(4, now - drag.lastT);
    drag.moved = Math.max(drag.moved, Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY));
    drag.lastX = e.clientX;
    drag.lastT = now;

    // Surface sticks naturally to finger: drag right (+dx) turns front toward right (-angle)
    const span = Math.max(150, Math.min(280, (canvas.clientWidth || 200) * 1.25));
    const dAngle = -(dx / span) * 360;
    angle = normDeg(angle + dAngle);
    const instVel = dAngle / dt;
    drag.vel = drag.vel * 0.55 + instVel * 0.45;
    draw();
    notifyAngle();
  }

  function hitTestMuscle(clientX, clientY) {
    if (!view) return null;
    const rect = canvas.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    const fx = ((px - view.dx) / view.dw) * ZW;
    const fy = ((py - view.dy) / view.dh) * ZH;
    if (fx < 0 || fy < 0 || fx >= ZW || fy >= ZH) return null;
    const fi = currentFrameIndex();
    const col = fi % COLS;
    const row = Math.floor(fi / COLS);
    const zx = col * ZW + Math.floor(fx);
    const zy = row * ZH + Math.floor(fy);
    const id = assets.zoneIds[zy * assets.zSheetW + zx];
    return id ? ID_TO_GROUP[id] : null;
  }

  function onPointerUp(e) {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    canvas.style.cursor = "grab";
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) {}

    if (d.moved <= 8) {
      // Tap on muscle in recovery mode
      if (mode === "recovery") {
        const picked = hitTestMuscle(e.clientX, e.clientY);
        if (picked) {
          if (typeof currentOpts.onPick === "function") { currentOpts.onPick(picked); return; }
          const listBtn = document.querySelector('[data-recg="' + picked + '"]');
          if (listBtn) listBtn.click();
        }
      }
      return;
    }

    // Launch inertia spin if flicked
    if (Math.abs(d.vel) > 0.04) {
      velocity = Math.max(-1.6, Math.min(1.6, d.vel));
      lastTs = 0;
      rafId = requestAnimationFrame(tick);
    }
  }

  canvas.addEventListener("pointerdown", onPointerDown);
  canvas.addEventListener("pointermove", onPointerMove);
  canvas.addEventListener("pointerup", onPointerUp);
  canvas.addEventListener("pointercancel", onPointerUp);

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => draw()) : null;
  if (ro) ro.observe(container);

  const session = {
    canvas,
    destroy() {
      destroyed = true;
      stopAnim();
      if (ro) try { ro.disconnect(); } catch (e) {}
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    },
    getAngle() { return normDeg(angle); },
    getSide() { return angleToSide(angle); },
    setAngle(deg, animate = false) {
      if (animate) animateTo(deg);
      else {
        stopAnim();
        angle = normDeg(deg);
        draw();
        notifyAngle();
      }
    },
    spinBy(deltaDeg, dur = 480) {
      spinBy(deltaDeg, dur);
    },
    setPreset(s) {
      if (s === "spin360") { spinBy(360, 1400); return; }
      if (s === "flip") { spinBy(180, 420); return; }
      const target = s === "back" ? 180 : 0;
      animateTo(target, 380);
    },
    getStage() { return activeStage; },
    async setStage(nextStage) {
      const target = normStage(nextStage);
      if (target === activeStage) return activeStage;
      const req = ++stageReqId;
      try {
        const nextAssets = await loadAssets(target);
        if (destroyed || req !== stageReqId) return activeStage;
        assets = nextAssets;
        activeStage = target;
        cacheSig = "";
        frameCache.clear();
        draw();
        return activeStage;
      } catch (err) {
        console.error("[MTBody360] stage swap error:", err);
        return activeStage;
      }
    },
    setMorphs(morphState) {
      scaleX = morphScaleX(morphState);
      if (morphState && morphState.stage) {
        const target = normStage(morphState.stage);
        if (target !== activeStage) {
          session.setStage(target);
          return;
        }
      }
      draw();
    },
    setRecovery(recMap, selectedGroup) {
      currentOpts.recovery = recMap;
      currentOpts.selectedGroup = selectedGroup || null;
      if (selectedGroup && typeof GROUP_ANGLE[selectedGroup] === "number") {
        animateTo(GROUP_ANGLE[selectedGroup], 340);
      } else {
        draw();
      }
    },
    refreshTheme() {
      cacheSig = "";
      frameCache.clear();
      draw();
    },
  };
  activeSession = session;
  draw();
  notifyAngle();
  return session;
}

export { mountAvatar3D as mountRecovery3D };
