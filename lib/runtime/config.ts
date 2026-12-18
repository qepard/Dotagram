export interface Env {
  DB: D1Database;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  TELEGRAM_OWNER_USER_ID: string;
  TELEGRAM_TOPIC_CHAT_ID?: string;
  DOTAGRAM_CODEX_USAGE_TOPIC_ID?: string;
  DOTAGRAM_STATUS_DELAY_MS?: string;
  DOTAGRAM_STATUS_TIMEOUT_MS?: string;
  TELEGRAM_BOT_INFO: string;
  OWNER_USER_ID: string;
  SUBSCRIPTION_ENCRYPTION_KEY: string;
  CALLBACK_ALLOWED_ORIGINS: string;
  SITES_IDENTITY_VERIFIED: string;
}
export class Failure extends Error {
  constructor(public category: string, public retryAfter?: number) { super(category); }
}
export function requireConfig(env: Env, keys: (keyof Env)[]) {
  if (keys.some(key => !env[key])) throw new Failure('configuration_missing');
}
export function owner(request: Request, env: Env) {
  requireConfig(env, ['OWNER_USER_ID']);
  if (env.SITES_IDENTITY_VERIFIED !== 'true') throw new Failure('identity_boundary_unverified');
  const principal = request.headers.get('oai-authenticated-user-id');
  if (!principal || principal !== env.OWNER_USER_ID) throw new Failure('unauthorized');
  return principal;
}
export async function boundedBytes(request: {body:ReadableStream<Uint8Array>|null}, max: number) {
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.byteLength;
      if (length > max) { await reader.cancel(); throw new Failure('body_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(length); let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return bytes;
}
export async function boundedText(request: {body:ReadableStream<Uint8Array>|null}, max: number) {
  return new TextDecoder('utf-8', { fatal: true }).decode(await boundedBytes(request,max));
}
