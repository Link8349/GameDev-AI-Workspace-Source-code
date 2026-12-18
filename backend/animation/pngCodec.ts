import crypto from 'node:crypto';
import zlib from 'node:zlib';

export interface DecodedPngImage {
  width: number;
  height: number;
  colorType: number;
  bitDepth: number;
  hasAlpha: boolean;
  rgba: Uint8Array;
}

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export interface FramePixelMetrics {
  width: number;
  height: number;
  totalPixels: number;
  opaquePixels: number;
  transparentPixels: number;
  borderTransparentRatio: number;
  bbox: {
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
    width: number;
    height: number;
  } | null;
  bottomAnchorY: number | null;
  centroidX: number | null;
  centroidY: number | null;
  silhouette32x32: Uint8Array;
  sampledOpaqueColors: RgbColor[];
}

export type FixtureVisualScenario =
  | 'compliant'
  | 'palette_deviation'
  | 'silhouette_deviation'
  | 'frame_alignment_drift'
  | 'technical_defect';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_DIMENSION = 4096;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type: string, data: Buffer): Buffer {
  const typeBytes = Buffer.from(type, 'ascii');
  const lengthBuf = Buffer.alloc(4);
  lengthBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lengthBuf, typeBytes, data, crcBuf]);
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function sha256Buffer(buffer: Buffer | Uint8Array): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function pngBufferToDataUrl(buffer: Buffer): string {
  return `data:image/png;base64,${buffer.toString('base64')}`;
}

export function decodeDataUrlToBuffer(dataUrl: string): Buffer | null {
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim());
  if (!match) return null;
  try {
    return Buffer.from(match[1], 'base64');
  } catch {
    return null;
  }
}

export function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  if (width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
    throw new Error(`PNG dimensions ${width}x${height} exceed maximum allowed ${MAX_PNG_DIMENSION}px.`);
  }
  if (rgba.length !== width * height * 4) {
    throw new Error(`RGBA buffer length ${rgba.length} does not match ${width}x${height}x4.`);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const rawScanlines = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const destOffset = y * (stride + 1);
    rawScanlines[destOffset] = 0; // Filter type 0 (None)
    rawScanlines.set(rgba.subarray(y * stride, (y + 1) * stride), destOffset + 1);
  }

  const compressed = zlib.deflateSync(rawScanlines, { level: 6 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

export function decodePngRgba(buffer: Buffer): DecodedPngImage {
  if (!Buffer.isBuffer(buffer) || buffer.length < 33) {
    throw new Error('PNG buffer is too short or invalid.');
  }
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('Invalid PNG signature.');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let sawIhdr = false;
  let sawIend = false;
  const idatChunks: Buffer[] = [];

  while (offset + 12 <= buffer.length) {
    const chunkLen = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    if (dataEnd + 4 > buffer.length) {
      throw new Error(`Truncated PNG chunk "${type}".`);
    }

    const chunkBody = buffer.subarray(dataStart, dataEnd);
    const expectedCrc = buffer.readUInt32BE(dataEnd);
    const actualCrc = crc32(buffer.subarray(offset + 4, dataEnd));
    if (expectedCrc !== actualCrc) {
      throw new Error(`PNG CRC mismatch in chunk "${type}".`);
    }

    if (type === 'IHDR') {
      if (chunkLen !== 13) {
        throw new Error('Invalid PNG IHDR chunk length.');
      }
      width = chunkBody.readUInt32BE(0);
      height = chunkBody.readUInt32BE(4);
      bitDepth = chunkBody[8];
      colorType = chunkBody[9];
      const compression = chunkBody[10];
      const filter = chunkBody[11];
      const interlace = chunkBody[12];
      if (width <= 0 || height <= 0 || width > MAX_PNG_DIMENSION || height > MAX_PNG_DIMENSION) {
        throw new Error(`Unsupported PNG dimensions ${width}x${height}.`);
      }
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
        throw new Error(`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}). Only 8-bit RGB/RGBA are supported.`);
      }
      if (compression !== 0 || filter !== 0 || interlace !== 0) {
        throw new Error('Unsupported PNG compression, filter, or interlace method.');
      }
      sawIhdr = true;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkBody);
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }

    offset = dataEnd + 4;
  }

  if (!sawIhdr || !sawIend || idatChunks.length === 0) {
    throw new Error('Incomplete PNG structure (missing IHDR, IDAT, or IEND).');
  }

  const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
  const bytesPerPixel = colorType === 6 ? 4 : 3;
  const stride = width * bytesPerPixel;
  if (inflated.length !== (stride + 1) * height) {
    throw new Error(`Unexpected inflated PNG byte length ${inflated.length}; expected ${(stride + 1) * height}.`);
  }

  const reconstructed = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filterType = inflated[y * (stride + 1)];
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const raw = inflated[srcStart + x];
      const left = x >= bytesPerPixel ? reconstructed[dstStart + x - bytesPerPixel] : 0;
      const up = y > 0 ? reconstructed[dstStart - stride + x] : 0;
      const upLeft = y > 0 && x >= bytesPerPixel ? reconstructed[dstStart - stride + x - bytesPerPixel] : 0;
      let val = raw;
      if (filterType === 0) {
        val = raw;
      } else if (filterType === 1) {
        val = (raw + left) & 0xff;
      } else if (filterType === 2) {
        val = (raw + up) & 0xff;
      } else if (filterType === 3) {
        val = (raw + ((left + up) >>> 1)) & 0xff;
      } else if (filterType === 4) {
        val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      } else {
        throw new Error(`Unsupported PNG scanline filter type ${filterType}.`);
      }
      reconstructed[dstStart + x] = val;
    }
  }

  if (colorType === 6) {
    return { width, height, colorType, bitDepth, hasAlpha: true, rgba: reconstructed };
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < reconstructed.length; i += 3, j += 4) {
    rgba[j] = reconstructed[i];
    rgba[j + 1] = reconstructed[i + 1];
    rgba[j + 2] = reconstructed[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, colorType, bitDepth, hasAlpha: false, rgba };
}

export function parseHexColor(hex: string): RgbColor | null {
  const cleaned = hex.trim().replace(/^#/, '');
  if (/^[0-9a-f]{6}$/i.test(cleaned)) {
    return {
      r: parseInt(cleaned.slice(0, 2), 16),
      g: parseInt(cleaned.slice(2, 4), 16),
      b: parseInt(cleaned.slice(4, 6), 16),
    };
  }
  if (/^[0-9a-f]{3}$/i.test(cleaned)) {
    return {
      r: parseInt(cleaned[0] + cleaned[0], 16),
      g: parseInt(cleaned[1] + cleaned[1], 16),
      b: parseInt(cleaned[2] + cleaned[2], 16),
    };
  }
  return null;
}

export function extractHexColors(values: string[]): RgbColor[] {
  const colors: RgbColor[] = [];
  for (const raw of values) {
    const matches = raw.match(/#[0-9a-fA-F]{3,6}\b/g);
    if (matches) {
      for (const m of matches) {
        const parsed = parseHexColor(m);
        if (parsed) colors.push(parsed);
      }
    } else {
      const parsed = parseHexColor(raw);
      if (parsed) colors.push(parsed);
    }
  }
  return colors;
}

export function colorDistanceRgb(a: RgbColor, b: RgbColor): number {
  const dr = a.r - b.r;
  const dg = a.g - b.g;
  const db = a.b - b.b;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

export function resizeRgbaNearest(
  srcRgba: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number
): Uint8Array {
  if (srcWidth === dstWidth && srcHeight === dstHeight) {
    return new Uint8Array(srcRgba);
  }
  const out = new Uint8Array(dstWidth * dstHeight * 4);
  for (let y = 0; y < dstHeight; y += 1) {
    const sy = Math.min(srcHeight - 1, Math.floor((y * srcHeight) / dstHeight));
    for (let x = 0; x < dstWidth; x += 1) {
      const sx = Math.min(srcWidth - 1, Math.floor((x * srcWidth) / dstWidth));
      const srcIdx = (sy * srcWidth + sx) * 4;
      const dstIdx = (y * dstWidth + x) * 4;
      out[dstIdx] = srcRgba[srcIdx];
      out[dstIdx + 1] = srcRgba[srcIdx + 1];
      out[dstIdx + 2] = srcRgba[srcIdx + 2];
      out[dstIdx + 3] = srcRgba[srcIdx + 3];
    }
  }
  return out;
}

export function applyChromaKeyAlpha(rgba: Uint8Array, keyColor: RgbColor, tolerance = 24): Uint8Array {
  const out = new Uint8Array(rgba);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue;
    const dist = colorDistanceRgb({ r: out[i], g: out[i + 1], b: out[i + 2] }, keyColor);
    if (dist <= tolerance) {
      out[i + 3] = 0;
    }
  }
  return out;
}

export function shiftAndTintRgba(
  rgba: Uint8Array,
  width: number,
  height: number,
  offsetX = 0,
  offsetY = 0,
  tintHex?: string | null
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const tint = tintHex ? parseHexColor(tintHex) : null;
  for (let y = 0; y < height; y += 1) {
    const sy = y - offsetY;
    if (sy < 0 || sy >= height) continue;
    for (let x = 0; x < width; x += 1) {
      const sx = x - offsetX;
      if (sx < 0 || sx >= width) continue;
      const srcIdx = (sy * width + sx) * 4;
      const dstIdx = (y * width + x) * 4;
      const alpha = rgba[srcIdx + 3];
      if (alpha === 0) continue;
      if (tint) {
        out[dstIdx] = Math.round(rgba[srcIdx] * 0.72 + tint.r * 0.28);
        out[dstIdx + 1] = Math.round(rgba[srcIdx + 1] * 0.72 + tint.g * 0.28);
        out[dstIdx + 2] = Math.round(rgba[srcIdx + 2] * 0.72 + tint.b * 0.28);
      } else {
        out[dstIdx] = rgba[srcIdx];
        out[dstIdx + 1] = rgba[srcIdx + 1];
        out[dstIdx + 2] = rgba[srcIdx + 2];
      }
      out[dstIdx + 3] = alpha;
    }
  }
  return out;
}

export function packSpritesheetRgba(
  frames: Array<{ rgba: Uint8Array; width: number; height: number }>,
  cellWidth: number,
  cellHeight: number
): { width: number; height: number; rgba: Uint8Array } {
  const count = Math.max(1, frames.length);
  const sheetWidth = cellWidth * count;
  const sheetHeight = cellHeight;
  const sheet = new Uint8Array(sheetWidth * sheetHeight * 4);

  for (let f = 0; f < frames.length; f += 1) {
    const frame = frames[f];
    const normalized =
      frame.width === cellWidth && frame.height === cellHeight
        ? frame.rgba
        : resizeRgbaNearest(frame.rgba, frame.width, frame.height, cellWidth, cellHeight);
    for (let y = 0; y < cellHeight; y += 1) {
      const srcRowStart = y * cellWidth * 4;
      const dstRowStart = (y * sheetWidth + f * cellWidth) * 4;
      sheet.set(normalized.subarray(srcRowStart, srcRowStart + cellWidth * 4), dstRowStart);
    }
  }

  return { width: sheetWidth, height: sheetHeight, rgba: sheet };
}

export function computeFrameMetrics(rgba: Uint8Array, width: number, height: number): FramePixelMetrics {
  const totalPixels = width * height;
  let opaquePixels = 0;
  let transparentPixels = 0;
  let borderPixels = 0;
  let borderTransparent = 0;
  let minX = width;
  let maxX = -1;
  let minY = height;
  let maxY = -1;
  let sumX = 0;
  let sumY = 0;
  const sampledOpaqueColors: RgbColor[] = [];
  const sampleStep = Math.max(1, Math.floor(totalPixels / 1024));

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const alpha = rgba[idx + 3];
      const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
      if (isBorder) {
        borderPixels += 1;
        if (alpha < 16) borderTransparent += 1;
      }

      if (alpha >= 32) {
        opaquePixels += 1;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x;
        sumY += y;
        if ((y * width + x) % sampleStep === 0) {
          sampledOpaqueColors.push({ r: rgba[idx], g: rgba[idx + 1], b: rgba[idx + 2] });
        }
      } else {
        transparentPixels += 1;
      }
    }
  }

  const bbox =
    opaquePixels > 0
      ? {
          minX,
          maxX,
          minY,
          maxY,
          width: maxX - minX + 1,
          height: maxY - minY + 1,
        }
      : null;

  const silhouette32x32 = new Uint8Array(32 * 32);
  if (bbox) {
    for (let sy = 0; sy < 32; sy += 1) {
      const py = bbox.minY + Math.min(bbox.height - 1, Math.floor((sy * bbox.height) / 32));
      for (let sx = 0; sx < 32; sx += 1) {
        const px = bbox.minX + Math.min(bbox.width - 1, Math.floor((sx * bbox.width) / 32));
        const alpha = rgba[(py * width + px) * 4 + 3];
        silhouette32x32[sy * 32 + sx] = alpha >= 32 ? 1 : 0;
      }
    }
  }

  return {
    width,
    height,
    totalPixels,
    opaquePixels,
    transparentPixels,
    borderTransparentRatio: borderPixels > 0 ? borderTransparent / borderPixels : 0,
    bbox,
    bottomAnchorY: bbox ? bbox.maxY : null,
    centroidX: opaquePixels > 0 ? sumX / opaquePixels : null,
    centroidY: opaquePixels > 0 ? sumY / opaquePixels : null,
    silhouette32x32,
    sampledOpaqueColors,
  };
}

export function computeSilhouetteIoU(maskA: Uint8Array, maskB: Uint8Array): number {
  let intersection = 0;
  let union = 0;
  const len = Math.min(maskA.length, maskB.length);
  for (let i = 0; i < len; i += 1) {
    const a = maskA[i] > 0 ? 1 : 0;
    const b = maskB[i] > 0 ? 1 : 0;
    if (a && b) intersection += 1;
    if (a || b) union += 1;
  }
  return union === 0 ? 0 : intersection / union;
}

function drawFilledRect(
  rgba: Uint8Array,
  width: number,
  height: number,
  x0: number,
  y0: number,
  w: number,
  h: number,
  color: RgbColor,
  alpha = 255
): void {
  const startX = Math.max(0, Math.round(x0));
  const startY = Math.max(0, Math.round(y0));
  const endX = Math.min(width, Math.round(x0 + w));
  const endY = Math.min(height, Math.round(y0 + h));
  for (let y = startY; y < endY; y += 1) {
    for (let x = startX; x < endX; x += 1) {
      const idx = (y * width + x) * 4;
      rgba[idx] = color.r;
      rgba[idx + 1] = color.g;
      rgba[idx + 2] = color.b;
      rgba[idx + 3] = alpha;
    }
  }
}

/**
 * Deterministic, clearly labeled non-production sprite fixture renderer used ONLY
 * for offline lineage/validator demonstrations and automated tests.
 * Never presented as real cloud AI generation.
 */
export function renderFixtureFrameRgba(
  scenario: FixtureVisualScenario,
  frameIndex: number,
  frameCount: number,
  width: number,
  height: number,
  paletteHexes: string[]
): Uint8Array {
  const rgba = new Uint8Array(width * height * 4);
  const parsedPalette = extractHexColors(paletteHexes);
  const primary: RgbColor = parsedPalette[0] ?? { r: 46, g: 122, b: 196 };
  const secondary: RgbColor = parsedPalette[1] ?? { r: 196, g: 164, b: 92 };
  const accent: RgbColor = parsedPalette[2] ?? { r: 230, g: 108, b: 64 };

  const bodyColor = scenario === 'palette_deviation' ? { r: 255, g: 0, b: 255 } : primary;
  const trimColor = scenario === 'palette_deviation' ? { r: 0, g: 255, b: 245 } : secondary;
  const helmColor = scenario === 'palette_deviation' ? { r: 255, g: 255, b: 0 } : accent;

  if (scenario === 'technical_defect') {
    // Solid opaque neon background (violates transparency) + mismatched framing
    drawFilledRect(rgba, width, height, 0, 0, width, height, { r: 20, g: 20, b: 20 }, 255);
  }

  const phase = frameCount > 1 ? (frameIndex / frameCount) * Math.PI * 2 : 0;
  const strideShift = Math.round(Math.sin(phase) * Math.max(1, width * 0.04));

  const groundY = Math.round(height * 0.88);
  const centerX = Math.round(width * 0.5);

  if (scenario === 'silhouette_deviation') {
    // Intentionally ultra-wide flat horizontal slab completely unlike upright character silhouette
    const slabW = Math.round(width * 0.86);
    const slabH = Math.round(height * 0.22);
    drawFilledRect(rgba, width, height, centerX - slabW / 2, groundY - slabH, slabW, slabH, bodyColor);
    drawFilledRect(rgba, width, height, centerX - slabW / 3, groundY - slabH - Math.round(height * 0.04), (slabW * 2) / 3, Math.round(height * 0.05), trimColor);
    return rgba;
  }

  // Standard upright bipedal character silhouette anchored at groundY
  let verticalDrift = 0;
  let scaleFactor = 1;
  if (scenario === 'frame_alignment_drift') {
    // Deliberate strong vertical ground drift + erratic scale pulsing across frames
    verticalDrift = frameIndex % 2 === 0 ? -Math.round(height * 0.24) : Math.round(height * 0.06);
    scaleFactor = frameIndex % 2 === 0 ? 0.65 : 1.12;
  }

  const totalCharH = Math.round(height * 0.68 * scaleFactor);
  const footY = Math.min(height - 2, Math.max(Math.round(height * 0.3), groundY + verticalDrift));
  const headH = Math.round(totalCharH * 0.24);
  const headW = Math.round(width * 0.22 * scaleFactor);
  const torsoH = Math.round(totalCharH * 0.4);
  const torsoW = Math.round(width * 0.28 * scaleFactor);
  const legH = Math.max(2, totalCharH - headH - torsoH);
  const legW = Math.max(2, Math.round(torsoW * 0.34));

  const headTop = footY - totalCharH;
  const torsoTop = headTop + headH;
  const legTop = torsoTop + torsoH;

  // Legs (animated walk swing while keeping ground contact at footY)
  drawFilledRect(rgba, width, height, centerX - torsoW * 0.42 + strideShift, legTop, legW, legH, trimColor);
  drawFilledRect(rgba, width, height, centerX + torsoW * 0.1 - strideShift, legTop, legW, legH, trimColor);

  // Torso
  drawFilledRect(rgba, width, height, centerX - torsoW / 2, torsoTop, torsoW, torsoH, bodyColor);

  // Arms
  const armW = Math.max(2, Math.round(torsoW * 0.22));
  const armH = Math.round(torsoH * 0.8);
  drawFilledRect(rgba, width, height, centerX - torsoW / 2 - armW, torsoTop + Math.max(0, strideShift), armW, armH, trimColor);
  drawFilledRect(rgba, width, height, centerX + torsoW / 2, torsoTop + Math.max(0, -strideShift), armW, armH, trimColor);

  // Head / Helmet
  drawFilledRect(rgba, width, height, centerX - headW / 2, headTop, headW, headH, helmColor);

  return rgba;
}

export function renderReferenceSpritePng(width: number, height: number, paletteHexes: string[]): Buffer {
  const rgba = renderFixtureFrameRgba('compliant', 0, 1, width, height, paletteHexes);
  return encodePngRgba(width, height, rgba);
}
