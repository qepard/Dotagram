import {it,expect,vi} from 'vitest';
import {database} from '../support/database';
import {env,subscription,update} from '../support/fixtures';
import {classifyUsageTrigger,deliverUsageRequest} from '../../lib/codex-usage/trigger';
import {publishUsageNotice,submitCodexUsage} from '../../lib/codex-usage/report';
import {issueUsageRequest} from '../../lib/codex-usage/scope';
import {usageEventName} from '../../lib/codex-usage/contracts';
import {subscribe} from '../../lib/events/subscriptions';
import {CallbackClient} from '../../lib/events/callback';
import {normalize} from '../../lib/telegram/normalize';
const group=-1001234567890,topic=42;
const fixture=()=>({...env(database().db),TELEGRAM_TOPIC_CHAT_ID:String(group),DOTAGRAM_CODEX_USAGE_TOPIC_ID:String(topic)});
const message={...update().message,chat:{id:group,type:'supergroup',is_forum:true},is_topic_message:true,message_thread_id:topic};
const incoming={update_id:104,message};
it('intercepts all owner content in the service topic and excludes edits, bots and other actors',()=>{
  const e=fixture();
  expect(classifyUsageTrigger({...incoming,message:{...message,text:'.'}},e)).toMatchObject({handled:true,trigger:{kind:'codex_usage_trigger'}});
  expect(classifyUsageTrigger({...incoming,message:{...message,text:undefined,sticker:{file_id:'synthetic'}}},e)).toMatchObject({handled:true,trigger:{kind:'codex_usage_trigger'}});
  expect(classifyUsageTrigger({update_id:104,edited_message:message},e)).toEqual({handled:true});
  for(const from of [{id:123,is_bot:true},{id:457,is_bot:false}])
    expect(classifyUsageTrigger({...incoming,message:{...message,from}},e)).toEqual({handled:true});
  expect(normalize(incoming,e)).toBeNull();
  const other={...incoming,message:{...message,message_thread_id:43}};
  expect(classifyUsageTrigger(other,e)).toEqual({handled:false});
  expect(normalize(other,e)?.data.topic?.topic_id).toBe(43);
});
it.each([true,false])('routes a deduplicated usage request without Telegram data (dedicated=%s)',async dedicated=>{
  const e=fixture(),cb=new CallbackClient(e.CALLBACK_ALLOWED_ORIGINS),now=Date.now();
  vi.spyOn(cb,'verify').mockResolvedValue();const post=vi.spyOn(cb,'post').mockResolvedValue(new Response(null,{status:204}));
  await subscribe(e,'owner',subscription(),cb,now-1000,async()=>{});
  if(dedicated) await subscribe(e,'owner',{...subscription(),name:usageEventName},cb,now-1000,async()=>{});
  const result=classifyUsageTrigger(incoming,e);
  if(!result.handled||!result.trigger) throw Error('missing trigger');
  const access=async()=>({bot_id:'123',owner_user_id:'456',bot_username:'synthetic_bot'});
  const notice=vi.fn(async()=>({status:'published' as const}));
  expect(await deliverUsageRequest(e,result.trigger,now,cb,()=>now,access,notice)).toBe(true);
  expect(await deliverUsageRequest(e,result.trigger,now,cb,()=>now,access,notice)).toBe(false);
  expect(notice).toHaveBeenCalledOnce();
  expect(post).toHaveBeenCalledOnce();
  const payload=JSON.parse(post.mock.calls[0][4]);
  expect(payload.name).toBe(dedicated?usageEventName:'telegram.message.created');
  expect(Object.keys(payload.data).sort()).toEqual(['instructions','kind','request_id','requested_at']);
  expect(JSON.stringify(payload)).not.toContain(String(group));
  expect(JSON.stringify(payload)).not.toContain(message.text);
});
function reading(now:number){return {status:'available',observed_at:new Date(now).toISOString(),
  limits:[{window:'5 hours',remaining_percent:63,resets_at:new Date(now+3600000).toISOString()}]};}
function transport(){
  return vi.fn(async(url:string,init:RequestInit)=>{
    const method=url.split('/').at(-1),body=JSON.parse(String(init.body));
    expect(body.chat_id).toBe(group);
    if(method==='sendMessage') expect(body.message_thread_id).toBe(topic);
    if(method==='editMessageText') expect(body.message_id).toBe(78);
    return Response.json({ok:true,result:{message_id:78,from:{id:123,is_bot:true},
      chat:{id:group,type:'supergroup'},is_topic_message:true,message_thread_id:topic,text:body.text}});
  });
}
it('publishes once, edits the same report, ignores stale data and leaves unavailable readings untouched',async()=>{
  const e=fixture(),send=transport(),now=Date.now();
  const request_id=issueUsageRequest(e,'evt_'+'a'.repeat(64),now);
  expect(await submitCodexUsage(e,'owner',{...reading(now),request_id},send,now)).toEqual({status:'published'});
  expect(await submitCodexUsage(e,'owner',reading(now),send,now)).toEqual({status:'unchanged'});
  expect(await submitCodexUsage(e,'owner',reading(now-1),send,now)).toEqual({status:'stale'});
  expect(await submitCodexUsage(e,'owner',{status:'unavailable',request_id},send,now)).toEqual({status:'unavailable'});
  await expect(submitCodexUsage(e,'owner',{...reading(now),chat_id:555},send,now)).rejects.toThrow();
  await expect(submitCodexUsage(e,'owner',{...reading(now),request_id:request_id+'x'},send,now)).rejects.toThrow();
  expect(await submitCodexUsage(e,'owner',reading(now+1000),send,now+1000)).toEqual({status:'published'});
  expect(send.mock.calls.map(call=>call[0].split('/').at(-1))).toEqual(['sendMessage','editMessageText']);
});
it('never creates another report after an ambiguous send',async()=>{
  const e=fixture(),send=transport(),now=Date.now();
  send.mockRejectedValueOnce(new Error('connection lost'));
  await expect(submitCodexUsage(e,'owner',reading(now),send,now)).rejects.toThrow('codex_usage_write_unconfirmed');
  await expect(submitCodexUsage(e,'owner',reading(now+1000),send,now+1000)).rejects.toThrow('codex_usage_creation_unconfirmed');
  expect(send).toHaveBeenCalledOnce();
});

it('shows unavailable data and replaces that status with a real report',async()=>{
  const e=fixture(),send=transport(),now=Date.now();
  expect(await submitCodexUsage(e,'owner',{status:'unavailable'},send,now)).toEqual({status:'unavailable'});
  expect(await publishUsageNotice(e,'Waiting',send,now+1,true)).toEqual({status:'unchanged'});
  expect(await submitCodexUsage(e,'owner',reading(now+2000),send,now+2000)).toEqual({status:'published'});
  expect(await publishUsageNotice(e,'Waiting',send,now+3000)).toEqual({status:'unchanged'});
  expect(send.mock.calls.map(call=>call[0].split('/').at(-1))).toEqual(['sendMessage','editMessageText']);
});
it('shows accepted request without waiting for the actual readings',async()=>{
  const e=fixture(),send=transport(),now=Date.now();
  expect(await publishUsageNotice(e,'Waiting',send,now,true)).toEqual({status:'published'});
  expect(await submitCodexUsage(e,'owner',{status:'unavailable'},send,now+1)).toEqual({status:'unavailable'});
  expect(send.mock.calls.map(call=>call[0].split('/').at(-1))).toEqual(['sendMessage','editMessageText']);
});

it('accepts a categorized unavailable result while keeping the channel owner-only',async()=>{
  const e=fixture(),send=transport(),now=Date.now();
  const request_id=issueUsageRequest(e,'evt_'+'b'.repeat(64),now);
  const unavailable={status:'unavailable',request_id,unavailable_reason:'source_unavailable'};
  await expect(submitCodexUsage(e,'other',unavailable,send,now)).rejects.toThrow('unauthorized');
  await expect(submitCodexUsage(e,'owner',{...unavailable,unavailable_reason:'arbitrary text'},send,now)).rejects.toThrow();
  await expect(submitCodexUsage(e,'owner',{...reading(now),unavailable_reason:'no_readings'},send,now)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  expect(await submitCodexUsage(e,'owner',unavailable,send,now)).toEqual({status:'unavailable'});
  expect(JSON.parse(String(send.mock.calls[0][1].body)).text).toContain('Источник показателей недоступен.');
});
