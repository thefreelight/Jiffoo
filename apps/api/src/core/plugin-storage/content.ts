import sharp from 'sharp';
import { ApiError } from '@/utils/api-errors';

export const fileTypes = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'video/mp4': 'mp4', 'application/pdf': 'pdf', 'text/plain': 'txt' } as const;
export type FileType = keyof typeof fileTypes;

type Box = { kind: string; body: Buffer };

function requireMp4(condition: unknown): asserts condition {
  if (!condition) throw new ApiError('FORBIDDEN_FILE_TYPE');
}

function single(boxes: Box[], kind: string, minBytes = 0): Buffer {
  const matches = boxes.filter(box => box.kind === kind);
  requireMp4(matches.length === 1 && matches[0].body.length >= minBytes);
  return matches[0].body;
}

function validateHeader(boxes: Box[], kind: 'mvhd' | 'tkhd' | 'mdhd'): void {
  const header = single(boxes, kind, 1);
  const version = header[0];
  requireMp4(version === 0 || version === 1);
  // Version 1 widens creation time, modification time and duration to 64 bits.
  const baseLength = { mvhd: 100, tkhd: 84, mdhd: 24 }[kind];
  requireMp4(header.length === baseLength + version * 12);
  if (kind !== 'tkhd') requireMp4(header.readUInt32BE(12 + version * 8) > 0);
}

/**
 * Accept self-contained, non-fragmented MP4. Validate the container and sample
 * locations without invoking codecs on untrusted input. Only descend through
 * known levels, with a shared work budget even for tiny, repeated boxes.
 */
function validateMp4(content: Buffer): void {
  let remaining = 4096;
  function children(parent: Buffer): Box[] {
    const result: Box[] = [];
    for (let pos = 0; pos < parent.length;) {
      const available = parent.length - pos;
      requireMp4(--remaining >= 0 && available >= 8);
      const kind = parent.toString('latin1', pos + 4, pos + 8);
      let size = parent.readUInt32BE(pos);
      const header = size === 1 ? 16 : 8;
      if (size === 1) {
        requireMp4(available >= header);
        size = Number(parent.readBigUInt64BE(pos + 8));
      } else if (size === 0) {
        requireMp4(kind === 'mdat' && parent === content);
        size = available;
      }
      requireMp4(size >= header && size <= available);
      result.push({ kind, body: parent.subarray(pos + header, pos + size) });
      pos += size;
    }
    return result;
  }

  const top = children(content);
  const brands = single(top, 'ftyp', 8);
  requireMp4(top[0].kind === 'ftyp' && brands.length <= 1024 && brands.length % 4 === 0);
  requireMp4(/^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash)$/.test(brands.toString('latin1', 0, 4)));
  requireMp4(!top.some(box => box.kind === 'moof'));
  const data = single(top, 'mdat', 1);
  const movie = children(single(top, 'moov'));
  validateHeader(movie, 'mvhd');
  let videos = 0;
  for (const track of movie.filter(box => box.kind === 'trak')) {
    const parts = children(track.body);
    validateHeader(parts, 'tkhd');
    const media = children(single(parts, 'mdia'));
    validateHeader(media, 'mdhd');
    const info = children(single(media, 'minf'));
    const references = single(children(single(info, 'dinf')), 'dref', 8);
    const sources = children(references.subarray(8));
    requireMp4(references.readUInt32BE(4) === 1 && sources.length === 1);
    const url = single(sources, 'url ', 4);
    requireMp4(url.length === 4 && url.readUInt32BE(0) === 1); // self-contained data only
    if (single(media, 'hdlr', 24).toString('latin1', 8, 12) !== 'vide') continue;
    requireMp4(++videos <= 4);
    single(info, 'vmhd', 12);
    const table = children(single(info, 'stbl'));
    const descriptions = single(table, 'stsd', 8);
    const entries = children(descriptions.subarray(8));
    requireMp4(descriptions.readUInt32BE(4) === 1 && entries.length === 1);
    const { kind, body } = entries[0];
    requireMp4(body.length >= 78 && body.readUInt16BE(6) === 1 && body.readUInt16BE(24) > 0 && body.readUInt16BE(26) > 0);
    const config = new Map([['avc1', 'avcC'], ['avc3', 'avcC'], ['hvc1', 'hvcC'], ['hev1', 'hvcC'],
      ['mp4v', 'esds'], ['av01', 'av1C'], ['vp09', 'vpcC']]).get(kind);
    requireMp4(config);
    single(children(body.subarray(78)), config, 4);
    validateSamples(table, data.byteOffset - content.byteOffset, data.length);
  }
  requireMp4(videos > 0);
}

function validateSamples(table: Box[], start: number, length: number): void {
  const sizes = single(table, 'stsz', 12);
  const fixed = sizes.readUInt32BE(4);
  const count = sizes.readUInt32BE(8);
  requireMp4(count > 0 && count <= 100_000 && sizes.length === 12 + (fixed ? 0 : count * 4));
  const timing = single(table, 'stts', 16);
  const entries = timing.readUInt32BE(4);
  requireMp4(entries <= count && timing.length === 8 + entries * 8);
  let timed = 0;
  for (let i = 0; i < entries; i++) timed += timing.readUInt32BE(8 + i * 8);
  requireMp4(timed === count);

  const wide = table.some(box => box.kind === 'co64');
  requireMp4(!wide || !table.some(box => box.kind === 'stco'));
  const offsets = single(table, wide ? 'co64' : 'stco', 8);
  const chunks = offsets.readUInt32BE(4);
  requireMp4(chunks > 0 && chunks <= count && offsets.length === 8 + chunks * (wide ? 8 : 4));
  const mapping = single(table, 'stsc', 20);
  const runs = mapping.readUInt32BE(4);
  requireMp4(runs <= chunks && mapping.length === 8 + runs * 12 && mapping.readUInt32BE(8) === 1);

  let sample = 0;
  let previousEnd = start;
  for (let run = 0; run < runs; run++) {
    const first = mapping.readUInt32BE(8 + run * 12);
    const next = run + 1 === runs ? chunks + 1 : mapping.readUInt32BE(20 + run * 12);
    const perChunk = mapping.readUInt32BE(12 + run * 12);
    requireMp4(first < next && next <= chunks + 1 && perChunk > 0 && mapping.readUInt32BE(16 + run * 12) === 1);
    for (let i = first - 1; i < next - 1; i++) {
      const offset = wide ? Number(offsets.readBigUInt64BE(8 + i * 8)) : offsets.readUInt32BE(8 + i * 4);
      requireMp4(offset >= previousEnd && sample + perChunk <= count);
      let end = offset;
      for (let j = 0; j < perChunk; j++) {
        const size = fixed || sizes.readUInt32BE(12 + sample * 4);
        requireMp4(size > 0);
        end += size;
        sample++;
      }
      requireMp4(end <= start + length);
      previousEnd = end;
    }
  }
  requireMp4(sample === count);
}

/** Reject active formats even when the caller labels them as text. */
export async function validateFileContent(content: Buffer, type: string): Promise<void> {
  if (!Object.hasOwn(fileTypes, type) || !content.length) throw new ApiError('FORBIDDEN_FILE_TYPE');
  if (type.startsWith('image/')) {
    const format = type.slice(6);
    const signature = format === 'png' ? content.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : format === 'jpeg' ? content[0] === 255 && content[1] === 216 && content[2] === 255
      : content.toString('ascii', 0, 4) === 'RIFF' && content.toString('ascii', 8, 12) === 'WEBP';
    if (!signature) throw new ApiError('FORBIDDEN_FILE_TYPE');
    try {
      const metadata = await sharp(content, { limitInputPixels: 40_000_000, failOn: 'warning' }).metadata();
      if (metadata.format !== format) throw new Error('MIME mismatch');
      await sharp(content, { limitInputPixels: 40_000_000, failOn: 'warning' }).stats();
    } catch { throw new ApiError('FORBIDDEN_FILE_TYPE'); }
  } else if (type === 'video/mp4') {
    validateMp4(content);
  } else if (type === 'application/pdf') {
    if (!/^%PDF-1\.[0-7]|^%PDF-2\.0/.test(content.toString('ascii', 0, 8)) || !/%%EOF\s*$/.test(content.subarray(-1024).toString('ascii'))
      || /\/(?:JavaScript|JS|Launch|EmbeddedFile|OpenAction|AA)\b/i.test(content.toString('latin1'))) throw new ApiError('FORBIDDEN_FILE_TYPE');
  } else {
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(content); }
    catch { throw new ApiError('FORBIDDEN_FILE_TYPE'); }
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text) || /<\s*(?:!doctype|\/?[a-z][\w:-]*\b)|^\s*(?:#!|MZ|\x7fELF)/i.test(text)) throw new ApiError('FORBIDDEN_FILE_TYPE');
  }
}

/** Abort bounds the caller even if a remote provider ignores cancellation. */
export async function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) { void work.catch(() => undefined); signal.throwIfAborted(); }
  let abort!: () => void;
  const cancelled = new Promise<never>((_resolve, reject) => { abort = () => reject(signal.reason); signal.addEventListener('abort', abort, { once: true }); });
  try { return await Promise.race([work, cancelled]); }
  finally { signal.removeEventListener('abort', abort); }
}

export async function collectFile(content: Uint8Array | AsyncIterable<Uint8Array>, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  if (content instanceof Uint8Array) {
    if (content.byteLength > maxBytes) throw new ApiError('PAYLOAD_TOO_LARGE');
    return Buffer.from(content);
  }
  if (!content || typeof content[Symbol.asyncIterator] !== 'function') throw new ApiError('VALIDATION_ERROR');
  const iterator = content[Symbol.asyncIterator]();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await untilAbort(iterator.next(), signal);
      if (next.done) break;
      if (!(next.value instanceof Uint8Array)) throw new ApiError('VALIDATION_ERROR');
      size += next.value.byteLength;
      if (size > maxBytes) throw new ApiError('PAYLOAD_TOO_LARGE');
      chunks.push(Buffer.from(next.value));
    }
    return Buffer.concat(chunks, size);
  } finally { if (iterator.return) void iterator.return().catch(() => undefined); }
}
