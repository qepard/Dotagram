import { z } from 'zod';
import { Failure, type Env } from '../runtime/config';
import { decrypt, hash } from '../runtime/crypto';
import { cleanup, type Subscription } from '../storage';
import { binding } from '../telegram/config';
import { TelegramService } from '../telegram/service';
import { CallbackClient } from '../events/callback';
import { beginOnce } from '../events/dedup';
import { DELIVERY_MS } from '../events/budget';
import { usageEventName, usageInstructions } from './contracts';
import { issueUsageRequest, usageDestination } from './scope';
import { publishUsageNotice } from './report';

export type UsageTrigger={kind:'codex_usage_trigger';eventId:string};
const updateFields=z.object({
  update_id:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  message:z.object({
    message_id:z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    chat:z.object({id:z.number().int(),type:z.string(),is_forum:z.boolean().optional()}),
    message_thread_id:z.number().int().optional(),is_topic_message:z.boolean().optional(),
    from:z.object({id:z.number().int().positive(),is_bot:z.boolean()}).optional(),
    sender_chat:z.unknown().optional(),business_connection_id:z.unknown().optional(),
    sender_business_bot:z.unknown().optional(),
  }).optional(),
});
const routeFields=updateFields.shape.message.unwrap().pick({chat:true,message_thread_id:true,is_topic_message:true});
const envelope=z.object({message:routeFields.optional(),edited_message:routeFields.optional()});
type Classification={handled:false}|{handled:true;trigger?:UsageTrigger};

export function classifyUsageTrigger(value:unknown,env:Env):Classification {
  const target=usageDestination(env);
  if(!target) return {handled:false};
  const parsed=envelope.safeParse(value);
  if(!parsed.success) return {handled:false};
  const message=parsed.data.message??parsed.data.edited_message;
  if(!message||String(message.chat.id)!==target.chatId||
    (message.is_topic_message?message.message_thread_id:1)!==target.topicId) return {handled:false};
  // Every update from this route is service traffic, including ignored edits and bot posts.
  if(!parsed.data.message||parsed.data.edited_message||message.chat.type!=='supergroup'||!message.chat.is_forum)
    return {handled:true};
  const full=updateFields.safeParse(value);
  const owner=full.success?full.data.message:undefined;
  const {botId,ownerId}=binding(env);
  if(!owner?.from||owner.from.is_bot||String(owner.from.id)!==ownerId||
    owner.sender_chat!==undefined||owner.business_connection_id!==undefined||owner.sender_business_bot!==undefined)
    return {handled:true};
  const eventId='evt_'+hash(JSON.stringify(['codex-usage-request-v1',botId,full.data!.update_id]));
  return {handled:true,trigger:{kind:'codex_usage_trigger',eventId}};
}

export async function deliverUsageRequest(env:Env,trigger:UsageTrigger,acceptedAt:number,
  callbacks=new CallbackClient(env.CALLBACK_ALLOWED_ORIGINS), clock=Date.now,
  access=(deadline:number)=>new TelegramService(env,deadline).identity(),
  notice=(text:string)=>publishUsageNotice(env,text,undefined,clock())) {
  if(env.SITES_IDENTITY_VERIFIED!=='true'||!env.OWNER_USER_ID||!usageDestination(env)) throw new Failure('codex_usage_unavailable');
  const {botId,ownerId}=binding(env);
  await cleanup(env,clock());
  const deadline=acceptedAt+DELIVERY_MS;
  const rows=await env.DB.prepare(`SELECT * FROM subscriptions WHERE owner=? AND bot_id=? AND telegram_owner=?
    AND active=1 AND expires_at>? AND created_at<=? AND args='{}' AND name IN (?,?)
    ORDER BY CASE WHEN name=? THEN 0 ELSE 1 END, created_at, id`)
    .bind(env.OWNER_USER_ID,botId,ownerId,clock(),acceptedAt,usageEventName,'telegram.message.created',usageEventName)
    .all<Subscription>();
  // Prefer the dedicated subscription. A default legacy subscription is also a supported control-event carrier.
  // Choose only one callback because this request has one intended controlling Dot.
  const sub=rows.results.find(row=>!!row.secret);
  if(clock()>=deadline) return false;
  if(!await beginOnce(env,trigger.eventId,'codex-usage-request',clock())) return false;
  const inform=async(text:string)=>{
    try { await notice(text); }
    catch { console.warn('codex_usage_notice_unconfirmed'); }
  };
  if(!sub) {
    console.warn('codex_usage_subscription_missing');
    await inform('Нет активной подписки Dot на запрос лимитов. Подключите событие codex.usage.requested.');
    return false;
  }
  try { await access(deadline); }
  catch(error) {
    if(error instanceof Failure&&['installation_revoked','installation_mismatch'].includes(error.category))
      await env.DB.prepare('DELETE FROM subscriptions WHERE id=? AND owner=?').bind(sub.id,env.OWNER_USER_ID).run();
    await inform('Не удалось проверить подключение Dotagram.');
    throw error;
  }
  if(clock()>=deadline) return false;
  const now=clock();
  const data={kind:'codex_usage_request',request_id:issueUsageRequest(env,trigger.eventId,now),
    requested_at:new Date(now).toISOString(),instructions:usageInstructions};
  const payload=JSON.stringify({eventId:trigger.eventId,name:sub.name,timestamp:data.requested_at,data,cursor:null});
  const secret=await decrypt(sub.secret!,env.SUBSCRIPTION_ENCRYPTION_KEY,sub.id);
  const previous=sub.previous_secret&&(sub.previous_secret_expires_at??0)>now?
    await decrypt(sub.previous_secret,env.SUBSCRIPTION_ENCRYPTION_KEY,sub.id):undefined;
  if(!await env.DB.prepare('SELECT id FROM subscriptions WHERE id=? AND active=1 AND expires_at>?')
    .bind(sub.id,clock()).first()) return false;
  // Publish before launching Dot so a fast submission cannot race the pending write.
  await inform('Запрашиваю реальные показатели у Dot.');
  try {
    const response=await callbacks.post(sub.callback,secret,sub.id,trigger.eventId,payload,clock(),deadline,previous);
    void response.body?.cancel().catch(()=>{});
    if(response.ok) {
      console.info('codex_usage_request_accepted',sub.name===usageEventName?'dedicated':'existing');
    } else {
      console.warn('codex_usage_callback_rejected',response.status);
      const text=response.status>=400&&response.status<500
        ? 'Dot отклонил запрос лимитов. Проверьте подписку codex.usage.requested.'
        : 'Не удалось подтвердить приём запроса лимитов у Dot.';
      await inform(text);
    }
    return response.ok;
  } catch {
    console.warn('codex_usage_callback_unconfirmed');
    await inform('Не удалось подтвердить приём запроса лимитов у Dot.');
    return false;
  }
}
