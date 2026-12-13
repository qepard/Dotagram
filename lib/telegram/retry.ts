import { createHmac } from 'node:crypto';
import { equal } from '../runtime/crypto';
import type { Env } from '../runtime/config';
import { binding, encryptionKey } from './config';

function retrySignature(env:Env,id:number) {
  const {botId,ownerId}=binding(env);
  return createHmac('sha256',encryptionKey(env)).update(`telegram-manual-retry-v1:${botId}:${ownerId}:${id}`)
    .digest('base64url').slice(0,22);
}
export function retryButton(env:Env,id:number) {
  return `retry:${id}:${retrySignature(env,id)}`;
}
export function verifiedRetry(env:Env,value:string,id:number) {
  return value.length<=64&&equal(value,retryButton(env,id));
}
