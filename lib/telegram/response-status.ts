import { createHmac } from 'node:crypto';
import type { Env } from '../runtime/config';
import { binding, encryptionKey } from './config';
import type { Destination } from './topic';

function responseKey(env:Env,id:number,target?:Destination) {
  const {botId,ownerId}=binding(env);
  return createHmac('sha256',encryptionKey(env)).update(`telegram-response-status-v1:${botId}:${ownerId}:${target?.chatId??ownerId}:${target?.topicId??''}:${id}`).digest('hex');
}
export async function markResponse(env:Env,id:number|undefined,target?:Destination) {
  if(id===undefined) return;
  try {
    await env.DB.prepare(`INSERT INTO event_dedup (key,state,claim_token,claim_expires_at,expires_at)
      VALUES (?,'delivered',NULL,0,?) ON CONFLICT(key) DO UPDATE SET expires_at=excluded.expires_at`)
      .bind(responseKey(env,id,target),Date.now()+120000).run();
  } catch { /* An optional typing marker must not change a Telegram write result. */ }
}
export async function responseWasSent(env:Env,id:number,now:number,target?:Destination) {
  try {
    return !!await env.DB.prepare("SELECT 1 FROM event_dedup WHERE key=? AND state='delivered' AND expires_at>?")
      .bind(responseKey(env,id,target),now).first();
  } catch { return false; }
}
