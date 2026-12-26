import { publishMediaSet, type MediaFile } from '@/core/storage/uploaded-media-set';

const MAX_IMAGE_PIXELS = 40_000_000;

export class UploadValidationError extends Error {
  constructor(readonly reason: 'INVALID_TYPE' | 'TOO_LARGE', readonly details: { allowedTypes?: string[]; maxBytes?: number }) {
    super(reason === 'INVALID_TYPE' ? 'Invalid file type' : 'File too large');
    this.name = 'UploadValidationError';
  }
}

export interface UploadResult { filename: string; originalName: string; size: number; mimetype: string; url: string }

/** Framework-neutral upload payload. Multipart parsing and stream reading stay in the route layer. */
export interface UploadInput { filename: string; mimetype: string; content: Buffer }

export class UploadService {
  static readonly MAX_FILE_SIZE = 5 * 1024 * 1024;
  private static readonly ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  private static sharpModule: any | null | undefined;

  private static invalidType(): UploadValidationError {
    return new UploadValidationError('INVALID_TYPE', { allowedTypes: [...this.ALLOWED_TYPES] });
  }
  /** Rejects a MIME type before the route consumes the multipart stream, exactly as the upload path always did. */
  static assertAllowedType(mimetype: string): void {
    if (!this.ALLOWED_TYPES.includes(mimetype)) throw this.invalidType();
  }
  private static async readImageBuffer(input: UploadInput): Promise<Buffer> {
    if (!this.ALLOWED_TYPES.includes(input.mimetype)) throw this.invalidType();
    if (input.content.length > this.MAX_FILE_SIZE) throw new UploadValidationError('TOO_LARGE', { maxBytes: this.MAX_FILE_SIZE });
    return input.content;
  }
  private static getSharp(): any | null {
    if (this.sharpModule !== undefined) return this.sharpModule;
    try { this.sharpModule = require('sharp'); }
    catch (error) {
      this.sharpModule = null;
      console.warn('[UploadService] sharp unavailable; preserving the detected original format', error instanceof Error ? error.message : String(error));
    }
    return this.sharpModule;
  }
  private static detect(buffer: Buffer): { extension: string; mime: MediaFile['mime'] } {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return { extension: 'jpg', mime: 'image/jpeg' };
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return { extension: 'png', mime: 'image/png' };
    if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { extension: 'webp', mime: 'image/webp' };
    throw this.invalidType();
  }
  private static async upload(input: UploadInput, kind: 'products' | 'avatars'): Promise<UploadResult> {
    const buffer = await this.readImageBuffer(input);
    const detected = this.detect(buffer);
    const sharp = this.getSharp();
    const sizes = kind === 'avatars' ? [{ name: 'original', width: 200, height: 200 }]
      : [{ name: 'original', width: 0, height: 0 }, { name: 'thumb', width: 150, height: 150 },
        { name: 'medium', width: 500, height: 500 }, { name: 'large', width: 1200, height: 1200 }];
    const files: MediaFile[] = [];
    if (sharp) {
      try {
        const options = { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'warning' } as const;
        const metadata = await sharp(buffer, options).metadata();
        if (!['jpeg', 'png', 'webp'].includes(metadata.format) || !metadata.width || !metadata.height
          || metadata.width * metadata.height > MAX_IMAGE_PIXELS) throw this.invalidType();
        for (const size of sizes) {
          for (const format of ['jpg', 'webp'] as const) {
            let image = sharp(buffer, options);
            if (size.width) image = image.resize(size.width, size.height, { fit: 'cover', position: 'center' });
            const content = await (format === 'jpg' ? image.jpeg({ quality: 85 }) : image.webp({ quality: 85 })).toBuffer();
            files.push({ name: `${size.name}.${format}`, mime: format === 'jpg' ? 'image/jpeg' : 'image/webp', content });
          }
        }
      } catch (error) {
        if (error instanceof UploadValidationError) throw error;
        throw this.invalidType();
      }
    } else {
      for (const size of sizes) files.push({ name: `${size.name}.${detected.extension}`, mime: detected.mime, content: buffer });
    }
    const hash = await publishMediaSet(kind, files);
    const original = files[0];
    return { filename: original.name, originalName: input.filename || 'unknown', size: original.content.length,
      mimetype: original.mime, url: `/uploads/${kind}/${hash}/${original.name}` };
  }
  static uploadProductImage(input: UploadInput): Promise<UploadResult> { return this.upload(input, 'products'); }
  static uploadAvatar(input: UploadInput): Promise<UploadResult> { return this.upload(input, 'avatars'); }
}
