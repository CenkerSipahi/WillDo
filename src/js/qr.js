/*
 * WillDo — Zero-Dependency Offline QR Code Encoder (ISO/IEC 18004 Byte Mode,
 * Versions 1–12, ECC Level L) + Camera Scanner (BarcodeDetector).
 */

const SVG_NS = 'http://www.w3.org/2000/svg';
const QUIET_ZONE = 4;

// ECC Level L block definitions for Versions 1..12 (ISO/IEC 18004 Table 9)
// Each entry: [version, eccCodewordsPerBlock, group1Blocks, group1Data, group2Blocks, group2Data]
const VERSION_BLOCKS_L = [
  null,
  [1, 7, 1, 19, 0, 0],
  [2, 10, 1, 34, 0, 0],
  [3, 15, 1, 55, 0, 0],
  [4, 20, 1, 80, 0, 0],
  [5, 26, 1, 108, 0, 0],
  [6, 18, 2, 68, 0, 0],
  [7, 20, 2, 78, 0, 0],
  [8, 24, 2, 97, 0, 0],
  [9, 30, 2, 116, 0, 0],
  [10, 18, 2, 68, 2, 69],
  [11, 20, 4, 81, 0, 0],
  [12, 24, 2, 92, 2, 93],
];

// Alignment pattern center coordinates for Versions 1..12 (ISO/IEC 18004 Table E.1)
const ALIGNMENT_CENTERS = [
  null,
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
];

// GF(256) lookup tables using primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D)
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
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, eccLen) {
  const gen = rsGeneratorPoly(eccLen);
  const rem = new Uint8Array(eccLen);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[eccLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < eccLen; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function chooseVersion(byteLength) {
  for (let v = 1; v < VERSION_BLOCKS_L.length; v += 1) {
    const [, , g1b, g1d, g2b, g2d] = VERSION_BLOCKS_L[v];
    const totalDataBytes = g1b * g1d + g2b * g2d;
    const countBits = v <= 9 ? 8 : 16;
    const headerBits = 4 + countBits;
    const availableBytes = Math.floor((totalDataBytes * 8 - headerBits) / 8);
    if (byteLength <= availableBytes) return v;
  }
  throw new Error('QR verisi çok uzun (en fazla 367 bayt desteklenir).');
}

function pushBits(bits, value, count) {
  for (let i = count - 1; i >= 0; i -= 1) {
    bits.push((value >>> i) & 1);
  }
}

function buildCodewords(bytes, version) {
  const [, eccLen, g1b, g1d, g2b, g2d] = VERSION_BLOCKS_L[version];
  const totalDataBytes = g1b * g1d + g2b * g2d;
  const countBits = version <= 9 ? 8 : 16;

  // 1) Bit stream: mode (0100) + byte length + UTF-8 bytes
  const bits = [];
  pushBits(bits, 0b0100, 4);
  pushBits(bits, bytes.length, countBits);
  for (let i = 0; i < bytes.length; i += 1) {
    pushBits(bits, bytes[i], 8);
  }

  // Terminator (up to 4 zero bits)
  const maxBits = totalDataBytes * 8;
  const terminatorLen = Math.min(4, maxBits - bits.length);
  for (let i = 0; i < terminatorLen; i += 1) bits.push(0);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  // Pack bytes
  const data = new Uint8Array(totalDataBytes);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bits[i + b];
    }
    data[byteIdx] = val;
    byteIdx += 1;
  }

  // Alternating pad codewords (0xEC, 0x11)
  let padToggle = true;
  while (byteIdx < totalDataBytes) {
    data[byteIdx] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
    byteIdx += 1;
  }

  // 2) Split into RS blocks and compute ECC codewords
  const dataBlocks = [];
  const eccBlocks = [];
  let offset = 0;
  for (let i = 0; i < g1b; i += 1) {
    const blk = data.subarray(offset, offset + g1d);
    dataBlocks.push(blk);
    eccBlocks.push(rsRemainder(blk, eccLen));
    offset += g1d;
  }
  for (let i = 0; i < g2b; i += 1) {
    const blk = data.subarray(offset, offset + g2d);
    dataBlocks.push(blk);
    eccBlocks.push(rsRemainder(blk, eccLen));
    offset += g2d;
  }

  // 3) Interleave data codewords, then ECC codewords
  const interleaved = [];
  const maxDataLen = Math.max(g1d, g2d);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const blk of dataBlocks) {
      if (col < blk.length) interleaved.push(blk[col]);
    }
  }
  for (let col = 0; col < eccLen; col += 1) {
    for (const ecc of eccBlocks) {
      interleaved.push(ecc[col]);
    }
  }
  return interleaved;
}

function createSymbolBase(version) {
  const size = 17 + 4 * version;
  const grid = Array.from({ length: size }, () => new Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

  const setFixed = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    grid[r][c] = Boolean(dark);
    reserved[r][c] = true;
  };

  // Finder patterns (7x7) + 1-module white separator
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inSeparator = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        if (inSeparator) {
          setFixed(r, c, false);
          continue;
        }
        const onOuter = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCenter = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFixed(r, c, onOuter || inCenter);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i <= size - 9; i += 1) {
    const dark = i % 2 === 0;
    setFixed(6, i, dark);
    setFixed(i, 6, dark);
  }

  // Alignment patterns (5x5), skipping the 3 corners overlapping finder patterns
  const centers = ALIGNMENT_CENTERS[version];
  for (let i = 0; i < centers.length; i += 1) {
    for (let j = 0; j < centers.length; j += 1) {
      const cr = centers[i];
      const cc = centers[j];
      const isTopLeft = i === 0 && j === 0;
      const isTopRight = i === 0 && j === centers.length - 1;
      const isBottomLeft = i === centers.length - 1 && j === 0;
      if (isTopLeft || isTopRight || isBottomLeft) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFixed(cr + dr, cc + dc, dist === 0 || dist === 2);
        }
      }
    }
  }

  // Dark module
  setFixed(4 * version + 9, 8, true);

  // Reserve format info strips
  for (let i = 0; i < 9; i += 1) {
    if (i !== 6) {
      reserved[8][i] = true;
      reserved[i][8] = true;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    reserved[8][size - 1 - i] = true;
  }
  for (let i = 0; i < 7; i += 1) {
    reserved[size - 1 - i][8] = true;
  }

  // Reserve version info blocks for V7+
  if (version >= 7) {
    for (let i = 0; i < 6; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        reserved[size - 11 + j][i] = true;
        reserved[i][size - 11 + j] = true;
      }
    }
  }

  return { size, grid, reserved };
}

function placeDataBits(grid, reserved, size, codewords) {
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let goingUp = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // skip vertical timing pattern column
    for (let step = 0; step < size; step += 1) {
      const r = goingUp ? size - 1 - step : step;
      for (let colOff = 0; colOff < 2; colOff += 1) {
        const c = right - colOff;
        if (reserved[r][c]) continue;
        let bit = false;
        if (bitIdx < totalBits) {
          const byte = codewords[bitIdx >>> 3];
          bit = ((byte >>> (7 - (bitIdx & 7))) & 1) === 1;
          bitIdx += 1;
        }
        grid[r][c] = bit;
      }
    }
    goingUp = !goingUp;
  }
}

function maskCondition(maskId, r, c) {
  switch (maskId) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function bchRemainder(value, degree, poly) {
  let rem = value << degree;
  const polyBit = 1 << degree;
  for (let i = 31; i >= degree; i -= 1) {
    if (rem & (1 << i)) {
      rem ^= poly << (i - degree);
    }
  }
  return (value << degree) | (rem & (polyBit - 1));
}

function writeFormatInfo(grid, size, maskId) {
  // ECC Level L indicator is 0b01
  const data = (0b01 << 3) | (maskId & 7);
  const format = bchRemainder(data, 10, 0x537) ^ 0x5412;

  const bit = (pos) => ((format >>> pos) & 1) === 1;

  // Copy 1 (top-left)
  for (let i = 0; i <= 5; i += 1) grid[8][i] = bit(14 - i);
  grid[8][7] = bit(8);
  grid[8][8] = bit(7);
  grid[7][8] = bit(6);
  for (let i = 0; i <= 5; i += 1) grid[5 - i][8] = bit(5 - i);

  // Copy 2 (bottom-left vertical + top-right horizontal)
  for (let i = 0; i < 7; i += 1) grid[size - 1 - i][8] = bit(14 - i);
  for (let i = 0; i < 8; i += 1) grid[8][size - 8 + i] = bit(7 - i);
}

function writeVersionInfo(grid, size, version) {
  if (version < 7) return;
  const info = bchRemainder(version, 12, 0x1f25);
  for (let i = 0; i < 18; i += 1) {
    const dark = ((info >>> i) & 1) === 1;
    const row = Math.floor(i / 3);
    const col = size - 11 + (i % 3);
    grid[row][col] = dark;
    grid[col][row] = dark;
  }
}

function computePenalty(grid, size) {
  let score = 0;

  // Rule 1: Runs of >= 5 identical modules in rows and columns
  const checkRuns = (getCell) => {
    for (let i = 0; i < size; i += 1) {
      let runVal = getCell(i, 0);
      let runLen = 1;
      for (let j = 1; j < size; j += 1) {
        const val = getCell(i, j);
        if (val === runVal) {
          runLen += 1;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runVal = val;
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
  };
  checkRuns((r, c) => grid[r][c]);
  checkRuns((c, r) => grid[r][c]);

  // Rule 2: 2x2 blocks of identical color
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = grid[r][c];
      if (v === grid[r][c + 1] && v === grid[r + 1][c] && v === grid[r + 1][c + 1]) {
        score += 3;
      }
    }
  }

  // Rule 3: Finder-like 1:1:3:1:1 patterns with 4 light modules on either side
  const pA = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const pB = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const matchPattern = (getCell, i, start, pat) => {
    for (let k = 0; k < 11; k += 1) {
      if ((getCell(i, start + k) ? 1 : 0) !== pat[k]) return false;
    }
    return true;
  };
  for (let i = 0; i < size; i += 1) {
    for (let s = 0; s <= size - 11; s += 1) {
      if (matchPattern((r, c) => grid[r][c], i, s, pA) || matchPattern((r, c) => grid[r][c], i, s, pB)) {
        score += 40;
      }
      if (matchPattern((c, r) => grid[r][c], i, s, pA) || matchPattern((c, r) => grid[r][c], i, s, pB)) {
        score += 40;
      }
    }
  }

  // Rule 4: Balance of dark modules
  let darkCount = 0;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (grid[r][c]) darkCount += 1;
    }
  }
  const total = size * size;
  const pct = (darkCount * 100) / total;
  const prevMult = Math.floor(pct / 5) * 5;
  const nextMult = Math.ceil(pct / 5) * 5;
  score += Math.min(Math.abs(prevMult - 50) / 5, Math.abs(nextMult - 50) / 5) * 10;

  return score;
}

/**
 * Encodes a UTF-8 string into a standards-compliant QR Code matrix (Byte Mode,
 * Versions 1–12, ECC Level L) including a 4-module quiet zone border.
 * @param {string} text
 * @returns {{ version: number, symbolSize: number, quietZone: number, mask: number, size: number, modules: boolean[][] }}
 */
export function encodeQrMatrix(text) {
  if (typeof text !== 'string') {
    throw new TypeError('QR metni string olmalıdır.');
  }
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const { size: symbolSize, grid: baseGrid, reserved } = createSymbolBase(version);

  placeDataBits(baseGrid, reserved, symbolSize, codewords);

  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestGrid = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = baseGrid.map((row) => row.slice());
    for (let r = 0; r < symbolSize; r += 1) {
      for (let c = 0; c < symbolSize; c += 1) {
        if (!reserved[r][c] && maskCondition(mask, r, c)) {
          candidate[r][c] = !candidate[r][c];
        }
      }
    }
    writeFormatInfo(candidate, symbolSize, mask);
    writeVersionInfo(candidate, symbolSize, version);
    const penalty = computePenalty(candidate, symbolSize);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestGrid = candidate;
    }
  }

  const size = symbolSize + QUIET_ZONE * 2;
  const modules = Array.from({ length: size }, (_, r) => {
    const row = new Array(size).fill(false);
    const sr = r - QUIET_ZONE;
    if (sr >= 0 && sr < symbolSize) {
      for (let c = 0; c < symbolSize; c += 1) {
        row[c + QUIET_ZONE] = bestGrid[sr][c];
      }
    }
    return row;
  });

  return {
    version,
    symbolSize,
    quietZone: QUIET_ZONE,
    mask: bestMask,
    size,
    modules,
  };
}

/**
 * Renders a QR code SVG element with forced crisp black-on-white contrast so
 * mobile cameras scan reliably in both Light Mode and Dark Mode.
 * @param {string} text
 * @param {number} [pixelSize=220]
 * @returns {SVGSVGElement}
 */
export function renderQrSvg(text, pixelSize = 220) {
  const { size, modules } = encodeQrMatrix(text);
  const safePx = Math.max(88, Math.round(Number(pixelSize) || 220));

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('xmlns', SVG_NS);
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('width', String(safePx));
  svg.setAttribute('height', String(safePx));
  svg.setAttribute('shape-rendering', 'crispEdges');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Senkronizasyon QR kodu');
  svg.setAttribute('class', 'qr-svg');

  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('x', '0');
  bg.setAttribute('y', '0');
  bg.setAttribute('width', String(size));
  bg.setAttribute('height', String(size));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);

  let d = '';
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (modules[r][c]) {
        d += `M${c},${r}h1v1h-1z`;
      }
    }
  }

  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#000000');
  svg.appendChild(path);

  return svg;
}

/**
 * Returns true if native BarcodeDetector QR scanning and camera access exist.
 */
export function isQrScannerSupported() {
  return (
    typeof window !== 'undefined' &&
    'BarcodeDetector' in window &&
    Boolean(navigator?.mediaDevices?.getUserMedia)
  );
}

function mapCameraError(err) {
  const name = err?.name || '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Kamera izni verilmedi. Tarayıcı veya cihaz ayarlarından izin verin.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'Kullanılabilir bir kamera bulunamadı.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Kamera başka bir uygulama tarafından kullanılıyor.';
  }
  return 'Kamera QR tarayıcısı başlatılamadı.';
}

/**
 * Starts live QR camera scanning onto a `<video>` element and returns `{ stop() }`.
 * All media tracks and animation frames are guaranteed to be cleaned up on decode or stop().
 * @param {{ videoEl: HTMLVideoElement, onDecoded?: (value: string) => void, onError?: (message: string) => void }} options
 */
export function startQrScanner({ videoEl, onDecoded, onError } = {}) {
  let stopped = false;
  let stream = null;
  let rafId = 0;
  let detecting = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore track teardown errors
        }
      }
      stream = null;
    }
    if (videoEl) {
      try {
        videoEl.pause();
      } catch {
        // ignore
      }
      videoEl.srcObject = null;
    }
  };

  if (!isQrScannerSupported()) {
    onError?.('Bu cihazda kamera ile QR tarama desteklenmiyor.');
    return { stop };
  }

  if (!videoEl) {
    onError?.('QR tarayıcı video öğesi bulunamadı.');
    return { stop };
  }

  let detector;
  try {
    detector = new window.BarcodeDetector({ formats: ['qr_code'] });
  } catch {
    onError?.('QR algılayıcı başlatılamadı.');
    return { stop };
  }

  const scanLoop = () => {
    if (stopped) return;
    if (!detecting && videoEl.readyState >= 2) {
      detecting = true;
      detector
        .detect(videoEl)
        .then((barcodes) => {
          if (stopped) return;
          const hit = Array.isArray(barcodes)
            ? barcodes.find((b) => typeof b?.rawValue === 'string' && b.rawValue.trim())
            : null;
          if (hit) {
            const value = hit.rawValue.trim();
            stop();
            onDecoded?.(value);
          }
        })
        .catch(() => {
          // Transient frame detection failures are safe to ignore while streaming
        })
        .finally(() => {
          detecting = false;
        });
    }
    if (!stopped) {
      rafId = requestAnimationFrame(scanLoop);
    }
  };

  navigator.mediaDevices
    .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
    .then(async (mediaStream) => {
      if (stopped) {
        for (const track of mediaStream.getTracks()) {
          try {
            track.stop();
          } catch {
            // ignore
          }
        }
        return;
      }
      stream = mediaStream;
      videoEl.setAttribute('playsinline', '');
      videoEl.muted = true;
      videoEl.srcObject = stream;
      try {
        await videoEl.play();
      } catch {
        // Some WebViews autoplay on metadata load
      }
      if (!stopped) {
        rafId = requestAnimationFrame(scanLoop);
      }
    })
    .catch((err) => {
      stop();
      onError?.(mapCameraError(err));
    });

  return { stop };
}
