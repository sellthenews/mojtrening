/* MójTrening — Universal Web Bluetooth Smart Scale Driver (v34)
 * Supports:
 * - Bluetooth SIG Standard Weight Scale (0x181D / 0x2A9D)
 * - Bluetooth SIG Standard Body Composition (0x181B / 0x2A9C)
 * - Xiaomi Mi Scale 1 (XMTZC01HM / XMTZC04HM) & Mi Body Composition Scale 2 (XMTZC02HM / XMTZC05HM)
 * - QN-Scale / Renpho / Fitdays / Hoffen / FitIndex / Vitafit (0xFFE0 / 0xFFE1)
 * - Chipsea / OKOK / SilverCrest / Esperanza / Medisana / Yunmai (0xFFF0 / 0xFFF1 / 0xFFF4)
 * - Beurer / Sanitas / HealthKeep / Medisana (0xFFB0 / 0xFFB2)
 * - Optional BLE Advertisement listening (watchAdvertisements) when supported by browser
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.MTBleScale = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const LB_TO_KG = 0.45359237;
  const MIN_WEIGHT_KG = 2.0;
  const MAX_WEIGHT_KG = 350.0;

  const OPTIONAL_SERVICES = [
    0x181d, // Weight Scale (SIG)
    0x181b, // Body Composition (SIG)
    0xffe0, // QN-Scale / Renpho / Fitdays / Hoffen
    0xffe5, // Renpho / Yunmai variant
    0xfff0, // Chipsea / OKOK / SilverCrest / Medisana / Esperanza
    0xffb0, // Beurer / Sanitas / HealthKeep
    0xf440, // Yunmai variant
    0xfe95, // Xiaomi MiBeacon
    0x180f, // Battery
    0x180a, // Device Information
    0x1810, // Health service
  ];

  function round1(v) {
    return Math.round(v * 10) / 10;
  }

  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  function validWeight(kg) {
    return typeof kg === 'number' && Number.isFinite(kg) && kg >= MIN_WEIGHT_KG && kg <= MAX_WEIGHT_KG;
  }

  function validPct(p, min, max) {
    return typeof p === 'number' && Number.isFinite(p) && p >= min && p <= max;
  }

  function toBytes(dataViewOrArray) {
    if (!dataViewOrArray) return new Uint8Array(0);
    if (dataViewOrArray instanceof Uint8Array) return dataViewOrArray;
    if (typeof DataView !== 'undefined' && dataViewOrArray instanceof DataView) {
      return new Uint8Array(dataViewOrArray.buffer, dataViewOrArray.byteOffset, dataViewOrArray.byteLength);
    }
    if (ArrayBuffer.isView(dataViewOrArray)) {
      return new Uint8Array(dataViewOrArray.buffer, dataViewOrArray.byteOffset, dataViewOrArray.byteLength);
    }
    if (Array.isArray(dataViewOrArray)) return Uint8Array.from(dataViewOrArray);
    return new Uint8Array(0);
  }

  function u16le(b, o) {
    return b[o] | (b[o + 1] << 8);
  }

  function u16be(b, o) {
    return (b[o] << 8) | b[o + 1];
  }

  function bytesToHex(bytes, maxLen) {
    const n = Math.min(bytes.length, maxLen || 16);
    const out = [];
    for (let i = 0; i < n; i++) {
      out.push(bytes[i].toString(16).padStart(2, '0'));
    }
    return out.join(' ');
  }

  function normalizeShortUuid(uuid) {
    if (typeof uuid === 'number') return uuid & 0xffff;
    const s = String(uuid || '').toLowerCase();
    const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/.exec(s);
    if (m) return parseInt(m[1], 16);
    const m2 = /^(?:0x)?([0-9a-f]{4})$/.exec(s);
    if (m2) return parseInt(m2[1], 16);
    return null;
  }

  function isXiaomiName(name) {
    return /mi[s_-]?(scale|body)|mibfs|mibcs|xmtzc/i.test(String(name || ''));
  }

  /* =========================================================================
   * 1. Bluetooth SIG Weight Measurement (0x2A9D) + Xiaomi Mi Scale 1
   * ========================================================================= */
  function parseSigWeight(input, deviceName) {
    const b = toBytes(input);
    if (b.length < 3) return null;

    const flags = b[0];
    const raw = u16le(b, 1);

    // Detect Xiaomi Mi Scale 1 (XMTZC01HM / XMTZC04HM): 10 bytes on 0x2A9D
    // Bits: 0x01 = lb, 0x10 = jin, 0x20 = stabilized, 0x80 = weight removed
    const looksLikeXiaomiV1 =
      (b.length === 10 && (isXiaomiName(deviceName) || (flags & 0xa0) !== 0 || (flags & 0x10) !== 0));

    if (looksLikeXiaomiV1) {
      if (flags & 0x80) return null; // weight removed
      const stabilized = Boolean(flags & 0x20);
      let kg, unit;
      if (flags & 0x01) {
        kg = (raw / 100) * LB_TO_KG;
        unit = 'lb';
      } else if (flags & 0x10) {
        kg = (raw / 100) * 0.5;
        unit = 'jin';
      } else {
        kg = raw / 200;
        unit = 'kg';
      }
      if (!validWeight(kg)) return null;
      return {
        weightKg: round2(kg),
        bodyFatPct: null,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance: null,
        stabilized,
        unit,
        protocol: 'XIAOMI_V1',
      };
    }

    // Standard Bluetooth SIG Weight Measurement (0x2A9D)
    const isImperial = Boolean(flags & 0x01);
    const kg = isImperial ? (raw * 0.01) * LB_TO_KG : raw * 0.005;
    if (!validWeight(kg)) return null;

    return {
      weightKg: round2(kg),
      bodyFatPct: null,
      musclePct: null,
      muscleKg: null,
      waterPct: null,
      impedance: null,
      stabilized: true,
      unit: isImperial ? 'lb' : 'kg',
      protocol: 'SIG_WEIGHT',
    };
  }

  /* =========================================================================
   * 2. Bluetooth SIG Body Composition (0x2A9C) + Xiaomi Mi Scale 2 (MIBCS)
   * ========================================================================= */
  function parseXiaomiV2(input) {
    const b = toBytes(input);
    if (b.length < 13) return null;
    const ctrl0 = b[0];
    const ctrl1 = b[1];

    if (ctrl1 & 0x80) return null; // load removed

    const stabilized = Boolean(ctrl1 & 0x20);
    const hasImpedance = Boolean(ctrl1 & 0x02);
    const impedanceRaw = u16le(b, 9);
    const rawWeight = u16le(b, 11);

    let kg, unit;
    if (ctrl0 & 0x01) {
      kg = (rawWeight / 100) * LB_TO_KG;
      unit = 'lb';
    } else if (ctrl1 & 0x40) {
      kg = (rawWeight / 100) * 0.5;
      unit = 'jin';
    } else {
      kg = rawWeight / 200;
      unit = 'kg';
    }
    if (!validWeight(kg)) return null;

    const impedance =
      hasImpedance && impedanceRaw >= 100 && impedanceRaw <= 3000 ? impedanceRaw : null;

    return {
      weightKg: round2(kg),
      bodyFatPct: null,
      musclePct: null,
      muscleKg: null,
      waterPct: null,
      impedance,
      stabilized,
      unit,
      protocol: 'XIAOMI_V2',
    };
  }

  function parseSigBodyComposition(input, deviceName) {
    const b = toBytes(input);
    if (b.length < 4) return null;

    // Detect Xiaomi Mi Body Composition Scale 2 (13-byte frame on 0x2A9C)
    if (b.length === 13) {
      const yr = u16le(b, 2);
      const mo = b[4];
      const dy = b[5];
      const plausibleDate = (yr === 0 || (yr >= 2015 && yr <= 2099)) && mo <= 12 && dy <= 31;
      if (isXiaomiName(deviceName) || plausibleDate) {
        const xm = parseXiaomiV2(b);
        if (xm) return xm;
      }
    }

    // Standard Bluetooth SIG Body Composition Measurement (0x2A9C)
    const flags = u16le(b, 0);
    const isImperial = Boolean(flags & 0x0001);
    const massResKg = isImperial ? 0.01 * LB_TO_KG : 0.005;

    let offset = 2;
    const bfRaw = u16le(b, offset);
    offset += 2;
    const bfCandidate = round1(bfRaw * 0.1);
    const bodyFatPct = validPct(bfCandidate, 2, 75) ? bfCandidate : null;

    let musclePct = null;
    let muscleKg = null;
    let waterKg = null;
    let impedance = null;
    let weightKg = null;

    if (flags & 0x0002) offset += 7; // Timestamp
    if (flags & 0x0004) offset += 1; // User ID
    if (flags & 0x0008) offset += 2; // Basal Metabolism
    if (flags & 0x0010) {
      if (offset + 2 <= b.length) {
        const v = round1(u16le(b, offset) * 0.1);
        if (validPct(v, 10, 80)) musclePct = v;
      }
      offset += 2;
    }
    if (flags & 0x0020) {
      if (offset + 2 <= b.length) {
        const v = round2(u16le(b, offset) * massResKg);
        if (v >= 5 && v <= 150) muscleKg = v;
      }
      offset += 2;
    }
    if (flags & 0x0040) offset += 2; // Fat Free Mass
    if (flags & 0x0080) offset += 2; // Soft Lean Mass
    if (flags & 0x0100) {
      if (offset + 2 <= b.length) {
        const v = round2(u16le(b, offset) * massResKg);
        if (v >= 5 && v <= 200) waterKg = v;
      }
      offset += 2;
    }
    if (flags & 0x0200) {
      if (offset + 2 <= b.length) {
        const v = round1(u16le(b, offset) * 0.1);
        if (v >= 100 && v <= 3000) impedance = v;
      }
      offset += 2;
    }
    if (flags & 0x0400) {
      if (offset + 2 <= b.length) {
        const v = round2(u16le(b, offset) * massResKg);
        if (validWeight(v)) weightKg = v;
      }
      offset += 2;
    }

    if (weightKg === null && bodyFatPct === null && musclePct === null && muscleKg === null) {
      return null;
    }

    const waterPct =
      waterKg !== null && weightKg !== null && weightKg > 0
        ? (validPct(round1((waterKg / weightKg) * 100), 20, 85) ? round1((waterKg / weightKg) * 100) : null)
        : null;

    return {
      weightKg,
      bodyFatPct,
      musclePct,
      muscleKg,
      waterPct,
      impedance,
      stabilized: true,
      unit: isImperial ? 'lb' : 'kg',
      protocol: 'SIG_BODY_COMP',
    };
  }

  /* =========================================================================
   * 3. QN-Scale / Renpho / Fitdays / Hoffen / FitIndex (0xFFE0 -> 0xFFE1)
   * ========================================================================= */
  function parseQnRenpho(input, ctx) {
    const b = toBytes(input);
    if (b.length < 6) return null;

    // 0x12 Device info packet: carry divisor hint in ctx (not a weight frame)
    if (b[0] === 0x12 && b.length >= 11) {
      if (ctx) {
        ctx.qnDivisor = b[10] === 0x02 ? 200 : 100;
      }
      return null;
    }

    // 0x10 Weight packet: [0x10, len, proto, wHi, wLo, status, r1Hi, r1Lo, r2Hi, r2Lo, checksum]
    if (b[0] === 0x10 && b.length >= 6) {
      const raw = u16be(b, 3);
      if (raw === 0 || raw === 0xffff) return null;

      let divisor = (ctx && ctx.qnDivisor) ? ctx.qnDivisor : 100;
      let kg = raw / divisor;
      if (!validWeight(kg) && divisor === 100 && validWeight(raw / 200)) {
        kg = raw / 200;
      }
      if (!validWeight(kg)) return null;

      const status = b[5];
      const stabilized = status === 0x01 || status === 0x02;
      let impedance = null;
      if (b.length >= 8) {
        const r1 = u16be(b, 6);
        if (r1 >= 100 && r1 <= 3000) impedance = r1;
      }

      return {
        weightKg: round2(kg),
        bodyFatPct: null,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance,
        stabilized,
        unit: 'kg',
        protocol: 'QN_RENPHO',
      };
    }

    return null;
  }

  /* =========================================================================
   * 4. Chipsea / OKOK / SilverCrest / Esperanza / Medisana / Yunmai (0xFFF0)
   * ========================================================================= */
  function parseChipseaOkok(input) {
    const b = toBytes(input);
    if (b.length < 4) return null;

    // 4a. OKOK / Chipsea 0xCA frame: [0xCA, ver, len/type, wHi, wLo, status, ...]
    if (b[0] === 0xca && b.length >= 6) {
      const raw = u16be(b, 3);
      if (raw === 0 || raw === 0xffff) return null;
      let kg = raw / 100;
      if (!validWeight(kg) && validWeight(raw / 10)) kg = raw / 10;
      if (!validWeight(kg)) return null;
      const stabilized = b[5] === 0x01 || b[5] === 0x02 || Boolean(b[5] & 0x01);
      return {
        weightKg: round2(kg),
        bodyFatPct: null,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance: null,
        stabilized,
        unit: 'kg',
        protocol: 'CHIPSEA_OKOK_CA',
      };
    }

    // 4b. Chipsea / SilverCrest / Esperanza / Medisana 0xCF frame
    // Common layout: [0xCF, ..., ..., wHi, wLo, status, ...] (len >= 8)
    if (b[0] === 0xcf && b.length >= 8) {
      const rawBe = u16be(b, 3);
      const rawLe = u16le(b, 3);
      let kg = rawBe / 100;
      if (!validWeight(kg) && validWeight(rawLe / 100)) {
        kg = rawLe / 100;
      }
      if (!validWeight(kg)) return null;

      const stabilized = b[5] === 0x01 || b[5] === 0x02 || (b.length >= 10 && b[9] === 0x00 && b[5] !== 0x00);
      let bodyFatPct = null;
      if (b.length >= 10) {
        const bf = round1(u16be(b, 6) * 0.1);
        if (stabilized && validPct(bf, 3, 70) && u16be(b, 6) !== 0 && u16be(b, 6) !== 0xffff) {
          // Only trust BF if explicitly non-zero and reasonable; some scales put impedance here (>1000)
          bodyFatPct = bf;
        }
      }
      return {
        weightKg: round2(kg),
        bodyFatPct,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance: null,
        stabilized,
        unit: 'kg',
        protocol: 'CHIPSEA_OKOK_CF',
      };
    }

    // 4c. Yunmai 0x0D frame: [0x0D, 0x12/0x11, ..., state(0x01=live, 0x02=final), ...]
    if (b[0] === 0x0d && (b[1] === 0x11 || b[1] === 0x12) && b.length >= 10) {
      const state = b[3];
      if (state === 0x02 && b.length >= 15) {
        const kg = u16be(b, 13) / 100;
        if (!validWeight(kg)) return null;
        let bodyFatPct = null;
        if (b.length >= 19) {
          const bf = round1(u16be(b, 17) * 0.01);
          if (validPct(bf, 3, 70)) bodyFatPct = bf;
        }
        return {
          weightKg: round2(kg),
          bodyFatPct,
          musclePct: null,
          muscleKg: null,
          waterPct: null,
          impedance: null,
          stabilized: true,
          unit: 'kg',
          protocol: 'YUNMAI',
        };
      }
      if (state === 0x01 && b.length >= 10) {
        const kg = u16be(b, 8) / 100;
        if (!validWeight(kg)) return null;
        return {
          weightKg: round2(kg),
          bodyFatPct: null,
          musclePct: null,
          muscleKg: null,
          waterPct: null,
          impedance: null,
          stabilized: false,
          unit: 'kg',
          protocol: 'YUNMAI',
        };
      }
    }

    // 4d. Simple generic 0x02 / 0x03 frame on 0xFFF1/0xFFF4: [0x02/0x03, wHi, wLo, status]
    if ((b[0] === 0x02 || b[0] === 0x03) && b.length >= 4 && b.length <= 12) {
      const raw = u16be(b, 1);
      if (raw === 0 || raw === 0xffff) return null;
      let kg = raw / 100;
      if (!validWeight(kg) && validWeight(raw / 10)) kg = raw / 10;
      if (!validWeight(kg)) return null;
      const stabilized = b[0] === 0x03 || b[3] === 0x01 || b[3] === 0x02;
      return {
        weightKg: round2(kg),
        bodyFatPct: null,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance: null,
        stabilized,
        unit: 'kg',
        protocol: 'GENERIC_FFF0',
      };
    }

    return null;
  }

  /* =========================================================================
   * 5. Beurer / Sanitas / HealthKeep / Medisana (0xFFB0 -> 0xFFB2)
   * ========================================================================= */
  function parseBeurer(input) {
    const b = toBytes(input);
    if (b.length < 4) return null;

    // 5a. Beurer BF700 / BF710 / BF800 / Sanitas SBF70: [0xE6/0xE7, 0x58(live)/0x59(stable), wHi, wLo]
    if ((b[0] === 0xe6 || b[0] === 0xe7) && (b[1] === 0x58 || b[1] === 0x59) && b.length >= 4) {
      const kg = u16be(b, 2) * 0.05;
      if (!validWeight(kg)) return null;
      return {
        weightKg: round2(kg),
        bodyFatPct: null,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance: null,
        stabilized: b[1] === 0x59,
        unit: 'kg',
        protocol: 'BEURER_BF',
      };
    }

    // 5b. Beurer / HealthKeep / Medisana 0xAC frame: [0xAC, type, wHi, wLo, status, ...]
    if (b[0] === 0xac && b.length >= 5) {
      const raw = u16be(b, 2);
      if (raw === 0 || raw === 0xffff) return null;
      const kg = raw / 100;
      if (!validWeight(kg)) return null;
      const stabilized = b[1] === 0x03 || b[4] === 0x01 || (b.length >= 6 && (b[5] & 0x01) === 1);
      return {
        weightKg: round2(kg),
        bodyFatPct: null,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance: null,
        stabilized,
        unit: 'kg',
        protocol: 'BEURER_AC',
      };
    }

    // 5c. 0xFE frame: [0xFE, status, wHi, wLo, ...]
    if (b[0] === 0xfe && b.length >= 5) {
      const raw = u16be(b, 2);
      if (raw === 0 || raw === 0xffff) return null;
      const kg = raw / 100;
      if (!validWeight(kg)) return null;
      const stabilized = b[1] === 0x01 || b[4] === 0x01;
      return {
        weightKg: round2(kg),
        bodyFatPct: null,
        musclePct: null,
        muscleKg: null,
        waterPct: null,
        impedance: null,
        stabilized,
        unit: 'kg',
        protocol: 'BEURER_FE',
      };
    }

    return null;
  }

  /* =========================================================================
   * Universal Packet Dispatcher
   * ========================================================================= */
  function parsePacket(charUuid, input, opts) {
    const b = toBytes(input);
    if (!b.length) return null;
    const shortId = normalizeShortUuid(charUuid);
    const deviceName = opts && opts.deviceName ? opts.deviceName : '';
    const ctx = opts && opts.ctx ? opts.ctx : null;

    if (shortId === 0x2a9d) return parseSigWeight(b, deviceName);
    if (shortId === 0x2a9c) return parseSigBodyComposition(b, deviceName);
    if (shortId === 0xffe1 || shortId === 0xffe2 || shortId === 0xffe5) {
      return parseQnRenpho(b, ctx) || parseChipseaOkok(b) || parseBeurer(b);
    }
    if (shortId === 0xfff1 || shortId === 0xfff4) {
      return parseChipseaOkok(b) || parseQnRenpho(b, ctx) || parseBeurer(b);
    }
    if (shortId === 0xffb2) {
      return parseBeurer(b) || parseChipseaOkok(b);
    }

    // Fallback: try proprietary decoders in safe order for unknown characteristic UUIDs
    return parseQnRenpho(b, ctx) || parseChipseaOkok(b) || parseBeurer(b);
  }

  function parseAdvertisement(event) {
    if (!event) return null;
    const deviceName = event.device && event.device.name ? event.device.name : '';

    if (event.serviceData && typeof event.serviceData.forEach === 'function') {
      let found = null;
      event.serviceData.forEach(function (dataView, uuid) {
        if (found) return;
        const sid = normalizeShortUuid(uuid);
        if (sid === 0x181d) found = parseSigWeight(dataView, deviceName);
        else if (sid === 0x181b) found = parseSigBodyComposition(dataView, deviceName);
      });
      if (found) return found;
    }

    if (event.manufacturerData && typeof event.manufacturerData.forEach === 'function') {
      let found = null;
      event.manufacturerData.forEach(function (dataView, companyId) {
        if (found) return;
        const b = toBytes(dataView);
        // OKOK broadcast scale (companyId 0x00C0 / 0x01C0 / 0x02C0 or similar, len >= 6)
        if ((companyId === 0x00c0 || companyId === 0x01c0 || companyId === 0x02c0) && b.length >= 6) {
          const raw = u16be(b, 0);
          const kg = raw / 100;
          if (validWeight(kg)) {
            found = {
              weightKg: round2(kg),
              bodyFatPct: null,
              musclePct: null,
              muscleKg: null,
              waterPct: null,
              impedance: null,
              stabilized: Boolean(b[2] & 0x01),
              unit: 'kg',
              protocol: 'ADV_OKOK',
            };
          }
        }
      });
      if (found) return found;
    }

    return null;
  }

  /* =========================================================================
   * Live Web Bluetooth Session Controller
   * ========================================================================= */
  function isSupported() {
    return typeof navigator !== 'undefined' && Boolean(navigator.bluetooth && typeof navigator.bluetooth.requestDevice === 'function');
  }

  function createController(callbacks) {
    const cb = callbacks || {};
    let device = null;
    let server = null;
    let activeChars = [];
    let advAbort = null;
    let ctx = { qnDivisor: 100 };
    let stableBuf = [];
    let unknownSamples = [];
    let lastReading = null;
    let connected = false;

    function emitState(state, extra) {
      if (typeof cb.onState === 'function') cb.onState(state, extra || {});
    }

    function emitReading(reading) {
      // Merge partial readings (e.g. SIG Weight on 0x2A9D + Body Comp on 0x2A9C)
      const merged = Object.assign(
        {
          weightKg: lastReading ? lastReading.weightKg : null,
          bodyFatPct: lastReading ? lastReading.bodyFatPct : null,
          musclePct: lastReading ? lastReading.musclePct : null,
          muscleKg: lastReading ? lastReading.muscleKg : null,
          waterPct: lastReading ? lastReading.waterPct : null,
          impedance: lastReading ? lastReading.impedance : null,
          stabilized: false,
          unit: 'kg',
          protocol: '',
        },
        reading
      );
      if (reading.weightKg === null && lastReading) merged.weightKg = lastReading.weightKg;
      if (reading.bodyFatPct === null && lastReading) merged.bodyFatPct = lastReading.bodyFatPct;
      if (reading.musclePct === null && lastReading) merged.musclePct = lastReading.musclePct;
      if (reading.muscleKg === null && lastReading) merged.muscleKg = lastReading.muscleKg;
      if (reading.waterPct === null && lastReading) merged.waterPct = lastReading.waterPct;
      if (reading.impedance === null && lastReading) merged.impedance = lastReading.impedance;

      // Auto-stabilize fallback: 3 consecutive readings within +-0.05 kg over >= 1.0s
      if (!merged.stabilized && merged.weightKg !== null) {
        const now = Date.now();
        stableBuf.push({ w: merged.weightKg, t: now });
        if (stableBuf.length > 6) stableBuf.shift();
        if (stableBuf.length >= 3) {
          const tail = stableBuf.slice(-3);
          const span = Math.max(...tail.map((x) => x.w)) - Math.min(...tail.map((x) => x.w));
          const dt = tail[tail.length - 1].t - tail[0].t;
          if (span <= 0.05 && dt >= 1000) {
            merged.stabilized = true;
          }
        }
      } else if (merged.stabilized) {
        stableBuf = [];
      }

      lastReading = merged;
      if (typeof cb.onReading === 'function') cb.onReading(merged);
    }

    function cleanupListeners() {
      for (const item of activeChars) {
        try {
          item.ch.removeEventListener('characteristicvaluechanged', item.handler);
          if (typeof item.ch.stopNotifications === 'function') {
            item.ch.stopNotifications().catch(function () {});
          }
        } catch (e) {}
      }
      activeChars = [];
      if (advAbort) {
        try { advAbort.abort(); } catch (e) {}
        advAbort = null;
      }
    }

    function onDisconnected() {
      connected = false;
      cleanupListeners();
      emitState('disconnected', {
        deviceName: device ? (device.name || 'Waga Bluetooth') : '',
        lastReading,
      });
    }

    async function disconnect() {
      cleanupListeners();
      connected = false;
      if (device) {
        try { device.removeEventListener('gattserverdisconnected', onDisconnected); } catch (e) {}
        try {
          if (device.gatt && device.gatt.connected) device.gatt.disconnect();
        } catch (e) {}
      }
      device = null;
      server = null;
      stableBuf = [];
      unknownSamples = [];
      emitState('idle', {});
    }

    async function connect() {
      if (!isSupported()) {
        emitState('unsupported', {});
        return;
      }
      await disconnect();
      lastReading = null;
      ctx = { qnDivisor: 100 };
      stableBuf = [];
      unknownSamples = [];
      emitState('connecting', {});

      try {
        device = await navigator.bluetooth.requestDevice({
          acceptAllDevices: true,
          optionalServices: OPTIONAL_SERVICES,
        });
      } catch (err) {
        // User cancelled picker or permission denied
        if (err && (err.name === 'NotFoundError' || err.name === 'AbortError')) {
          emitState('idle', {});
        } else {
          emitState('error', { message: 'Nie udało się wybrać urządzenia Bluetooth.' });
        }
        return;
      }

      const devName = device.name || 'Waga Bluetooth';
      device.addEventListener('gattserverdisconnected', onDisconnected);
      emitState('connecting', { deviceName: devName });

      // Optional: listen for BLE advertisements if browser supports watchAdvertisements()
      if (typeof device.watchAdvertisements === 'function') {
        try {
          advAbort = typeof AbortController !== 'undefined' ? new AbortController() : null;
          device.addEventListener('advertisementreceived', function (ev) {
            const parsed = parseAdvertisement(ev);
            if (parsed) emitReading(parsed);
          });
          device.watchAdvertisements(advAbort ? { signal: advAbort.signal } : undefined).catch(function () {});
        } catch (e) {}
      }

      let services = [];
      try {
        if (device.gatt) {
          server = await device.gatt.connect();
          connected = true;
          services = await server.getPrimaryServices();
        }
      } catch (err) {
        // Some broadcast-only scales refuse GATT connect; if watchAdvertisements is active, keep listening
        if (advAbort) {
          emitState('connected', { deviceName: devName, subscribedCount: 0, advOnly: true });
          return;
        }
        emitState('error', {
          deviceName: devName,
          message: 'Nie udało się połączyć z „' + devName + '”. Stań na wadze, aby ją wybudzić, i spróbuj ponownie.',
        });
        return;
      }

      let subscribedCount = 0;
      const discoveredServices = [];

      for (const svc of services) {
        discoveredServices.push(svc.uuid);
        let chars = [];
        try {
          chars = await svc.getCharacteristics();
        } catch (e) {
          continue;
        }

        // Optional QN-Scale init: if 0xFFE3 is writable on 0xFFE0, send kg unit command
        const svcShort = normalizeShortUuid(svc.uuid);
        for (const ch of chars) {
          const chShort = normalizeShortUuid(ch.uuid);
          const props = ch.properties || {};

          if (svcShort === 0xffe0 && chShort === 0xffe3 && (props.write || props.writeWithoutResponse)) {
            try {
              // Standard QN-Scale config frame: set unit to kg (0x01)
              const qnInit = new Uint8Array([0x13, 0x09, 0x15, 0x01, 0x10, 0x00, 0x00, 0x00, 0x42]);
              if (props.writeWithoutResponse && typeof ch.writeValueWithoutResponse === 'function') {
                await ch.writeValueWithoutResponse(qnInit);
              } else if (typeof ch.writeValue === 'function') {
                await ch.writeValue(qnInit);
              }
            } catch (e) {}
          }

          if (props.notify || props.indicate) {
            try {
              const handler = function (ev) {
                const val = ev && ev.target ? ev.target.value : null;
                if (!val) return;
                const parsed = parsePacket(ch.uuid, val, { deviceName: devName, ctx });
                if (parsed) {
                  emitReading(parsed);
                } else if (!lastReading) {
                  const rawBytes = toBytes(val);
                  if (rawBytes.length >= 2 && unknownSamples.length < 3) {
                    unknownSamples.push({
                      serviceUuid: svc.uuid,
                      charUuid: ch.uuid,
                      hex: bytesToHex(rawBytes, 14),
                    });
                    emitState('unknown_protocol', {
                      deviceName: devName,
                      serviceUuid: svc.uuid,
                      charUuid: ch.uuid,
                      hex: bytesToHex(rawBytes, 14),
                    });
                  }
                }
              };
              ch.addEventListener('characteristicvaluechanged', handler);
              await ch.startNotifications();
              activeChars.push({ ch, handler });
              subscribedCount++;
            } catch (e) {}
          }
        }
      }

      if (subscribedCount === 0 && !advAbort) {
        emitState('unknown_protocol', {
          deviceName: devName,
          serviceUuid: discoveredServices[0] || 'brak',
          charUuid: 'brak',
          hex: '',
        });
        return;
      }

      emitState('connected', {
        deviceName: devName,
        subscribedCount,
        services: discoveredServices,
      });
    }

    return {
      connect,
      disconnect,
      getLastReading: function () { return lastReading; },
      isConnected: function () { return connected; },
    };
  }

  return {
    OPTIONAL_SERVICES,
    isSupported,
    createController,
    parsePacket,
    parseSigWeight,
    parseSigBodyComposition,
    parseXiaomiV2,
    parseQnRenpho,
    parseChipseaOkok,
    parseBeurer,
    parseAdvertisement,
    normalizeShortUuid,
  };
});
