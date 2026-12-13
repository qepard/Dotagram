import { z } from 'zod';
import { boundedBytes, Failure } from '../runtime/config';
import type { TelegramFetch } from './client';
import { imageReference } from './image-reference';
import { topicFields } from './topic';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_TELEGRAM_DOWNLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_TELEGRAM_DOCUMENT_BYTES = 50 * 1024 * 1024;
export const FILE_CHUNK_BYTES = 1024 * 1024;
export const imageMime = z.enum(['image/jpeg', 'image/png', 'image/webp']);
export const readImageSchema = z.object({ image_reference: imageReference,...topicFields }).strict();
export const readFileSchema = z.object({
  file_reference: imageReference,
  offset: z.number().int().min(0).max(MAX_TELEGRAM_DOWNLOAD_BYTES).optional(),
  ...topicFields,
}).strict();
export const mimeType = z.string().regex(/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/).max(128);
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

export async function downloadResponse(url: string, max: number, transport: TelegramFetch, deadline: number, cap=8000) {
  const remaining = Math.min(cap, deadline - Date.now());
  if (remaining <= 0) throw new Failure('execution_deadline');
  const signal = AbortSignal.timeout(remaining);
  try {
    const response = await transport(url, { method: 'GET', signal, redirect: 'manual', cache: 'no-store' });
    if (response.status !== 200 || Number(response.headers.get('Content-Length')) > max) {
      void response.body?.cancel().catch(() => {});
      throw new Failure(response.status === 200 ? 'file_too_large' : 'file_download_failed');
    }
    return response;
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure('file_download_failed');
  }
}

export async function downloadBytes(url: string, max: number, transport: TelegramFetch, deadline: number) {
  const response = await downloadResponse(url,max,transport,deadline);
  try {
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

export async function readFileChunk(response: Response, offset: number) {
  const reader=response.body?.getReader();
  if(!reader) throw new Failure('file_download_failed');
  const bytes=new Uint8Array(FILE_CHUNK_BYTES);
  let scanned=0,copied=0,more=false;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      const start=Math.max(0,offset-scanned);
      scanned+=value.byteLength;
      if(scanned>MAX_TELEGRAM_DOWNLOAD_BYTES) throw new Failure('file_too_large');
      if(start>=value.length) continue;
      const take=Math.min(value.length-start,bytes.length-copied);
      bytes.set(value.subarray(start,start+take),copied);
      copied+=take;
      if(start+take<value.length) {more=true;break;}
    }
    if(!copied) throw new Failure('invalid_file_offset');
    return {bytes:Buffer.from(bytes.subarray(0,copied)),next:more?offset+copied:null};
  } catch(error) {
    if(error instanceof Failure) throw error;
    throw new Failure('file_download_failed');
  } finally {
    void reader.cancel().catch(()=>{});
    reader.releaseLock();
  }
}

export function detectedImageMime(bytes: Buffer) {
  if (bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
      bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  throw new Failure('unsupported_image');
}
