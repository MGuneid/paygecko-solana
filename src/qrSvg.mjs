/**
 * Pure-JS ISO/IEC 18004 QR Code encoder (Byte mode, Error Correction Level M, Versions 1-12).
 * Zero external dependencies. Designed for self-contained Solana Pay SVG QR rendering.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(dataBytes, eccLen) {
  const gen = rsGeneratorPoly(eccLen);
  const res = new Uint8Array(dataBytes.length + eccLen);
  res.set(dataBytes, 0);
  for (let i = 0; i < dataBytes.length; i += 1) {
    const coef = res[i];
    if (coef === 0) continue;
    for (let j = 1; j < gen.length; j += 1) {
      res[i + j] ^= gfMul(gen[j], coef);
    }
  }
  return res.slice(dataBytes.length);
}

// Versions 1..12, Error Correction Level M (format indicator 0b00)
const VERSION_SPECS = [
  null,
  { totalData: 16, eccPerBlock: 10, groups: [[1, 16]], align: [] },
  { totalData: 28, eccPerBlock: 16, groups: [[1, 28]], align: [6, 18] },
  { totalData: 44, eccPerBlock: 26, groups: [[1, 44]], align: [6, 22] },
  { totalData: 64, eccPerBlock: 18, groups: [[2, 32]], align: [6, 26] },
  { totalData: 86, eccPerBlock: 24, groups: [[2, 43]], align: [6, 30] },
  { totalData: 108, eccPerBlock: 16, groups: [[4, 27]], align: [6, 34] },
  { totalData: 124, eccPerBlock: 18, groups: [[4, 31]], align: [6, 22, 38] },
  { totalData: 154, eccPerBlock: 22, groups: [[2, 38], [2, 39]], align: [6, 24, 42] },
  { totalData: 182, eccPerBlock: 22, groups: [[3, 36], [2, 37]], align: [6, 26, 46] },
  { totalData: 216, eccPerBlock: 26, groups: [[4, 43], [1, 44]], align: [6, 28, 50] },
  { totalData: 254, eccPerBlock: 30, groups: [[1, 50], [4, 51]], align: [6, 30, 54] },
  { totalData: 290, eccPerBlock: 22, groups: [[6, 36], [2, 37]], align: [6, 32, 58] },
];

// Remainder bits after interleaving all codewords per version 1..12
const REMAINDER_BITS = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0, 0, 0];

function selectVersion(byteLength) {
  for (let ver = 1; ver < VERSION_SPECS.length; ver += 1) {
    const spec = VERSION_SPECS[ver];
    const countBits = ver <= 9 ? 8 : 16;
    const availableBits = spec.totalData * 8;
    const neededBits = 4 + countBits + byteLength * 8;
    if (neededBits <= availableBits) {
      return ver;
    }
  }
  throw new RangeError(`Payload length ${byteLength} exceeds Version 12 Level-M QR capacity (287 bytes).`);
}

function encodeDataCodewords(bytes, version) {
  const spec = VERSION_SPECS[version];
  const countBits = version <= 9 ? 8 : 16;
  const maxBits = spec.totalData * 8;
  const bits = [];

  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode 0100 = Byte mode
  pushBits(0b0100, 4);
  pushBits(bytes.length, countBits);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const terminatorLen = Math.min(4, maxBits - bits.length);
  pushBits(0, terminatorLen);

  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byteVal = 0;
    for (let b = 0; b < 8; b += 1) {
      byteVal = (byteVal << 1) | bits[i + b];
    }
    out.push(byteVal);
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (out.length < spec.totalData) {
    out.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  return Uint8Array.from(out);
}

function buildFinalBitStream(dataBytes, version) {
  const spec = VERSION_SPECS[version];
  const dataBlocks = [];
  const eccBlocks = [];
  let offset = 0;

  for (const [count, dataLen] of spec.groups) {
    for (let i = 0; i < count; i += 1) {
      const slice = dataBytes.slice(offset, offset + dataLen);
      offset += dataLen;
      dataBlocks.push(slice);
      eccBlocks.push(rsRemainder(slice, spec.eccPerBlock));
    }
  }

  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  const interleaved = [];

  for (let i = 0; i < maxDataLen; i += 1) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.eccPerBlock; i += 1) {
    for (const blk of eccBlocks) {
      interleaved.push(blk[i]);
    }
  }

  const stream = [];
  for (const byteVal of interleaved) {
    for (let bit = 7; bit >= 0; bit -= 1) {
      stream.push((byteVal >>> bit) & 1);
    }
  }
  for (let r = 0; r < REMAINDER_BITS[version]; r += 1) {
    stream.push(0);
  }
  return stream;
}

function computeFormatBits(maskPattern) {
  // Error correction Level M = 0b00
  const data = (0b00 << 3) | (maskPattern & 0b111);
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function computeVersionBits(version) {
  let rem = version << 12;
  const gen = 0b1111100100101;
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function createBaseMatrix(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isDark =
          inBox &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, isDark ? 1 : 0);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    const bit = i % 2 === 0 ? 1 : 0;
    setFunc(6, i, bit);
    setFunc(i, 6, bit);
  }

  // Alignment patterns
  const align = VERSION_SPECS[version].align;
  for (const rCenter of align) {
    for (const cCenter of align) {
      const overlapsTopLeft = rCenter <= 8 && cCenter <= 8;
      const overlapsTopRight = rCenter <= 8 && cCenter >= size - 9;
      const overlapsBottomLeft = rCenter >= size - 9 && cCenter <= 8;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(rCenter + dr, cCenter + dc, dist === 0 || dist === 2 ? 1 : 0);
        }
      }
    }
  }

  // Reserve format info zones + dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunc(8, i, 0);
      setFunc(i, 8, 0);
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    setFunc(8, i, 0);
    setFunc(i, 8, 0);
  }
  setFunc(size - 8, 8, 1);

  // Version information for >= 7
  if (version >= 7) {
    const verBits = computeVersionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const bit = (verBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = i % 3;
      setFunc(size - 11 + b, a, bit);
      setFunc(a, size - 11 + b, bit);
    }
  }

  return { size, modules, isFunc };
}

function applyFormatBits(modules, size, maskPattern) {
  const fmt = computeFormatBits(maskPattern);
  const bit = (pos) => (fmt >>> pos) & 1; // pos 14 = MSB, pos 0 = LSB

  // Copy 1: around top-left finder (MSB at (8,0) -> LSB at (0,8))
  modules[8][0] = bit(14);
  modules[8][1] = bit(13);
  modules[8][2] = bit(12);
  modules[8][3] = bit(11);
  modules[8][4] = bit(10);
  modules[8][5] = bit(9);
  modules[8][7] = bit(8);
  modules[8][8] = bit(7);
  modules[7][8] = bit(6);
  modules[5][8] = bit(5);
  modules[4][8] = bit(4);
  modules[3][8] = bit(3);
  modules[2][8] = bit(2);
  modules[1][8] = bit(1);
  modules[0][8] = bit(0);

  // Copy 2: bottom-left col 8 (bits 14..8) + top-right row 8 (bits 7..0)
  for (let i = 0; i < 7; i += 1) {
    modules[size - 1 - i][8] = bit(14 - i);
  }
  for (let i = 0; i < 8; i += 1) {
    modules[8][size - 8 + i] = bit(7 - i);
  }
}

function maskCondition(maskPattern, r, c) {
  switch (maskPattern) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function penaltyScore(modules, size) {
  let penalty = 0;

  // Rule 1: 5+ adjacent same-color modules in row/col
  for (let r = 0; r < size; r += 1) {
    let runColor = -1;
    let runLen = 0;
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = modules[r][c];
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c += 1) {
    let runColor = -1;
    let runLen = 0;
    for (let r = 0; r < size; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = modules[r][c];
        runLen = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns
  const matchPattern = (arr, start) => {
    const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    let ok1 = true;
    let ok2 = true;
    for (let k = 0; k < 11; k += 1) {
      if (arr[start + k] !== p1[k]) ok1 = false;
      if (arr[start + k] !== p2[k]) ok2 = false;
    }
    return ok1 || ok2;
  };
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c <= size - 11; c += 1) {
      if (matchPattern(modules[r], c)) penalty += 40;
    }
  }
  for (let c = 0; c < size; c += 1) {
    const col = new Uint8Array(size);
    for (let r = 0; r < size; r += 1) col[r] = modules[r][c];
    for (let r = 0; r <= size - 11; r += 1) {
      if (matchPattern(col, r)) penalty += 40;
    }
  }

  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      dark += modules[r][c];
    }
  }
  const pct = (dark * 100) / (size * size);
  const k = Math.floor(Math.abs(pct - 50) / 5);
  penalty += k * 10;

  return penalty;
}

export function encodeQrMatrix(text) {
  if (typeof text !== 'string' || !text.length) {
    throw new TypeError('QR payload must be a non-empty string.');
  }
  const bytes = new TextEncoder().encode(text);
  const version = selectVersion(bytes.length);
  const dataCodewords = encodeDataCodewords(bytes, version);
  const bits = buildFinalBitStream(dataCodewords, version);
  const { size, modules: baseModules, isFunc } = createBaseMatrix(version);

  // Place data bits in upward/downward zigzag
  let bitIdx = 0;
  let upward = true;
  for (let rightCol = size - 1; rightCol >= 1; rightCol -= 2) {
    if (rightCol === 6) rightCol -= 1;
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step;
      for (const c of [rightCol, rightCol - 1]) {
        if (isFunc[r][c]) continue;
        baseModules[r][c] = bitIdx < bits.length ? bits[bitIdx] : 0;
        bitIdx += 1;
      }
    }
    upward = !upward;
  }

  let bestPenalty = Infinity;
  let bestMatrix = null;
  let bestMask = 0;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = baseModules.map((row) => Uint8Array.from(row));
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunc[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    applyFormatBits(candidate, size, mask);
    const p = penaltyScore(candidate, size);
    if (p < bestPenalty) {
      bestPenalty = p;
      bestMatrix = candidate;
      bestMask = mask;
    }
  }

  return {
    version,
    size,
    mask: bestMask,
    modules: bestMatrix,
  };
}

export function renderQrSvg(text, { size = 220, margin = 3, darkColor = '#0f172a', lightColor = '#ffffff' } = {}) {
  const { size: dim, modules, version } = encodeQrMatrix(text);
  const viewDim = dim + margin * 2;
  let pathData = '';
  for (let r = 0; r < dim; r += 1) {
    for (let c = 0; c < dim; c += 1) {
      if (modules[r][c]) {
        pathData += `M${c + margin},${r + margin}h1v1h-1z`;
      }
    }
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewDim} ${viewDim}" width="${size}" height="${size}" role="img" aria-label="Solana Pay QR Code (v${version})">`,
    `<rect width="${viewDim}" height="${viewDim}" fill="${lightColor}" rx="2"/>`,
    `<path d="${pathData}" fill="${darkColor}"/>`,
    '</svg>',
  ].join('');
}
