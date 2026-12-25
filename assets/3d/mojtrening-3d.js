// MójTrening 3D Engine — Single Shared WebGLRenderer, 360° Recovery & All 38 Exercises
// Self-hosted Three.js (MIT) + Draco (Apache 2.0) + Grab3D Man Base Mesh (CC0)
import * as THREE from "./three-bundle.js";
import {
  GLTFLoader,
  DRACOLoader,
  OrbitControls,
  RoomEnvironment,
  SkeletonUtils,
} from "./three-bundle.js";

const GLB_URL = "./assets/3d/man-base-character-web.glb";
const DRACO_PATH = "./assets/3d/draco/";

// 12 canonical muscle keys (indices 0..11) for uniform-driven fragment shader
export const MUSCLE_KEYS = [
  "klatka",       // 0
  "plecy",        // 1
  "czworoboczny", // 2
  "barki",        // 3
  "biceps",       // 4
  "triceps",      // 5
  "przedramiona", // 6
  "brzuch",       // 7
  "czworoglowe",  // 8
  "dwuglowe",     // 9
  "posladki",     // 10
  "lydki",        // 11
];

const MUSCLE_INDEX = Object.fromEntries(MUSCLE_KEYS.map((k, i) => [k, i]));

// Map Recovery Group IDs -> muscle keys & ideal camera side ('front' | 'back')
const REC_GROUP_META = {
  klatka:      { keys: ["klatka"], side: "front" },
  plecy:       { keys: ["plecy", "czworoboczny"], side: "back" },
  barki:       { keys: ["barki"], side: "front" },
  biceps:      { keys: ["biceps", "przedramiona"], side: "front" },
  triceps:     { keys: ["triceps"], side: "back" },
  brzuch:      { keys: ["brzuch"], side: "front" },
  czworoglowe: { keys: ["czworoglowe"], side: "front" },
  dwuglowe:    { keys: ["dwuglowe", "posladki"], side: "back" },
  lydki:       { keys: ["lydki"], side: "back" },
};

// Shared singleton state (ONLY 1 WebGL context ever!)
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
    });
    sharedRenderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    sharedRenderer.shadowMap.enabled = true;
    sharedRenderer.shadowMap.type = THREE.PCFShadowMap;
    sharedRenderer.toneMapping = THREE.ACESFilmicToneMapping;
    sharedRenderer.toneMappingExposure = 0.98;

    const pmrem = new THREE.PMREMGenerator(sharedRenderer);
    sharedEnvTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
  }
  return sharedRenderer;
}

export function preloadModel() {
  if (cachedGltf) return Promise.resolve(cachedGltf);
  if (!gltfPromise) {
    gltfPromise = new Promise((resolve, reject) => {
      const draco = new DRACOLoader();
      draco.setDecoderPath(DRACO_PATH);
      const loader = new GLTFLoader();
      loader.setDRACOLoader(draco);
      loader.load(
        GLB_URL,
        (gltf) => {
          cachedGltf = gltf;
          draco.dispose();
          resolve(gltf);
        },
        undefined,
        (err) => {
          gltfPromise = null;
          draco.dispose();
          reject(err);
        }
      );
    });
  }
  return gltfPromise;
}

// Create uniform-driven FitAI PBR metallic studio material with all 12 muscle zones in fragment shader
function createFitAIMaterial() {
  const uniforms = {
    uZCol: { value: Array.from({ length: 12 }, () => new THREE.Vector3(0, 0, 0)) },
    uZEm:  { value: Array.from({ length: 12 }, () => new THREE.Vector3(0, 0, 0)) },
    uZStr: { value: new Float32Array(12) },
    uPulse: { value: 1.0 },
  };

  const mat = new THREE.MeshStandardMaterial({
    color: "#FFFFFF",
    metalness: 0.42,
    roughness: 0.36,
    envMapIntensity: 0.84,
  });
  mat.customProgramCacheKey = () => "mojtrening_fitai_v1";

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBindPos;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBindPos = position;");

    const helper = [
      "varying vec3 vBindPos;",
      "uniform vec3 uZCol[12];",
      "uniform vec3 uZEm[12];",
      "uniform float uZStr[12];",
      "uniform float uPulse;",
      "float ellip(vec3 p, vec3 c, vec3 r) {",
      "  vec3 d = (p - c) / r;",
      "  float l = length(d);",
      "  if (l >= 1.0) return 0.0;",
      "  float t = 1.0 - l;",
      "  return t * t * (3.0 - 2.0 * t);",
      "}",
      "float ellipSym(vec3 p, vec3 c, vec3 r) {",
      "  return max(ellip(p, c, r), ellip(vec3(-p.x, p.y, p.z), c, r));",
      "}",
    ].join("\n");

    const colorInject = [
      "#include <color_fragment>",
      "  vec3 baseSilver = vec3(0.24, 0.29, 0.37);",
      "  vec3 headSilver = vec3(0.28, 0.33, 0.41);",
      "  vec3 darkShorts = vec3(0.032, 0.050, 0.088);",
      "  float sBot = smoothstep(0.605, 0.625, vBindPos.y);",
      "  float sTop = 1.0 - smoothstep(0.990, 1.010, vBindPos.y);",
      "  float sX = 1.0 - smoothstep(0.215, 0.245, abs(vBindPos.x));",
      "  float shortsMask = sBot * sTop * sX;",
      "  float headMask = smoothstep(1.52, 1.58, vBindPos.y);",
      "  vec3 zCol = mix(baseSilver, headSilver, headMask);",
      "  zCol = mix(zCol, darkShorts, shortsMask);",
      "  vec3 zEm = vec3(0.0);",
      "  float w;",
      // 0: klatka
      "  if (uZStr[0] > 0.01) { w = ellipSym(vBindPos, vec3(0.090, 1.35, 0.095), vec3(0.105, 0.088, 0.095)); float s = clamp(w * uZStr[0], 0.0, 1.0); zCol = mix(zCol, uZCol[0], s * 0.92); zEm = max(zEm, uZEm[0] * s); }",
      // 1: plecy (lats & mid-back)
      "  if (uZStr[1] > 0.01) { w = max(ellipSym(vBindPos, vec3(0.115, 1.28, -0.095), vec3(0.125, 0.165, 0.105)), ellip(vBindPos, vec3(0.0, 1.34, -0.085), vec3(0.14, 0.14, 0.09))); float s = clamp(w * uZStr[1], 0.0, 1.0); zCol = mix(zCol, uZCol[1], s * 0.92); zEm = max(zEm, uZEm[1] * s); }",
      // 2: czworoboczny (traps)
      "  if (uZStr[2] > 0.01) { w = ellip(vBindPos, vec3(0.0, 1.46, -0.055), vec3(0.175, 0.105, 0.105)); float s = clamp(w * uZStr[2], 0.0, 1.0); zCol = mix(zCol, uZCol[2], s * 0.92); zEm = max(zEm, uZEm[2] * s); }",
      // 3: barki (shoulders / delts)
      "  if (uZStr[3] > 0.01) { w = ellipSym(vBindPos, vec3(0.215, 1.44, 0.005), vec3(0.088, 0.088, 0.095)); float s = clamp(w * uZStr[3], 0.0, 1.0); zCol = mix(zCol, uZCol[3], s * 0.92); zEm = max(zEm, uZEm[3] * s); }",
      // 4: biceps (front upper arm)
      "  if (uZStr[4] > 0.01) { w = max(ellipSym(vBindPos, vec3(0.265, 1.31, 0.036), vec3(0.085, 0.102, 0.078)), ellipSym(vBindPos, vec3(0.315, 1.23, 0.032), vec3(0.076, 0.088, 0.072))); float s = clamp(w * uZStr[4], 0.0, 1.0); zCol = mix(zCol, uZCol[4], s * 0.92); zEm = max(zEm, uZEm[4] * s); }",
      // 5: triceps (back upper arm)
      "  if (uZStr[5] > 0.01) { w = max(ellipSym(vBindPos, vec3(0.265, 1.31, -0.045), vec3(0.085, 0.102, 0.082)), ellipSym(vBindPos, vec3(0.315, 1.23, -0.042), vec3(0.076, 0.088, 0.078))); float s = clamp(w * uZStr[5], 0.0, 1.0); zCol = mix(zCol, uZCol[5], s * 0.92); zEm = max(zEm, uZEm[5] * s); }",
      // 6: przedramiona (forearms)
      "  if (uZStr[6] > 0.01) { w = ellipSym(vBindPos, vec3(0.395, 1.09, 0.010), vec3(0.078, 0.112, 0.075)); float s = clamp(w * uZStr[6], 0.0, 1.0); zCol = mix(zCol, uZCol[6], s * 0.92); zEm = max(zEm, uZEm[6] * s); }",
      // 7: brzuch (abs/core)
      "  if (uZStr[7] > 0.01) { w = ellip(vBindPos, vec3(0.0, 1.15, 0.095), vec3(0.110, 0.148, 0.088)); float s = clamp(w * uZStr[7], 0.0, 1.0); zCol = mix(zCol, uZCol[7], s * 0.92); zEm = max(zEm, uZEm[7] * s); }",
      // 8: czworoglowe (quads)
      "  if (uZStr[8] > 0.01) { w = ellipSym(vBindPos, vec3(0.108, 0.62, 0.055), vec3(0.096, 0.215, 0.115)); float s = clamp(w * uZStr[8], 0.0, 1.0); zCol = mix(zCol, uZCol[8], s * 0.92); zEm = max(zEm, uZEm[8] * s); }",
      // 9: dwuglowe (hamstrings)
      "  if (uZStr[9] > 0.01) { w = ellipSym(vBindPos, vec3(0.108, 0.61, -0.068), vec3(0.094, 0.205, 0.105)); float s = clamp(w * uZStr[9], 0.0, 1.0); zCol = mix(zCol, uZCol[9], s * 0.92); zEm = max(zEm, uZEm[9] * s); }",
      // 10: posladki (glutes)
      "  if (uZStr[10] > 0.01) { w = ellipSym(vBindPos, vec3(0.088, 0.89, -0.100), vec3(0.112, 0.122, 0.102)); float s = clamp(w * uZStr[10], 0.0, 1.0); zCol = mix(zCol, uZCol[10], s * 0.92); zEm = max(zEm, uZEm[10] * s); }",
      // 11: lydki (calves)
      "  if (uZStr[11] > 0.01) { w = ellipSym(vBindPos, vec3(0.112, 0.30, -0.045), vec3(0.082, 0.158, 0.098)); float s = clamp(w * uZStr[11], 0.0, 1.0); zCol = mix(zCol, uZCol[11], s * 0.92); zEm = max(zEm, uZEm[11] * s); }",
      "  diffuseColor.rgb *= zCol;",
    ].join("\n");

    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + helper)
      .replace("#include <color_fragment>", colorInject)
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\n  totalEmissiveRadiance += zEm * uPulse;"
      );
  };

  mat.needsUpdate = true;
  return { mat, uniforms };
}

function setUniformZone(uniforms, muscleKey, hexColor, emissiveHex, strength, emissiveIntensity) {
  const idx = MUSCLE_INDEX[muscleKey];
  if (idx === undefined) return;
  const c = new THREE.Color(hexColor);
  const e = new THREE.Color(emissiveHex || hexColor);
  uniforms.uZCol.value[idx].set(c.r, c.g, c.b);
  uniforms.uZEm.value[idx].set(e.r * emissiveIntensity, e.g * emissiveIntensity, e.b * emissiveIntensity);
  uniforms.uZStr.value[idx] = strength;
}

function clearUniformZones(uniforms) {
  for (let i = 0; i < 12; i++) {
    uniforms.uZStr.value[i] = 0;
    uniforms.uZCol.value[i].set(0, 0, 0);
    uniforms.uZEm.value[i].set(0, 0, 0);
  }
}

// ===== Studio Scene Builder =====
function createStudioScene() {
  const scene = new THREE.Scene();
  scene.environment = sharedEnvTex;

  scene.add(new THREE.HemisphereLight("#F8FAFC", "#64748B", 0.58));

  const keyLight = new THREE.DirectionalLight("#FFFFFF", 2.05);
  keyLight.position.set(2.6, 3.8, 2.6);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 10;
  keyLight.shadow.camera.left = -2.0;
  keyLight.shadow.camera.right = 2.0;
  keyLight.shadow.camera.top = 2.6;
  keyLight.shadow.camera.bottom = -0.6;
  keyLight.shadow.bias = -0.0005;
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight("#BFDBFE", 0.56);
  fillLight.position.set(-2.8, 1.8, 1.4);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight("#E0F2FE", 1.2);
  rimLight.position.set(-0.4, 2.6, -3.2);
  scene.add(rimLight);

  const floor = new THREE.Mesh(
    new THREE.PlaneGeometry(9, 9),
    new THREE.ShadowMaterial({ opacity: 0.22 })
  );
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.46, 0.495, 64),
    new THREE.MeshBasicMaterial({ color: "#64748B", transparent: true, opacity: 0.24, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.002;
  scene.add(ring);

  return scene;
}

// ===== 3D Gym Props =====
const PROP_MATS = {
  chrome: new THREE.MeshStandardMaterial({ color: "#CBD5E1", metalness: 0.88, roughness: 0.22 }),
  grip:   new THREE.MeshStandardMaterial({ color: "#334155", metalness: 0.45, roughness: 0.65 }),
  plate:  new THREE.MeshStandardMaterial({ color: "#1E293B", metalness: 0.34, roughness: 0.42 }),
  accent: new THREE.MeshStandardMaterial({ color: "#38BDF8", metalness: 0.4, roughness: 0.3 }),
  pad:    new THREE.MeshStandardMaterial({ color: "#1E293B", metalness: 0.12, roughness: 0.72 }),
  frame:  new THREE.MeshStandardMaterial({ color: "#475569", metalness: 0.62, roughness: 0.35 }),
  mat:    new THREE.MeshStandardMaterial({ color: "#334155", metalness: 0.05, roughness: 0.88 }),
};

function makeBarbell(length = 1.48, plateR = 0.16) {
  const g = new THREE.Group();
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, length, 20), PROP_MATS.chrome);
  bar.rotation.z = Math.PI / 2;
  bar.castShadow = true;
  g.add(bar);
  for (const s of [-1, 1]) {
    const p1 = new THREE.Mesh(new THREE.CylinderGeometry(plateR, plateR, 0.036, 28), PROP_MATS.plate);
    p1.rotation.z = Math.PI / 2;
    p1.position.x = s * (length * 0.39);
    p1.castShadow = true;
    g.add(p1);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(plateR * 0.72, 0.006, 8, 28), PROP_MATS.accent);
    ring.rotation.y = Math.PI / 2;
    ring.position.x = s * (length * 0.39 + 0.018);
    g.add(ring);
    const p2 = new THREE.Mesh(new THREE.CylinderGeometry(plateR * 0.74, plateR * 0.74, 0.026, 24), PROP_MATS.plate);
    p2.rotation.z = Math.PI / 2;
    p2.position.x = s * (length * 0.39 + 0.036);
    p2.castShadow = true;
    g.add(p2);
  }
  return g;
}

function makeDumbbell() {
  const g = new THREE.Group();
  const h = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.24, 14), PROP_MATS.chrome);
  h.rotation.z = Math.PI / 2;
  g.add(h);
  for (const s of [-1, 1]) {
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.068, 0.052, 18), PROP_MATS.plate);
    w.rotation.z = Math.PI / 2;
    w.position.x = s * 0.11;
    w.castShadow = true;
    g.add(w);
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.005, 8, 18), PROP_MATS.accent);
    r.rotation.y = Math.PI / 2;
    r.position.x = s * 0.136;
    g.add(r);
  }
  return g;
}

function makeBench(incline = false) {
  const g = new THREE.Group();
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.07, 1.18), PROP_MATS.pad);
  pad.position.set(0, 0.44, 0);
  if (incline) {
    pad.rotation.x = -0.52;
    pad.position.set(0, 0.62, -0.18);
  }
  pad.castShadow = true;
  pad.receiveShadow = true;
  g.add(pad);

  const leg1 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 0.06), PROP_MATS.frame);
  leg1.position.set(0, 0.22, 0.42);
  const leg2 = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.44, 0.06), PROP_MATS.frame);
  leg2.position.set(0, 0.22, -0.42);
  const foot1 = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.07), PROP_MATS.frame);
  foot1.position.set(0, 0.02, 0.42);
  const foot2 = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.07), PROP_MATS.frame);
  foot2.position.set(0, 0.02, -0.42);
  g.add(leg1, leg2, foot1, foot2);
  return g;
}

function makePullupBar(height = 2.18) {
  const g = new THREE.Group();
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.35, 20), PROP_MATS.chrome);
  top.rotation.z = Math.PI / 2;
  top.position.set(0, height, 0);
  g.add(top);
  for (const s of [-0.62, 0.62]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, height, 14), PROP_MATS.frame);
    post.position.set(s, height / 2, 0);
    g.add(post);
  }
  return g;
}

function makeDipBars() {
  const g = new THREE.Group();
  for (const s of [-0.30, 0.30]) {
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.78, 16), PROP_MATS.chrome);
    rail.rotation.x = Math.PI / 2;
    rail.position.set(s, 1.18, 0);
    const p1 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.18, 14), PROP_MATS.frame);
    p1.position.set(s, 0.59, 0.32);
    const p2 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.18, 14), PROP_MATS.frame);
    p2.position.set(s, 0.59, -0.32);
    g.add(rail, p1, p2);
  }
  return g;
}

function makeFloorMat() {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.78, 0.018, 1.85), PROP_MATS.mat);
  m.position.set(0, 0.009, 0);
  m.receiveShadow = true;
  return m;
}

function makeCableColumn(zPos = 0.85, height = 2.05) {
  const g = new THREE.Group();
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.10, height, 0.12), PROP_MATS.frame);
  post.position.set(0, height / 2, zPos);
  const stack = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.75, 0.18), PROP_MATS.plate);
  stack.position.set(0, 0.42, zPos + 0.08);
  g.add(post, stack);
  return g;
}

function makeHandleBar(len = 0.56) {
  const b = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, len, 16), PROP_MATS.chrome);
  b.rotation.z = Math.PI / 2;
  return b;
}

// ===== Skeleton Posing Helpers =====
const AX_X = new THREE.Vector3(1, 0, 0);
const AX_Y = new THREE.Vector3(0, 1, 0);
const AX_Z = new THREE.Vector3(0, 0, 1);

function getBoneMap(root) {
  const map = {};
  root.traverse((o) => { if (o.isBone) map[o.name] = o; });
  return map;
}

function snapshotBindPose(bones) {
  const snap = {};
  for (const [k, b] of Object.entries(bones)) {
    snap[k] = { pos: b.position.clone(), quat: b.quaternion.clone() };
  }
  return snap;
}

function restoreBindPose(bones, snap) {
  for (const [k, s] of Object.entries(snap)) {
    bones[k].position.copy(s.pos);
    bones[k].quaternion.copy(s.quat);
  }
}

function rotateBoneWorld(bone, axis, rad) {
  if (!bone || !bone.parent || Math.abs(rad) < 1e-5) return;
  bone.updateWorldMatrix(true, false);
  const pq = new THREE.Quaternion();
  bone.parent.getWorldQuaternion(pq);
  const bq = new THREE.Quaternion();
  bone.getWorldQuaternion(bq);
  const dq = new THREE.Quaternion().setFromAxisAngle(axis, rad);
  bone.quaternion.copy(pq.invert().multiply(dq.multiply(bq)));
  bone.updateWorldMatrix(true, true);
}

// Apply a compact declarative pose object interpolated by t in [0..1]
// Pose keys: hipY, hipZ, hipRotX, hipRotY, hipRotZ, spineX, headX,
//   lArmZ, lArmX, lArmY, rArmZ, rArmX, rArmY,
//   lForeX, lForeZ, lForeY, rForeX, rForeZ, rForeY,
//   lLegX, lLegZ, rLegX, rLegZ, lKneeX, rKneeX, lFootX, rFootX,
//   sym: shorthand for symmetric arms/legs (armZ, armX, armY, foreX, foreZ, foreY, legX, legZ, kneeX, footX)
function lerpVal(a, b, t) {
  return (a ?? 0) + ((b ?? 0) - (a ?? 0)) * t;
}

function applyInterpolatedPose(bones, bindSnap, pA, pB, t, modelRoot) {
  restoreBindPose(bones, bindSnap);

  // Root model orientation (for lying/plank/bench)
  const rootRotX = lerpVal(pA.rootRotX, pB.rootRotX, t);
  const rootPosY = lerpVal(pA.rootPosY, pB.rootPosY, t);
  const rootPosZ = lerpVal(pA.rootPosZ, pB.rootPosZ, t);
  modelRoot.rotation.set(rootRotX, 0, 0);
  modelRoot.position.set(0, rootPosY, rootPosZ);

  // Hips translation (Armature scale 0.01 -> 100 units = 1m)
  bones.Hips.position.y += lerpVal(pA.hipY, pB.hipY, t) * 100;
  bones.Hips.position.z += lerpVal(pA.hipZ, pB.hipZ, t) * 100;
  bones.Hips.updateWorldMatrix(true, true);

  // Torso
  rotateBoneWorld(bones.Hips, AX_X, lerpVal(pA.hipRotX, pB.hipRotX, t));
  rotateBoneWorld(bones.Spine, AX_X, lerpVal(pA.spineX, pB.spineX, t) * 0.5);
  rotateBoneWorld(bones.Spine01, AX_X, lerpVal(pA.spineX, pB.spineX, t) * 0.5);
  rotateBoneWorld(bones.Head, AX_X, lerpVal(pA.headX, pB.headX, t));

  // Shoulders / Shrugs
  const shY = lerpVal(pA.shrugY, pB.shrugY, t);
  if (Math.abs(shY) > 1e-4) {
    bones.LeftShoulder.position.y += shY * 100;
    bones.RightShoulder.position.y += shY * 100;
  }

  // Arms (symmetric shortcuts + per-side overrides)
  const lArmZ = lerpVal(pA.lArmZ ?? (pA.armZ !== undefined ? -pA.armZ : -0.36), pB.lArmZ ?? (pB.armZ !== undefined ? -pB.armZ : -0.36), t);
  const rArmZ = lerpVal(pA.rArmZ ?? (pA.armZ !== undefined ?  pA.armZ :  0.36), pB.rArmZ ?? (pB.armZ !== undefined ?  pB.armZ :  0.36), t);
  const lArmX = lerpVal(pA.lArmX ?? pA.armX, pB.lArmX ?? pB.armX, t);
  const rArmX = lerpVal(pA.rArmX ?? pA.armX, pB.rArmX ?? pB.armX, t);
  const lArmY = lerpVal(pA.lArmY ?? (pA.armY !== undefined ? -pA.armY : 0), pB.lArmY ?? (pB.armY !== undefined ? -pB.armY : 0), t);
  const rArmY = lerpVal(pA.rArmY ?? (pA.armY !== undefined ?  pA.armY : 0), pB.rArmY ?? (pB.armY !== undefined ?  pB.armY : 0), t);

  rotateBoneWorld(bones.LeftArm, AX_Z, lArmZ);
  rotateBoneWorld(bones.RightArm, AX_Z, rArmZ);
  rotateBoneWorld(bones.LeftArm, AX_X, lArmX);
  rotateBoneWorld(bones.RightArm, AX_X, rArmX);
  rotateBoneWorld(bones.LeftArm, AX_Y, lArmY);
  rotateBoneWorld(bones.RightArm, AX_Y, rArmY);

  // Forearms
  const lForeX = lerpVal(pA.lForeX ?? pA.foreX, pB.lForeX ?? pB.foreX, t);
  const rForeX = lerpVal(pA.rForeX ?? pA.foreX, pB.rForeX ?? pB.foreX, t);
  const lForeZ = lerpVal(pA.lForeZ ?? (pA.foreZ !== undefined ?  pA.foreZ : 0), pB.lForeZ ?? (pB.foreZ !== undefined ?  pB.foreZ : 0), t);
  const rForeZ = lerpVal(pA.rForeZ ?? (pA.foreZ !== undefined ? -pA.foreZ : 0), pB.rForeZ ?? (pB.foreZ !== undefined ? -pB.foreZ : 0), t);

  rotateBoneWorld(bones.LeftForeArm, AX_X, lForeX);
  rotateBoneWorld(bones.RightForeArm, AX_X, rForeX);
  rotateBoneWorld(bones.LeftForeArm, AX_Z, lForeZ);
  rotateBoneWorld(bones.RightForeArm, AX_Z, rForeZ);

  // Legs
  const lLegX = lerpVal(pA.lLegX ?? pA.legX, pB.lLegX ?? pB.legX, t);
  const rLegX = lerpVal(pA.rLegX ?? pA.legX, pB.rLegX ?? pB.legX, t);
  const lLegZ = lerpVal(pA.lLegZ ?? (pA.legZ !== undefined ?  pA.legZ : 0.03), pB.lLegZ ?? (pB.legZ !== undefined ?  pB.legZ : 0.03), t);
  const rLegZ = lerpVal(pA.rLegZ ?? (pA.legZ !== undefined ? -pA.legZ : -0.03), pB.rLegZ ?? (pB.legZ !== undefined ? -pB.legZ : -0.03), t);
  const lKneeX = lerpVal(pA.lKneeX ?? pA.kneeX, pB.lKneeX ?? pB.kneeX, t);
  const rKneeX = lerpVal(pA.rKneeX ?? pA.kneeX, pB.rKneeX ?? pB.kneeX, t);
  const lFootX = lerpVal(pA.lFootX ?? pA.footX, pB.lFootX ?? pB.footX, t);
  const rFootX = lerpVal(pA.rFootX ?? pA.footX, pB.rFootX ?? pB.footX, t);

  rotateBoneWorld(bones.LeftUpLeg, AX_X, lLegX);
  rotateBoneWorld(bones.RightUpLeg, AX_X, rLegX);
  rotateBoneWorld(bones.LeftUpLeg, AX_Z, lLegZ);
  rotateBoneWorld(bones.RightUpLeg, AX_Z, rLegZ);
  rotateBoneWorld(bones.LeftLeg, AX_X, lKneeX);
  rotateBoneWorld(bones.RightLeg, AX_X, rKneeX);
  rotateBoneWorld(bones.LeftFoot, AX_X, lFootX);
  rotateBoneWorld(bones.RightFoot, AX_X, rFootX);

  modelRoot.updateMatrixWorld(true);
}

// ===== ALL 38 EXERCISES — Dedicated 3D Bone Keyframes, Camera & Props =====
const CAM_FRONT_34 = { pos: [0.95, 1.15, 3.25], target: [0, 0.90, 0] };
const CAM_SIDE_34  = { pos: [1.55, 1.08, 2.65], target: [0, 0.85, 0] };
const CAM_BENCH    = { pos: [1.65, 1.15, 2.25], target: [0, 0.65, 0.05] };
const CAM_LOW_SIDE = { pos: [1.85, 0.85, 2.15], target: [0, 0.45, 0] };
const CAM_BACK_34  = { pos: [1.15, 1.25, -2.95], target: [0, 0.95, 0] };
const CAM_HIGH     = { pos: [1.10, 1.45, 3.35], target: [0, 1.18, 0] };

export const EXERCISE_3D_CONFIG = {
  // === KLATKA (7) ===
  "Wyciskanie sztangi na ławce płaskiej": {
    prop: "bench_flat_barbell", cam: CAM_BENCH,
    poseA: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: 0.12, armX: -0.35, foreX: -1.25, legX: -1.35, kneeX: 1.45 },
    poseB: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: 0.38, armX: -1.52, foreX: -0.05, legX: -1.35, kneeX: 1.45 },
  },
  "Wyciskanie sztangi na ławce skośnej": {
    prop: "bench_incline_barbell", cam: CAM_BENCH,
    poseA: { rootRotX: -0.98, rootPosY: 0.46, rootPosZ: -0.72, armZ: 0.12, armX: -0.55, foreX: -1.25, legX: -1.25, kneeX: 1.25 },
    poseB: { rootRotX: -0.98, rootPosY: 0.46, rootPosZ: -0.72, armZ: 0.38, armX: -1.85, foreX: -0.05, legX: -1.25, kneeX: 1.25 },
  },
  "Wyciskanie hantli na ławce płaskiej": {
    prop: "bench_flat_db", cam: CAM_BENCH,
    poseA: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: 0.05, armX: -0.25, foreX: -1.35, legX: -1.35, kneeX: 1.45 },
    poseB: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: 0.48, armX: -1.55, foreX: -0.08, legX: -1.35, kneeX: 1.45 },
  },
  "Wyciskanie hantli na ławce skośnej": {
    prop: "bench_incline_db", cam: CAM_BENCH,
    poseA: { rootRotX: -0.98, rootPosY: 0.46, rootPosZ: -0.72, armZ: 0.05, armX: -0.45, foreX: -1.35, legX: -1.25, kneeX: 1.25 },
    poseB: { rootRotX: -0.98, rootPosY: 0.46, rootPosZ: -0.72, armZ: 0.48, armX: -1.88, foreX: -0.08, legX: -1.25, kneeX: 1.25 },
  },
  "Rozpiętki z hantlami": {
    prop: "bench_flat_db", cam: CAM_BENCH,
    poseA: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: -0.22, armX: -0.35, foreX: -0.35, legX: -1.35, kneeX: 1.45 },
    poseB: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: 0.55, armX: -1.50, foreX: -0.25, legX: -1.35, kneeX: 1.45 },
  },
  "Pompki na poręczach": {
    prop: "dip_bars", cam: CAM_SIDE_34,
    poseA: { hipY: 0.30, hipRotX: 0.14, armZ: 0.52, armX: 0.05, foreX: -0.05, legX: 0.15, kneeX: 0.95 },
    poseB: { hipY: 0.06, hipRotX: 0.24, armZ: 0.42, armX: 0.65, foreX: -1.35, legX: 0.15, kneeX: 1.05 },
  },
  "Krzyżowanie linek wyciągu": {
    prop: "cable_crossover", cam: CAM_FRONT_34,
    poseA: { hipRotX: 0.14, armZ: -0.35, armX: -0.10, foreX: -0.28, lLegX: -0.22, rLegX: 0.22 },
    poseB: { hipRotX: 0.18, armZ: 0.46, armX: -0.95, foreX: -0.35, lLegX: -0.22, rLegX: 0.22 },
  },

  // === PLECY (7) ===
  "Martwy ciąg": {
    prop: "barbell_hands", cam: CAM_SIDE_34,
    poseA: { hipY: -0.26, hipZ: -0.14, hipRotX: 0.68, spineX: 0.16, headX: -0.45, armZ: 0.52, armX: -0.68, foreX: -0.04, legX: -1.15, kneeX: 0.82, footX: -0.15 },
    poseB: { hipY: 0.0, hipZ: 0.0, hipRotX: 0.02, spineX: -0.04, headX: 0.0, armZ: 0.52, armX: -0.06, foreX: -0.04, legX: 0.0, kneeX: 0.02 },
  },
  "Podciąganie na drążku": {
    prop: "pullup_bar", cam: CAM_HIGH,
    poseA: { hipY: 0.08, armZ: -1.22, armX: -2.65, foreX: -0.08, legX: 0.08, kneeX: 0.65 },
    poseB: { hipY: 0.52, armZ: -0.18, armX: -0.65, foreX: -1.85, legX: 0.12, kneeX: 0.85 },
  },
  "Wiosłowanie sztangą": {
    prop: "barbell_hands", cam: CAM_SIDE_34,
    poseA: { hipY: -0.12, hipZ: -0.08, hipRotX: 0.62, spineX: 0.12, headX: -0.38, armZ: 0.48, armX: -0.62, foreX: -0.06, legX: -0.68, kneeX: 0.36 },
    poseB: { hipY: -0.12, hipZ: -0.08, hipRotX: 0.62, spineX: 0.08, headX: -0.38, armZ: 0.45, armX: 0.32, foreX: -1.45, legX: -0.68, kneeX: 0.36 },
  },
  "Wiosłowanie hantlem": {
    prop: "dumbbells", cam: CAM_SIDE_34,
    poseA: { hipY: -0.12, hipZ: -0.08, hipRotX: 0.68, spineX: 0.10, headX: -0.40, lArmZ: -0.55, lArmX: -0.68, rArmZ: 0.55, rArmX: -0.68, lForeX: -0.06, rForeX: -0.06, lLegX: -0.78, rLegX: -0.45, lKneeX: 0.45, rKneeX: 0.25 },
    poseB: { hipY: -0.12, hipZ: -0.08, hipRotX: 0.68, spineX: 0.06, headX: -0.40, lArmZ: -0.55, lArmX: -0.68, rArmZ: 0.52, rArmX: 0.42, lForeX: -0.06, rForeX: -1.48, lLegX: -0.78, rLegX: -0.45, lKneeX: 0.45, rKneeX: 0.25 },
  },
  "Ściąganie drążka wyciągu górnego": {
    prop: "lat_pulldown", cam: CAM_HIGH,
    poseA: { hipY: -0.36, hipRotX: -0.06, armZ: -0.95, armX: -2.45, foreX: -0.10, legX: -1.45, kneeX: 1.48 },
    poseB: { hipY: -0.36, hipRotX: -0.14, armZ: -0.15, armX: -0.45, foreX: -1.85, legX: -1.45, kneeX: 1.48 },
  },
  "Przyciąganie linki wyciągu dolnego": {
    prop: "cable_row", cam: CAM_SIDE_34,
    poseA: { hipY: -0.52, hipRotX: 0.12, armZ: 0.48, armX: -1.25, foreX: -0.08, legX: -1.42, kneeX: 0.42 },
    poseB: { hipY: -0.52, hipRotX: -0.06, armZ: 0.52, armX: 0.35, foreX: -1.48, legX: -1.42, kneeX: 0.42 },
  },
  "Szrugsy": {
    prop: "dumbbells", cam: CAM_FRONT_34,
    poseA: { shrugY: 0.0, armZ: 0.52, armX: -0.02, foreX: -0.05 },
    poseB: { shrugY: 0.055, armZ: 0.54, armX: -0.02, foreX: -0.05 },
  },

  // === NOGI (9) ===
  "Przysiad ze sztangą": {
    prop: "barbell_back", cam: CAM_SIDE_34,
    poseA: { hipY: 0.0, hipZ: 0.0, hipRotX: 0.03, armZ: -0.34, armY: 0.32, foreZ: 1.30, foreX: -0.25, legX: 0.0, kneeX: 0.04, legZ: 0.08 },
    poseB: { hipY: -0.31, hipZ: -0.12, hipRotX: 0.24, spineX: 0.16, headX: -0.28, armZ: -0.34, armY: 0.32, foreZ: 1.30, foreX: -0.25, legX: -1.42, kneeX: 1.48, footX: -0.28, legZ: 0.12 },
  },
  "Przysiad przedni": {
    prop: "barbell_front", cam: CAM_SIDE_34,
    poseA: { hipY: 0.0, hipZ: 0.0, hipRotX: 0.02, armZ: 0.45, armX: -1.25, foreX: -1.65, legX: 0.0, kneeX: 0.04, legZ: 0.08 },
    poseB: { hipY: -0.32, hipZ: -0.10, hipRotX: 0.12, spineX: 0.06, headX: -0.12, armZ: 0.45, armX: -1.28, foreX: -1.65, legX: -1.45, kneeX: 1.52, footX: -0.28, legZ: 0.12 },
  },
  "Wykroki": {
    prop: "dumbbells", cam: CAM_SIDE_34,
    poseA: { hipY: 0.0, armZ: 0.52, foreX: -0.06, lLegX: -0.25, rLegX: 0.22, lKneeX: 0.15, rKneeX: 0.10 },
    poseB: { hipY: -0.28, armZ: 0.52, foreX: -0.06, lLegX: -1.35, rLegX: 0.45, lKneeX: 1.35, rKneeX: 1.25 },
  },
  "Martwy ciąg na prostych nogach": {
    prop: "barbell_hands", cam: CAM_SIDE_34,
    poseA: { hipY: 0.0, hipZ: 0.0, hipRotX: 0.04, armZ: 0.52, armX: -0.05, foreX: -0.04, legX: -0.04, kneeX: 0.08 },
    poseB: { hipY: -0.14, hipZ: -0.15, hipRotX: 1.05, spineX: 0.08, headX: -0.55, armZ: 0.52, armX: -1.05, foreX: -0.04, legX: -1.08, kneeX: 0.14 },
  },
  "Wyciskanie nóg na suwnicy": {
    prop: "leg_press", cam: CAM_LOW_SIDE,
    poseA: { rootRotX: -0.95, rootPosY: 0.42, rootPosZ: -0.55, armZ: 0.48, armX: -0.15, legX: -1.78, kneeX: 1.55 },
    poseB: { rootRotX: -0.95, rootPosY: 0.42, rootPosZ: -0.55, armZ: 0.48, armX: -0.15, legX: -0.78, kneeX: 0.12 },
  },
  "Prostowanie nóg na maszynie": {
    prop: "bench_seat", cam: CAM_SIDE_34,
    poseA: { hipY: -0.44, armZ: 0.45, armX: -0.15, legX: -1.52, kneeX: 1.52 },
    poseB: { hipY: -0.44, armZ: 0.45, armX: -0.15, legX: -1.52, kneeX: 0.08 },
  },
  "Uginanie nóg na maszynie": {
    prop: "bench_seat", cam: CAM_SIDE_34,
    poseA: { rootRotX: 1.57, rootPosY: 0.58, rootPosZ: 0.92, armZ: 0.42, armX: -0.35, legX: 0.05, kneeX: 0.10 },
    poseB: { rootRotX: 1.57, rootPosY: 0.58, rootPosZ: 0.92, armZ: 0.42, armX: -0.35, legX: 0.08, kneeX: 1.68 },
  },
  "Wspięcia na palce": {
    prop: "dumbbells", cam: CAM_SIDE_34,
    poseA: { hipY: 0.0, armZ: 0.52, foreX: -0.05, footX: 0.0 },
    poseB: { hipY: 0.09, armZ: 0.52, foreX: -0.05, footX: 0.48 },
  },
  "Hip thrust": {
    prop: "bench_hipthrust", cam: CAM_LOW_SIDE,
    poseA: { rootRotX: -1.05, rootPosY: 0.25, rootPosZ: -0.58, hipRotX: 0.45, armZ: 0.35, legX: -1.65, kneeX: 1.45 },
    poseB: { rootRotX: -1.52, rootPosY: 0.46, rootPosZ: -0.82, hipRotX: -0.04, armZ: 0.35, legX: -0.05, kneeX: 1.45 },
  },

  // === BARKI (5) ===
  "Wyciskanie żołnierskie": {
    prop: "barbell_hands", cam: CAM_FRONT_34,
    poseA: { armZ: 0.18, armX: -0.95, foreX: -1.65, foreZ: 0.18 },
    poseB: { armZ: -0.88, armX: -2.65, foreX: -0.08, foreZ: 0.05 },
  },
  "Wyciskanie hantli siedząc": {
    prop: "bench_seat_db", cam: CAM_FRONT_34,
    poseA: { hipY: -0.44, armZ: -0.42, armX: -0.35, foreX: -1.45, foreZ: 0.38, legX: -1.48, kneeX: 1.48 },
    poseB: { hipY: -0.44, armZ: -1.12, armX: -2.55, foreX: -0.10, foreZ: 0.06, legX: -1.48, kneeX: 1.48 },
  },
  "Unoszenie hantli bokiem": {
    prop: "dumbbells", cam: CAM_FRONT_34,
    poseA: { armZ: 0.50, armX: -0.04, foreX: -0.15 },
    poseB: { armZ: -0.78, armX: -0.08, foreX: -0.22 },
  },
  "Unoszenie hantli w opadzie": {
    prop: "dumbbells", cam: CAM_SIDE_34,
    poseA: { hipY: -0.12, hipZ: -0.08, hipRotX: 0.85, headX: -0.45, armZ: 0.50, armX: -0.82, foreX: -0.15, legX: -0.85, kneeX: 0.32 },
    poseB: { hipY: -0.12, hipZ: -0.08, hipRotX: 0.85, headX: -0.45, armZ: -0.82, armX: -0.45, foreX: -0.25, legX: -0.85, kneeX: 0.32 },
  },
  "Face pull": {
    prop: "cable_facepull", cam: CAM_SIDE_34,
    poseA: { hipRotX: -0.06, armZ: 0.32, armX: -1.45, foreX: -0.12, lLegX: -0.18, rLegX: 0.18 },
    poseB: { hipRotX: -0.12, armZ: -0.68, armX: -0.55, foreX: -1.65, lLegX: -0.18, rLegX: 0.18 },
  },

  // === BICEPS & TRICEPS (6) ===
  "Uginanie ramion ze sztangą": {
    prop: "barbell_hands", cam: CAM_FRONT_34,
    poseA: { armZ: 0.56, armX: -0.05, foreX: -0.18, foreZ: 0.12 },
    poseB: { armZ: 0.62, armX: -0.10, foreX: -1.52, foreZ: 0.24 },
  },
  "Uginanie ramion z hantlami": {
    prop: "dumbbells", cam: CAM_FRONT_34,
    poseA: { armZ: 0.52, armX: -0.04, foreX: -0.16, foreZ: 0.08 },
    poseB: { armZ: 0.58, armX: -0.12, foreX: -1.68, foreZ: 0.16 },
  },
  "Uginanie młotkowe": {
    prop: "dumbbells", cam: CAM_FRONT_34,
    poseA: { armZ: 0.54, armX: -0.04, foreX: -0.15, foreZ: 0.04 },
    poseB: { armZ: 0.58, armX: -0.12, foreX: -1.62, foreZ: 0.08 },
  },
  "Prostowanie ramion na wyciągu": {
    prop: "cable_pushdown", cam: CAM_SIDE_34,
    poseA: { hipRotX: 0.12, armZ: 0.56, armX: -0.06, foreX: -1.55, foreZ: 0.14 },
    poseB: { hipRotX: 0.12, armZ: 0.58, armX: 0.08, foreX: -0.12, foreZ: 0.08 },
  },
  "Wyciskanie francuskie": {
    prop: "bench_flat_barbell", cam: CAM_BENCH,
    poseA: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: 0.48, armX: -1.72, foreX: -1.68, legX: -1.35, kneeX: 1.45 },
    poseB: { rootRotX: -1.57, rootPosY: 0.56, rootPosZ: -0.92, armZ: 0.48, armX: -1.58, foreX: -0.08, legX: -1.35, kneeX: 1.45 },
  },
  "Pompki na ławce (triceps)": {
    prop: "bench_triceps", cam: CAM_LOW_SIDE,
    poseA: { hipY: -0.42, hipZ: 0.25, armZ: 0.42, armX: 0.55, foreX: -0.15, legX: -1.15, kneeX: 0.35 },
    poseB: { hipY: -0.64, hipZ: 0.28, armZ: 0.38, armX: 1.05, foreX: -1.45, legX: -1.35, kneeX: 0.55 },
  },

  // === BRZUCH (4) ===
  "Plank": {
    prop: "mat", cam: CAM_LOW_SIDE,
    poseA: { rootRotX: 1.42, rootPosY: 0.42, rootPosZ: 0.85, armZ: 0.48, armX: -1.35, foreX: -1.35, spineX: 0.02 },
    poseB: { rootRotX: 1.44, rootPosY: 0.44, rootPosZ: 0.85, armZ: 0.48, armX: -1.38, foreX: -1.35, spineX: -0.04 },
  },
  "Brzuszki": {
    prop: "mat", cam: CAM_LOW_SIDE,
    poseA: { rootRotX: -1.57, rootPosY: 0.14, rootPosZ: -0.88, spineX: 0.05, armZ: 0.22, armX: -0.85, foreX: -1.85, legX: -1.25, kneeX: 1.72 },
    poseB: { rootRotX: -1.57, rootPosY: 0.14, rootPosZ: -0.88, spineX: 0.72, headX: 0.25, armZ: 0.22, armX: -1.15, foreX: -1.75, legX: -1.25, kneeX: 1.72 },
  },
  "Unoszenie nóg w zwisie": {
    prop: "pullup_bar", cam: CAM_HIGH,
    poseA: { hipY: 0.18, armZ: -1.18, armX: -2.65, foreX: -0.08, legX: 0.02, kneeX: 0.08 },
    poseB: { hipY: 0.18, armZ: -1.18, armX: -2.65, foreX: -0.08, legX: -1.62, kneeX: 0.28 },
  },
  "Allahy na wyciągu": {
    prop: "cable_crunch", cam: CAM_SIDE_34,
    poseA: { hipY: -0.46, hipRotX: 0.15, spineX: 0.05, armZ: 0.35, armX: -1.55, foreX: -1.65, legX: -0.15, kneeX: 1.85 },
    poseB: { hipY: -0.52, hipRotX: 0.85, spineX: 0.55, headX: 0.25, armZ: 0.35, armX: -1.45, foreX: -1.75, legX: -0.15, kneeX: 1.85 },
  },
};

function attachProps(scene, propType) {
  const refs = { type: propType, dynamic: [] };
  if (!propType) return refs;

  if (propType === "barbell_hands" || propType === "barbell_back" || propType === "barbell_front") {
    const bb = makeBarbell(propType === "barbell_back" ? 1.70 : 1.42, propType === "barbell_back" ? 0.175 : 0.145);
    scene.add(bb);
    refs.barbell = bb;
  } else if (propType === "dumbbells") {
    const dL = makeDumbbell(), dR = makeDumbbell();
    scene.add(dL, dR);
    refs.dbL = dL; refs.dbR = dR;
  } else if (propType === "bench_flat_barbell" || propType === "bench_incline_barbell") {
    const b = makeBench(propType.includes("incline"));
    b.position.set(0, 0, -0.08);
    scene.add(b);
    const bb = makeBarbell(1.52, 0.155);
    scene.add(bb);
    refs.barbell = bb;
  } else if (propType === "bench_flat_db" || propType === "bench_incline_db") {
    const b = makeBench(propType.includes("incline"));
    b.position.set(0, 0, -0.08);
    scene.add(b);
    const dL = makeDumbbell(), dR = makeDumbbell();
    scene.add(dL, dR);
    refs.dbL = dL; refs.dbR = dR;
  } else if (propType === "bench_seat" || propType === "bench_seat_db") {
    const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.08, 0.44), PROP_MATS.pad);
    seat.position.set(0, 0.46, -0.02);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.46, 0.08), PROP_MATS.frame);
    leg.position.set(0, 0.23, -0.02);
    scene.add(seat, leg);
    if (propType === "bench_seat_db") {
      const dL = makeDumbbell(), dR = makeDumbbell();
      scene.add(dL, dR);
      refs.dbL = dL; refs.dbR = dR;
    }
  } else if (propType === "bench_triceps") {
    const b = makeBench(false);
    b.rotation.y = Math.PI / 2;
    b.position.set(0, 0, -0.22);
    scene.add(b);
  } else if (propType === "bench_hipthrust") {
    const b = makeBench(false);
    b.rotation.y = Math.PI / 2;
    b.position.set(0, 0, -0.45);
    scene.add(b);
    const bb = makeBarbell(1.48, 0.16);
    scene.add(bb);
    refs.hipBar = bb;
  } else if (propType === "pullup_bar") {
    scene.add(makePullupBar(2.22));
  } else if (propType === "dip_bars") {
    scene.add(makeDipBars());
  } else if (propType === "mat") {
    scene.add(makeFloorMat());
  } else if (propType === "leg_press") {
    const sled = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.42, 0.08), PROP_MATS.frame);
    sled.rotation.x = 0.52;
    scene.add(sled);
    refs.sled = sled;
  } else if (propType === "lat_pulldown" || propType === "cable_row" || propType === "cable_pushdown" || propType === "cable_facepull" || propType === "cable_crunch" || propType === "cable_crossover") {
    if (propType === "cable_crossover") {
      const c1 = makeCableColumn(0, 2.05); c1.position.x = -0.95;
      const c2 = makeCableColumn(0, 2.05); c2.position.x = 0.95;
      scene.add(c1, c2);
    } else {
      scene.add(makeCableColumn(0.88, 2.15));
      const handle = makeHandleBar(propType === "lat_pulldown" ? 0.95 : 0.48);
      scene.add(handle);
      refs.handle = handle;
      // Cable line
      const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 2.0, 0.88), new THREE.Vector3(0, 1.4, 0.2)]);
      const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: "#475569" }));
      scene.add(line);
      refs.cableLine = line;
      refs.cableAnchor = new THREE.Vector3(0, propType === "cable_row" ? 0.55 : 2.05, 0.88);
    }
  }
  return refs;
}

const _vL = new THREE.Vector3();
const _vR = new THREE.Vector3();
const _vMid = new THREE.Vector3();

function updateProps(refs, bones) {
  if (!refs || !bones.LeftHand || !bones.RightHand) return;
  bones.LeftHand.getWorldPosition(_vL);
  bones.RightHand.getWorldPosition(_vR);
  _vMid.copy(_vL).add(_vR).multiplyScalar(0.5);

  if (refs.barbell) {
    if (refs.type === "barbell_back") {
      bones.neck.getWorldPosition(_vMid);
      refs.barbell.position.set(0, _vMid.y - 0.05, _vMid.z - 0.085);
    } else if (refs.type === "barbell_front") {
      bones.neck.getWorldPosition(_vMid);
      refs.barbell.position.set(0, _vMid.y - 0.06, _vMid.z + 0.11);
    } else {
      refs.barbell.position.set(_vMid.x, _vMid.y + 0.015, _vMid.z + 0.03);
    }
  }
  if (refs.hipBar && bones.Hips) {
    bones.Hips.getWorldPosition(_vMid);
    refs.hipBar.position.set(0, _vMid.y + 0.10, _vMid.z + 0.04);
  }
  if (refs.dbL && refs.dbR) {
    refs.dbL.position.copy(_vL);
    refs.dbR.position.copy(_vR);
  }
  if (refs.handle) {
    refs.handle.position.copy(_vMid);
    if (refs.cableLine && refs.cableAnchor) {
      const pos = refs.cableLine.geometry.attributes.position;
      pos.setXYZ(0, refs.cableAnchor.x, refs.cableAnchor.y, refs.cableAnchor.z);
      pos.setXYZ(1, _vMid.x, _vMid.y, _vMid.z);
      pos.needsUpdate = true;
    }
  }
  if (refs.sled && bones.LeftFoot && bones.RightFoot) {
    bones.LeftFoot.getWorldPosition(_vL);
    bones.RightFoot.getWorldPosition(_vR);
    _vMid.copy(_vL).add(_vR).multiplyScalar(0.5);
    refs.sled.position.set(0, _vMid.y + 0.06, _vMid.z + 0.12);
  }
}

// ===== Session Lifecycle (Always max 1 active WebGL session) =====
export function unmount3D() {
  if (!activeSession) return;
  const s = activeSession;
  activeSession = null;
  if (s.rafId) cancelAnimationFrame(s.rafId);
  if (s.resizeObs) s.resizeObs.disconnect();
  if (s.controls) s.controls.dispose();
  if (s.mat) s.mat.dispose();
  if (s.scene) {
    s.scene.traverse((obj) => {
      if (obj.isMesh && !obj.isSkinnedMesh) {
        if (obj.geometry) obj.geometry.dispose();
      }
    });
  }
  if (sharedRenderer && sharedRenderer.domElement.parentNode) {
    sharedRenderer.domElement.parentNode.removeChild(sharedRenderer.domElement);
  }
}

function attachRendererTo(container, camera, controls) {
  const renderer = getSharedRenderer();
  const w = Math.max(220, container.clientWidth || 340);
  const h = Math.max(200, container.clientHeight || 280);
  renderer.setSize(w, h, false);
  renderer.domElement.style.cssText = "width:100%;height:100%;display:block;touch-action:pan-y;";
  container.innerHTML = "";
  container.appendChild(renderer.domElement);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();

  const ro = new ResizeObserver(() => {
    const nw = container.clientWidth;
    const nh = container.clientHeight;
    if (nw > 40 && nh > 40) {
      renderer.setSize(nw, nh, false);
      camera.aspect = nw / nh;
      camera.updateProjectionMatrix();
    }
  });
  ro.observe(container);
  return { renderer, resizeObs: ro };
}

// ===== 1. INTERACTIVE 360° RECOVERY MODEL =====
function applyRecoveryColors(uniforms, recData, selectedId) {
  clearUniformZones(uniforms);
  if (!recData) return;
  for (const [gid, meta] of Object.entries(REC_GROUP_META)) {
    const info = recData[gid];
    const pct = info ? info.pct : 100;
    const isSel = selectedId === gid;
    let col = "#10B981", em = "#10B981", str = 1.30, ei = 0.36;
    if (pct < 50) { col = "#EF4444"; em = "#FF1E1E"; str = 1.72; ei = 0.92; }
    else if (pct < 90) { col = "#F97316"; em = "#FF6A00"; str = 1.55; ei = 0.68; }
    if (isSel) { str += 0.35; ei += 0.35; }
    for (const mk of meta.keys) {
      setUniformZone(uniforms, mk, col, em, str, ei);
    }
  }
}

export async function mountRecovery3D(container, recData, selectedId = null) {
  if (!isWebGLAvailable() || !container) return null;
  unmount3D();

  const gltf = await preloadModel();
  if (!document.body.contains(container)) return null;

  const scene = createStudioScene();
  const model = SkeletonUtils.clone(gltf.scene);
  const { mat, uniforms } = createFitAIMaterial();
  model.traverse((o) => {
    if (o.isSkinnedMesh) {
      o.material = mat;
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  scene.add(model);

  const bones = getBoneMap(model);
  const bindSnap = snapshotBindPose(bones);
  applyInterpolatedPose(bones, bindSnap, { armZ: 0.36, foreX: -0.14, foreZ: 0.06, legZ: 0.03 }, { armZ: 0.36, foreX: -0.14, foreZ: 0.06, legZ: 0.03 }, 0, model);
  applyRecoveryColors(uniforms, recData, selectedId);

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
  const target = new THREE.Vector3(0, 0.88, 0);
  camera.position.set(0.38, 1.06, 3.45);
  camera.lookAt(target);

  const { renderer, resizeObs } = attachRendererTo(container, camera);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.minPolarAngle = 1.15;
  controls.maxPolarAngle = 1.65;
  controls.rotateSpeed = 0.85;
  controls.update();

  let targetAzimuth = null;
  let curSel = selectedId;

  const session = {
    scene, camera, controls, mat, uniforms, resizeObs, rafId: null,
    updateRecovery(newRec, newSel) {
      curSel = newSel;
      applyRecoveryColors(uniforms, newRec, newSel);
      if (newSel && REC_GROUP_META[newSel]) {
        targetAzimuth = REC_GROUP_META[newSel].side === "back" ? Math.PI - 0.18 : 0.14;
      }
    },
    setPreset(side) {
      if (side === "front") targetAzimuth = 0.12;
      else if (side === "back") targetAzimuth = Math.PI - 0.12;
      else targetAzimuth = 0.12;
    },
  };
  activeSession = session;

  controls.addEventListener("start", () => { targetAzimuth = null; });

  const radius = 3.48;
  function tick(now) {
    if (activeSession !== session) return;
    if (targetAzimuth !== null) {
      const curAz = Math.atan2(camera.position.x - target.x, camera.position.z - target.z);
      let diff = targetAzimuth - curAz;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      if (Math.abs(diff) < 0.015) {
        targetAzimuth = null;
      } else {
        const nextAz = curAz + diff * 0.12;
        camera.position.x = target.x + Math.sin(nextAz) * radius;
        camera.position.z = target.z + Math.cos(nextAz) * radius;
      }
    }
    uniforms.uPulse.value = curSel ? (0.88 + 0.28 * Math.sin(now * 0.0055)) : 1.0;
    controls.update();
    renderer.render(scene, camera);
    session.rafId = requestAnimationFrame(tick);
  }
  session.rafId = requestAnimationFrame(tick);
  return session;
}

// ===== 2. ANIMATED 3D EXERCISE VIEWER (ALL 38 EXERCISES) =====
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function calcPhase(ms) {
  const cyc = 3200;
  const p = (ms % cyc) / cyc;
  if (p < 0.10) return { t: 0, phaseKey: "start" };
  if (p < 0.46) return { t: easeInOut((p - 0.10) / 0.36), phaseKey: "concentric" };
  if (p < 0.60) return { t: 1, phaseKey: "peak" };
  return { t: 1 - easeInOut((p - 0.60) / 0.40), phaseKey: "eccentric" };
}

export async function mountExercise3D(container, exerciseName, musclesList = [], opts = {}) {
  if (!isWebGLAvailable() || !container) return null;
  unmount3D();

  const gltf = await preloadModel();
  if (!document.body.contains(container)) return null;

  const cfg = EXERCISE_3D_CONFIG[exerciseName] || {
    prop: "dumbbells",
    cam: CAM_FRONT_34,
    poseA: { armZ: 0.45, foreX: -0.15 },
    poseB: { armZ: 0.55, foreX: -1.45 },
  };

  const scene = createStudioScene();
  const model = SkeletonUtils.clone(gltf.scene);
  const { mat, uniforms } = createFitAIMaterial();
  model.traverse((o) => {
    if (o.isSkinnedMesh) {
      o.material = mat;
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  scene.add(model);

  // Highlight primary (glowing red) + secondary (warm orange) muscles
  clearUniformZones(uniforms);
  const mList = Array.isArray(musclesList) && musclesList.length ? musclesList : ["klatka"];
  mList.forEach((mk, idx) => {
    if (idx === 0) setUniformZone(uniforms, mk, "#EF4444", "#FF1A1A", 1.90, 1.12);
    else setUniformZone(uniforms, mk, "#F97316", "#FF6A00", 1.48, 0.65);
  });

  const bones = getBoneMap(model);
  const bindSnap = snapshotBindPose(bones);
  const propRefs = attachProps(scene, cfg.prop);

  const camera = new THREE.PerspectiveCamera(33, 1, 0.1, 20);
  camera.position.set(...cfg.cam.pos);
  const target = new THREE.Vector3(...cfg.cam.target);
  camera.lookAt(target);

  const { renderer, resizeObs } = attachRendererTo(container, camera);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.minPolarAngle = 0.75;
  controls.maxPolarAngle = 1.78;
  controls.rotateSpeed = 0.85;
  controls.update();

  let playing = true;
  let speed = opts.speed || 1;
  let elapsed = 0;
  let lastNow = performance.now();
  let lastPhaseKey = "";

  const session = {
    scene, camera, controls, mat, uniforms, resizeObs, rafId: null,
    isPlaying: () => playing,
    getSpeed: () => speed,
    setPlaying(v) { playing = !!v; },
    togglePlaying() { playing = !playing; return playing; },
    setSpeed(s) { speed = s; },
    toggleSpeed() { speed = speed === 1 ? 0.5 : 1; return speed; },
    resetCamera() {
      camera.position.set(...cfg.cam.pos);
      controls.target.copy(target);
      controls.update();
    },
  };
  activeSession = session;

  function tick(now) {
    if (activeSession !== session) return;
    const dt = Math.min(100, now - lastNow);
    lastNow = now;
    if (playing) elapsed += dt * speed;

    const ph = calcPhase(elapsed);
    applyInterpolatedPose(bones, bindSnap, cfg.poseA, cfg.poseB, ph.t, model);
    updateProps(propRefs, bones);

    // Subtle pulsing emissive peak on contraction
    uniforms.uPulse.value = 0.82 + 0.42 * ph.t;

    if (opts.onPhase && ph.phaseKey !== lastPhaseKey) {
      lastPhaseKey = ph.phaseKey;
      opts.onPhase(ph.phaseKey);
    }

    controls.update();
    renderer.render(scene, camera);
    session.rafId = requestAnimationFrame(tick);
  }

  // Render frame 0 immediately so canvas is never blank
  applyInterpolatedPose(bones, bindSnap, cfg.poseA, cfg.poseB, 0.5, model);
  updateProps(propRefs, bones);
  renderer.render(scene, camera);

  session.rafId = requestAnimationFrame(tick);
  return session;
}
