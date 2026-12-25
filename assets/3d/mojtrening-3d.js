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

// ===== Anatomical Sculptor + Closed-Fist Morph Target (UV-seam welded, runs once on load) =====
let GRIP_LOCAL_L = null;
let GRIP_LOCAL_R = null;

function _smstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

function _gauss2(dx, dy, rx, ry) {
  const u = dx / rx, v = dy / ry;
  return Math.exp(-(u * u + v * v));
}

function prepareAnatomicalModel(gltf) {
  let mesh = null;
  gltf.scene.traverse((o) => { if (o.isSkinnedMesh && !mesh) mesh = o; });
  if (!mesh || !mesh.geometry) return;

  const geo = mesh.geometry;
  const pos = geo.attributes.position;
  const idx = geo.index;
  const si = geo.attributes.skinIndex;
  const sw = geo.attributes.skinWeight;
  const N = pos.count;
  const arr = pos.array;

  // Bind-pose exact local coordinates of the closed-fist grip tunnel center
  gltf.scene.updateMatrixWorld(true);
  const bones = mesh.skeleton.bones;
  const bMap = {};
  bones.forEach((b, i) => { bMap[b.name] = { bone: b, idx: i }; });
  if (bMap.LeftHand && bMap.RightHand) {
    GRIP_LOCAL_L = bMap.LeftHand.bone.worldToLocal(new THREE.Vector3( 0.464, 0.888, 0.046));
    GRIP_LOCAL_R = bMap.RightHand.bone.worldToLocal(new THREE.Vector3(-0.464, 0.888, 0.046));
  }

  // Step 1: Weld coincident vertices across UV seams so smoothing & sculpting NEVER tear cracks!
  const keyToCanon = new Map();
  const vToC = new Uint32Array(N);
  const cCoords = [];
  let C = 0;
  for (let i = 0; i < N; i++) {
    const p3 = i * 3;
    const x = arr[p3], y = arr[p3 + 1], z = arr[p3 + 2];
    const k = Math.round(x * 2000) + "," + Math.round(y * 2000) + "," + Math.round(z * 2000);
    let cid = keyToCanon.get(k);
    if (cid === undefined) {
      cid = C++;
      keyToCanon.set(k, cid);
      cCoords.push(x, y, z);
    }
    vToC[i] = cid;
  }
  const cPos = new Float32Array(cCoords);

  // Smooth mask per canonical vertex (t-shirt + collar + sleeves + baggy shorts)
  const smoothMask = new Float32Array(C);
  for (let c = 0; c < C; c++) {
    const x = cPos[c * 3], y = cPos[c * 3 + 1], ax = Math.abs(x);
    const shirtTorso = _smstep(0.92, 0.98, y) * (1 - _smstep(1.47, 1.52, y)) * (1 - _smstep(0.24, 0.32, ax));
    const shirtSleeves = _smstep(1.12, 1.20, y) * (1 - _smstep(1.46, 1.51, y)) * _smstep(0.14, 0.20, ax) * (1 - _smstep(0.33, 0.39, ax));
    const shortsArea = _smstep(0.54, 0.59, y) * (1 - _smstep(0.98, 1.04, y)) * (1 - _smstep(0.21, 0.26, ax));
    smoothMask[c] = Math.min(1, Math.max(shirtTorso, shirtSleeves, shortsArea));
  }

  // Build welded adjacency list on canonical vertices
  let off = null, nbrs = null;
  if (idx) {
    const ia = idx.array;
    const deg = new Uint16Array(C);
    for (let t = 0; t < ia.length; t += 3) {
      const a = vToC[ia[t]], b = vToC[ia[t + 1]], c = vToC[ia[t + 2]];
      if (a === b || b === c || c === a) continue;
      deg[a] += 2; deg[b] += 2; deg[c] += 2;
    }
    off = new Uint32Array(C + 1);
    for (let c = 0; c < C; c++) off[c + 1] = off[c] + deg[c];
    nbrs = new Uint32Array(off[C]);
    const cur = off.slice(0, C);
    for (let t = 0; t < ia.length; t += 3) {
      const a = vToC[ia[t]], b = vToC[ia[t + 1]], c = vToC[ia[t + 2]];
      if (a === b || b === c || c === a) continue;
      nbrs[cur[a]++] = b; nbrs[cur[a]++] = c;
      nbrs[cur[b]++] = c; nbrs[cur[b]++] = a;
      nbrs[cur[c]++] = a; nbrs[cur[c]++] = b;
    }

    const runSmooth = (passes, lambda) => {
      const tmp = new Float32Array(cPos.length);
      for (let pass = 0; pass < passes; pass++) {
        tmp.set(cPos);
        for (let c = 0; c < C; c++) {
          const w = smoothMask[c];
          if (w < 0.005) continue;
          const start = off[c], end = off[c + 1];
          if (end <= start) continue;
          let sx = 0, sy = 0, sz = 0;
          for (let k = start; k < end; k++) {
            const j = nbrs[k] * 3;
            sx += tmp[j]; sy += tmp[j + 1]; sz += tmp[j + 2];
          }
          const inv = 1 / (end - start);
          const f = lambda * w;
          const p3 = c * 3;
          cPos[p3]     = tmp[p3]     + (sx * inv - tmp[p3])     * f;
          cPos[p3 + 1] = tmp[p3 + 1] + (sy * inv - tmp[p3 + 1]) * f;
          cPos[p3 + 2] = tmp[p3 + 2] + (sz * inv - tmp[p3 + 2]) * f;
        }
      }
    };

    // 26 passes erase t-shirt collar, sleeve cuffs, lower-back shirt hem, and baggy shorts folds!
    runSmooth(26, 0.60);

    // Step 2: Anatomically project the flaring baggy shorts cuff (y=0.58..0.88) tight onto the bare muscular thigh!
    for (let c = 0; c < C; c++) {
      const p3 = c * 3;
      let x = cPos[p3], y = cPos[p3 + 1], z = cPos[p3 + 2];
      const ax = Math.abs(x), sx = x >= 0 ? 1 : -1;
      if (y > 0.545 && y < 0.96 && ax > 0.012 && ax < 0.25) {
        const tY = Math.max(0, Math.min(1, (y - 0.545) / 0.34));
        const cx = sx * (0.102 - 0.005 * tY);
        const cz = -0.026 + 0.008 * tY;
        const dx = x - cx, dz = z - cz;
        const r = Math.hypot(dx, dz);
        // Smooth anatomical thigh radius: 0.058m above knee -> 0.094m at upper thigh/hip
        const rTarget = 0.058 + 0.036 * tY;
        const wLeg = _smstep(0.545, 0.585, y) * (1 - _smstep(0.84, 0.95, y));
        if (r > rTarget && wLeg > 0.001) {
          const rNew = r + (rTarget - r) * (0.94 * wLeg);
          const scale = rNew / r;
          x = cx + dx * scale;
          z = cz + dz * scale;
        }
        // Also collapse any inner-cuff tucked overhang right at y=0.59..0.66
        cPos[p3] = x;
        cPos[p3 + 2] = z;
      }
    }

    // 14 extra welded smoothing passes blend bare thighs seamlessly into knees & tight boxer briefs!
    runSmooth(14, 0.58);
  }

  // Step 3: Sculpt JACKED V-TAPER ATHLETE + NEW MASCULINE FACE & SHORT ATHLETIC HAIR
  const cCavity = new Float32Array(C);
  cCavity.fill(1.0);

  // Helper: radial expansion around a 3D bone segment A -> B
  const expandAroundSeg = (x, y, z, ax0, ay0, az0, bx0, by0, bz0, sMin, sMax, peakBoost) => {
    const abx = bx0 - ax0, aby = by0 - ay0, abz = bz0 - az0;
    const ab2 = abx * abx + aby * aby + abz * abz || 1;
    const u = ((x - ax0) * abx + (y - ay0) * aby + (z - az0) * abz) / ab2;
    if (u <= sMin || u >= sMax) return [0, 0, 0];
    const mid = (sMin + sMax) * 0.5, half = (sMax - sMin) * 0.5;
    const env = Math.cos(((u - mid) / half) * (Math.PI * 0.5));
    const w = env * env;
    const px = ax0 + abx * u, py = ay0 + aby * u, pz = az0 + abz * u;
    const rx = x - px, ry = y - py, rz = z - pz;
    const r = Math.hypot(rx, ry, rz);
    if (r < 0.005 || r > 0.145) return [0, 0, 0];
    const k = peakBoost * w;
    return [rx * k, ry * k, rz * k];
  };

  for (let c = 0; c < C; c++) {
    const p3 = c * 3;
    let x = cPos[p3], y = cPos[p3 + 1], z = cPos[p3 + 2];
    const ax = Math.abs(x), sx = x >= 0 ? 1 : -1;

    // Athletic V-taper waist (lean & tight)
    const waistW = _smstep(0.95, 1.05, y) * (1 - _smstep(1.16, 1.25, y)) * (1 - _smstep(0.18, 0.24, ax));
    if (waistW > 0.001) {
      x *= (1 - 0.092 * waistW);
      if (z > 0.02) z -= 0.008 * waistW;
    }

    const torsoX = 1 - _smstep(0.21, 0.28, ax);
    const frontW = _smstep(-0.015, 0.045, z);
    const backW  = _smstep(0.015, -0.045, z);
    let dx = 0, dy = 0, dz = 0, cav = 0;

    // === A. JACKED TORSO (Full Pecs, Deep 6-Pack, Wide V-Lats, Thick Traps & Neck) ===
    if (y > 0.95 && y < 1.54 && torsoX > 0.001) {
      if (frontW > 0.001) {
        // Thick, full, heavily-defined Pectorals
        const pec = _gauss2(ax - 0.092, y - 1.352, 0.074, 0.062);
        dz += 0.032 * pec * frontW * torsoX;
        dx += 0.010 * pec * frontW * torsoX * sx;
        // Sharp sternum cleft
        const stern = _gauss2(ax, y - 1.355, 0.016, 0.078);
        dz -= 0.013 * stern * frontW;
        cav += 0.34 * stern * frontW;
        // Crisp lower pec undercut
        const pecLine = _gauss2(ax - 0.088, y - 1.264, 0.082, 0.015);
        dz -= 0.011 * pecLine * frontW * torsoX;
        cav += 0.32 * pecLine * frontW * torsoX;

        // Thick sculpted 6-pack Abs
        const ab1 = _gauss2(ax - 0.037, y - 1.214, 0.025, 0.023);
        const ab2 = _gauss2(ax - 0.037, y - 1.148, 0.025, 0.023);
        const ab3 = _gauss2(ax - 0.037, y - 1.078, 0.024, 0.025);
        dz += (0.0135 * ab1 + 0.0135 * ab2 + 0.0105 * ab3) * frontW;

        const lAlba = _gauss2(ax, y - 1.145, 0.010, 0.120);
        const h1 = _gauss2(ax, y - 1.181, 0.066, 0.009);
        const h2 = _gauss2(ax, y - 1.113, 0.066, 0.009);
        const lSemi = _gauss2(ax - 0.074, y - 1.142, 0.014, 0.110);
        dz -= (0.0072 * lAlba + 0.0055 * (h1 + h2) + 0.0075 * lSemi) * frontW;
        cav += (0.30 * lAlba + 0.22 * (h1 + h2) + 0.26 * lSemi) * frontW;

        // Obliques & serratus
        const obl = _gauss2(ax - 0.118, y - 1.115, 0.038, 0.076);
        dz += 0.0085 * obl * frontW;
        dx += 0.0075 * obl * frontW * sx;

        // Clavicles
        const clav = _gauss2(ax - 0.078, y - 1.452, 0.058, 0.012);
        dz += 0.007 * clav * frontW;
      }

      if (backW > 0.001) {
        // Deep spinal groove
        const spineG = _gauss2(ax, y - 1.235, 0.019, 0.22);
        dz += 0.016 * spineG * backW;
        cav += 0.36 * spineG * backW;

        // Massive V-taper Lats (wide flare + back thickness)
        const lats = _gauss2(ax - 0.132, y - 1.292, 0.074, 0.115);
        dz -= 0.023 * lats * backW;
        dx += 0.022 * lats * backW * sx;

        // Thick Erector spinae
        const erector = _gauss2(ax - 0.046, y - 1.105, 0.028, 0.115);
        dz -= 0.013 * erector * backW;

        // Rhomboids / mid-traps
        const scap = _gauss2(ax - 0.078, y - 1.392, 0.060, 0.058);
        dz -= 0.016 * scap * backW;
      }

      // Massive Upper Traps (sloping powerfully from neck to shoulders)
      if (y > 1.41 && y < 1.54 && ax > 0.035 && ax < 0.18) {
        const trap = _gauss2(ax - 0.095, y - 1.468, 0.058, 0.042);
        dy += 0.012 * trap;
        dz -= 0.012 * trap * backW;
        dx += 0.008 * trap * sx;
      }
    }

    // Stronger muscular neck (y = 1.46..1.55)
    if (y > 1.46 && y < 1.555 && ax < 0.095) {
      const neckW = _smstep(1.46, 1.49, y) * (1 - _smstep(1.525, 1.555, y));
      const cz = -0.038;
      dx += x * 0.13 * neckW;
      dz += (z - cz) * 0.11 * neckW;
    }

    // === B. MASSIVE 3D DELTOIDS, BICEPS, TRICEPS & FOREARMS ===
    if (y > 1.24 && y < 1.50 && ax > 0.14 && ax < 0.34) {
      const delt = _gauss2(ax - 0.218, y - 1.395, 0.056, 0.064);
      dx += 0.026 * delt * sx;
      dz += 0.014 * delt * (z > -0.05 ? 1 : -1);
      dy += 0.008 * delt;
      const dGroove = _gauss2(ax - 0.238, y - 1.305, 0.045, 0.015);
      dx -= 0.006 * dGroove * sx;
      cav += 0.25 * dGroove;
    }

    // Upper Arm (LeftArm [±0.210, 1.393, -0.077] -> LeftForeArm [±0.319, 1.168, -0.087])
    if (ax > 0.17 && ax < 0.38 && y > 1.10 && y < 1.44) {
      const [bx, by, bz] = expandAroundSeg(x, y, z, sx * 0.210, 1.393, -0.077, sx * 0.319, 1.168, -0.087, 0.08, 0.96, 0.25);
      dx += bx; dy += by; dz += bz;
      // Extra biceps peak on front & triceps horseshoe on back
      const biPeak = _gauss2(ax - 0.275, y - 1.268, 0.045, 0.062);
      if (z > -0.07) dz += 0.011 * biPeak;
      else dz -= 0.012 * biPeak;
    }

    // Forearm (LeftForeArm [±0.319, 1.168, -0.087] -> LeftHand [±0.474, 0.989, 0.013])
    if (ax > 0.28 && ax < 0.48 && y > 0.97 && y < 1.22) {
      const [fx, fy, fz] = expandAroundSeg(x, y, z, sx * 0.319, 1.168, -0.087, sx * 0.474, 0.989, 0.013, 0.02, 0.84, 0.18);
      dx += fx; dy += fy; dz += fz;
    }

    // === C. MUSCULAR LEGS (Quads sweep, Glutes, Strong Calves) ===
    if (y > 0.50 && y < 0.96 && ax < 0.24) {
      if (backW > 0.001 && y > 0.76) {
        const glute = _gauss2(ax - 0.088, y - 0.875, 0.062, 0.075);
        dz -= 0.017 * glute * backW;
        dx += 0.007 * glute * backW * sx;
        const gCleft = _gauss2(ax, y - 0.875, 0.016, 0.082);
        dz += 0.013 * gCleft * backW;
        cav += 0.30 * gCleft * backW;
      }
      if (y < 0.84) {
        // Quad outer sweep + front fullness + VMO teardrop above knee
        const quad = _gauss2(ax - 0.108, y - 0.675, 0.056, 0.120);
        dz += 0.022 * quad * frontW;
        dx += 0.016 * quad * sx;
        const vmo = _gauss2(ax - 0.085, y - 0.575, 0.032, 0.042);
        dz += 0.008 * vmo * frontW;
      }
    }

    // Calves (LeftLeg [±0.136, 0.512, -0.017] -> LeftFoot [±0.159, 0.123, -0.065])
    if (y > 0.16 && y < 0.48 && ax > 0.06 && ax < 0.24) {
      const [cx2, cy2, cz2] = expandAroundSeg(x, y, z, sx * 0.136, 0.512, -0.017, sx * 0.159, 0.123, -0.065, 0.12, 0.76, 0.10);
      dx += cx2; dy += cy2; dz += cz2;
    }

    // === D. NEW MASCULINE ATHLETIC FACE & SHORT MODERN HAIRCUT (y = 1.54..1.80) ===
    if (y > 1.535 && ax < 0.12) {
      // 1. Stronger, broader, squarer masculine jawline & chin
      if (y < 1.635 && z > -0.03) {
        const jaw = _gauss2(ax - 0.056, y - 1.588, 0.026, 0.026);
        dx += 0.0085 * jaw * sx;
        dz += 0.0040 * jaw;
        const chin = _gauss2(ax, y - 1.558, 0.030, 0.018) * _smstep(0.04, 0.085, z);
        dz += 0.0055 * chin;
        dx += 0.0035 * chin * sx * _smstep(0.008, 0.026, ax);
      }
      // 2. Defined cheekbones & stronger masculine brow ridge
      if (z > 0.03) {
        const cheek = _gauss2(ax - 0.062, y - 1.638, 0.022, 0.018);
        dx += 0.0045 * cheek * sx;
        dz += 0.0035 * cheek;
        const brow = _gauss2(ax - 0.026, y - 1.682, 0.032, 0.011) * _smstep(0.055, 0.085, z);
        dz += 0.0045 * brow;
        // Slightly more compact athletic nose tip
        const nose = _gauss2(ax, y - 1.628, 0.016, 0.016) * _smstep(0.092, 0.115, z);
        dz -= 0.0038 * nose;
      }
      // 3. Trim tall mannequin pompadour into a crisp, short modern athletic haircut!
      if (y > 1.705) {
        const topW = _smstep(1.705, 1.745, y);
        dy -= (y - 1.705) * 0.44 * topW;
        if (z > 0.045) {
          dz -= (z - 0.045) * 0.36 * topW;
        }
        // Subtle taper on side hair (athletic short fade)
        if (ax > 0.072 && y < 1.745) {
          dx -= (ax - 0.072) * 0.28 * sx;
        }
      }
    }

    cPos[p3]     = x + dx;
    cPos[p3 + 1] = y + dy;
    cPos[p3 + 2] = z + dz;
    cCavity[c]   = Math.max(0.60, 1.0 - cav);
  }

  // Write canonical sculpted positions & cavity back to all mesh vertices (UV-seam twins match 100%)
  const cavity = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const cid = vToC[i];
    const p3 = i * 3, c3 = cid * 3;
    arr[p3]     = cPos[c3];
    arr[p3 + 1] = cPos[c3 + 1];
    arr[p3 + 2] = cPos[c3 + 2];
    cavity[i]   = cCavity[cid];
  }
  pos.needsUpdate = true;
  geo.setAttribute("aCavity", new THREE.BufferAttribute(cavity, 1));
  geo.computeVertexNormals();

  // Average normals across welded canonical vertices so there are ZERO UV-seam shading lines!
  const norm = geo.attributes.normal;
  if (norm) {
    const na = norm.array;
    const cN = new Float32Array(C * 3);
    for (let i = 0; i < N; i++) {
      const c3 = vToC[i] * 3, p3 = i * 3;
      cN[c3] += na[p3]; cN[c3 + 1] += na[p3 + 1]; cN[c3 + 2] += na[p3 + 2];
    }
    for (let c = 0; c < C; c++) {
      const c3 = c * 3;
      const len = Math.hypot(cN[c3], cN[c3 + 1], cN[c3 + 2]) || 1;
      cN[c3] /= len; cN[c3 + 1] /= len; cN[c3 + 2] /= len;
    }
    for (let i = 0; i < N; i++) {
      const c3 = vToC[i] * 3, p3 = i * 3;
      na[p3] = cN[c3]; na[p3 + 1] = cN[c3 + 1]; na[p3 + 2] = cN[c3 + 2];
    }
    norm.needsUpdate = true;
  }

  // ===== Step 4: Build TRUE CLOSED-FIST Morph Target (grip = 0..1) =====
  if (bMap.LeftHand && bMap.RightHand) {
    const lIdx = bMap.LeftHand.idx, rIdx = bMap.RightHand.idx;
    const gripArr = new Float32Array(arr);
    for (let i = 0; i < N; i++) {
      let wH = 0;
      for (let k = 0; k < 4; k++) {
        const bi = si.getComponent(i, k);
        if (bi === lIdx || bi === rIdx) wH += sw.getComponent(i, k);
      }
      if (wH < 0.08) continue;

      const p3 = i * 3;
      const x = arr[p3], y = arr[p3 + 1], z = arr[p3 + 2];
      const s = x >= 0 ? 1 : -1;
      const ax = s * x;

      // Grip cylinder center in bind pose: (s * 0.464, 0.888, 0.046)
      const axC = 0.464, yC = 0.888, zC = 0.046;

      // Thumb mask: front (+Z) side of hand (z > 0.068, y in 0.845..0.968)
      const thumbW = _smstep(0.066, 0.086, z) * _smstep(0.968, 0.942, y) * _smstep(0.840, 0.865, y);

      let nAx = ax, nY = y, nZ = z;

      if (thumbW > 0.01) {
        // Rotate thumb smoothly around its MCP pivot (axP=0.490, yP=0.938, zP=0.066) inward & across fingers
        const axP = 0.490, yP = 0.938, zP = 0.066;
        const dAx = ax - axP, dY = y - yP, dZ = z - zP;
        const ang = 1.05 * Math.min(1, Math.hypot(dZ, dY) / 0.055); // smooth 60-deg rigid-like bend
        const ca = Math.cos(ang), sa = Math.sin(ang);
        // Rotate in (ax, z) plane inward toward -ax, plus gentle downward tilt
        const rAx = axP + dAx * ca - dZ * sa - 0.006;
        const rZ  = zP  + dAx * sa + dZ * ca;
        const rY  = yP  + dY * 0.88 - Math.max(0, dZ) * 0.35;
        nAx = ax + (rAx - ax) * thumbW;
        nY  = y  + (rY  - y)  * thumbW;
        nZ  = z  + (rZ  - z)  * thumbW;
      }

      // 4 Fingers (y < 0.914) wrap 220 deg around the grip cylinder!
      const fingerW = _smstep(0.916, 0.896, y) * (1 - thumbW);
      if (fingerW > 0.005) {
        const arc = Math.max(0, 0.910 - y);
        const r0 = Math.max(0.017, Math.min(0.042, (ax - axC) + 0.009));
        const theta = Math.min(arc / 0.0235, 3.85);
        const cAx = axC + r0 * Math.cos(theta);
        const cY  = yC  - r0 * Math.sin(theta);
        const cZ  = zC  + (z - zC) * 0.86;
        nAx = nAx + (cAx - nAx) * fingerW;
        nY  = nY  + (cY  - nY)  * fingerW;
        nZ  = nZ  + (cZ  - nZ)  * fingerW;
      }

      const blend = Math.min(1, wH * 1.45);
      gripArr[p3]     = x + (s * nAx - x) * blend;
      gripArr[p3 + 1] = y + (nY - y)      * blend;
      gripArr[p3 + 2] = z + (nZ - z)      * blend;
    }

    geo.morphAttributes.position = [new THREE.BufferAttribute(gripArr, 3)];
    geo.morphTargetsRelative = false;
    mesh.updateMorphTargets();
  }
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
          prepareAnatomicalModel(gltf);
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
    uRecovery: { value: 0.0 },
  };

  const mat = new THREE.MeshStandardMaterial({
    color: "#FFFFFF",
    metalness: 0.04,
    roughness: 0.56,
    envMapIntensity: 0.40,
  });
  mat.customProgramCacheKey = () => "mojtrening_athlete_v12";

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aCavity;\nvarying vec3 vBindPos;\nvarying float vCavity;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBindPos = position;\nvCavity = aCavity;");

    const helper = [
      "varying vec3 vBindPos;",
      "varying float vCavity;",
      "uniform vec3 uZCol[12];",
      "uniform vec3 uZEm[12];",
      "uniform float uZStr[12];",
      "uniform float uPulse;",
      "uniform float uRecovery;",
"float band(float v, float a, float b, float f) {",
"  return smoothstep(a - f, a + f, v) * (1.0 - smoothstep(b - f, b + f, v));",
"}",
"float segDist(vec3 p, vec3 a, vec3 b) {",
"  vec3 ab = b - a;",
"  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-5), 0.0, 1.0);",
"  return length(p - (a + ab * t));",
"}",
"float armMask(vec3 p, float r) {",
"  float d = min(segDist(p, vec3(0.210, 1.393, -0.077), vec3(0.474, 0.989, 0.013)), segDist(p, vec3(-0.210, 1.393, -0.077), vec3(-0.474, 0.989, 0.013)));",
"  return 1.0 - smoothstep(r, r + 0.02, d);",
"}",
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
      "void applyMuscleZone(float w, int idx, inout vec3 zCol, inout vec3 zEm) {",
      "  if (w <= 0.005) return;",
      "  float s = clamp(w * uZStr[idx], 0.0, 1.0);",
      "  // Crisp vivid red center -> fiery orange edge glow on tanned skin",
      "  vec3 rimOrange = vec3(0.95, 0.22, 0.02);",
      "  vec3 colGrad = mix(rimOrange, uZCol[idx], smoothstep(0.16, 0.70, w));",
      "  zCol = mix(zCol, colGrad, s * 0.92);",
      "  vec3 emGrad = mix(uZEm[idx] * 0.58 + vec3(0.38, 0.12, 0.0), uZEm[idx], smoothstep(0.20, 0.76, w));",
      "  zEm = max(zEm, emGrad * s);",
      "}",
    ].join("\n");

    const colorInject = [
      "#include <color_fragment>",
      "  // Warm, healthy tanned athletic skin (linear RGB so sRGB renders rich warm bronze ~#C68860)",
      "  vec3 skinBase = vec3(0.36, 0.172, 0.096);",
      "  vec3 skinDeep = vec3(0.155, 0.058, 0.028);",
      "  vec3 zCol = mix(skinDeep, skinBase, clamp(vCavity, 0.58, 1.0));",
      "  if (uRecovery > 0.5) {",
      "    vec3 pearl = vec3(0.560, 0.617, 0.694);",
      "    vec3 pearlDeep = vec3(0.205, 0.258, 0.332);",
      "    zCol = mix(pearlDeep, pearl, clamp(vCavity, 0.55, 1.0));",
      "  }",
      "  // === Living Masculine Face Details (dark short hair, eyebrows, eyes, lips, light stubble) ===",
      "  if (vBindPos.y > 1.53 && uRecovery < 0.5) {",
      "    float axH = abs(vBindPos.x);",
      "    // Short dark athletic hair cap (clean forehead above y=1.724, ears stay warm skin)",
      "    float hairLineY = 1.724 - 0.022 * smoothstep(0.045, 0.092, axH) - 0.095 * smoothstep(0.015, -0.065, vBindPos.z);",
      "    float earKeep = smoothstep(0.070, 0.084, axH) * (1.0 - smoothstep(1.668, 1.685, vBindPos.y)) * smoothstep(-0.048, -0.010, vBindPos.z);",
      "    float hairMask = smoothstep(hairLineY - 0.007, hairLineY + 0.007, vBindPos.y) * (1.0 - earKeep);",
      "    vec3 hairCol = vec3(0.015, 0.010, 0.008);",
      "    zCol = mix(zCol, hairCol, hairMask);",
      "    // Masculine dark eyebrows",
      "    float browM = ellipSym(vBindPos, vec3(0.032, 1.678, 0.088), vec3(0.023, 0.0068, 0.022)) * (1.0 - hairMask);",
      "    zCol = mix(zCol, vec3(0.022, 0.015, 0.011), browM * 0.88);",
      "    // Eye sockets & dark irises",
      "    float eyeSocket = ellipSym(vBindPos, vec3(0.032, 1.659, 0.084), vec3(0.016, 0.010, 0.020)) * (1.0 - hairMask);",
      "    zCol = mix(zCol, skinDeep * 0.82, eyeSocket * 0.45);",
      "    float iris = ellipSym(vBindPos, vec3(0.032, 1.660, 0.089), vec3(0.0065, 0.0055, 0.014)) * (1.0 - hairMask);",
      "    zCol = mix(zCol, vec3(0.018, 0.014, 0.012), iris * 0.90);",
      "    // Natural masculine lips",
      "    float lipM = ellip(vBindPos, vec3(0.0, 1.594, 0.098), vec3(0.026, 0.008, 0.018));",
      "    zCol = mix(zCol, vec3(0.28, 0.11, 0.085), lipM * 0.65);",
      "    // Subtle 2-day athletic beard/stubble shadow on jawline, chin & upper lip",
      "    float stubJaw = smoothstep(1.538, 1.552, vBindPos.y) * (1.0 - smoothstep(1.608, 1.624, vBindPos.y)) * smoothstep(-0.005, 0.035, vBindPos.z) * (1.0 - smoothstep(0.068, 0.086, axH));",
      "    float stubMouthCut = 1.0 - ellip(vBindPos, vec3(0.0, 1.594, 0.098), vec3(0.028, 0.010, 0.020));",
      "    zCol = mix(zCol, vec3(0.11, 0.062, 0.042), stubJaw * stubMouthCut * 0.36);",
      "  }",
      "  // === Tight Jet-Black Athletic Boxer Briefs + Sport Waistband Accent ===",
      "  float hemY = 0.775 + 0.024 * smoothstep(0.06, 0.16, abs(vBindPos.x));",
      "  float bBot = smoothstep(hemY - 0.008, hemY + 0.008, vBindPos.y);",
      "  float bTop = 1.0 - smoothstep(0.980, 0.992, vBindPos.y);",
      "  float bX   = 1.0 - smoothstep(0.215, 0.250, abs(vBindPos.x));",
      "  float boxerMask = bBot * bTop * bX;",
      "  float bandMask = smoothstep(0.956, 0.964, vBindPos.y) * bTop * bX;",
      "  float stripeMask = smoothstep(0.970, 0.973, vBindPos.y) * (1.0 - smoothstep(0.976, 0.979, vBindPos.y)) * bX;",
      "  vec3 boxerCol = mix(vec3(0.014, 0.017, 0.024), vec3(0.007, 0.009, 0.014), bandMask);",
      "  boxerCol = mix(boxerCol, vec3(0.015, 0.32, 0.48), stripeMask * 0.92);",
      "  if (uRecovery > 0.5) boxerCol = mix(vec3(0.013, 0.017, 0.029), vec3(0.020, 0.026, 0.040), bandMask);",
      "  zCol = mix(zCol, boxerCol, boxerMask);",
      "  vec3 zEm = vec3(0.0);",
      "  if (uRecovery > 0.5) {",
      "    float ax = abs(vBindPos.x);",
      "    float fr = smoothstep(-0.03, 0.02, vBindPos.z);",
      "    float bk = 1.0 - smoothstep(-0.015, 0.045, vBindPos.z);",
      "    float torso = 1.0 - smoothstep(0.19, 0.235, ax);",
      "    float arm = armMask(vBindPos, 0.085);",
      "    float wr[12];",
      "    wr[0] = band(vBindPos.y, 1.265, 1.455, 0.018) * torso * fr * (1.0 - smoothstep(0.165, 0.20, ax));",
      "    wr[1] = band(vBindPos.y, 0.955, 1.45, 0.014) * (1.0 - smoothstep(0.205, 0.25, ax)) * bk;",
      "    wr[2] = band(vBindPos.y, 1.41, 1.535, 0.018) * (1.0 - smoothstep(0.17, 0.205, ax)) * (1.0 - fr * 0.55) * (1.0 - smoothstep(0.045, 0.07, ax) * smoothstep(1.49, 1.53, vBindPos.y));",
      "    wr[3] = band(vBindPos.y, 1.335, 1.50, 0.02) * smoothstep(0.155, 0.185, ax) * (1.0 - smoothstep(0.30, 0.33, ax));",
      "    wr[4] = arm * band(vBindPos.y, 1.17, 1.36, 0.02) * smoothstep(-0.10, -0.06, vBindPos.z);",
      "    wr[5] = arm * band(vBindPos.y, 1.17, 1.37, 0.02) * (1.0 - smoothstep(-0.10, -0.06, vBindPos.z));",
      "    wr[6] = arm * band(vBindPos.y, 0.985, 1.165, 0.018);",
      "    wr[7] = band(vBindPos.y, 1.005, 1.262, 0.016) * torso * fr;",
      "    wr[8] = band(vBindPos.y, 0.50, 0.80, 0.022) * smoothstep(0.02, 0.045, ax) * (1.0 - smoothstep(0.20, 0.23, ax)) * smoothstep(-0.05, 0.0, vBindPos.z);",
      "    wr[9] = band(vBindPos.y, 0.50, 0.79, 0.022) * smoothstep(0.02, 0.045, ax) * (1.0 - smoothstep(0.20, 0.23, ax)) * (1.0 - smoothstep(-0.05, 0.0, vBindPos.z));",
      "    wr[10] = band(vBindPos.y, 0.79, 0.985, 0.02) * (1.0 - smoothstep(0.19, 0.225, ax)) * bk;",
      "    wr[11] = band(vBindPos.y, 0.17, 0.49, 0.022) * smoothstep(0.045, 0.07, ax) * (1.0 - smoothstep(0.21, 0.24, ax));",
      "    for (int i = 0; i < 12; i++) {",
      "      if (uZStr[i] > 0.01 && wr[i] > 0.003) {",
      "        float s = smoothstep(0.05, 0.6, wr[i]) * clamp(uZStr[i], 0.0, 1.0);",
      "        zCol = mix(zCol, uZCol[i], s * 0.86);",
      "        zEm = max(zEm, uZEm[i] * s);",
      "      }",
      "    }",
      "    zCol = mix(zCol, boxerCol, boxerMask);",
      "  } else {",
      "  float w;",
      "  if (uZStr[0] > 0.01) { w = ellipSym(vBindPos, vec3(0.095, 1.35, 0.105), vec3(0.115, 0.092, 0.105)); applyMuscleZone(w, 0, zCol, zEm); }",
      "  if (uZStr[1] > 0.01) { w = max(ellipSym(vBindPos, vec3(0.125, 1.28, -0.105), vec3(0.140, 0.175, 0.115)), ellip(vBindPos, vec3(0.0, 1.34, -0.095), vec3(0.15, 0.145, 0.098))); applyMuscleZone(w, 1, zCol, zEm); }",
      "  if (uZStr[2] > 0.01) { w = ellip(vBindPos, vec3(0.0, 1.47, -0.055), vec3(0.185, 0.110, 0.112)); applyMuscleZone(w, 2, zCol, zEm); }",
      "  if (uZStr[3] > 0.01) { w = ellipSym(vBindPos, vec3(0.228, 1.44, 0.005), vec3(0.098, 0.095, 0.105)); applyMuscleZone(w, 3, zCol, zEm); }",
      "  if (uZStr[4] > 0.01) { w = max(ellipSym(vBindPos, vec3(0.275, 1.30, 0.040), vec3(0.095, 0.108, 0.088)), ellipSym(vBindPos, vec3(0.325, 1.22, 0.036), vec3(0.085, 0.095, 0.082))); applyMuscleZone(w, 4, zCol, zEm); }",
      "  if (uZStr[5] > 0.01) { w = max(ellipSym(vBindPos, vec3(0.275, 1.30, -0.052), vec3(0.095, 0.108, 0.092)), ellipSym(vBindPos, vec3(0.325, 1.22, -0.048), vec3(0.085, 0.095, 0.088))); applyMuscleZone(w, 5, zCol, zEm); }",
      "  if (uZStr[6] > 0.01) { w = ellipSym(vBindPos, vec3(0.405, 1.09, 0.010), vec3(0.086, 0.118, 0.084)); applyMuscleZone(w, 6, zCol, zEm); }",
      "  if (uZStr[7] > 0.01) { w = ellip(vBindPos, vec3(0.0, 1.15, 0.105), vec3(0.115, 0.152, 0.095)); applyMuscleZone(w, 7, zCol, zEm); }",
      "  if (uZStr[8] > 0.01) { w = ellipSym(vBindPos, vec3(0.112, 0.63, 0.065), vec3(0.108, 0.220, 0.125)); applyMuscleZone(w, 8, zCol, zEm); }",
      "  if (uZStr[9] > 0.01) { w = ellipSym(vBindPos, vec3(0.112, 0.61, -0.072), vec3(0.102, 0.210, 0.112)); applyMuscleZone(w, 9, zCol, zEm); }",
      "  if (uZStr[10] > 0.01) { w = ellipSym(vBindPos, vec3(0.092, 0.89, -0.108), vec3(0.122, 0.128, 0.112)); applyMuscleZone(w, 10, zCol, zEm); }",
      "  if (uZStr[11] > 0.01) { w = ellipSym(vBindPos, vec3(0.118, 0.30, -0.048), vec3(0.092, 0.165, 0.108)); applyMuscleZone(w, 11, zCol, zEm); }",
      "  }",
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

  const keyLight = new THREE.DirectionalLight("#FFFFFF", 1.62);
  keyLight.position.set(2.6, 3.8, 2.6);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 10;
  keyLight.shadow.camera.left = -2.2;
  keyLight.shadow.camera.right = 2.2;
  keyLight.shadow.camera.top = 2.8;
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
  floor.userData.ignoreBounds = true;
  scene.add(floor);

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.46, 0.495, 64),
    new THREE.MeshBasicMaterial({ color: "#64748B", transparent: true, opacity: 0.24, side: THREE.DoubleSide })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.002;
  ring.userData.ignoreBounds = true;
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

function makeBarbell(length = 1.48, plateR = 0.155) {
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
    const w = new THREE.Mesh(new THREE.CylinderGeometry(0.064, 0.064, 0.048, 18), PROP_MATS.plate);
    w.rotation.z = Math.PI / 2;
    w.position.x = s * 0.105;
    w.castShadow = true;
    g.add(w);
    const r = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.005, 8, 18), PROP_MATS.accent);
    r.rotation.y = Math.PI / 2;
    r.position.x = s * 0.13;
    g.add(r);
  }
  return g;
}

// Flat bench: top surface at y = 0.48, z in [-0.66, +0.46]
function makeFlatBench() {
  const g = new THREE.Group();
  const pad = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 1.12), PROP_MATS.pad);
  pad.position.set(0, 0.445, -0.10);
  pad.castShadow = true;
  pad.receiveShadow = true;
  g.add(pad);

  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.05, 0.90), PROP_MATS.frame);
  spine.position.set(0, 0.39, -0.10);
  g.add(spine);

  for (const z of [-0.48, 0.28]) {
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.41, 0.06), PROP_MATS.frame);
    leg.position.set(0, 0.205, z);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.07), PROP_MATS.frame);
    foot.position.set(0, 0.02, z);
    g.add(leg, foot);
  }
  return g;
}

// Incline bench: seat at y = 0.44 (z in [+0.08, +0.44]), backrest at 38 deg rising toward -Z
// Backrest top surface normal: (0, cos(0.66), sin(0.66)), pivot at (0, 0.44, +0.06)
const INCLINE_ANGLE = 0.66; // ~38 deg from horizontal
function makeInclineBench() {
  const g = new THREE.Group();
  // Seat pad
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.065, 0.36), PROP_MATS.pad);
  seat.position.set(0, 0.44, 0.26);
  seat.rotation.x = -0.12;
  seat.castShadow = true;
  seat.receiveShadow = true;
  g.add(seat);

  // Backrest pad (length 0.84m, center along incline from pivot (0, 0.44, 0.06))
  const backLen = 0.84;
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.065, backLen), PROP_MATS.pad);
  back.rotation.x = INCLINE_ANGLE; // +X rotation tilts -Z end UP!
  back.position.set(
    0,
    0.44 + (backLen * 0.5) * Math.sin(INCLINE_ANGLE),
    0.06 - (backLen * 0.5) * Math.cos(INCLINE_ANGLE)
  );
  back.castShadow = true;
  back.receiveShadow = true;
  g.add(back);

  // Frame legs & support strut
  const beam = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, 0.82), PROP_MATS.frame);
  beam.position.set(0, 0.34, -0.02);
  const legF = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.38, 0.06), PROP_MATS.frame);
  legF.position.set(0, 0.19, 0.34);
  const legB = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.38, 0.06), PROP_MATS.frame);
  legB.position.set(0, 0.19, -0.38);
  const strut = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.44, 0.045), PROP_MATS.frame);
  strut.position.set(0, 0.54, -0.32);
  strut.rotation.x = -0.25;
  for (const z of [-0.38, 0.34]) {
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.04, 0.07), PROP_MATS.frame);
    foot.position.set(0, 0.02, z);
    g.add(foot);
  }
  g.add(beam, legF, legB, strut);
  return g;
}

function makePullupBar(height = 2.20) {
  const g = new THREE.Group();
  const top = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.32, 20), PROP_MATS.chrome);
  top.rotation.z = Math.PI / 2;
  top.position.set(0, height, 0);
  g.add(top);
  for (const s of [-0.62, 0.62]) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, height, 14), PROP_MATS.frame);
    post.position.set(s, height / 2, 0);
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.04, 0.58), PROP_MATS.frame);
    foot.position.set(s, 0.02, 0);
    g.add(post, foot);
  }
  return g;
}

function makeDipBars(halfWidth = 0.28) {
  const g = new THREE.Group();
  const sides = [];
  for (const dir of [-1, 1]) {
    const sg = new THREE.Group();
    sg.position.x = dir * halfWidth;
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.76, 16), PROP_MATS.chrome);
    rail.rotation.x = Math.PI / 2;
    rail.position.set(0, 1.18, 0);
    const p1 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.18, 14), PROP_MATS.frame);
    p1.position.set(0, 0.59, 0.32);
    const p2 = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 1.18, 14), PROP_MATS.frame);
    p2.position.set(0, 0.59, -0.32);
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.04, 0.76), PROP_MATS.frame);
    base.position.set(0, 0.02, 0);
    sg.add(rail, p1, p2, base);
    g.add(sg);
    sides.push(sg);
  }
  return { group: g, rightSide: sides[0], leftSide: sides[1] };
}

function makeFloorMat() {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.018, 1.92), PROP_MATS.mat);
  m.position.set(0, 0.009, 0);
  m.receiveShadow = true;
  return m;
}

function makeCableColumn(zPos = 0.92, height = 2.12) {
  const g = new THREE.Group();
  const post = new THREE.Mesh(new THREE.BoxGeometry(0.10, height, 0.12), PROP_MATS.frame);
  post.position.set(0, height / 2, zPos);
  const stack = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.75, 0.18), PROP_MATS.plate);
  stack.position.set(0, 0.42, zPos + 0.09);
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.04, 0.36), PROP_MATS.frame);
  base.position.set(0, 0.02, zPos + 0.04);
  g.add(post, stack, base);
  return g;
}

function makeHandleBar(len = 0.54) {
  const g = new THREE.Group();
  const b = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, len, 16), PROP_MATS.chrome);
  b.rotation.z = Math.PI / 2;
  g.add(b);
  for (const s of [-1, 1]) {
    const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.019, 0.019, Math.min(0.16, len * 0.28), 14), PROP_MATS.grip);
    grip.rotation.z = Math.PI / 2;
    grip.position.x = s * (len * 0.36);
    g.add(grip);
  }
  return g;
}

// Ergonomic D-handle (black rubber grip in palm + chrome D-ring frame pointing to cable)
function makeDHandle() {
  const g = new THREE.Group();
  const grip = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.13, 14), PROP_MATS.grip);
  grip.rotation.x = Math.PI / 2;
  g.add(grip);
  // Two chrome side straps meeting at apex (0, 0.095, 0)
  for (const s of [-0.055, 0.055]) {
    const strap = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.11, 10), PROP_MATS.chrome);
    strap.position.set(0, 0.048, s * 0.55);
    strap.rotation.x = s > 0 ? 0.46 : -0.46;
    g.add(strap);
  }
  const ring = new THREE.Mesh(new THREE.TorusGeometry(0.014, 0.0045, 8, 16), PROP_MATS.chrome);
  ring.position.set(0, 0.102, 0);
  g.add(ring);
  return g;
}

// Realistic black V-shaped cable rope (center knot + 2 braided arms + 2 rubber end stoppers in palms)
function makeVRope() {
  const g = new THREE.Group();
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.022, 14, 12), PROP_MATS.chrome);
  const armL = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1, 12), PROP_MATS.grip);
  const armR = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.014, 1, 12), PROP_MATS.grip);
  const stopL = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.042, 14), PROP_MATS.plate);
  const stopR = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.042, 14), PROP_MATS.plate);
  g.add(knot, armL, armR, stopL, stopR);
  return { group: g, knot, armL, armR, stopL, stopR };
}

const _segMid = new THREE.Vector3();
const _segDir = new THREE.Vector3();
const _upY = new THREE.Vector3(0, 1, 0);
function positionCylinderBetween(mesh, a, b) {
  _segMid.copy(a).add(b).multiplyScalar(0.5);
  _segDir.copy(b).sub(a);
  const len = Math.max(0.01, _segDir.length());
  mesh.position.copy(_segMid);
  mesh.scale.set(1, len, 1);
  _segDir.divideScalar(len);
  mesh.quaternion.setFromUnitVectors(_upY, _segDir);
}

// Exact center of the palm in world space (measured from LeftHand/RightHand mesh vertices:
// hand extends 0.01..0.21 m along bone local +Y; palm grip center is at local (±0.022, +0.108, +0.016))
const _palmQ = new THREE.Quaternion();
const _palmOff = new THREE.Vector3();
function getPalmPos(handBone, isLeft, target) {
  const loc = isLeft ? GRIP_LOCAL_L : GRIP_LOCAL_R;
  if (loc) {
    target.copy(loc);
    handBone.localToWorld(target);
    return target;
  }
  handBone.getWorldPosition(target);
  handBone.getWorldQuaternion(_palmQ);
  _palmOff.set(isLeft ? 0.022 : -0.022, 0.108, 0.016).applyQuaternion(_palmQ);
  target.add(_palmOff);
  return target;
}

function makeSeat(withBack = false, yTop = 0.48, zCenter = 0) {
  const g = new THREE.Group();
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.07, 0.42), PROP_MATS.pad);
  seat.position.set(0, yTop - 0.035, zCenter);
  seat.castShadow = true;
  seat.receiveShadow = true;
  const leg = new THREE.Mesh(new THREE.BoxGeometry(0.07, yTop - 0.05, 0.07), PROP_MATS.frame);
  leg.position.set(0, (yTop - 0.05) / 2, zCenter);
  const foot = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.04, 0.40), PROP_MATS.frame);
  foot.position.set(0, 0.02, zCenter);
  g.add(seat, leg, foot);
  if (withBack) {
    const back = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.62, 0.06), PROP_MATS.pad);
    back.position.set(0, yTop + 0.31, zCenter - 0.19);
    back.castShadow = true;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.66, 0.05), PROP_MATS.frame);
    post.position.set(0, yTop + 0.25, zCenter - 0.24);
    g.add(back, post);
  }
  return g;
}

function makeLegPressMachine() {
  const g = new THREE.Group();
  // Seat & 45-deg backrest
  const seat = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.07, 0.36), PROP_MATS.pad);
  seat.position.set(0, 0.38, 0.10);
  const back = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.07, 0.78), PROP_MATS.pad);
  back.rotation.x = 0.72; // rises toward -Z
  back.position.set(0, 0.38 + 0.39 * Math.sin(0.72), -0.06 - 0.39 * Math.cos(0.72));
  const base = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.05, 1.45), PROP_MATS.frame);
  base.position.set(0, 0.025, 0.20);
  const postB = new THREE.Mesh(new THREE.BoxGeometry(0.07, 0.62, 0.07), PROP_MATS.frame);
  postB.position.set(0, 0.32, -0.35);
  // Two angled rails going up toward +Z
  for (const x of [-0.24, 0.24]) {
    const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 1.25, 12), PROP_MATS.chrome);
    rail.rotation.x = -0.82;
    rail.position.set(x, 0.62, 0.56);
    g.add(rail);
  }
  g.add(seat, back, base, postB);
  const sled = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.38, 0.06), PROP_MATS.plate);
  sled.rotation.x = 0.68;
  g.add(sled);
  return { group: g, sled };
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

// ===== Analytical 2-Bone Arm IK Solver (Welds Closed Fists to Bars/Handles with <1mm Error!) =====
const _ikS = new THREE.Vector3();
const _ikE = new THREE.Vector3();
const _ikP = new THREE.Vector3();
const _ikD = new THREE.Vector3();
const _ikDir = new THREE.Vector3();
const _ikPole = new THREE.Vector3();
const _ikEnew = new THREE.Vector3();
const _ikCur = new THREE.Vector3();
const _ikDes = new THREE.Vector3();
const _ikQ = new THREE.Quaternion();
const _ikPQ = new THREE.Quaternion();
const _ikBQ = new THREE.Quaternion();

function rotateBoneWorldQuat(bone, deltaWorldQ) {
  if (!bone || !bone.parent) return;
  bone.updateWorldMatrix(true, false);
  bone.parent.getWorldQuaternion(_ikPQ);
  bone.getWorldQuaternion(_ikBQ);
  bone.quaternion.copy(_ikPQ.invert().multiply(deltaWorldQ.clone().multiply(_ikBQ)));
  bone.updateWorldMatrix(true, true);
}

function solveTwoBoneArmIK(upperBone, lowerBone, handBone, isLeft, targetWorld, poleWorld) {
  if (!upperBone || !lowerBone || !handBone) return;
  upperBone.updateWorldMatrix(true, true);
  upperBone.getWorldPosition(_ikS);
  lowerBone.getWorldPosition(_ikE);
  getPalmPos(handBone, isLeft, _ikP);

  const L1 = _ikE.distanceTo(_ikS);
  const L2 = _ikP.distanceTo(_ikE);
  if (L1 < 0.05 || L2 < 0.05) return;

  _ikD.copy(targetWorld).sub(_ikS);
  const rawDist = _ikD.length();
  const minD = Math.abs(L1 - L2) + 0.015;
  const maxD = (L1 + L2) - 0.006;
  const d = Math.max(minD, Math.min(maxD, rawDist));
  if (rawDist < 1e-4) return;
  _ikDir.copy(_ikD).divideScalar(rawDist);

  // Project pole vector perpendicular to S -> T
  _ikPole.copy(poleWorld).addScaledVector(_ikDir, -poleWorld.dot(_ikDir));
  if (_ikPole.lengthSq() < 1e-5) {
    _ikPole.set(isLeft ? 0.6 : -0.6, -0.5, -0.6);
    _ikPole.addScaledVector(_ikDir, -_ikPole.dot(_ikDir));
  }
  _ikPole.normalize();

  const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
  const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
  _ikEnew.copy(_ikS).addScaledVector(_ikDir, L1 * cosA).addScaledVector(_ikPole, L1 * sinA);

  // 1. Aim upper arm S -> E onto S -> Enew
  _ikCur.copy(_ikE).sub(_ikS).normalize();
  _ikDes.copy(_ikEnew).sub(_ikS).normalize();
  _ikQ.setFromUnitVectors(_ikCur, _ikDes);
  rotateBoneWorldQuat(upperBone, _ikQ);

  // 2. Aim forearm E -> Palm onto E -> Target
  lowerBone.getWorldPosition(_ikE);
  getPalmPos(handBone, isLeft, _ikP);
  _ikCur.copy(_ikP).sub(_ikE).normalize();
  _ikDes.copy(targetWorld).sub(_ikE).normalize();
  _ikQ.setFromUnitVectors(_ikCur, _ikDes);
  rotateBoneWorldQuat(lowerBone, _ikQ);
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

function lerpVal(a, b, t) {
  return (a ?? 0) + ((b ?? 0) - (a ?? 0)) * t;
}

const _aV1 = new THREE.Vector3();
const _aV2 = new THREE.Vector3();
const _aV3 = new THREE.Vector3();
const _aV4 = new THREE.Vector3();

// Step 1: Pose ALL bones in upright model-local space (modelRoot at 0,0,0, rot 0,0,0)
// Step 2: Apply rootRotX / rootRotY to modelRoot
// Step 3: Geometrically anchor modelRoot.position so contact bones physically touch floor/bench/bar!
function applyInterpolatedPose(bones, bindSnap, pA, pB, t, modelRoot, anchor = "feet", motion = null) {
  restoreBindPose(bones, bindSnap);

  // Pose in upright model-local frame first so AX_X/AX_Y/AX_Z are ALWAYS anatomical axes!
  modelRoot.position.set(0, 0, 0);
  modelRoot.rotation.set(0, 0, 0);
  modelRoot.updateMatrixWorld(true);

  // Optional local hip offsets (for squats/lunges/deadlifts before floor anchoring)
  bones.Hips.position.y += lerpVal(pA.hipY, pB.hipY, t) * 100;
  bones.Hips.position.z += lerpVal(pA.hipZ, pB.hipZ, t) * 100;
  bones.Hips.updateWorldMatrix(true, true);

  // Torso (Spine02 -> Spine01 -> Spine -> neck -> Head)
  rotateBoneWorld(bones.Hips, AX_X, lerpVal(pA.hipRotX, pB.hipRotX, t));
  rotateBoneWorld(bones.Hips, AX_Y, lerpVal(pA.hipRotY, pB.hipRotY, t));
  const spX = lerpVal(pA.spineX, pB.spineX, t);
  if (Math.abs(spX) > 1e-4) {
    rotateBoneWorld(bones.Spine02, AX_X, spX * 0.34);
    rotateBoneWorld(bones.Spine01, AX_X, spX * 0.34);
    rotateBoneWorld(bones.Spine, AX_X, spX * 0.32);
  }
  rotateBoneWorld(bones.Head, AX_X, lerpVal(pA.headX, pB.headX, t));

  // Live breathing & thoracic chest lift + overlapping head stabilization
  const tLead = motion ? motion.tLead : t;
  const tLag  = motion ? motion.tLag  : t;
  const breath = motion ? motion.breath : 0;
  if (Math.abs(breath) > 1e-4) {
    rotateBoneWorld(bones.Spine01, AX_X, -breath * 0.022);
    rotateBoneWorld(bones.Spine, AX_X, -breath * 0.028);
    rotateBoneWorld(bones.Head, AX_X, breath * 0.024);
  }

  // Shoulders / Shrugs & real scapular mechanics (retraction/elevation in rhythm with rep)
  const shY = lerpVal(pA.shrugY, pB.shrugY, tLead);
  const scapLift = (motion && motion.scapLift) ? motion.scapLift * tLead : 0;
  const scapRetract = (motion && motion.scapRetract) ? motion.scapRetract * tLead : 0;
  if (Math.abs(shY + scapLift) > 1e-4) {
    bones.LeftShoulder.position.y += (shY + scapLift) * 100;
    bones.RightShoulder.position.y += (shY + scapLift) * 100;
  }
  if (Math.abs(scapRetract) > 1e-4) {
    rotateBoneWorld(bones.LeftShoulder, AX_Y, -scapRetract);
    rotateBoneWorld(bones.RightShoulder, AX_Y, scapRetract);
  }

  // Arms (symmetric shortcuts + per-side overrides)
  // Bind pose is A-pose: positive armZ brings arms DOWN/IN toward sides; negative armZ raises arms OUT/UP.
  // Negative armX swings arms FORWARD (+Z) and UP (+Y). Positive armX swings arms BACKWARD (-Z).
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

  // Forearms with subtle overlapping follow-through (tLag) + natural wrist supination
  const lForeX = lerpVal(pA.lForeX ?? pA.foreX, pB.lForeX ?? pB.foreX, tLag);
  const rForeX = lerpVal(pA.rForeX ?? pA.foreX, pB.rForeX ?? pB.foreX, tLag);
  const lForeZ = lerpVal(pA.lForeZ ?? (pA.foreZ !== undefined ?  pA.foreZ : 0), pB.lForeZ ?? (pB.foreZ !== undefined ?  pB.foreZ : 0), tLag);
  const rForeZ = lerpVal(pA.rForeZ ?? (pA.foreZ !== undefined ? -pA.foreZ : 0), pB.rForeZ ?? (pB.foreZ !== undefined ? -pB.foreZ : 0), tLag);

  rotateBoneWorld(bones.LeftForeArm, AX_X, lForeX);
  rotateBoneWorld(bones.RightForeArm, AX_X, rForeX);
  rotateBoneWorld(bones.LeftForeArm, AX_Z, lForeZ);
  rotateBoneWorld(bones.RightForeArm, AX_Z, rForeZ);
  if (motion && motion.supinate) {
    rotateBoneWorld(bones.LeftForeArm, AX_Y,  motion.supinate * tLag);
    rotateBoneWorld(bones.RightForeArm, AX_Y, -motion.supinate * tLag);
  }

  // Legs
  // Negative legX swings thigh FORWARD (+Z). Positive kneeX bends shin BACKWARD (-Z).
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

  // Step 2: Apply whole-body root orientation
  const rootRotX = lerpVal(pA.rootRotX, pB.rootRotX, t);
  const rootRotY = lerpVal(pA.rootRotY, pB.rootRotY, t);
  modelRoot.rotation.set(rootRotX, rootRotY, 0);
  modelRoot.updateMatrixWorld(true);

  // Step 3: Exact world-space geometric anchoring
  if (anchor === "feet") {
    bones.LeftToeBase.getWorldPosition(_aV1);
    bones.RightToeBase.getWorldPosition(_aV2);
    bones.LeftFoot.getWorldPosition(_aV3);
    bones.RightFoot.getWorldPosition(_aV4);
    const lowest = Math.min(_aV1.y - 0.032, _aV2.y - 0.032, _aV3.y - 0.11, _aV4.y - 0.11);
    const extraY = lerpVal(pA.extraY, pB.extraY, t);
    modelRoot.position.y += -lowest + extraY;
  } else if (anchor === "bench_flat") {
    // Lying on back on flat bench (pad top y=0.48, z in [-0.66, +0.46])
    bones.Spine.getWorldPosition(_aV1);
    bones.Hips.getWorldPosition(_aV2);
    const backY = Math.min(_aV1.y, _aV2.y) - 0.105;
    modelRoot.position.y += (0.48 - backY);
    modelRoot.position.z += (0.28 - _aV2.z);
  } else if (anchor === "bench_incline") {
    // Lying on 38-deg incline bench: backrest pivot at (0, 0.44, 0.06), seat at (0, 0.44, 0.26)
    bones.Hips.getWorldPosition(_aV2);
    bones.Spine.getWorldPosition(_aV1);
    // Target Hips center resting just above seat/backrest junction (y=0.56, z=0.16)
    modelRoot.position.y += (0.56 - _aV2.y);
    modelRoot.position.z += (0.16 - _aV2.z);
  } else if (anchor === "bench_prone") {
    // Lying face-down on flat bench (pad top y=0.48, z in [-0.66, +0.46])
    bones.Spine.getWorldPosition(_aV1);
    bones.Hips.getWorldPosition(_aV2);
    const frontY = Math.min(_aV1.y, _aV2.y) - 0.11;
    modelRoot.position.y += (0.48 - frontY);
    modelRoot.position.z += (-0.28 - _aV2.z);
  } else if (anchor === "seat") {
    // Seated on pad (top y=0.48, z=0)
    bones.Hips.getWorldPosition(_aV2);
    modelRoot.position.y += (0.57 - _aV2.y);
    modelRoot.position.z += (0.0 - _aV2.z);
  } else if (anchor === "dip_bars") {
    // Palms locked directly onto dip bar rails at y=1.18, z=0
    getPalmPos(bones.LeftHand, true, _aV1);
    getPalmPos(bones.RightHand, false, _aV2);
    _aV3.copy(_aV1).add(_aV2).multiplyScalar(0.5);
    modelRoot.position.y += (1.18 - _aV3.y);
    modelRoot.position.z += (0.0 - _aV3.z);
  } else if (anchor === "pullup_bar") {
    // Palms locked directly onto pullup bar at y=2.20, z=0
    getPalmPos(bones.LeftHand, true, _aV1);
    getPalmPos(bones.RightHand, false, _aV2);
    _aV3.copy(_aV1).add(_aV2).multiplyScalar(0.5);
    modelRoot.position.y += (2.20 - _aV3.y);
    modelRoot.position.z += (0.0 - _aV3.z);
  } else if (anchor === "bench_triceps") {
    // Palms resting cleanly ON TOP of bench pad (y=0.495, z=-0.20) while heels touch floor (y=0)
    getPalmPos(bones.LeftHand, true, _aV1);
    getPalmPos(bones.RightHand, false, _aV2);
    _aV3.copy(_aV1).add(_aV2).multiplyScalar(0.5);
    modelRoot.position.y += (0.495 - _aV3.y);
    modelRoot.position.z += (-0.20 - _aV3.z);
  } else if (anchor === "hip_thrust") {
    // Upper back (Spine) pivots on bench front edge (y=0.52, z=-0.24)
    bones.Spine.getWorldPosition(_aV1);
    modelRoot.position.y += (0.52 - _aV1.y);
    modelRoot.position.z += (-0.24 - _aV1.z);
  } else if (anchor === "floor_plank") {
    // Forearms & toes resting on floor mat (y=0.02)
    bones.LeftToeBase.getWorldPosition(_aV1);
    bones.RightToeBase.getWorldPosition(_aV2);
    bones.LeftForeArm.getWorldPosition(_aV3);
    bones.RightForeArm.getWorldPosition(_aV4);
    const lowest = Math.min(_aV1.y - 0.03, _aV2.y - 0.03, _aV3.y - 0.04, _aV4.y - 0.04);
    modelRoot.position.y += (0.02 - lowest);
    bones.Hips.getWorldPosition(_aV1);
    modelRoot.position.z += (0.0 - _aV1.z);
  } else if (anchor === "floor_supine") {
    // Lying on back on floor mat (y=0.02)
    bones.Hips.getWorldPosition(_aV2);
    const backY = _aV2.y - 0.105;
    modelRoot.position.y += (0.02 - backY);
    modelRoot.position.z += (0.15 - _aV2.z);
  } else if (anchor === "cable_row") {
    // Seated on low pad (y=0.34, z=-0.24)
    bones.Hips.getWorldPosition(_aV2);
    modelRoot.position.y += (0.43 - _aV2.y);
    modelRoot.position.z += (-0.24 - _aV2.z);
  } else if (anchor === "cable_crunch") {
    // Kneeling on floor mat (y=0.02)
    bones.LeftLeg.getWorldPosition(_aV1);
    bones.RightLeg.getWorldPosition(_aV2);
    const kneeY = Math.min(_aV1.y, _aV2.y) - 0.05;
    modelRoot.position.y += (0.02 - kneeY);
    bones.Hips.getWorldPosition(_aV3);
    modelRoot.position.z += (-0.12 - _aV3.z);
  } else if (anchor === "leg_press") {
    // Seated on 45-deg leg press seat (y=0.47, z=0.06)
    bones.Hips.getWorldPosition(_aV2);
    modelRoot.position.y += (0.47 - _aV2.y);
    modelRoot.position.z += (0.06 - _aV2.z);
  }

  modelRoot.updateMatrixWorld(true);
}

// ===== ALL 38 EXERCISES — Dedicated 3D Bone Keyframes, Anchor, Camera Angle & Props =====
// View presets: az = azimuth angle (rad, 0 = +Z front, +PI/2 = +X right side), el = elevation angle (rad)
const VIEW_FRONT_34 = { az: 0.34, el: 0.16 };
const VIEW_SIDE_34  = { az: 0.68, el: 0.18 };
const VIEW_SIDE     = { az: 1.05, el: 0.20 };
const VIEW_BENCH    = { az: 0.88, el: 0.30 };
const VIEW_LOW_SIDE = { az: 1.12, el: 0.22 };
const VIEW_HIGH     = { az: 0.45, el: 0.14 };

export const EXERCISE_3D_CONFIG = {
  // === KLATKA (7) ===
  "Wyciskanie sztangi na ławce płaskiej": {
    prop: "bench_flat_barbell", anchor: "bench_flat", view: VIEW_BENCH,
    poseA: { rootRotX: -Math.PI / 2, armZ: -0.18, armX: -0.35, foreX: -1.18, legX: 0.26, legZ: 0.14, kneeX: 1.32, footX: -0.04 },
    poseB: { rootRotX: -Math.PI / 2, armZ:  0.34, armX: -1.52, foreX: -0.06, legX: 0.26, legZ: 0.14, kneeX: 1.32, footX: -0.04 },
  },
  "Wyciskanie sztangi na ławce skośnej": {
    prop: "bench_incline_barbell", anchor: "bench_incline", view: VIEW_BENCH,
    poseA: { rootRotX: -(Math.PI / 2 - INCLINE_ANGLE), armZ: -0.16, armX: -0.58, foreX: -1.25, legX: -0.22, legZ: 0.14, kneeX: 1.15 },
    poseB: { rootRotX: -(Math.PI / 2 - INCLINE_ANGLE), armZ:  0.34, armX: -1.85, foreX: -0.06, legX: -0.22, legZ: 0.14, kneeX: 1.15 },
  },
  "Wyciskanie hantli na ławce płaskiej": {
    prop: "bench_flat_db", anchor: "bench_flat", view: VIEW_BENCH,
    poseA: { rootRotX: -Math.PI / 2, armZ: -0.24, armX: -0.28, foreX: -1.24, legX: 0.26, legZ: 0.14, kneeX: 1.32 },
    poseB: { rootRotX: -Math.PI / 2, armZ:  0.46, armX: -1.54, foreX: -0.08, legX: 0.26, legZ: 0.14, kneeX: 1.32 },
  },
  "Wyciskanie hantli na ławce skośnej": {
    prop: "bench_incline_db", anchor: "bench_incline", view: VIEW_BENCH,
    poseA: { rootRotX: -(Math.PI / 2 - INCLINE_ANGLE), armZ: -0.22, armX: -0.52, foreX: -1.28, legX: -0.22, legZ: 0.14, kneeX: 1.15 },
    poseB: { rootRotX: -(Math.PI / 2 - INCLINE_ANGLE), armZ:  0.46, armX: -1.88, foreX: -0.08, legX: -0.22, legZ: 0.14, kneeX: 1.15 },
  },
  "Rozpiętki z hantlami": {
    prop: "bench_flat_db", dbGrip: "neutral", anchor: "bench_flat", view: VIEW_BENCH,
    poseA: { rootRotX: -Math.PI / 2, armZ: -0.82, armX: -0.28, foreX: -0.32, legX: 0.26, legZ: 0.14, kneeX: 1.32 },
    poseB: { rootRotX: -Math.PI / 2, armZ:  0.54, armX: -1.52, foreX: -0.22, legX: 0.26, legZ: 0.14, kneeX: 1.32 },
  },
  "Pompki na poręczach": {
    prop: "dip_bars", anchor: "dip_bars", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.14, armZ: 0.44, armX: 0.04, foreX: -0.06, legX: 0.12, kneeX: 1.10 },
    poseB: { hipRotX: 0.24, armZ: 0.36, armX: 0.72, foreX: -1.32, legX: 0.14, kneeX: 1.22 },
  },
  "Krzyżowanie linek wyciągu": {
    prop: "cable_crossover", anchor: "feet", view: VIEW_FRONT_34,
    poseA: { hipRotX: 0.18, spineX: 0.05, armZ: -0.78, armX: -0.30, foreX: -0.40, foreZ: 0.14, lLegX: -0.28, rLegX: 0.24, lKneeX: 0.22, rKneeX: 0.14 },
    poseB: { hipRotX: 0.22, spineX: 0.06, armZ:  0.48, armX: -0.94, foreX: -0.46, foreZ: 0.34, lLegX: -0.28, rLegX: 0.24, lKneeX: 0.22, rKneeX: 0.14 },
  },

  // === PLECY (7) ===
  "Martwy ciąg": {
    prop: "barbell_hands", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.72, spineX: 0.10, headX: -0.42, armZ: 0.50, armX: -0.72, foreX: -0.04, legX: -1.12, kneeX: 0.85, footX: -0.12 },
    poseB: { hipRotX: 0.02, spineX: -0.04, headX: 0.0,  armZ: 0.50, armX: -0.06, foreX: -0.04, legX:  0.0,  kneeX: 0.02 },
  },
  "Podciąganie na drążku": {
    prop: "pullup_bar", anchor: "pullup_bar", view: VIEW_HIGH,
    poseA: { armZ: -2.35, armX: -0.15, foreZ:  0.14, foreX: -0.06, legX: 0.08, kneeX: 0.82 },
    poseB: { armZ: -0.58, armX: -0.25, foreZ:  1.45, foreX: -0.22, legX: 0.12, kneeX: 0.98 },
  },
  "Wiosłowanie sztangą": {
    prop: "barbell_hands", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.66, spineX: 0.08, headX: -0.38, armZ: 0.48, armX: -0.66, foreX: -0.06, legX: -0.68, kneeX: 0.42 },
    poseB: { hipRotX: 0.66, spineX: 0.05, headX: -0.38, armZ: 0.46, armX:  0.34, foreX: -1.45, legX: -0.68, kneeX: 0.42 },
  },
  "Wiosłowanie hantlem": {
    prop: "dumbbells", dbGrip: "neutral", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.68, spineX: 0.08, headX: -0.38, lArmZ: -0.52, lArmX: -0.68, rArmZ: 0.52, rArmX: -0.68, lForeX: -0.06, rForeX: -0.06, lLegX: -0.76, rLegX: -0.42, lKneeX: 0.45, rKneeX: 0.24 },
    poseB: { hipRotX: 0.68, spineX: 0.05, headX: -0.38, lArmZ: -0.52, lArmX: -0.68, rArmZ: 0.48, rArmX:  0.42, lForeX: -0.06, rForeX: -1.48, lLegX: -0.76, rLegX: -0.42, lKneeX: 0.45, rKneeX: 0.24 },
  },
  "Ściąganie drążka wyciągu górnego": {
    prop: "lat_pulldown", anchor: "seat", view: VIEW_SIDE_34,
    poseA: { hipRotX: -0.06, armZ: -2.25, armX: -0.22, foreZ:  0.14, foreX: -0.08, legX: -1.48, kneeX: 1.48 },
    poseB: { hipRotX: -0.14, armZ: -0.55, armX: -0.25, foreZ:  1.42, foreX: -0.20, legX: -1.48, kneeX: 1.48 },
  },
  "Przyciąganie linki wyciągu dolnego": {
    prop: "cable_row", anchor: "cable_row", view: VIEW_SIDE,
    poseA: { hipRotX: 0.14, armZ: 0.48, armX: -1.28, foreX: -0.08, legX: -1.36, kneeX: 0.36 },
    poseB: { hipRotX: -0.06, armZ: 0.50, armX:  0.34, foreX: -1.46, legX: -1.36, kneeX: 0.36 },
  },
  "Szrugsy": {
    prop: "dumbbells", dbGrip: "neutral", anchor: "feet", view: VIEW_FRONT_34,
    poseA: { shrugY: 0.0,   armZ: 0.50, armX: -0.02, foreX: -0.05 },
    poseB: { shrugY: 0.058, armZ: 0.52, armX: -0.02, foreX: -0.05 },
  },

  // === NOGI (9) ===
  "Przysiad ze sztangą": {
    prop: "barbell_back", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.04, armZ: -0.48, armX: 0.26, foreZ:  1.86, foreX: -0.12, legX:  0.0,  kneeX: 0.04, legZ: 0.08 },
    poseB: { hipRotX: 0.28, spineX: 0.12, headX: -0.26, armZ: -0.48, armX: 0.26, foreZ:  1.86, foreX: -0.12, legX: -1.42, kneeX: 1.48, footX: -0.24, legZ: 0.12 },
  },
  "Przysiad przedni": {
    prop: "barbell_front", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.02, armZ: 0.42, armX: -1.38, foreX: -2.02, legX:  0.0,  kneeX: 0.04, legZ: 0.08 },
    poseB: { hipRotX: 0.14, spineX: 0.06, headX: -0.14, armZ: 0.42, armX: -1.42, foreX: -2.02, legX: -1.44, kneeX: 1.50, footX: -0.24, legZ: 0.12 },
  },
  "Wykroki": {
    prop: "dumbbells", dbGrip: "neutral", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { armZ: 0.50, foreX: -0.06, lLegX: -0.26, rLegX: 0.24, lKneeX: 0.16, rKneeX: 0.12 },
    poseB: { armZ: 0.50, foreX: -0.06, lLegX: -1.32, rLegX: 0.44, lKneeX: 1.32, rKneeX: 1.22 },
  },
  "Martwy ciąg na prostych nogach": {
    prop: "barbell_hands", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.04, armZ: 0.50, armX: -0.05, foreX: -0.04, legX: -0.04, kneeX: 0.08 },
    poseB: { hipRotX: 1.04, spineX: 0.06, headX: -0.52, armZ: 0.50, armX: -1.04, foreX: -0.04, legX: -1.06, kneeX: 0.14 },
  },
  "Wyciskanie nóg na suwnicy": {
    prop: "leg_press", anchor: "leg_press", view: VIEW_LOW_SIDE,
    poseA: { rootRotX: -0.78, armZ: 0.48, armX: -0.15, foreX: -0.25, legX: -1.72, kneeX: 1.52 },
    poseB: { rootRotX: -0.78, armZ: 0.48, armX: -0.15, foreX: -0.25, legX: -0.82, kneeX: 0.14 },
  },
  "Prostowanie nóg na maszynie": {
    prop: "bench_seat_back", anchor: "seat", view: VIEW_SIDE_34,
    poseA: { armZ: 0.44, armX: -0.12, foreX: -0.20, legX: -1.50, kneeX: 1.50 },
    poseB: { armZ: 0.44, armX: -0.12, foreX: -0.20, legX: -1.50, kneeX: 0.08 },
  },
  "Uginanie nóg na maszynie": {
    prop: "bench_prone", anchor: "bench_prone", view: VIEW_BENCH,
    poseA: { rootRotX: Math.PI / 2, armZ: 0.36, armX: -0.45, foreX: -0.55, legX: 0.04, kneeX: 0.10 },
    poseB: { rootRotX: Math.PI / 2, armZ: 0.36, armX: -0.45, foreX: -0.55, legX: 0.06, kneeX: 1.66 },
  },
  "Wspięcia na palce": {
    prop: "dumbbells", dbGrip: "neutral", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { armZ: 0.50, foreX: -0.05, footX: 0.0,  extraY: 0.0 },
    poseB: { armZ: 0.50, foreX: -0.05, footX: 0.46, extraY: 0.07 },
  },
  "Hip thrust": {
    prop: "bench_hipthrust", anchor: "hip_thrust", view: VIEW_LOW_SIDE,
    poseA: { rootRotX: -0.96, hipRotX: 0.42, headX: 0.56, armZ: 0.42, armX: -0.35, foreX: -0.45, legX: -1.10, kneeX: 1.48 },
    poseB: { rootRotX: -1.50, hipRotX: -0.04, headX: 0.92, armZ: 0.42, armX: -0.35, foreX: -0.45, legX:  0.12, kneeX: 1.44 },
  },

  // === BARKI (5) ===
  "Wyciskanie żołnierskie": {
    prop: "barbell_hands", gripW: "shoulder", anchor: "feet", view: VIEW_FRONT_34,
    poseA: { armZ:  0.22, armX: -0.92, foreX: -1.65, foreZ: 0.16 },
    poseB: { armZ:  0.28, armX: -2.85, foreX: -0.06, foreZ: 0.04 },
  },
  "Wyciskanie hantli siedząc": {
    prop: "bench_seat_db", anchor: "seat", view: VIEW_FRONT_34,
    poseA: { armZ: -0.78, armX: -0.22, foreZ:  1.38, foreX: -0.14, legX: -1.48, kneeX: 1.48 },
    poseB: { armZ: -2.42, armX: -0.15, foreZ:  0.10, foreX: -0.06, legX: -1.48, kneeX: 1.48 },
  },
  "Unoszenie hantli bokiem": {
    prop: "dumbbells", dbGrip: "neutral", anchor: "feet", view: VIEW_FRONT_34,
    poseA: { armZ:  0.48, armX: -0.04, foreX: -0.14 },
    poseB: { armZ: -0.82, armX: -0.08, foreX: -0.20 },
  },
  "Unoszenie hantli w opadzie": {
    prop: "dumbbells", dbGrip: "neutral", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.84, headX: -0.42, armZ:  0.48, armX: -0.82, foreX: -0.15, legX: -0.84, kneeX: 0.34 },
    poseB: { hipRotX: 0.84, headX: -0.42, armZ: -0.84, armX: -0.46, foreX: -0.24, legX: -0.84, kneeX: 0.34 },
  },
  "Face pull": {
    prop: "cable_facepull", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: -0.04, armZ:  0.36, armX: -1.52, foreX: -0.08, lLegX: -0.22, rLegX: 0.22, lKneeX: 0.18, rKneeX: 0.14 },
    poseB: { hipRotX: -0.10, armZ: -1.12, armX: -0.14, foreZ:  1.45, foreX: -0.35, lLegX: -0.22, rLegX: 0.22, lKneeX: 0.18, rKneeX: 0.14 },
  },

  // === BICEPS & TRICEPS (6) ===
  "Uginanie ramion ze sztangą": {
    prop: "barbell_hands", gripW: "shoulder", anchor: "feet", view: VIEW_FRONT_34,
    poseA: { armZ: 0.54, armX: -0.05, foreX: -0.18, foreZ: 0.10 },
    poseB: { armZ: 0.60, armX: -0.10, foreX: -1.52, foreZ: 0.22 },
  },
  "Uginanie ramion z hantlami": {
    prop: "dumbbells", anchor: "feet", view: VIEW_FRONT_34,
    poseA: { armZ: 0.50, armX: -0.04, foreX: -0.16, foreZ: 0.08 },
    poseB: { armZ: 0.56, armX: -0.12, foreX: -1.66, foreZ: 0.16 },
  },
  "Uginanie młotkowe": {
    prop: "dumbbells", dbGrip: "neutral", anchor: "feet", view: VIEW_FRONT_34,
    poseA: { armZ: 0.52, armX: -0.04, foreX: -0.15, foreZ: 0.04 },
    poseB: { armZ: 0.56, armX: -0.12, foreX: -1.62, foreZ: 0.08 },
  },
  "Prostowanie ramion na wyciągu": {
    prop: "cable_pushdown", anchor: "feet", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.12, armZ: 0.54, armX: -0.06, foreX: -1.54, foreZ: 0.12 },
    poseB: { hipRotX: 0.12, armZ: 0.56, armX:  0.08, foreX: -0.12, foreZ: 0.08 },
  },
  "Wyciskanie francuskie": {
    prop: "bench_flat_barbell", gripW: "narrow", anchor: "bench_flat", view: VIEW_BENCH,
    poseA: { rootRotX: -Math.PI / 2, armZ: 0.44, armX: -1.72, foreX: -1.64, legX: 0.26, legZ: 0.14, kneeX: 1.32 },
    poseB: { rootRotX: -Math.PI / 2, armZ: 0.44, armX: -1.56, foreX: -0.08, legX: 0.26, legZ: 0.14, kneeX: 1.32 },
  },
  "Pompki na ławce (triceps)": {
    prop: "bench_triceps", anchor: "bench_triceps", view: VIEW_LOW_SIDE,
    poseA: { armZ: 0.42, armX: 0.44, foreX: -0.10, legX: -0.96, kneeX: 0.12, footX: -0.35 },
    poseB: { armZ: 0.36, armX: 1.08, foreX: -1.36, legX: -1.42, kneeX: 0.22, footX: -0.35 },
  },

  // === BRZUCH (4) ===
  "Plank": {
    prop: "mat", anchor: "floor_plank", view: VIEW_LOW_SIDE,
    poseA: { rootRotX: 1.38, armZ: 0.46, armX: -1.35, foreX: -1.35, spineX:  0.02, footX: -0.45 },
    poseB: { rootRotX: 1.40, armZ: 0.46, armX: -1.38, foreX: -1.35, spineX: -0.04, footX: -0.45 },
  },
  "Brzuszki": {
    prop: "mat", anchor: "floor_supine", view: VIEW_LOW_SIDE,
    poseA: { rootRotX: -Math.PI / 2, spineX: 0.06, armZ: 0.42, armX: -0.95, foreX: -2.05, legX: -0.95, kneeX: 1.75 },
    poseB: { rootRotX: -Math.PI / 2, spineX: 0.78, headX: 0.24, armZ: 0.42, armX: -1.18, foreX: -1.95, legX: -0.95, kneeX: 1.75 },
  },
  "Unoszenie nóg w zwisie": {
    prop: "pullup_bar", anchor: "pullup_bar", view: VIEW_HIGH,
    poseA: { armZ: -2.42, armX: -0.12, foreZ: -0.12, foreX: -0.05, legX:  0.02, kneeX: 0.08 },
    poseB: { armZ: -2.42, armX: -0.12, foreZ: -0.12, foreX: -0.05, legX: -1.62, kneeX: 0.24 },
  },
  "Allahy na wyciągu": {
    prop: "cable_crunch", anchor: "cable_crunch", view: VIEW_SIDE_34,
    poseA: { hipRotX: 0.12, spineX: 0.06, armZ: 0.36, armX: -1.52, foreX: -1.62, legX: -0.12, kneeX: 1.68 },
    poseB: { hipRotX: 0.52, spineX: 0.62, headX: 0.25, armZ: 0.36, armX: -1.42, foreX: -1.72, legX: -0.52, kneeX: 1.68 },
  },
};

function attachProps(scene, propType) {
  const refs = { type: propType, propObjects: [] };
  if (!propType) return refs;
  const add = (...objs) => {
    for (const o of objs) {
      scene.add(o);
      refs.propObjects.push(o);
    }
  };

  if (propType === "barbell_hands" || propType === "barbell_back" || propType === "barbell_front") {
    const bb = makeBarbell(propType === "barbell_back" ? 1.66 : 1.42, propType === "barbell_back" ? 0.165 : 0.145);
    add(bb);
    refs.barbell = bb;
  } else if (propType === "dumbbells") {
    const dL = makeDumbbell(), dR = makeDumbbell();
    add(dL, dR);
    refs.dbL = dL; refs.dbR = dR;
  } else if (propType === "bench_flat_barbell" || propType === "bench_incline_barbell") {
    const b = propType.includes("incline") ? makeInclineBench() : makeFlatBench();
    const bb = makeBarbell(1.48, 0.15);
    add(b, bb);
    refs.barbell = bb;
  } else if (propType === "bench_flat_db" || propType === "bench_incline_db") {
    const b = propType.includes("incline") ? makeInclineBench() : makeFlatBench();
    const dL = makeDumbbell(), dR = makeDumbbell();
    add(b, dL, dR);
    refs.dbL = dL; refs.dbR = dR;
  } else if (propType === "bench_prone") {
    add(makeFlatBench());
  } else if (propType === "bench_seat" || propType === "bench_seat_back" || propType === "bench_seat_db") {
    add(makeSeat(propType !== "bench_seat", 0.48, 0));
    if (propType === "bench_seat_db") {
      const dL = makeDumbbell(), dR = makeDumbbell();
      add(dL, dR);
      refs.dbL = dL; refs.dbR = dR;
    }
  } else if (propType === "bench_triceps") {
    const b = makeFlatBench();
    b.rotation.y = Math.PI / 2;
    b.position.set(0, 0, -0.34);
    add(b);
  } else if (propType === "bench_hipthrust") {
    const b = makeFlatBench();
    b.rotation.y = Math.PI / 2;
    b.position.set(0, 0, -0.44);
    const bb = makeBarbell(1.44, 0.155);
    add(b, bb);
    refs.hipBar = bb;
  } else if (propType === "pullup_bar") {
    add(makePullupBar(2.20));
  } else if (propType === "dip_bars") {
    const db = makeDipBars(0.28);
    add(db.group);
    refs.dipLeft = db.leftSide;
    refs.dipRight = db.rightSide;
  } else if (propType === "mat") {
    add(makeFloorMat());
  } else if (propType === "leg_press") {
    const lp = makeLegPressMachine();
    add(lp.group);
    refs.sled = lp.sled;
  } else if (propType === "cable_crossover") {
    const c1 = makeCableColumn(0, 2.08); c1.position.x = -1.04;
    const c2 = makeCableColumn(0, 2.08); c2.position.x =  1.04;
    const matL = new THREE.LineBasicMaterial({ color: "#475569" });
    const lGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0.98, 1.82, 0), new THREE.Vector3(0.5, 1.2, 0)]);
    const rGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.98, 1.82, 0), new THREE.Vector3(-0.5, 1.2, 0)]);
    const lineL = new THREE.Line(lGeo, matL);
    const lineR = new THREE.Line(rGeo, matL);
    const hL = makeDHandle();
    const hR = makeDHandle();
    add(c1, c2, lineL, lineR, hL, hR);
    refs.crossL = { line: lineL, anchor: new THREE.Vector3( 0.98, 1.82, 0), handle: hL };
    refs.crossR = { line: lineR, anchor: new THREE.Vector3(-0.98, 1.82, 0), handle: hR };
  } else if (propType === "lat_pulldown" || propType === "cable_row" || propType === "cable_pushdown" || propType === "cable_facepull" || propType === "cable_crunch") {
    const colZ = propType === "cable_facepull" ? 1.26 : (propType === "cable_row" ? 1.08 : (propType === "cable_crunch" ? 0.96 : 0.92));
    const colH = 2.15;
    add(makeCableColumn(colZ, colH));
    if (propType === "lat_pulldown") {
      add(makeSeat(false, 0.48, 0));
    } else if (propType === "cable_row") {
      add(makeSeat(false, 0.34, -0.24));
    } else if (propType === "cable_crunch") {
      add(makeFloorMat());
    }
    const anchorY = propType === "cable_row" ? 0.48 : (propType === "cable_facepull" ? 1.48 : 2.08);
    const anchorZ = colZ - 0.06;
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, anchorY, anchorZ),
      new THREE.Vector3(0, 1.3, 0.2),
    ]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: "#475569" }));
    refs.cableLine = line;
    refs.cableAnchor = new THREE.Vector3(0, anchorY, anchorZ);

    if (propType === "cable_facepull" || propType === "cable_pushdown" || propType === "cable_crunch") {
      const rope = makeVRope();
      add(rope.group, line);
      refs.rope = rope;
    } else {
      const handle = makeHandleBar(propType === "lat_pulldown" ? 0.94 : 0.42);
      add(handle, line);
      refs.handle = handle;
    }
  }
  return refs;
}

const _vL = new THREE.Vector3();
const _vR = new THREE.Vector3();
const _vMid = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vForeL = new THREE.Vector3();
const _vForeR = new THREE.Vector3();

const _vKnot = new THREE.Vector3();
const _vApex = new THREE.Vector3();
const _qNeutral = new THREE.Quaternion().setFromAxisAngle(AX_Y, Math.PI / 2);

function updateProps(refs, bones, cfg) {
  if (!refs || !bones.LeftHand || !bones.RightHand) return;
  // Exact palm grip centers (NOT wrist joints!)
  getPalmPos(bones.LeftHand, true, _vL);
  getPalmPos(bones.RightHand, false, _vR);
  _vMid.copy(_vL).add(_vR).multiplyScalar(0.5);

  if (refs.type === "pullup_bar") {
    // Pull-up bar is 100% FIXED at y = 2.20, z = 0; weld BOTH fists directly onto fixed grip points!
    const gL = new THREE.Vector3( 0.36, 2.20, 0.0);
    const gR = new THREE.Vector3(-0.36, 2.20, 0.0);
    solveTwoBoneArmIK(bones.LeftArm, bones.LeftForeArm, bones.LeftHand, true,  gL, new THREE.Vector3( 0.85, -0.45, 0.25));
    solveTwoBoneArmIK(bones.RightArm, bones.RightForeArm, bones.RightHand, false, gR, new THREE.Vector3(-0.85, -0.45, 0.25));
    getPalmPos(bones.LeftHand, true, _vL);
    getPalmPos(bones.RightHand, false, _vR);
    _vMid.copy(_vL).add(_vR).multiplyScalar(0.5);
  }
  if (refs.barbell) {
    if (refs.type === "barbell_back") {
      bones.neck.getWorldPosition(_vMid);
      const bx = 0, by = _vMid.y - 0.025, bz = _vMid.z - 0.090;
      refs.barbell.position.set(bx, by, bz);
      refs.barbell.quaternion.identity();
      solveTwoBoneArmIK(bones.LeftArm, bones.LeftForeArm, bones.LeftHand, true,  new THREE.Vector3( 0.38, by, bz), new THREE.Vector3( 0.50, -0.85, -0.35));
      solveTwoBoneArmIK(bones.RightArm, bones.RightForeArm, bones.RightHand, false, new THREE.Vector3(-0.38, by, bz), new THREE.Vector3(-0.50, -0.85, -0.35));
    } else if (refs.type === "barbell_front") {
      bones.neck.getWorldPosition(_vMid);
      const bx = 0, by = _vMid.y - 0.035, bz = _vMid.z + 0.115;
      refs.barbell.position.set(bx, by, bz);
      refs.barbell.quaternion.identity();
      solveTwoBoneArmIK(bones.LeftArm, bones.LeftForeArm, bones.LeftHand, true,  new THREE.Vector3( 0.25, by, bz), new THREE.Vector3( 0.25, -0.15, 0.95));
      solveTwoBoneArmIK(bones.RightArm, bones.RightForeArm, bones.RightHand, false, new THREE.Vector3(-0.25, by, bz), new THREE.Vector3(-0.25, -0.15, 0.95));
    } else {
      // Strictly horizontal physical barbell with exercise-specific biomechanical grip width — fists welded via 2-Bone IK!
      const isBench = refs.type === "bench_flat_barbell" || refs.type === "bench_incline_barbell";
      const isSkull = cfg && cfg.gripW === "narrow";
      const halfW = isSkull ? 0.16 : (isBench ? 0.35 : (cfg && cfg.gripW === "shoulder" ? 0.25 : Math.max(0.24, Math.min(0.35, Math.abs(_vL.x - _vR.x) * 0.5))));
      const barY = (_vL.y + _vR.y) * 0.5;
      const barZ = (_vL.z + _vR.z) * 0.5;
      refs.barbell.position.set(0, barY, barZ);
      refs.barbell.quaternion.identity();
      const poleL = isSkull ? new THREE.Vector3( 0.25, 0.55, 0.78) : (isBench ? new THREE.Vector3( 0.65, -0.65, 0.35) : new THREE.Vector3( 0.35, -0.45, -0.80));
      const poleR = isSkull ? new THREE.Vector3(-0.25, 0.55, 0.78) : (isBench ? new THREE.Vector3(-0.65, -0.65, 0.35) : new THREE.Vector3(-0.35, -0.45, -0.80));
      solveTwoBoneArmIK(bones.LeftArm, bones.LeftForeArm, bones.LeftHand, true,  new THREE.Vector3( halfW, barY, barZ), poleL);
      solveTwoBoneArmIK(bones.RightArm, bones.RightForeArm, bones.RightHand, false, new THREE.Vector3(-halfW, barY, barZ), poleR);
      getPalmPos(bones.LeftHand, true, _vL);
      getPalmPos(bones.RightHand, false, _vR);
      _vMid.copy(_vL).add(_vR).multiplyScalar(0.5);
    }
  }
  if (refs.hipBar && bones.Hips) {
    bones.Hips.getWorldPosition(_vMid);
    const by = _vMid.y + 0.088, bz = _vMid.z + 0.045;
    refs.hipBar.position.set(0, by, bz);
    refs.hipBar.quaternion.identity();
    // Weld both closed fists firmly onto the Hip Thrust barbell stabilizing it on the hips!
    solveTwoBoneArmIK(bones.LeftArm, bones.LeftForeArm, bones.LeftHand, true,  new THREE.Vector3( 0.27, by, bz), new THREE.Vector3( 0.55, -0.65, -0.45));
    solveTwoBoneArmIK(bones.RightArm, bones.RightForeArm, bones.RightHand, false, new THREE.Vector3(-0.27, by, bz), new THREE.Vector3(-0.55, -0.65, -0.45));
    getPalmPos(bones.LeftHand, true, _vL);
    getPalmPos(bones.RightHand, false, _vR);
  }
  if (refs.dbL && refs.dbR) {
    refs.dbL.position.copy(_vL);
    refs.dbR.position.copy(_vR);
    if (cfg && cfg.dbGrip === "neutral") {
      refs.dbL.quaternion.copy(_qNeutral);
      refs.dbR.quaternion.copy(_qNeutral);
    } else {
      // Bar/pronated/supinated grip: dumbbell handle aligned horizontally along X
      refs.dbL.quaternion.identity();
      refs.dbR.quaternion.identity();
    }
  }
  // Dip bars stay 100% STATIONARY at x = ±0.29, y = 1.18, z = 0; hands weld onto rails via 2-bone IK!
  if (refs.dipLeft && refs.dipRight) {
    refs.dipLeft.position.x = 0.29;
    refs.dipRight.position.x = -0.29;
    const tL = new THREE.Vector3( 0.29, 1.18, 0.0);
    const tR = new THREE.Vector3(-0.29, 1.18, 0.0);
    solveTwoBoneArmIK(bones.LeftArm, bones.LeftForeArm, bones.LeftHand, true,  tL, new THREE.Vector3( 0.35, 0.30, -0.90));
    solveTwoBoneArmIK(bones.RightArm, bones.RightForeArm, bones.RightHand, false, tR, new THREE.Vector3(-0.35, 0.30, -0.90));
  }
  if (refs.crossL && refs.crossR) {
    // Orient each D-handle so its grip is in the palm and its D-ring points directly toward its pulley!
    refs.crossL.handle.position.copy(_vL);
    _vDir.copy(refs.crossL.anchor).sub(_vL).normalize();
    refs.crossL.handle.quaternion.setFromUnitVectors(_upY, _vDir);
    _vApex.copy(_vL).addScaledVector(_vDir, 0.105);
    const pL = refs.crossL.line.geometry.attributes.position;
    pL.setXYZ(0, refs.crossL.anchor.x, refs.crossL.anchor.y, refs.crossL.anchor.z);
    pL.setXYZ(1, _vApex.x, _vApex.y, _vApex.z);
    pL.needsUpdate = true;

    refs.crossR.handle.position.copy(_vR);
    _vDir.copy(refs.crossR.anchor).sub(_vR).normalize();
    refs.crossR.handle.quaternion.setFromUnitVectors(_upY, _vDir);
    _vApex.copy(_vR).addScaledVector(_vDir, 0.105);
    const pR = refs.crossR.line.geometry.attributes.position;
    pR.setXYZ(0, refs.crossR.anchor.x, refs.crossR.anchor.y, refs.crossR.anchor.z);
    pR.setXYZ(1, _vApex.x, _vApex.y, _vApex.z);
    pR.needsUpdate = true;
  }
  if (refs.rope && refs.cableAnchor) {
    // Place V-rope center knot slightly toward the cable pulley from the midpoint of both palms
    _vDir.copy(refs.cableAnchor).sub(_vMid).normalize();
    _vKnot.copy(_vMid).addScaledVector(_vDir, refs.type === "cable_facepull" ? 0.28 : 0.16);
    refs.rope.knot.position.copy(_vKnot);
    positionCylinderBetween(refs.rope.armL, _vKnot, _vL);
    positionCylinderBetween(refs.rope.armR, _vKnot, _vR);
    // Rubber end stoppers sit right at the palm grip
    refs.rope.stopL.position.copy(_vL);
    refs.rope.stopL.quaternion.copy(refs.rope.armL.quaternion);
    refs.rope.stopR.position.copy(_vR);
    refs.rope.stopR.quaternion.copy(refs.rope.armR.quaternion);
    if (refs.cableLine) {
      const pos = refs.cableLine.geometry.attributes.position;
      pos.setXYZ(0, refs.cableAnchor.x, refs.cableAnchor.y, refs.cableAnchor.z);
      pos.setXYZ(1, _vKnot.x, _vKnot.y, _vKnot.z);
      pos.needsUpdate = true;
    }
  }
  if (refs.handle) {
    refs.handle.position.copy(_vMid);
    _vDir.copy(_vL).sub(_vR);
    if (_vDir.lengthSq() > 1e-4) {
      _vDir.normalize();
      refs.handle.quaternion.setFromUnitVectors(AX_X, _vDir);
    }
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
    refs.sled.position.set(0, _vMid.y + 0.05, _vMid.z + 0.10);
  }
}

// Compute true animated world-space Box3 across poseA, mid, poseB (bones + props)
function computeExerciseBounds(bones, bindSnap, cfg, model, propRefs) {
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  const pad = new THREE.Vector3(0.14, 0.12, 0.14);
  const pBox = new THREE.Box3();

  for (const sampleT of [0, 0.5, 1]) {
    applyInterpolatedPose(bones, bindSnap, cfg.poseA, cfg.poseB, sampleT, model, cfg.anchor || "feet");
    updateProps(propRefs, bones, cfg);
    for (const [bName, b] of Object.entries(bones)) {
      b.getWorldPosition(v);
      const bPad = bName === "head_end" ? 0.10 : 0.13;
      box.expandByPoint(new THREE.Vector3(v.x - bPad, v.y - bPad, v.z - bPad));
      box.expandByPoint(new THREE.Vector3(v.x + bPad, v.y + bPad, v.z + bPad));
    }
    for (const obj of propRefs.propObjects || []) {
      if (obj.userData && obj.userData.ignoreBounds) continue;
      obj.updateMatrixWorld(true);
      pBox.setFromObject(obj);
      if (!pBox.isEmpty()) box.union(pBox);
    }
  }
  // Ensure floor isn't below 0
  if (box.min.y < 0) box.min.y = 0;
  return box;
}

function fitCameraToBounds(camera, box, view, aspect) {
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  const az = view?.az ?? 0.55;
  const el = view?.el ?? 0.18;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el)
  ).normalize();

  // Compute projected extents perpendicular to camera direction
  const up = new THREE.Vector3(0, 1, 0);
  const right = new THREE.Vector3().crossVectors(up, dir).normalize();
  const camUp = new THREE.Vector3().crossVectors(dir, right).normalize();

  const corners = [
    new THREE.Vector3(box.min.x, box.min.y, box.min.z),
    new THREE.Vector3(box.min.x, box.min.y, box.max.z),
    new THREE.Vector3(box.min.x, box.max.y, box.min.z),
    new THREE.Vector3(box.min.x, box.max.y, box.max.z),
    new THREE.Vector3(box.max.x, box.min.y, box.min.z),
    new THREE.Vector3(box.max.x, box.min.y, box.max.z),
    new THREE.Vector3(box.max.x, box.max.y, box.min.z),
    new THREE.Vector3(box.max.x, box.max.y, box.max.z),
  ];

  let maxH = 0;
  let maxW = 0;
  let maxD = 0;
  const rel = new THREE.Vector3();
  for (const c of corners) {
    rel.copy(c).sub(center);
    maxW = Math.max(maxW, Math.abs(rel.dot(right)));
    maxH = Math.max(maxH, Math.abs(rel.dot(camUp)));
    maxD = Math.max(maxD, Math.abs(rel.dot(dir)));
  }

  const vFovRad = THREE.MathUtils.degToRad(camera.fov);
  const tanHalfV = Math.tan(vFovRad / 2);
  const tanHalfH = tanHalfV * Math.max(0.75, aspect || 1);

  const margin = 1.18; // ~15% breathing room on all sides
  const distV = (maxH * margin) / tanHalfV + maxD * 0.55;
  const distH = (maxW * margin) / tanHalfH + maxD * 0.55;
  const dist = Math.max(distV, distH, 2.35);

  const pos = center.clone().addScaledVector(dir, dist);
  return { pos, target: center };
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
      if (obj.isLine && obj.geometry) {
        obj.geometry.dispose();
      }
    });
  }
  if (sharedRenderer && sharedRenderer.domElement.parentNode) {
    sharedRenderer.domElement.parentNode.removeChild(sharedRenderer.domElement);
  }
}

function attachRendererTo(container, camera) {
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
  return { renderer, resizeObs: ro, aspect: w / h };
}

// ===== 1. INTERACTIVE 360° RECOVERY MODEL =====
function applyRecoveryColors(uniforms, recData, selectedId) {
  clearUniformZones(uniforms);
  if (uniforms.uRecovery) uniforms.uRecovery.value = 1.0;
  const data = recData || {};
  for (const [gid, meta] of Object.entries(REC_GROUP_META)) {
    const info = data[gid];
    const pct = info && typeof info.pct === "number" ? info.pct : 100;
    const isSel = selectedId === gid;
    // Clean, even medical-scanner tints (emerald-teal / amber / crimson)
    let col = "#14B8A6", em = "#0D9488", str = 0.92, ei = 0.06;
    if (pct < 50) { col = "#EF4444"; em = "#DC2626"; str = 0.96; ei = 0.10; }
    else if (pct < 90) { col = "#F59E0B"; em = "#D97706"; str = 0.94; ei = 0.08; }
    if (isSel) { str = Math.min(1.0, str + 0.06); ei += 0.10; }
    for (const mk of meta.keys) setUniformZone(uniforms, mk, col, em, str, ei);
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
  mat.roughness = 0.46;
  mat.metalness = 0.10;
  mat.envMapIntensity = 0.55;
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
  applyInterpolatedPose(
    bones, bindSnap,
    { armZ: 0.36, foreX: -0.14, foreZ: 0.06, legZ: 0.03 },
    { armZ: 0.36, foreX: -0.14, foreZ: 0.06, legZ: 0.03 },
    0, model, "feet"
  );
  applyRecoveryColors(uniforms, recData, selectedId);

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
  const target = new THREE.Vector3(0, 0.90, 0);
  camera.position.set(0.38, 1.04, 3.65);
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

  const radius = 3.65;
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
// C2 quintic smootherstep for silky human joint acceleration/deceleration (zero robotic snap!)
const smoother = (x) => {
  const u = Math.max(0, Math.min(1, x));
  return u * u * u * (u * (u * 6 - 15) + 10);
};

// Asymmetrical real-world bodybuilding rep tempo (3.8s cycle):
// 0.00..0.09 cushioned bottom turnaround -> 0.09..0.41 dynamic controlled concentric
// -> 0.41..0.53 live isometric peak squeeze -> 0.53..0.96 slower controlled eccentric under load -> 0.96..1.00 smooth handoff
function sampleRepCurve(pRaw) {
  const p = ((pRaw % 1) + 1) % 1;
  if (p < 0.09) {
    // Cushioned live turnaround at bottom
    const u = p / 0.09;
    return 0.025 * smoother(u);
  }
  if (p < 0.41) {
    // Powerful drive out of the hole, soft deceleration into peak
    const u = (p - 0.09) / 0.32;
    const drive = 1 - Math.pow(1 - smoother(u), 1.35);
    return 0.025 + 0.955 * drive;
  }
  if (p < 0.53) {
    // Live peak contraction squeeze (micro-tighten + slight settle)
    const u = (p - 0.41) / 0.12;
    return 0.98 + 0.02 * Math.sin(u * Math.PI);
  }
  if (p < 0.96) {
    // Controlled, heavier eccentric lowering (43% of cycle!)
    const u = (p - 0.53) / 0.43;
    const lower = Math.pow(smoother(u), 0.92);
    return 0.98 - 0.965 * lower;
  }
  const u = (p - 0.96) / 0.04;
  return 0.015 * (1 - smoother(u));
}

function calcPhase(ms) {
  const cyc = 3800;
  const p = ((ms % cyc) + cyc) % cyc / cyc;
  const t = sampleRepCurve(p);
  const tLead = sampleRepCurve(p + 0.028);
  const tLag  = sampleRepCurve(p - 0.036);
  // Rhythmic breathing synced to rep (exhale/brace on concentric & peak, inhale on eccentric)
  const breath = Math.sin((p - 0.12) * Math.PI * 2);
  let phaseKey = "eccentric";
  if (p < 0.09 || p >= 0.96) phaseKey = "start";
  else if (p < 0.41) phaseKey = "concentric";
  else if (p < 0.53) phaseKey = "peak";
  return { t, tLead, tLag, breath, phaseKey };
}

function getExerciseMotionMeta(name, cfg) {
  const n = (name || "").toLowerCase();
  const isPull = n.includes("wiosł") || n.includes("podciąg") || n.includes("ściąg") || n.includes("face pull") || n.includes("przyciąg") || n.includes("rozpiętk");
  const isOverhead = n.includes("żołnier") || n.includes("siedząc") || n.includes("podciąg");
  const isCurlDB = n.includes("uginanie ramion z hantlami");
  return {
    scapRetract: isPull ? 0.14 : (cfg.prop && cfg.prop.includes("bench") ? 0.06 : 0.03),
    scapLift: isOverhead ? 0.022 : 0.0,
    supinate: isCurlDB ? 0.35 : 0.0,
  };
}

const OPEN_HAND_PROPS = new Set(["mat", "bench_triceps", "bench_seat_back", "bench_prone", "leg_press"]);

export async function mountExercise3D(container, exerciseName, musclesList = [], opts = {}) {
  if (!isWebGLAvailable() || !container) return null;
  unmount3D();

  const gltf = await preloadModel();
  if (!document.body.contains(container)) return null;

  const cfg = EXERCISE_3D_CONFIG[exerciseName] || {
    prop: "dumbbells",
    anchor: "feet",
    view: VIEW_FRONT_34,
    poseA: { armZ: 0.45, foreX: -0.15 },
    poseB: { armZ: 0.55, foreX: -1.45 },
  };

  const scene = createStudioScene();
  const model = SkeletonUtils.clone(gltf.scene);
  const { mat, uniforms } = createFitAIMaterial();
  const useFist = !OPEN_HAND_PROPS.has(cfg.prop);
  model.traverse((o) => {
    if (o.isSkinnedMesh) {
      o.material = mat;
      o.castShadow = true;
      o.receiveShadow = true;
      if (o.morphTargetInfluences && o.morphTargetInfluences.length > 0) {
        o.morphTargetInfluences[0] = useFist ? 1.0 : 0.0;
      }
    }
  });
  scene.add(model);

  // Highlight primary (glowing red) + secondary (warm orange) muscles
  clearUniformZones(uniforms);
  const mList = Array.isArray(musclesList) && musclesList.length ? musclesList : ["klatka"];
  mList.forEach((mk, idx) => {
    if (idx === 0) setUniformZone(uniforms, mk, "#EF233C", "#FF1414", 2.15, 1.32);
    else setUniformZone(uniforms, mk, "#F97316", "#FF6A00", 1.48, 0.65);
  });

  const bones = getBoneMap(model);
  const bindSnap = snapshotBindPose(bones);
  const propRefs = attachProps(scene, cfg.prop);
  const motionMeta = getExerciseMotionMeta(exerciseName, cfg);

  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 25);
  const { renderer, resizeObs, aspect } = attachRendererTo(container, camera);

  // Auto-fit camera to the full range of motion (poseA..poseB) + equipment
  const bounds = computeExerciseBounds(bones, bindSnap, cfg, model, propRefs);
  const fitted = fitCameraToBounds(camera, bounds, cfg.view, aspect);
  camera.position.copy(fitted.pos);
  const target = fitted.target.clone();
  camera.lookAt(target);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.copy(target);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.enableZoom = false;
  controls.minPolarAngle = 0.55;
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
    setPoseT(tVal) {
      playing = false;
      const m = { tLead: Math.min(1, tVal * 1.03), tLag: Math.max(0, tVal * 0.96), breath: Math.sin(tVal * Math.PI), ...motionMeta };
      applyInterpolatedPose(bones, bindSnap, cfg.poseA, cfg.poseB, tVal, model, cfg.anchor || "feet", m);
      updateProps(propRefs, bones, cfg);
      uniforms.uPulse.value = 0.82 + 0.42 * tVal;
      controls.update();
      renderer.render(scene, camera);
    },
    setCycleP(pVal) {
      playing = false;
      const ph = calcPhase(pVal * 3800);
      applyInterpolatedPose(bones, bindSnap, cfg.poseA, cfg.poseB, ph.t, model, cfg.anchor || "feet", { ...ph, ...motionMeta });
      updateProps(propRefs, bones, cfg);
      uniforms.uPulse.value = 0.82 + 0.42 * ph.t;
      controls.update();
      renderer.render(scene, camera);
    },
    zoomToHands(dist = 1.15) {
      const pL = new THREE.Vector3(), pR = new THREE.Vector3();
      getPalmPos(bones.LeftHand, true, pL);
      getPalmPos(bones.RightHand, false, pR);
      const mid = pL.add(pR).multiplyScalar(0.5);
      const dir = fitted.pos.clone().sub(target).normalize();
      camera.position.copy(mid).addScaledVector(dir, dist);
      controls.target.copy(mid);
      camera.lookAt(mid);
      controls.update();
      renderer.render(scene, camera);
    },
    resetCamera() {
      camera.position.copy(fitted.pos);
      controls.target.copy(target);
      controls.update();
    },
  };
  activeSession = session;

  function tick(now) {
    if (activeSession !== session) return;
    const dt = Math.min(100, now - lastNow);
    lastNow = now;
    if (playing) {
      elapsed += dt * speed;
      const ph = calcPhase(elapsed);
      applyInterpolatedPose(bones, bindSnap, cfg.poseA, cfg.poseB, ph.t, model, cfg.anchor || "feet", { ...ph, ...motionMeta });
      updateProps(propRefs, bones, cfg);
      uniforms.uPulse.value = 0.82 + 0.42 * ph.t;
      if (opts.onPhase && ph.phaseKey !== lastPhaseKey) {
        lastPhaseKey = ph.phaseKey;
        opts.onPhase(ph.phaseKey);
      }
    }
    controls.update();
    renderer.render(scene, camera);
    session.rafId = requestAnimationFrame(tick);
  }

  // Render frame 0 immediately so canvas is never blank
  applyInterpolatedPose(bones, bindSnap, cfg.poseA, cfg.poseB, 0.5, model, cfg.anchor || "feet");
  updateProps(propRefs, bones, cfg);
  renderer.render(scene, camera);

  session.rafId = requestAnimationFrame(tick);
  return session;
}
