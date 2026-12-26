// MójTrening 3D Écorché Avatar Engine (v16)
// Single Shared WebGLRenderer, 9 Morph Targets (Shape Keys), 12 Muscle Materials
// Self-hosted Three.js (MIT) + Draco (Apache 2.0) + CC0 Anatomical Écorché Model
import * as THREE from "./three-bundle.js";
import {
  GLTFLoader,
  DRACOLoader,
  OrbitControls,
  RoomEnvironment,
} from "./three-bundle.js";

const GLB_URL = "./assets/3d/athlete-anatomy.glb?v=22";
const DRACO_PATH = "./assets/3d/draco/";

// Map Polish muscle keys -> GLB material names
const MUSCLE_KEY_TO_MATS = {
  klatka:       ["chest"],
  barki:        ["shoulders"],
  biceps:       ["biceps"],
  triceps:      ["triceps"],
  przedramiona: ["forearms"],
  brzuch:       ["abs"],
  czworoboczny: ["traps"],
  plecy:        ["lats_back", "traps"],
  posladki:     ["glutes"],
  czworoglowe:  ["quads"],
  dwuglowe:     ["hamstrings"],
  lydki:        ["calves"],
};

const ALL_MUSCLE_MATS = new Set([
  "chest", "shoulders", "biceps", "triceps", "forearms", "abs",
  "traps", "lats_back", "glutes", "quads", "hamstrings", "calves",
]);

const BACK_MUSCLES = new Set([
  "plecy", "czworoboczny", "triceps", "posladki", "dwuglowe", "lydki",
]);

const REC_GROUP_TO_MATS = {
  klatka:      { mats: ["chest"], side: "front" },
  plecy:       { mats: ["lats_back", "traps"], side: "back" },
  barki:       { mats: ["shoulders"], side: "front" },
  biceps:      { mats: ["biceps", "forearms"], side: "front" },
  triceps:     { mats: ["triceps"], side: "back" },
  brzuch:      { mats: ["abs"], side: "front" },
  czworoglowe: { mats: ["quads"], side: "front" },
  dwuglowe:    { mats: ["hamstrings", "glutes"], side: "back" },
  lydki:       { mats: ["calves"], side: "back" },
};

// Shared singleton state (strictly 1 WebGL context for mobile browser stability)
let sharedRenderer = null;
let sharedEnvTex = null;
let cachedGltf = null;
let gltfPromise = null;
let activeSession = null;
let webglSupported = null;

export function isWebGLAvailable() {
  if (webglSupported !== null) return webglSupported;
  try {
    const c = document.createElement("canvas");
    const gl = c.getContext("webgl2") || c.getContext("webgl") || c.getContext("experimental-webgl");
    webglSupported = !!gl;
  } catch (e) {
    webglSupported = false;
  }
  return webglSupported;
}

function getSharedRenderer() {
  if (!sharedRenderer) {
    sharedRenderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
      failIfMajorPerformanceCaveat: false,
    });
    sharedRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    sharedRenderer.domElement.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
    }, false);
    sharedRenderer.outputColorSpace = THREE.SRGBColorSpace;
    sharedRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    sharedRenderer.toneMappingExposure = 1.08;

    const pmrem = new THREE.PMREMGenerator(sharedRenderer);
    sharedEnvTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
  }
  return sharedRenderer;
}

export function preloadModel() {
  if (cachedGltf) return Promise.resolve(cachedGltf);
  if (gltfPromise) return gltfPromise;
  gltfPromise = new Promise((resolve, reject) => {
    const draco = new DRACOLoader();
    draco.setDecoderPath(DRACO_PATH);
    const loader = new GLTFLoader();
    loader.setDRACOLoader(draco);
    loader.load(
      GLB_URL,
      (gltf) => {
        cachedGltf = gltf;
        resolve(gltf);
      },
      undefined,
      (err) => {
        gltfPromise = null;
        reject(err);
      }
    );
  });
  return gltfPromise;
}

export function unmount3D() {
  if (!activeSession) return;
  const s = activeSession;
  activeSession = null;
  if (s.rafId) cancelAnimationFrame(s.rafId);
  if (s.ro) try { s.ro.disconnect(); } catch (e) {}
  if (s.controls) try { s.controls.dispose(); } catch (e) {}
  if (s.clonedMaterials) {
    s.clonedMaterials.forEach((m) => { try { m.dispose(); } catch (e) {} });
  }
  if (s.canvas && s.canvas.parentNode) {
    s.canvas.parentNode.removeChild(s.canvas);
  }
}

function normalizeMorphWeights(morphState) {
  const m = morphState || {};
  const som = m.somatotype || "mezomorfik";
  const mus = m.muscles || {};
  const clamp = (v) => Math.max(0, Math.min(1, Number(v) || 0));
  return {
    somatotype_ecto: som === "ektomorfik" ? 1 : 0,
    somatotype_endo: som === "endomorfik" ? 1 : 0,
    waist_fat: clamp(m.waistFat),
    muscle_chest: clamp(mus.chest),
    muscle_shoulders: clamp(mus.shoulders),
    muscle_arms: clamp(mus.arms),
    muscle_back: clamp(mus.back),
    muscle_abs: clamp(mus.abs),
    muscle_legs: clamp(mus.legs),
  };
}

function applyMorphsToMeshes(morphMeshes, weights, lerpFactor = 1) {
  let moving = false;
  for (const mesh of morphMeshes) {
    const dict = mesh.morphTargetDictionary;
    const infl = mesh.morphTargetInfluences;
    if (!dict || !infl) continue;
    for (const [k, targetVal] of Object.entries(weights)) {
      const idx = dict[k];
      if (idx === undefined) continue;
      if (lerpFactor >= 1) {
        infl[idx] = targetVal;
      } else {
        const diff = targetVal - infl[idx];
        if (Math.abs(diff) > 0.002) {
          infl[idx] += diff * lerpFactor;
          moving = true;
        } else {
          infl[idx] = targetVal;
        }
      }
    }
  }
  return moving;
}

function colorForRecoveryPct(pct) {
  // v18: rested muscles keep the natural écorché look (white tint = untouched fibers & tendons)
  if (pct >= 90) return { color: 0xffffff, emissive: 0x000000, intensity: 0.0 };
  if (pct >= 50) return { color: 0xf87171, emissive: 0x7f1d1d, intensity: 0.14 };
  return { color: 0xdc2626, emissive: 0x991b1b, intensity: 0.40 };
}

function cloneSceneWithUniqueMaterials(srcScene) {
  const root = srcScene.clone(true);
  const matsByName = new Map();
  const clonedMaterials = [];
  const morphMeshes = [];

  root.traverse((obj) => {
    if (!obj.isMesh) return;
    if (obj.morphTargetDictionary && obj.morphTargetInfluences) {
      morphMeshes.push(obj);
    }
    const cloneMat = (orig) => {
      if (!orig) return orig;
      const key = orig.name || orig.uuid;
      if (matsByName.has(key)) return matsByName.get(key);
      const c = orig.clone();
      c.userData = {
        origColor: c.color ? c.color.clone() : new THREE.Color(0xffffff),
        origRoughness: c.roughness !== undefined ? c.roughness : 0.55,
      };
      matsByName.set(key, c);
      clonedMaterials.push(c);
      return c;
    };
    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(cloneMat);
    } else {
      obj.material = cloneMat(obj.material);
    }
  });

  return { root, matsByName, clonedMaterials, morphMeshes };
}

function styleMaterials(matsByName, opts) {
  const mode = opts.mode || "avatar";
  const isLight = document.documentElement.getAttribute("data-theme") === "jasny";

  // Reset all muscle materials to base écorché look first
  for (const [name, mat] of matsByName.entries()) {
    if (!mat || !mat.color) continue;
    if (name === "shorts") {
      mat.color.setHex(isLight ? 0x263248 : 0x1e293b);
      if (mat.emissive) { mat.emissive.setHex(0x000000); mat.emissiveIntensity = 0; }
      continue;
    }
    if (!ALL_MUSCLE_MATS.has(name)) {
      mat.color.copy(mat.userData.origColor || new THREE.Color(0xffffff));
      if (mat.emissive) { mat.emissive.setHex(0x000000); mat.emissiveIntensity = 0; }
      continue;
    }
    if (mode === "avatar") {
      mat.color.setHex(0xffffff);
      if (mat.emissive) { mat.emissive.setHex(0x2a0a0a); mat.emissiveIntensity = 0.06; }
    } else if (mode === "exercise") {
      // Muted anatomical slate so working red muscles pop while fibers/tendons stay crisp
      mat.color.setHex(0x9ea5b1);
      if (mat.emissive) { mat.emissive.setHex(0x000000); mat.emissiveIntensity = 0; }
    } else if (mode === "recovery") {
      mat.color.setHex(0xb8c0cc);
      if (mat.emissive) { mat.emissive.setHex(0x000000); mat.emissiveIntensity = 0; }
    }
  }

  if (mode === "exercise") {
    const primary = Array.isArray(opts.primary) ? opts.primary : [];
    const secondary = Array.isArray(opts.secondary) ? opts.secondary : [];
    const secMats = new Set();
    const priMats = new Set();
    secondary.forEach((k) => (MUSCLE_KEY_TO_MATS[k] || []).forEach((m) => secMats.add(m)));
    primary.forEach((k) => (MUSCLE_KEY_TO_MATS[k] || []).forEach((m) => priMats.add(m)));

    secMats.forEach((mName) => {
      const mat = matsByName.get(mName);
      if (!mat) return;
      mat.color.setHex(0xf87171);
      if (mat.emissive) { mat.emissive.setHex(0x991b1b); mat.emissiveIntensity = 0.24; }
    });
    priMats.forEach((mName) => {
      const mat = matsByName.get(mName);
      if (!mat) return;
      mat.color.setHex(0xdc2626);
      if (mat.emissive) { mat.emissive.setHex(0x991b1b); mat.emissiveIntensity = 0.44; }
    });
  } else if (mode === "recovery") {
    const recMap = opts.recovery || {};
    const selId = opts.selectedGroup || null;
    for (const [gid, meta] of Object.entries(REC_GROUP_TO_MATS)) {
      const info = recMap[gid];
      const pct = info ? info.pct : 100;
      const st = colorForRecoveryPct(pct);
      const isSel = selId === gid;
      meta.mats.forEach((mName) => {
        const mat = matsByName.get(mName);
        if (!mat) return;
        mat.color.setHex(st.color);
        if (mat.emissive) {
          mat.emissive.setHex(st.emissive);
          mat.emissiveIntensity = isSel ? st.intensity + 0.30 : st.intensity;
        }
      });
    }
  }
}

export async function mountAvatar3D(container, opts = {}) {
  if (!container || !isWebGLAvailable()) return null;
  unmount3D();

  const mountToken = Symbol("mt3d");
  container._mt3dToken = mountToken;

  // Lightweight loading indicator
  let loaderEl = container.querySelector(".mt3d-loading");
  if (!loaderEl) {
    loaderEl = document.createElement("div");
    loaderEl.className = "mt3d-loading";
    loaderEl.textContent = "Ładowanie modelu 3D…";
    container.appendChild(loaderEl);
  }

  let gltf;
  try {
    gltf = await preloadModel();
  } catch (err) {
    if (loaderEl) loaderEl.textContent = "Nie udało się załadować modelu 3D.";
    console.error("[MT3D] load error:", err);
    return null;
  }

  // Bail if container was replaced or another mount started while loading
  if (container._mt3dToken !== mountToken || !container.isConnected) return null;
  if (loaderEl && loaderEl.parentNode) loaderEl.parentNode.removeChild(loaderEl);

  const renderer = getSharedRenderer();
  const canvas = renderer.domElement;
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  canvas.style.touchAction = "none";
  container.appendChild(canvas);

  const scene = new THREE.Scene();
  if (sharedEnvTex) scene.environment = sharedEnvTex;

  // Studio 3-point lighting tailored for écorché muscle fibers & tendons
  const hemi = new THREE.HemisphereLight(0xf8fafc, 0x334155, 0.95);
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(0xfff7ed, 1.35);
  keyLight.position.set(2.2, 3.0, 2.8);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.72);
  fillLight.position.set(-2.5, 1.6, 2.0);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(0xffffff, 0.85);
  rimLight.position.set(0.0, 2.4, -3.0);
  scene.add(rimLight);

  const { root, matsByName, clonedMaterials, morphMeshes } = cloneSceneWithUniqueMaterials(gltf.scene);
  scene.add(root);

  // Fix any off-origin eye nodes and frame strictly around the centered body mesh (0..1.80m)
  root.traverse((obj) => {
    if (obj.isMesh && obj.name && obj.name.toLowerCase().includes("eye") && Math.abs(obj.position.x) > 0.5) {
      obj.position.x = obj.name.endsWith("L") ? 0.0297 : -0.0297;
    }
  });
  const target = new THREE.Vector3(0, 0.92, 0);
  const defaultDist = 3.05;

  const w = Math.max(120, container.clientWidth || 320);
  const h = Math.max(160, container.clientHeight || 340);
  const camera = new THREE.PerspectiveCamera(36, w / h, 0.1, 25);

  // Determine ideal initial side (front vs back)
  let initialSide = opts.initialSide || "front";
  if (opts.mode === "exercise" && !opts.initialSide) {
    const firstPri = (opts.primary && opts.primary[0]) || "";
    if (BACK_MUSCLES.has(firstPri)) initialSide = "back";
  } else if (opts.mode === "recovery" && opts.selectedGroup && REC_GROUP_TO_MATS[opts.selectedGroup]) {
    initialSide = REC_GROUP_TO_MATS[opts.selectedGroup].side;
  }

  const presetPos = (side) => {
    if (side === "back") return new THREE.Vector3(0, target.y + 0.05, -defaultDist);
    return new THREE.Vector3(0, target.y + 0.05, defaultDist);
  };

  camera.position.copy(presetPos(initialSide));
  camera.lookAt(target);

  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 1.35;
  controls.maxDistance = 3.85;
  controls.minPolarAngle = 0.35;
  controls.maxPolarAngle = Math.PI - 0.35;
  controls.update();

  // Apply initial morphs immediately (frame 0) + style materials
  let targetMorphs = normalizeMorphWeights(opts.morphs);
  applyMorphsToMeshes(morphMeshes, targetMorphs, 1);
  let currentOpts = { ...opts };
  styleMaterials(matsByName, currentOpts);

  let desiredCamPos = null;

  function resize() {
    const cw = Math.max(120, container.clientWidth || 320);
    const ch = Math.max(160, container.clientHeight || 340);
    camera.aspect = cw / ch;
    camera.updateProjectionMatrix();
    renderer.setSize(cw, ch, false);
  }
  resize();

  const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => resize()) : null;
  if (ro) ro.observe(container);

  // Cancel smooth camera preset glide if user starts dragging
  controls.addEventListener("start", () => { desiredCamPos = null; });

  const session = {
    rafId: 0,
    ro,
    controls,
    clonedMaterials,
    canvas,
    setPreset(side) {
      const s = side === "back" ? "back" : "front";
      desiredCamPos = presetPos(s);
      controls.target.copy(target);
    },
    setMorphs(morphState, instant = false) {
      targetMorphs = normalizeMorphWeights(morphState);
      if (instant) {
        applyMorphsToMeshes(morphMeshes, targetMorphs, 1);
        renderer.render(scene, camera);
      }
    },
    setRecovery(recMap, selectedGroup) {
      currentOpts.recovery = recMap;
      currentOpts.selectedGroup = selectedGroup || null;
      styleMaterials(matsByName, currentOpts);
      if (selectedGroup && REC_GROUP_TO_MATS[selectedGroup]) {
        desiredCamPos = presetPos(REC_GROUP_TO_MATS[selectedGroup].side);
      }
    },
    refreshTheme() {
      styleMaterials(matsByName, currentOpts);
    },
  };
  activeSession = session;

  function tick() {
    if (activeSession !== session) return;
    applyMorphsToMeshes(morphMeshes, targetMorphs, 0.18);
    if (desiredCamPos) {
      camera.position.lerp(desiredCamPos, 0.14);
      if (camera.position.distanceTo(desiredCamPos) < 0.015) {
        camera.position.copy(desiredCamPos);
        desiredCamPos = null;
      }
    }
    controls.update();
    renderer.render(scene, camera);
    session.rafId = requestAnimationFrame(tick);
  }

  // Render frame 0 immediately so canvas is never blank
  renderer.render(scene, camera);
  session.rafId = requestAnimationFrame(tick);
  return session;
}

// Backwards-compatible aliases if anything checks old exports
export { mountAvatar3D as mountRecovery3D };
