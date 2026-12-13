import { createHmac } from 'node:crypto';
import type { Env } from '../runtime/config';
import { binding, encryptionKey } from './config';

function responseKey(env:Env,id:number) {
  const {botId,ownerId}=binding(env);
  return createHmac('sha256',encryptionKey(env)).update(`telegram-response-status-v1:${botId}:${ownerId}:${id}`).digest('hex');
}
export async function markResponse(env:Env,id:number|undefined) {
  if(id===undefined) return;
  try {
    await env.DB.prepare(`INSERT INTO event_dedup (key,state,claim_token,claim_expires_at,expires_at)
      VALUES (?,'delivered',NULL,0,?) ON CONFLICT(key) DO UPDATE SET expires_at=excluded.expires_at`)
      .bind(responseKey(env,id),Date.now()+120000).run();
  } catch { /* An optional typing marker must not change a Telegram write result. */ }
}
export async function responseWasSent(env:Env,id:number,now:number) {
  try {
    return !!await env.DB.prepare("SELECT 1 FROM event_dedup WHERE key=? AND state='delivered' AND expires_at>?")
      .bind(responseKey(env,id),now).first();
  } catch { return false; }
}
