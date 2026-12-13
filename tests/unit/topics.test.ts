import { expect, it, vi } from 'vitest';
import { env, update } from '../support/fixtures';
import { matchesEvent, normalize } from '../../lib/telegram/normalize';
import { readImageReference } from '../../lib/telegram/image-reference';
import { readTopicReference } from '../../lib/telegram/topic';
import { TelegramService } from '../../lib/telegram/service';
import { database } from '../support/database';
import { deliverEvent } from '../../lib/events/delivery';
import { CallbackClient } from '../../lib/events/callback';
import { subscribe } from '../../lib/events/subscriptions';
import { subscription } from '../support/fixtures';
import { rememberTopicMessage } from '../../lib/telegram/topic-context';

const group='-100987654321';
const forum={id:Number(group),type:'supergroup',is_forum:true};
const config={...env({} as D1Database),TELEGRAM_TOPIC_CHAT_ID:group};
const incoming=(thread:number)=>({update_id:thread,message:{...update().message,chat:forum,
  photo:[{width:24,height:24,file_id:'topic_photo'}],message_thread_id:thread,is_topic_message:true,
  reply_to_message:{message_id:12,message_thread_id:thread+1},quote:{text:'A different thread',position:0}}});

it('allows only the configured owner and forum, and drops replies and quotes from other topics',()=>{
  const raw=incoming(42);
  const one=normalize(raw,config)!;
  expect(one.data).toMatchObject({chat_id:group,reply_to_message_id:null,topic:{topic_id:42}});
  expect(one.data.quote).toBeUndefined();
  expect(normalize(raw,{...config,TELEGRAM_TOPIC_CHAT_ID:'-100111'})).toBeNull();
  expect(normalize({...raw,message:{...raw.message,from:{id:400,is_bot:false}}},config)).toBeNull();
  expect(matchesEvent(one,one.name,{topic_id:42})).toBe(true);
  expect(matchesEvent(one,one.name,{topic_id:43})).toBe(false);
  expect(matchesEvent(one,one.name,{})).toBe(true);
  expect(matchesEvent(one,one.name,{dm_only:true})).toBe(false);
  const second=normalize(incoming(43),config)!;
  const target=readTopicReference(config,'owner',one.data.topic!.topic_reference);
  const other=readTopicReference(config,'owner',second.data.topic!.topic_reference);
  const file=one.data.file!.file_reference;
  expect(readImageReference(config,'owner',file,Date.now(),target)).toBe('topic_photo');
  expect(()=>readImageReference(config,'owner',file,Date.now(),other)).toThrow('invalid_image_reference');
  expect(()=>readImageReference(config,'owner',file,Date.now())).toThrow('invalid_image_reference');
  expect(()=>readTopicReference(config,'other',one.data.topic!.topic_reference)).toThrow('invalid_topic_reference');
});

it('delivers a topic event to only that subscription, even beside a DM subscription',async()=>{
  const e={...config,DB:database().db};
  const cb=new CallbackClient(e.CALLBACK_ALLOWED_ORIGINS);
  vi.spyOn(cb,'verify').mockResolvedValue();
  const post=vi.spyOn(cb,'post').mockResolvedValue(new Response(null,{status:204}));
  const s=subscription();
  for(const id of [undefined,42,43]) await subscribe(e,'owner',{...s,arguments:id?{topic_id:id}:{},
    delivery:{...s.delivery,url:`https://receiver.example.com/${id??'dm'}`}},cb,1000,async()=>{});
  const acknowledge=vi.fn(async()=>{});
  await deliverEvent(e,normalize(incoming(42),e)!,2000,{callbacks:cb,clock:()=>2000,access:async()=>{},
    processing:async()=>{},acknowledge});
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0][0]).toBe('https://receiver.example.com/42');
  expect(acknowledge).toHaveBeenCalledExactlyOnceWith({chatId:group,topicId:42},20,expect.any(Number));
});

it('delivers new topics through an existing default subscription and includes only their previous context',async()=>{
  const {db,sqlite}=database();
  const e={...config,DB:db};
  const cb=new CallbackClient(e.CALLBACK_ALLOWED_ORIGINS);
  vi.spyOn(cb,'verify').mockResolvedValue();
  const post=vi.spyOn(cb,'post').mockResolvedValue(new Response(null,{status:204}));
  const s=subscription();
  await subscribe(e,'owner',s,cb,1000,async()=>{});
  await subscribe(e,'owner',{...s,arguments:{dm_only:true},delivery:{...s.delivery,url:'https://receiver.example.com/dm'}},
    cb,1000,async()=>{});
  for(const [topicId,id,text] of [[42,4,'Synthetic context A'],[43,5,'Synthetic context B'],[42,6,'Synthetic context A2']] as const)
    await rememberTopicMessage(e,{chatId:group,topicId},id,{role:'bot',text},1500,1500);
  await deliverEvent(e,normalize(incoming(42),e)!,2000,{callbacks:cb,clock:()=>2000,access:async()=>{},
    processing:async()=>{},acknowledge:async()=>{}});
  expect(post).toHaveBeenCalledOnce();
  expect(post.mock.calls[0][0]).toBe(s.delivery.url);
  const topic=JSON.parse(post.mock.calls[0][4]).data.topic;
  expect(topic.context.map((entry:{text:string})=>entry.text)).toEqual(['Synthetic context A','Synthetic context A2']);
  expect(JSON.stringify(sqlite.prepare('SELECT * FROM topic_context').all())).not.toContain('Synthetic context A');
});

it('treats a topic-less forum message as General, never as the private DM',()=>{
  const raw=incoming(42);
  const {message_thread_id,is_topic_message,...message}=raw.message;
  const event=normalize({...raw,message},config)!;
  expect(event.data).toMatchObject({chat_id:group,topic:{topic_id:1}});
});

it('never permits an unconfigured forum or an unverified reply target to mutate Telegram',async()=>{
  const transport=vi.fn();
  const unconfigured=new TelegramService({...config,TELEGRAM_TOPIC_CHAT_ID:undefined},Infinity,transport);
  await expect(unconfigured.manageTopic({action:'create',name:'Synthetic'},'owner')).rejects.toThrow('topic_chat_unconfigured');
  const tool=new TelegramService(config,Infinity,transport);
  const target=normalize(incoming(42),config)!.data.topic!.topic_reference;
  await expect(tool.send({text:'Synthetic reply',topic_reference:target,reply_to_message_id:10},'owner'))
    .rejects.toThrow('invalid_topic_reply');
  expect(transport).not.toHaveBeenCalled();
});
