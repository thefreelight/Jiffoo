import { expect, it } from 'vitest';
import { validateFileContent } from '@/core/plugin-storage/content';
import { pluginVideo } from '../fixtures/plugin-video';

it('accepts a complete progressive video and rejects every truncated prefix', async () => {
  const bytes = pluginVideo();
  await expect(validateFileContent(bytes, 'video/mp4')).resolves.toBeUndefined();
  await expect(validateFileContent(bytes, 'video/webm')).rejects.toHaveProperty('code', 'FORBIDDEN_FILE_TYPE');
  for (let i = 0; i < bytes.length; i++) {
    await expect(validateFileContent(bytes.subarray(0, i), 'video/mp4')).rejects.toHaveProperty('code', 'FORBIDDEN_FILE_TYPE');
  }
});

it('rejects disguised, oversized and incomplete box structures', async () => {
  const video = pluginVideo();
  const free = Buffer.from('0000000866726565', 'hex');
  const excessive = Buffer.concat([video, ...Array<Buffer>(4096).fill(free)]);
  for (const bytes of [
    Buffer.from('<html>ftypisom</html>'),
    Buffer.from('0000000166747970ffffffffffffffff', 'hex'),
    Buffer.concat([video.subarray(0, 32), video.subarray(video.indexOf('mdat') - 4)]),
    Buffer.concat([video, Buffer.from('<script>alert(1)</script>')]),
    excessive,
  ]) {
    await expect(validateFileContent(bytes, 'video/mp4')).rejects.toHaveProperty('code', 'FORBIDDEN_FILE_TYPE');
  }
});

it.each([
  ['ftyp', 4, 'qt  '], // QuickTime
  ['mvhd', 16, 0], // zero movie timescale
  ['mdhd', 16, 0], // zero track timescale
  ['hdlr', 12, 'soun'], // no video track
  ['avcC', 0, 'free'], // no codec configuration
  ['moov', -4, 7], // invalid box size
  ['trak', -4, 0xffffffff], // escapes its parent
  ['url ', 4, 0], // external data reference
  ['stsz', 12, 0xffffffff], // impossible sample count
  ['stsz', 16, 1000], // samples overrun mdat
  ['stco', 12, 0], // chunk points into the file header
  ['stsc', 16, 0xffffffff], // impossible samples per chunk
  ['stts', 12, 1], // timing count mismatch
] as const)('rejects invalid %s at relative offset %i', async (marker, offset, value) => {
  const bytes = pluginVideo();
  const pos = bytes.indexOf(marker) + offset;
  if (typeof value === 'string') bytes.write(value, pos);
  else bytes.writeUInt32BE(value, pos);
  await expect(validateFileContent(bytes, 'video/mp4')).rejects.toHaveProperty('code', 'FORBIDDEN_FILE_TYPE');
});

it.each(['mvhd', 'tkhd', 'mdhd'])('rejects short version 1 and unknown versions of %s', async marker => {
  const bytes = pluginVideo();
  for (const version of [1, 2]) {
    bytes[bytes.indexOf(marker) + 4] = version;
    await expect(validateFileContent(bytes, 'video/mp4')).rejects.toHaveProperty('code', 'FORBIDDEN_FILE_TYPE');
  }
});

it('reads the timescale after the widened timestamps of a version 1 media header', async () => {
  const bytes = pluginVideo();
  const body = bytes.indexOf('mdhd') + 4;
  bytes[body] = 1;
  for (const name of ['moov', 'trak', 'mdia', 'mdhd']) {
    const size = bytes.indexOf(name) - 4;
    bytes.writeUInt32BE(bytes.readUInt32BE(size) + 12, size);
  }
  const chunk = bytes.indexOf('stco') + 12;
  bytes.writeUInt32BE(bytes.readUInt32BE(chunk) + 12, chunk);
  const expanded = Buffer.concat([
    bytes.subarray(0, body + 4), Buffer.alloc(8), bytes.subarray(body + 4, body + 16),
    Buffer.alloc(4), bytes.subarray(body + 16),
  ]);
  await expect(validateFileContent(expanded, 'video/mp4')).resolves.toBeUndefined();
  expanded.writeUInt32BE(0, body + 20);
  await expect(validateFileContent(expanded, 'video/mp4')).rejects.toHaveProperty('code', 'FORBIDDEN_FILE_TYPE');
});
