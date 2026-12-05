import { z } from 'zod';
import { boundedBytes, Failure } from '../runtime/config';
import type { TelegramFetch } from './client';
import { imageReference } from './image-reference';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const imageMime = z.enum(['image/jpeg', 'image/png', 'image/webp']);
export const readImageSchema = z.object({ image_reference: imageReference }).strict();
export const captionSchema = z.string().max(2048)
  .refine(text => text.isWellFormed() && Array.from(text).length <= 1024, 'Use at most 1024 Unicode characters')
  .meta({ maxLength: 1024 });
export const fileSchema = z.object({
  download_url: z.url().max(8192),
  file_id: z.string().min(1).max(512),
  mime_type: z.string().max(256).optional(),
  file_name: z.string().max(255).optional(),
}).strict();

export function chatGptFileUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.oaiusercontent.com') ||
      url.username || url.password || url.port || url.hash) {
    throw new Failure('file_origin_not_allowed');
  }
  return url.href;
}

export async function downloadBytes(url: string, max: number, transport: TelegramFetch, deadline: number) {
  const remaining = Math.min(8000, deadline - Date.now());
  if (remaining <= 0) throw new Failure('execution_deadline');
  const signal = AbortSignal.timeout(remaining);
  try {
    const response = await transport(url, { method: 'GET', signal, redirect: 'manual', cache: 'no-store' });
    if (response.status !== 200 || Number(response.headers.get('Content-Length')) > max) {
      void response.body?.cancel().catch(() => {});
      throw new Failure(response.status === 200 ? 'file_too_large' : 'file_download_failed');
    }
    const bytes = await boundedBytes(response, max);
    if (!bytes.length) throw new Failure('file_download_failed');
    return Buffer.from(bytes);
  } catch (error) {
    if (error instanceof Failure) {
      if (error.category === 'body_too_large') throw new Failure('file_too_large');
      throw error;
    }
    throw new Failure('file_download_failed');
  }
}

export function detectedImageMime(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  throw new Failure('unsupported_image');
}
