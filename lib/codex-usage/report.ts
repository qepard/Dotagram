import { randomUUID } from 'node:crypto';
import { GrammyError } from 'grammy';
import { Failure, type Env } from '../runtime/config';
import { binding } from '../telegram/config';
import { createBot, type TelegramFetch } from '../telegram/client';
import { GENERAL_TOPIC_ID, telegramThread, type Destination } from '../telegram/topic';
import { submitUsageSchema, type UsageStatus, type UsageSubmission } from './contracts';
import { reportKey, usageDestination, verifyUsageRequest } from './scope';

type Row={message_id:number|null;observed_at:number|null;creating:number};
type Report={status:UsageStatus};
const formatTime=(value:string)=>new Date(value).toISOString().replace('T',' ').replace(/\.\d{3}Z$/,' UTC');

export function formatUsage(input:UsageSubmission) {
  const lines=['Лимиты Codex',`Получено: ${formatTime(input.observed_at!)}`];
  for(const limit of input.limits!) {
    const values=[];
    if(limit.remaining_percent!==undefined) values.push(`${limit.remaining_percent}%`);
    if(limit.remaining!==undefined) values.push(`${limit.remaining}${limit.total===undefined?'':` / ${limit.total}`}${limit.unit?` ${limit.unit}`:''}`);
    lines.push('',limit.window,`Осталось: ${values.join(' · ')}`);
    if(limit.updated_at) lines.push(`Обновлено: ${formatTime(limit.updated_at)}`);
    if(limit.resets_at) lines.push(`Сброс: ${formatTime(limit.resets_at)}`);
  }
  return lines.join('\n');
}

function definiteRejection(error:unknown) {
  return error instanceof GrammyError&&error.error_code>=400&&error.error_code<500;
}
function isMessageMissing(error:unknown) {
  return error instanceof GrammyError&&error.error_code===400&&/message to edit not found/i.test(error.description);
}
function unchangedMessage(error:unknown) {
  return error instanceof GrammyError&&error.error_code===400&&/message is not modified/i.test(error.description);
}
function safeError(error:unknown) {
  if(error instanceof GrammyError&&error.error_code===429) return new Failure('rate_limited',error.parameters.retry_after);
  return new Failure(definiteRejection(error)?'codex_usage_telegram_rejected':'codex_usage_write_unconfirmed');
}
function confirms(value:unknown,target:Destination,botId:string,text:string,id?:number):number {
  if(typeof value!=='object'||!value||!('message_id' in value)) throw new Failure('codex_usage_write_unconfirmed');
  const m=value as {message_id:unknown;from?:{id:number;is_bot:boolean};chat?:{id:number;type:string};
    message_thread_id?:number;is_topic_message?:boolean;text?:string};
  if(typeof m.message_id!=='number'||!Number.isSafeInteger(m.message_id)||m.message_id<=0||
    (id!==undefined&&m.message_id!==id)||String(m.from?.id)!==botId||m.from?.is_bot!==true||
    String(m.chat?.id)!==target.chatId||m.chat?.type!=='supergroup'||
    (target.topicId===GENERAL_TOPIC_ID?m.is_topic_message===true:m.message_thread_id!==target.topicId)||m.text!==text)
    throw new Failure('codex_usage_write_unconfirmed');
  return m.message_id;
}

export async function submitCodexUsage(env:Env,principal:string,value:unknown,transport?:TelegramFetch,
  now=Date.now()):Promise<Report> {
  if(principal!==env.OWNER_USER_ID||env.SITES_IDENTITY_VERIFIED!=='true') throw new Failure('unauthorized');
  if(!usageDestination(env)) throw new Failure('codex_usage_unconfigured');
  const input=submitUsageSchema.parse(value);
  const requested=input.request_id?verifyUsageRequest(env,input.request_id,now):undefined;
  if(input.status==='unavailable') {
    const reasons={
      source_unavailable:'Источник показателей недоступен.',
      source_error:'Ошибка при получении показателей.',
      no_readings:'Источник не вернул показатели.',
      access_denied:'Доступ к показателям или их передаче ограничен.',
      other:'Другая причина.',
    };
    const reason=input.unavailable_reason;
    console.info('codex_usage_unavailable',reason??'unspecified');
    const notice='Dot сообщил, что реальные показатели лимитов Codex сейчас недоступны.';
    await publishUsageNotice(env,reason?`${notice}\n${reasons[reason]}`:notice,transport,now);
    return {status:'unavailable'};
  }
  const observed=Date.parse(input.observed_at!);
  if(observed>now+120000||(requested!==undefined&&observed<requested-60000))
    throw new Failure('codex_usage_observation_invalid');
  return writeUsageReport(env,formatUsage(input),observed,transport,now);
}

// Status uses the same message as a future report. Never replace actual readings
// with a status; a fast result can arrive even before callback acknowledgment.
export async function publishUsageNotice(env:Env,text:string,transport?:TelegramFetch,now=Date.now(),onlyIfMissing=false) {
  return writeUsageReport(env,'Лимиты Codex\n'+text,null,transport,now,onlyIfMissing);
}

async function writeUsageReport(env:Env,body:string,observed:number|null,transport:TelegramFetch|undefined,
  now:number,onlyIfMissing=false):Promise<Report> {
  const target=usageDestination(env);
  if(!target) throw new Failure('codex_usage_unconfigured');
  const key=reportKey(env),token=randomUUID();
  await env.DB.prepare('INSERT OR IGNORE INTO codex_usage_report(key,creating,lock_until) VALUES (?,0,0)').bind(key).run();
  const row=await env.DB.prepare(`UPDATE codex_usage_report SET lock_token=?,lock_until=?
    WHERE key=? AND lock_until<=? RETURNING message_id,observed_at,creating`)
    .bind(token,now+30000,key,now).first<Row>();
  if(!row) throw new Failure('codex_usage_report_busy');
  const save=async(message:number|null,timestamp:number|null,creating:number)=>{
    const updated=await env.DB.prepare(`UPDATE codex_usage_report SET message_id=?,observed_at=?,creating=?
      WHERE key=? AND lock_token=?`).bind(message,timestamp,creating,key,token).run();
    if(!updated.meta.changes) throw new Failure('codex_usage_report_lock_lost');
  };
  try {
    if(row.creating) throw new Failure('codex_usage_creation_unconfirmed');
    if(observed===null&&(row.observed_at!==null||onlyIfMissing&&row.message_id!==null)) return {status:'unchanged'};
    if(observed!==null&&row.observed_at!==null&&observed<row.observed_at) return {status:'stale'};
    if(observed!==null&&row.message_id!==null&&row.observed_at===observed) return {status:'unchanged'};
    const {botId}=binding(env);
    const api=createBot(env,Date.now()+15000,transport).api;
    const chat=Number(target.chatId);
    if(row.message_id!==null) {
      try {
        const msg=await api.editMessageText(chat,row.message_id,body);
        confirms(msg,target,botId,body,row.message_id);
        await save(row.message_id,observed,0);
        return {status:'published'};
      } catch(error) {
        if(unchangedMessage(error)) {
          await save(row.message_id,observed,0);
          return {status:'unchanged'};
        }
        if(!isMessageMissing(error)) throw safeError(error);
      }
    }
    // Reserve creation before writing. A lost send response must never produce a second post.
    await save(null,row.observed_at,1);
    let id:number;
    try {
      const msg=await api.sendMessage(chat,body,{message_thread_id:telegramThread(target)});
      id=confirms(msg,target,botId,body);
    } catch(error) {
      if(definiteRejection(error)) await save(null,row.observed_at,0);
      throw safeError(error);
    }
    await save(id,observed,0);
    return {status:'published'};
  } finally {
    await env.DB.prepare('UPDATE codex_usage_report SET lock_token=NULL,lock_until=0 WHERE key=? AND lock_token=?')
      .bind(key,token).run().catch(()=>{});
  }
}
