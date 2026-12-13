import { createHmac, randomUUID } from 'node:crypto';
import { Failure, type Env } from '../runtime/config';
import { binding, encryptionKey } from './config';
import type { Source } from './response-reference';

type State='pending'|'complete'|'no_reply'|'uncertain';
type Stage='preparing'|'unconfirmed'|'failed';
export type ReplyStatus = {state:State;banner_id:number|null;banner_stage:Stage|null;attempted:number};
type Change=Partial<ReplyStatus>;
export const statusText:Record<Stage,string>={
  preparing:'Готовлю ответ…',unconfirmed:'Ответ пока не удалось подтвердить',failed:'Не удалось запустить ответ',
};
const LEASE_MS=75000;
const RETENTION_MS=47*60*60*1000;
const pause=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));

function key(env:Env,source:Source) {
  const {botId,ownerId}=binding(env);
  return createHmac('sha256',encryptionKey(env)).update(JSON.stringify([
    'telegram-reply-status-v1',env.OWNER_USER_ID,botId,ownerId,source.chatId,source.topicId??null,source.messageId,
  ])).digest('hex');
}
export function statusTimings(env:Env) {
  const bounded=(value:string|undefined,fallback:number,min:number,max:number)=>{
    const n=Number(value);
    return Number.isInteger(n)&&n>=min&&n<=max?n:fallback;
  };
  const timeout=bounded(env.DOTAGRAM_STATUS_TIMEOUT_MS,20000,2000,21000);
  return {delay:Math.min(timeout-1000,bounded(env.DOTAGRAM_STATUS_DELAY_MS,5000,100,15000)),timeout};
}
export async function beginReplyStatus(env:Env,source:Source,now:number) {
  await env.DB.prepare("INSERT OR IGNORE INTO reply_status(key,state,attempted,lock_until,expires_at) VALUES (?,'pending',0,0,?)")
    .bind(key(env,source),now+RETENTION_MS).run();
  await env.DB.prepare('DELETE FROM reply_status WHERE key IN (SELECT key FROM reply_status WHERE expires_at<=? AND lock_until<=? LIMIT 50)')
    .bind(now,now).run();
}
export async function getReplyStatus(env:Env,source:Source) {
  return env.DB.prepare('SELECT state,banner_id,banner_stage,attempted,lock_until FROM reply_status WHERE key=? AND expires_at>?')
    .bind(key(env,source),Date.now()).first<ReplyStatus & {lock_until:number}>();
}
export async function withReplyStatus<T>(env:Env,source:Source,deadline:number,
  work:(state:ReplyStatus,save:(changes:Change)=>Promise<void>)=>Promise<T>):Promise<{value:T}|null> {
  const statusKey=key(env,source),token=randomUUID();
  const until=Math.min(deadline,Date.now()+65000);
  let backoff=125;
  while(Date.now()<until) {
    const now=Date.now();
    const row=await env.DB.prepare(`UPDATE reply_status SET lock_token=?,lock_until=?
      WHERE key=? AND expires_at>? AND lock_until<=? RETURNING state,banner_id,banner_stage,attempted`)
      .bind(token,now+LEASE_MS,statusKey,now,now).first<ReplyStatus>();
    if(row) {
      try {
        const save=async(change:Change)=>{
          const next={...row,...change};
          const changed=await env.DB.prepare(`UPDATE reply_status SET state=?,banner_id=?,banner_stage=?,attempted=?
            WHERE key=? AND lock_token=? AND lock_until>?`)
            .bind(next.state,next.banner_id,next.banner_stage,next.attempted,statusKey,token,Date.now()).run();
          if(!changed.meta.changes) throw new Failure('response_status_lock_lost');
          Object.assign(row,next);
        };
        return {value:await work(row,save)};
      } finally {
        await env.DB.prepare('UPDATE reply_status SET lock_token=NULL,lock_until=0 WHERE key=? AND lock_token=?')
          .bind(statusKey,token).run().catch(()=>{});
      }
    }
    if(!await getReplyStatus(env,source)) return null;
    await pause(Math.min(backoff,Math.max(1,until-Date.now())));
    backoff=Math.min(backoff*2,3000);
  }
  throw new Failure('response_status_busy');
}
