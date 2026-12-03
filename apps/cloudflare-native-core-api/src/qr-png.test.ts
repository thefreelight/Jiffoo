import { unzlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { qrPng, qrPngDataUri } from './qr-png';

const LPA = 'LPA:1$smdp.example.test$MATCH-1234-ABCD';
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The file read the way a decoder reads it: every chunk, by kind. */
function chunks(png: Uint8Array): Array<{ type: string; body: Uint8Array }> {
  expect([...png.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  const out: Array<{ type: string; body: Uint8Array }> = [];
  let offset = 8;
  while (offset < png.length) {
    const view = new DataView(png.buffer, png.byteOffset + offset);
    const length = view.getUint32(0);
    out.push({ type: String.fromCharCode(...png.subarray(offset + 4, offset + 8)), body: png.subarray(offset + 8, offset + 8 + length) });
    offset += 12 + length;
  }
  return out;
}

/** A pixel of the picture, read back out of the file. True where the code is dark. */
function reader(png: Uint8Array): { side: number; dark: (x: number, y: number) => boolean } {
  const parts = chunks(png);
  const header = parts.find((part) => part.type === 'IHDR')!.body;
  const side = new DataView(header.buffer, header.byteOffset).getUint32(0);
  const packed = parts.filter((part) => part.type === 'IDAT').map((part) => part.body);
  const joined = new Uint8Array(packed.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of packed) { joined.set(part, at); at += part.length; }
  // A PNG data stream is a zlib stream. The first version of this encoder
  // wrote a bare deflate stream in its place, which no decoder can open.
  const raw = unzlibSync(joined);
  const stride = Math.ceil(side / 8);
  return {
    side,
    dark: (x, y) => (raw[y * (stride + 1) + 1 + (x >> 3)] & (0x80 >> (x & 7))) === 0,
  };
}

describe('the QR code picture for the install mail', () => {
  it('is a PNG held in a data address, with a black-and-white palette', () => {
    const uri = qrPngDataUri(LPA)!;
    expect(uri.startsWith('data:image/png;base64,')).toBe(true);
    const png = Uint8Array.from(atob(uri.slice('data:image/png;base64,'.length)), (char) => char.charCodeAt(0));
    const parts = chunks(png);
    expect(parts.map((part) => part.type)).toEqual(['IHDR', 'PLTE', 'IDAT', 'IEND']);
    expect([...parts[1]!.body]).toEqual([0, 0, 0, 255, 255, 255]);
    expect(parts[0]!.body[8]).toBe(1); // one bit per pixel
    expect(parts[0]!.body[9]).toBe(3); // indexed colour
  });

  it('draws a code for an empty payload too — only an unencodable one is refused', () => {
    expect(qrPngDataUri('')!.startsWith('data:image/png;base64,')).toBe(true);
    // More than a QR code can hold; the encoder refuses rather than drawing a blank.
    expect(qrPng('x'.repeat(10_000))).toBeNull();
  });

  it('keeps a white quiet zone on every side and draws whole modules', () => {
    const scale = 4;
    const { side, dark } = reader(qrPng(LPA, 4, scale)!);
    // The picture is square, and its size is a whole number of modules at the scale.
    expect(side % scale).toBe(0);
    const modules = side / scale;
    // The quiet zone is four modules of white on every side.
    for (let i = 0; i < side; i += 1) {
      for (let q = 0; q < 4 * scale; q += 1) {
        // Top and bottom rows of the zone, then left and right columns.
        expect(dark(i, q)).toBe(false);
        expect(dark(i, side - 1 - q)).toBe(false);
        expect(dark(q, i)).toBe(false);
        expect(dark(side - 1 - q, i)).toBe(false);
      }
    }
    // Whole modules: within a module's square every pixel is the same colour.
    for (let my = 0; my < modules; my += 1) {
      for (let mx = 0; mx < modules; mx += 1) {
        const first = dark(mx * scale, my * scale);
        for (let dy = 0; dy < scale; dy += 1) for (let dx = 0; dx < scale; dx += 1) {
          expect(dark(mx * scale + dx, my * scale + dy)).toBe(first);
        }
      }
    }
    // Something is drawn: the finder patterns alone are a large dark share.
    let darkCount = 0;
    for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) if (dark(x, y)) darkCount += 1;
    expect(darkCount).toBeGreaterThan(side * side / 10);
    expect(darkCount).toBeLessThan(side * side / 2);
  });

  it('carries the three finder patterns a scanner locks onto', () => {
    const scale = 4;
    const { side, dark } = reader(qrPng(LPA, 4, scale)!);
    const modules = side / scale;
    const at = (mx: number, my: number) => dark((mx + 4) * scale, (my + 4) * scale);
    const size = modules - 8;
    for (const [ox, oy] of [[0, 0], [size - 7, 0], [0, size - 7]]) {
      // Outer ring dark, the ring inside it white, the 3x3 centre dark.
      for (let i = 0; i < 7; i += 1) {
        expect(at(ox + i, oy)).toBe(true);
        expect(at(ox + i, oy + 6)).toBe(true);
        expect(at(ox, oy + i)).toBe(true);
        expect(at(ox + 6, oy + i)).toBe(true);
      }
      for (let i = 1; i < 6; i += 1) {
        expect(at(ox + i, oy + 1)).toBe(false);
        expect(at(ox + i, oy + 5)).toBe(false);
        expect(at(ox + 1, oy + i)).toBe(false);
        expect(at(ox + 5, oy + i)).toBe(false);
      }
      for (let dy = 2; dy < 5; dy += 1) for (let dx = 2; dx < 5; dx += 1) expect(at(ox + dx, oy + dy)).toBe(true);
    }
  });
});
