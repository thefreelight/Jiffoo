import { zlibSync } from 'fflate';
import qrcodegen from '../../../packages/shared/src/domain/qrcode';

/**
 * A QR code as a self-contained PNG, for the one place a customer installs an
 * eSIM without the app: the mail. Mail clients do not render an SVG held in a
 * data address — the first version of this mail showed a broken image — while
 * a PNG in a data address is shown by the common clients. One bit per pixel on
 * a two-colour palette, so the encoder is a CRC and a deflate, with no image
 * library; each module is drawn `scale` pixels wide so the code scans from a
 * screen.
 */
export function qrPng(payload: string, margin = 4, scale = 8): Uint8Array | null {
  let size = 0;
  let isDark: (x: number, y: number) => boolean;
  try {
    const qr = qrcodegen.QrCode.encodeText(payload, qrcodegen.QrCode.Ecc.MEDIUM);
    size = qr.size;
    const code = qr;
    isDark = (x, y) => code.getModule(x, y);
  } catch {
    return null;
  }
  const side = (size + margin * 2) * scale;
  const stride = Math.ceil(side / 8);
  // Bit-packed rows for the image: a set bit is white, a cleared bit is black.
  const pixels = new Uint8Array(side * stride).fill(0xff);
  for (let py = 0; py < side; py += 1) {
    const y = Math.floor(py / scale) - margin;
    for (let px = 0; px < side; px += 1) {
      const x = Math.floor(px / scale) - margin;
      if (x >= 0 && x < size && y >= 0 && y < size && isDark(x, y)) {
        pixels[py * stride + (px >> 3)] &= ~(0x80 >> (px & 7));
      }
    }
  }
  // Each scanline is prefixed with the filter type 0 (none).
  const raw = new Uint8Array(side * (stride + 1));
  for (let y = 0; y < side; y += 1) {
    raw[y * (stride + 1)] = 0; // filter type 0 (none) comes first on every scanline
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
    // A scanline is padded to a whole byte; the padding bits must be zero, and
    // a strict decoder rejects the image when they are not.
    const leftover = stride * 8 - side;
    if (leftover > 0) raw[y * (stride + 1) + stride] &= 0xff << leftover;
  }
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, side);
  view.setUint32(4, side);
  view.setUint8(8, 1); // bit depth
  view.setUint8(9, 3); // colour type: indexed
  view.setUint8(10, 0); // compression: deflate
  view.setUint8(11, 0); // filter method: adaptive
  view.setUint8(12, 0); // interlace: none
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('PLTE', new Uint8Array([0, 0, 0, 255, 255, 255])),
    // zlibSync, not deflateSync: a PNG data stream is a zlib stream, with its
    // two-byte header and checksum, not a bare deflate stream.
    chunk('IDAT', zlibSync(raw, { level: 9 })),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function chunk(type: string, body: Uint8Array): Uint8Array {
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, body.length);
  const kind = Uint8Array.from(type, (char) => char.charCodeAt(0));
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(concat([kind, body])));
  return concat([length, kind, body, crc]);
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** The PNG as an `img` src: a data address, so the mail carries no external request. */
export function qrPngDataUri(payload: string): string | null {
  const png = qrPng(payload);
  if (!png) return null;
  let binary = '';
  for (const byte of png) binary += String.fromCharCode(byte);
  return `data:image/png;base64,${btoa(binary)}`;
}
