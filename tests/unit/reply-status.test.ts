import { expect, it } from 'vitest';
import { beginReplyStatus, getReplyStatus, statusTimings } from '../../lib/telegram/reply-status';
import { issueResponseReference } from '../../lib/telegram/response-reference';
import { TelegramService } from '../../lib/telegram/service';
import { database } from '../support/database';
import { botInfo, env } from '../support/fixtures';

const source={chatId:'-100987654321',topicId:39,messageId:500};
const reply='Synthetic reply';
const confirmed=(id:number,text:string)=>({message_id:id,date:1797000000,from:{id:123,is_bot:true},
  chat:{id:Number(source.chatId),type:'supergroup'},message_thread_id:39,text,reply_to_message:{message_id:500}});
function fixture(override?:(method:string,body:any)=>Promise<Response|undefined>|Response|undefined) {
  const config={...env(database().db),TELEGRAM_TOPIC_CHAT_ID:source.chatId};
  const reference=issueResponseReference(config,source);
  const calls:{method:string;body:any}[]=[];
  let id=700;
  const service=new TelegramService(config,Infinity,async (url,init)=>{
    if(new URL(url).hostname==='files.oaiusercontent.com')
      return new Response(new Uint8Array([0xff,0xd8,0xff,0xd9]));
    const method=url.split('/').at(-1)!;
    if(method==='getMe') return Response.json({ok:true,result:botInfo});
    const body=init.body instanceof FormData?Object.fromEntries(init.body):JSON.parse(String(init.body));
    calls.push({method,body});
    const special=await override?.(method,body);
    if(special) return special;
    if(method==='deleteMessage') return Response.json({ok:true,result:true});
    if(method==='editMessageText') return Response.json({ok:true,result:confirmed(body.message_id,body.text)});
    if(method==='sendPhoto') return Response.json({ok:true,result:{...confirmed(id++,''),photo:[{file_id:'synthetic'}]}});
    return Response.json({ok:true,result:confirmed(id++,body.text)});
  });
  return {config,reference,calls,service,
    start:()=>beginReplyStatus(config,source,Date.now()),
    read:()=>getReplyStatus(config,source),
    send:(text=reply)=>service.send({text,response_reference:reference},'owner')};
}

it('waits out a simultaneous first send and never leaves a late banner behind',async()=>{
  let enter!:()=>void, release!:()=>void;
  const started=new Promise<void>(resolve=>{enter=resolve;});
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const f=fixture(async method=>{if(method==='sendMessage'){enter();await gate;}return undefined;});
  await f.start();
  const send=f.send();
  await started;
  const timer=f.service.publishStatus(source,'preparing');
  release();
  expect((await send).message_id).toBe(700);
  await timer;
  expect(f.calls.map(c=>c.method)).toEqual(['sendMessage']);
  expect(await f.read()).toMatchObject({state:'complete',banner_id:null});
});

it('replaces only the first unquoted text by editing the exact confirmed status',async()=>{
  const f=fixture();
  await f.start();
  await Promise.all([f.service.publishStatus(source,'preparing'),f.service.publishStatus(source,'preparing')]);
  expect((await f.send()).message_id).toBe(700);
  expect((await f.send('Separate second answer')).message_id).toBe(701);
  expect(f.calls.map(c=>c.method)).toEqual(['sendMessage','editMessageText','sendMessage']);
  expect(f.calls[1].body).toMatchObject({chat_id:Number(source.chatId),message_id:700,text:reply});
});

it('only falls back after a definite edit rejection and then removes the original banner',async()=>{
  const f=fixture(method=>method==='editMessageText'?
    Response.json({ok:false,error_code:400,description:'cannot edit'}, {status:400}):undefined);
  await f.start();
  await f.service.publishStatus(source,'preparing');
  expect((await f.send()).message_id).toBe(701);
  expect(f.calls.map(c=>c.method)).toEqual(['sendMessage','editMessageText','sendMessage','deleteMessage']);
  expect(f.calls.at(-1)?.body.message_id).toBe(700);
});

it('never sends a second copy or deletes the possible final text after an uncertain edit',async()=>{
  const f=fixture(method=>{if(method==='editMessageText') throw new Error('simulated dropped response');return undefined;});
  await f.start();
  await f.service.publishStatus(source,'preparing');
  await expect(f.send()).rejects.toThrow('ambiguous_write');
  await expect(f.send()).rejects.toThrow('response_outcome_unknown');
  await expect(f.service.closeResponse({response_reference:f.reference},'owner')).rejects.toThrow('response_outcome_unknown');
  expect(f.calls.map(c=>c.method)).toEqual(['sendMessage','editMessageText']);
});

it('sends a quote separately, does not resend after cleanup fails, and keeps the remaining banner available for cleanup',async()=>{
  const f=fixture((method,body)=>{
    if(method==='deleteMessage') return Response.json({ok:false,error_code:403,description:'denied'},{status:403});
    if(body.reply_parameters?.quote) return Response.json({ok:true,result:{...confirmed(701,reply),quote:{text:'fragment'}}});
  });
  await f.start();
  await f.service.publishStatus(source,'preparing');
  const result=await f.service.send({text:reply,response_reference:f.reference,quote:{text:'fragment'}},'owner');
  expect(result.message_id).toBe(701);
  expect(f.calls.map(c=>c.method)).toEqual(['sendMessage','sendMessage','deleteMessage']);
  expect(await f.read()).toMatchObject({state:'complete',banner_id:700});
});

it('sends a photo separately and only then deletes the status',async()=>{
  const f=fixture();
  await f.start();
  await f.service.publishStatus(source,'preparing');
  const photo=await f.service.sendMedia({response_reference:f.reference,file:{
    download_url:'https://files.oaiusercontent.com/photo',file_id:'file_synthetic',
  }},'owner','photo');
  expect(photo.message_id).toBe(701);
  expect(f.calls.map(c=>c.method)).toEqual(['sendMessage','sendPhoto','deleteMessage']);
  expect(f.calls.at(-1)?.body.message_id).toBe(700);
});

it('clears the banner at timeout, still accepts a late reply, and closes intentional silence',async()=>{
  const f=fixture();
  await f.start();
  await f.service.publishStatus(source,'preparing');
  await f.service.expireStatus(source);
  expect(f.calls[1]).toMatchObject({method:'deleteMessage',body:{message_id:700}});
  expect((await f.send()).message_id).toBe(701);
  const quiet=fixture();
  await quiet.start();
  await quiet.service.publishStatus(source,'preparing');
  expect(await quiet.service.closeResponse({response_reference:quiet.reference},'owner')).toEqual({closed:true,cleanup_pending:false});
  await quiet.service.expireStatus(source);
  expect(quiet.calls.map(c=>c.method)).toEqual(['sendMessage','deleteMessage']);
  expect(quiet.calls[1].body.message_id).toBe(700);
});

it('keeps a confirmed failure status when the waiting timer expires',async()=>{
  const f=fixture();
  await f.start();
  await f.service.publishStatus(source,'failed');
  await f.service.expireStatus(source);
  expect(f.calls.map(call=>call.method)).toEqual(['sendMessage']);
  expect(await f.read()).toMatchObject({banner_stage:'failed',banner_id:700});
});

it('fails closed on a signed reply with a different source id',async()=>{
  const f=fixture();
  await f.start();
  await expect(f.service.send({text:reply,reply_to_message_id:999,response_reference:f.reference},'owner')).rejects.toThrow('invalid_topic_reply');
  expect(f.calls).toHaveLength(0);
  expect(statusTimings(f.config)).toEqual({delay:5000,timeout:20000});
});
