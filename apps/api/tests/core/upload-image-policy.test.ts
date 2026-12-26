import sharp from 'sharp';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadService } from '@/core/upload/service';
import { validateFileContent } from '@/core/plugin-storage/content';
import { publishMediaSet } from '@/core/storage/uploaded-media-set';

vi.mock('@/core/storage/uploaded-media-set', () => ({
  publishMediaSet: vi.fn(async () => 'qa-image'),
}));

const testImage = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#218090' } });

describe('production image processing policy', () => {
  beforeEach(() => vi.mocked(publishMediaSet).mockClear());

  it.each(['jpeg', 'png', 'webp'] as const)('validates and normalizes an ordinary %s image', async format => {
    const content = await testImage(20, 30).toFormat(format).toBuffer();
    const mimetype = `image/${format}`;
    await expect(validateFileContent(content, mimetype)).resolves.toBeUndefined();
    const result = await UploadService.uploadAvatar({ filename: `avatar.${format}`, mimetype, content });
    expect(result).toMatchObject({ mimetype: 'image/jpeg', url: '/uploads/avatars/qa-image/original.jpg' });
    const files = vi.mocked(publishMediaSet).mock.calls[0]![1];
    expect(files.map(file => file.name)).toEqual(['original.jpg', 'original.webp']);
    for (const file of files) {
      await expect(sharp(file.content).metadata()).resolves.toMatchObject({ width: 200, height: 200 });
    }
  });

  it('rejects an oversized decoded image before publishing any media', async () => {
    const content = await testImage(8_000, 5_001).png().toBuffer();
    expect(content.length).toBeLessThan(UploadService.MAX_FILE_SIZE);
    await expect(UploadService.uploadProductImage({ filename: 'large.png', mimetype: 'image/png', content }))
      .rejects.toMatchObject({ reason: 'INVALID_TYPE' });
    expect(publishMediaSet).not.toHaveBeenCalled();
  });
});
