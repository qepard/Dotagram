// Exercise the built application with synthetic outbound services only. No test
// routes, transport overrides, fixtures or credentials enter the production bundle.
import {Miniflare} from 'miniflare';
import {readFileSync,readdirSync} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';
import {Webhook} from 'standardwebhooks';
const scenario=process.argv.find(v=>v.startsWith('--scenario='))?.split('=')[1]??'success';
assert.ok(['success','retry','exhaustion','permanent','rate-limit','timeout','interrupt','fanout','duplicate','notice-failure','status'].includes(scenario));
const root=resolve('dist/server'),secret=`whsec_${Buffer.alloc(32,7).toString('base64')}`;
const bot={id:123,is_bot:true,first_name:'Synthetic',username:'synthetic_bot',can_join_groups:false,can_read_all_group_messages:false,supports_inline_queries:false};
const forum={id:-100987654321,type:'supergroup',is_forum:true};
const bindings={OWNER_USER_ID:'owner',SITES_IDENTITY_VERIFIED:'true',TELEGRAM_BOT_TOKEN:'123:synthetic',TELEGRAM_BOT_INFO:JSON.stringify(bot),
  TELEGRAM_OWNER_USER_ID:'456',TELEGRAM_TOPIC_CHAT_ID:String(forum.id),TELEGRAM_WEBHOOK_SECRET:'synthetic_secret',
  SUBSCRIPTION_ENCRYPTION_KEY:Buffer.alloc(32,5).toString('base64'),CALLBACK_ALLOWED_ORIGINS:'https://receiver.example.com',
  ...(['status','timeout'].includes(scenario)?{DOTAGRAM_STATUS_DELAY_MS:'200',DOTAGRAM_STATUS_TIMEOUT_MS:'2300'}:{})};
const modules=readdirSync(root,{recursive:true}).filter(f=>String(f).endsWith('.js')).map(String).sort((a,b)=>a==='index.js'?-1:b==='index.js'?1:a.localeCompare(b));
let callbacks=0,typing=0,notices=0,verified=0,ack=false,inflight=0,maxInflight=0;
let imageReference;
let fileReference;
const receivedTopics=[];
const topicWrites=[];
const banners=new Map(),statusActions=[];
let nextBanner=800;
const statusTexts=['Готовлю ответ…','Не удалось запустить ответ'];
const mediaRequests=[];
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==','base64');
const photo={file_id:'synthetic_photo',width:1,height:1};
let release;const gate=new Promise(r=>{release=r;});const pause=ms=>new Promise(r=>setTimeout(r,ms));
const sent=(text,id=99)=>({message_id:id,date:1794000000,from:{id:123,is_bot:true},chat:{id:456,type:'private'},text});
const options={modules:modules.map(file=>({type:'ESModule',path:resolve(root,file)})),modulesRoot:root,
  compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],d1Persist:resolve('.wrangler/smoke',crypto.randomUUID()),
  assets:{directory:resolve('dist/client'),routerConfig:{has_user_worker:true}},bindings,
  outboundService:async request=>{
    const url=new URL(request.url);
    if(url.origin==='https://receiver.example.com') {
      const raw=await request.text(),headers=Object.fromEntries(request.headers),payload=new Webhook(secret).verify(raw,headers);
      if(payload.type==='verification') {verified++;return Response.json({challenge:payload.challenge});}
      callbacks++;
      if(payload.data.reaction) {assert.equal(payload.data.message_id,99);assert.equal(payload.data.reaction.current[0].emoji,'👍');}
      else if(payload.data.image) {imageReference=payload.data.image.image_reference;assert.equal(payload.data.text,'');}
      else if(payload.data.file) {fileReference=payload.data.file.file_reference;assert.equal(payload.data.file.file_name,'synthetic.txt');}
      else assert.equal(payload.data.text,'Synthetic owner text');
      assert.equal(payload.eventId,headers['webhook-id']);
      if(payload.data.topic) {
        assert.equal(payload.data.chat_id,String(forum.id));
        assert.equal(url.pathname,payload.data.topic.topic_id===53?'/callback':`/thread-${payload.data.topic.topic_id}`);
        receivedTopics.push(payload.data);
      } else assert.equal(payload.data.chat_id,'456');
      assert.equal(payload.cursor,null);
      await gate;assert.ok(ack);
      if(scenario==='timeout'||scenario==='interrupt') {await pause(8000);return new Response(null,{status:503});}
      if(scenario==='fanout') {inflight++;maxInflight=Math.max(maxInflight,inflight);await pause(100);inflight--;}
      const status=scenario==='permanent'?410:scenario==='rate-limit'?429:['exhaustion','notice-failure'].includes(scenario)?429:scenario==='retry'&&callbacks===1?429:204;
      return new Response(null,{status,headers:scenario==='rate-limit'?{'retry-after':'60'}:{}});
    }
    if(url.origin==='https://files.oaiusercontent.com') return new Response(png,{headers:{'Content-Type':'image/png','Content-Length':String(png.length)}});
    assert.equal(url.origin,'https://api.telegram.org');const method=url.pathname.split('/').at(-1);
    if(url.pathname.startsWith('/file/')) {
      mediaRequests.push(url.pathname);
      if(url.pathname.endsWith('/synthetic.txt')) return new Response('Synthetic document',{headers:{'Content-Type':'text/plain'}});
      assert.equal(url.pathname,'/file/bot123:synthetic/photos/synthetic.png');
      return new Response(png,{headers:{'Content-Type':'image/png'}});
    }
    if(method==='sendPhoto'||method==='sendDocument') {
      mediaRequests.push(method);
      const field=method==='sendPhoto'?'photo':'document';
      const form=await request.formData();
      const file=form.get(field);
      assert.equal(form.get('chat_id'),'456');assert.equal(form.get('caption'),'Synthetic caption');
      assert.deepEqual(JSON.parse(form.get('reply_parameters')),{message_id:20,allow_sending_without_reply:false});
      assert.equal(file.name,'synthetic report.png');assert.deepEqual(Buffer.from(await file.arrayBuffer()),png);
      return Response.json({ok:true,result:{...sent(undefined),caption:'Synthetic caption',reply_to_message:{message_id:20},
        [field]:field==='photo'?[photo]:{file_id:'synthetic_document'}}});
    }
    const body=await request.json();
    if(method==='getMe') return Response.json({ok:true,result:bot});
    if(method==='getForumTopicIconStickers')
      return Response.json({ok:true,result:[{custom_emoji_id:'765',emoji:'⭐'}]});
    if(method==='pinChatMessage'||method==='unpinChatMessage') {
      assert.equal(body.chat_id,forum.id);assert.equal(body.message_id,99);
      topicWrites.push(method);
      return Response.json({ok:true,result:true});
    }
    if(method==='getChat'||method==='getChatMember'||method.endsWith('ForumTopic')) {
      assert.equal(body.chat_id,forum.id);
      if(method==='getChat') return Response.json({ok:true,result:forum});
      if(method==='getChatMember') return Response.json({ok:true,result:{status:'administrator',
        can_manage_topics:true,can_delete_messages:true,can_pin_messages:true}});
      topicWrites.push(method);
      if(method==='createForumTopic') {
        assert.equal(body.icon_custom_emoji_id,'765');
        return Response.json({ok:true,result:{message_thread_id:51,name:body.name}});
      }
      if(method.endsWith('GeneralForumTopic')) assert.equal(body.message_thread_id,undefined);
      else if(method==='deleteForumTopic') assert.equal(body.message_thread_id,52);
      else assert.equal(body.message_thread_id,51);
      return Response.json({ok:true,result:true});
    }
    if(method==='unpinAllForumTopicMessages'||method==='unpinAllGeneralForumTopicMessages') {
      assert.equal(body.chat_id,forum.id);
      assert.equal(body.message_thread_id,method==='unpinAllForumTopicMessages'?51:undefined);
      topicWrites.push(method);
      return Response.json({ok:true,result:true});
    }
    if(method==='getFile') {
      mediaRequests.push(method);
      if(body.file_id==='synthetic_text') return Response.json({ok:true,result:{file_id:'synthetic_text',file_path:'documents/synthetic.txt'}});
      assert.equal(body.file_id,photo.file_id);
      return Response.json({ok:true,result:{file_id:photo.file_id,file_unique_id:'synthetic_unique',file_path:'photos/synthetic.png'}});
    }
    if(method==='setMessageReaction') assert.notEqual(body.reaction?.[0]?.emoji,'👀');
    if(method==='sendMessage'&&statusTexts.includes(body.text)) {
      const id=nextBanner++;
      const chat=body.chat_id===forum.id?forum:sent('').chat;
      const banner={...sent(body.text,id),chat,message_thread_id:body.message_thread_id,
        reply_to_message:{message_id:body.reply_parameters.message_id}};
      banners.set(id,banner);
      statusActions.push({method,id,body});
      if(body.text===statusTexts[1]&&body.chat_id===456)
        assert.equal(body.reply_markup.inline_keyboard[0][0].text,'Повторить');
      if(body.text!==statusTexts[0]) notices++;
      if(scenario==='notice-failure') return Response.json({ok:false,error_code:403,description:'blocked'});
      return Response.json({ok:true,result:banner});
    }
    if(method==='editMessageText'&&banners.has(body.message_id)) {
      const banner={...banners.get(body.message_id),text:body.text};
      statusActions.push({method,id:body.message_id,body});
      return Response.json({ok:true,result:banner});
    }
    if(method==='deleteMessage'&&banners.has(body.message_id)) {
      statusActions.push({method,id:body.message_id,body});
      banners.delete(body.message_id);
      return Response.json({ok:true,result:true});
    }
    if(body.chat_id===forum.id){
      assert.ok([51,52,53].includes(body.message_thread_id));
      if(method==='sendChatAction') return Response.json({ok:true,result:true});
      assert.equal(method,'sendMessage');
      return Response.json({ok:true,result:{...sent(body.text),chat:forum,message_thread_id:body.message_thread_id,
        ...(body.reply_parameters?{reply_to_message:{message_id:body.reply_parameters.message_id}}:{})}});
    }
    assert.equal(body.chat_id,456);
    if(method==='sendChatAction') {assert.equal(body.action,'typing');typing++;return Response.json({ok:true,result:true});}
    if(method==='sendMessage') {
      if(body.text.includes("couldn't confirm") || body.text.includes("Повторить")) {notices++;assert.equal(body.reply_parameters.message_id,20);
        if(body.text.includes("Повторить")) assert.equal(body.reply_markup.inline_keyboard[0][0].text,'Повторить');
        else assert.equal(body.reply_markup,undefined);
        if(scenario==='notice-failure') return Response.json({ok:false,error_code:403,description:'blocked'});}
      const reply=body.reply_parameters;
      if(reply?.quote) {
        assert.deepEqual(reply,{message_id:21,allow_sending_without_reply:false,
          quote:'owner',quote_position:10,quote_entities:[{type:'bold',offset:0,length:5}]});
      }
      return Response.json({ok:true,result:{...sent(body.text),...(reply?{reply_to_message:{message_id:reply.message_id}}:{}),
        ...(reply?.quote?{quote:{text:reply.quote,position:reply.quote_position}}:{})}});
    }
    if(method==='editMessageText') return Response.json({ok:true,result:sent(body.text,body.message_id)});
    assert.ok(['deleteMessage','setMessageReaction'].includes(method));return Response.json({ok:true,result:true});
  }};
let runtime=new Miniflare(options);
try {
  assert.equal((await runtime.dispatchFetch('http://localhost/health')).status,200);
  let db=await runtime.getD1Database('DB');
  for(const file of readdirSync('drizzle').filter(f=>f.endsWith('.sql')).sort())
    for(const sql of readFileSync(`drizzle/${file}`,'utf8').split('--> statement-breakpoint').map(s=>s.trim()).filter(Boolean)) await db.prepare(sql).run();
  const tables=(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").all()).results.map(r=>r.name).sort();
  assert.deepEqual(tables,['codex_usage_report','event_dedup','reply_status','subscriptions','topic_context']);
  for(const principal of ['owner','other']) {
    const page=await runtime.dispatchFetch('http://localhost/setup',{headers:{'oai-authenticated-user-id':principal,'oai-authenticated-user-email':'synthetic@example.com'}});
    const html=await page.text();assert.equal(page.status,200);assert.equal(html.includes('TELEGRAM_BOT_TOKEN'),principal==='owner');
    assert.ok(!html.includes('123:synthetic')&&!html.includes('synthetic_secret'));
  }
  async function rpc(method,params={},principal='owner') {
    const response=await runtime.dispatchFetch('http://localhost/mcp',{method:'POST',headers:{'content-type':'application/json',Accept:'application/json','Mcp-Method':method,'Mcp-Name':params.name??'','MCP-Protocol-Version':'2026-07-28','oai-authenticated-user-id':principal},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method,params:{...params,_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28','io.modelcontextprotocol/clientInfo':{name:'synthetic-worker',version:'1'},'io.modelcontextprotocol/clientCapabilities':{}}}})});
    if(principal!=='owner') {assert.equal(response.status,403);return;}
    const json=await response.json();assert.equal(response.status,200);assert.equal(json.error,undefined,JSON.stringify(json));return json.result;
  }
  await rpc('tools/list',{},'other');await rpc('tools/list',{},'');
  assert.ok((await rpc('server/discover')).supportedVersions.includes('2026-07-28'));
  assert.equal((await rpc('tools/list')).tools.length,13);assert.equal((await rpc('events/list')).events.length,4);
  async function tool(name,args={}) {const result=await rpc('tools/call',{name,arguments:args});assert.ok(!result.isError,
    `${name}: ${JSON.stringify(result)}. Media requests: ${mediaRequests.join(', ')}`);return result.structuredContent;}
  assert.equal((await tool('telegram_get_connection_info')).bot_id,'123');
  const message=await tool('telegram_send_message',{text:'Synthetic outbound'});
  const quoted=await tool('telegram_send_message',{text:'Synthetic quote reply',reply_to_message_id:21,
    quote:{text:'owner',position:10,entities:[{type:'bold',offset:0,length:5}]}});
  assert.equal(quoted.reply_to_message_id,21);
  await tool('telegram_edit_message',{message_reference:message.message_reference,text:'Synthetic edited'});
  await tool('telegram_delete_message',{message_reference:message.message_reference});
  await tool('telegram_set_reaction',{message_id:20,emoji:'👍'});await tool('telegram_set_reaction',{message_id:20,emoji:null});
  const params={name:'telegram.message.created',arguments:{},ttlMs:null,delivery:{mode:'webhook',url:'https://receiver.example.com/callback',secret}};
  const sub=await rpc('events/subscribe',params);assert.ok(sub.id.startsWith('sub_'));assert.equal(verified,1);
  if(scenario==='fanout') for(let i=1;i<6;i++) await rpc('events/subscribe',{...params,delivery:{...params.delivery,url:`https://receiver.example.com/callback/${i}`}});
  const update={update_id:10,message:{message_id:20,date:1794000000,chat:{id:456,type:'private'},from:{id:456,is_bot:false},text:'Synthetic owner text'}};
  async function ingress(body=update,token='synthetic_secret') {return runtime.dispatchFetch('http://localhost/telegram/webhook',{method:'POST',headers:{'X-Telegram-Bot-Api-Secret-Token':token},body:JSON.stringify(body)});}
  if(scenario==='status') {
    const observed=async predicate=>{
      const end=Date.now()+4500;
      while(!predicate()&&Date.now()<end) await pause(20);
      assert.ok(predicate());
    };
    const topicUpdate=id=>({update_id:id,message:{...update.message,message_id:id,chat:forum,message_thread_id:53,is_topic_message:true}});
    assert.equal((await ingress(topicUpdate(600))).status,200);
    ack=true;release();
    await observed(()=>statusActions.some(a=>a.body.reply_parameters?.message_id===600));
    const first=statusActions.find(a=>a.body.reply_parameters?.message_id===600);
    const event=receivedTopics.find(data=>data.message_id===600);
    assert.ok(event?.response_reference);
    const answer=await tool('telegram_send_message',{text:'Synthetic final text',response_reference:event.response_reference});
    assert.equal(answer.message_id,first.id);
    assert.equal(answer.reply_to_message_id,600);
    await ingress(topicUpdate(600));
    await pause(250);
    assert.equal(receivedTopics.filter(data=>data.message_id===600).length,1);
    assert.equal(statusActions.filter(a=>a.body.reply_parameters?.message_id===600).length,1);
    await ingress(topicUpdate(601));
    await observed(()=>statusActions.some(a=>a.method==='sendMessage'&&a.body.reply_parameters?.message_id===601));
    const second=statusActions.find(a=>a.method==='sendMessage'&&a.body.reply_parameters?.message_id===601);
    await observed(()=>statusActions.some(a=>a.method==='deleteMessage'&&a.id===second.id));
    const quiet=receivedTopics.find(data=>data.message_id===601);
    await tool('telegram_close_response',{response_reference:quiet.response_reference});
    assert.equal(statusActions.filter(a=>a.method==='deleteMessage'&&a.id===second.id).length,1);
    console.log(JSON.stringify({scenario,result:'pass'}));
  } else {
  assert.equal((await ingress(update,'wrong')).status,403);
  assert.equal((await ingress({...update,message:{...update.message,from:{id:999,is_bot:false}}})).status,200);assert.equal(callbacks,0);
  const started=Date.now();assert.equal((await ingress()).status,200);const ackMs=Date.now()-started;assert.ok(ackMs<3000);ack=true;release();
  if(scenario==='interrupt') {
    while(!callbacks) await pause(10);
    await runtime.dispose();runtime=new Miniflare(options);db=await runtime.getD1Database('DB');
    const previous=callbacks;await runtime.dispatchFetch('http://localhost/health');await pause(150);assert.equal(callbacks,previous);
    assert.equal((await db.prepare('SELECT count(*) n FROM subscriptions').first()).n,1);
  } else {
    const success=['success','retry','fanout','duplicate'].includes(scenario);
    const end=started+28000;
    while(Date.now()<end && (success?typing===0:scenario==='timeout'?
      !statusActions.some(a=>a.method==='deleteMessage'):notices===0)) await pause(20);
    if(success||scenario==='timeout') assert.ok(typing>=1);
    assert.equal(notices,success||scenario==='timeout'?0:1);
    if(scenario==='timeout') assert.ok(statusActions.some(a=>a.method==='deleteMessage'));
    if(scenario==='duplicate') {await ingress();await pause(150);assert.equal(callbacks,1);assert.equal(typing,1);}
    if(scenario==='fanout') {while(callbacks<6&&Date.now()<end) await pause(20);assert.equal(callbacks,6);assert.ok(maxInflight<=4);}
    if(['permanent','rate-limit'].includes(scenario)) assert.equal(callbacks,1);
    if(['exhaustion','notice-failure'].includes(scenario)) assert.equal(callbacks,3);
    if(scenario==='retry') assert.equal(callbacks,2);
    assert.ok(Date.now()-started<27000);
  }
  const columns=(await db.prepare('PRAGMA table_info(event_dedup)').all()).results.map(r=>r.name);
  assert.deepEqual(columns,['key','state','claim_token','claim_expires_at','expires_at']);
  assert.ok(!JSON.stringify((await db.prepare('SELECT * FROM event_dedup').all()).results).includes('Synthetic owner text'));
  if(scenario==='success') {
    // Exercise the second event through the actual Worker/adapter, with no typing.
    const editParams={...params,name:'telegram.message.updated'};
    await rpc('events/subscribe',editParams);
    const before=callbacks;
    await ingress({update_id:11,edited_message:{...update.message,edit_date:1794000100}});
    const end=Date.now()+2000;
    while(callbacks===before&&Date.now()<end) await pause(10);
    assert.equal(callbacks,before+1);await pause(50);assert.equal(typing,1);
    const {text:messageText,...envelope}=update.message;
    assert.equal((await ingress({update_id:12,message:{...envelope,photo:[photo]}})).status,200);
    const imageDeadline=Date.now()+2000;
    while(!imageReference&&Date.now()<imageDeadline) await pause(10);
    assert.ok(imageReference);
    const imageResult=await rpc('tools/call',{name:'telegram_read_image',arguments:{image_reference:imageReference}});
    assert.deepEqual(imageResult.content,[{type:'image',mimeType:'image/png',data:png.toString('base64')}],
      `Image download requests: ${mediaRequests.join(', ')}`);
    const mediaArgs={file:{download_url:'https://files.oaiusercontent.com/synthetic',file_id:'file_synthetic',file_name:'synthetic report.png'},
      caption:'Synthetic caption',reply_to_message_id:20};
    for (const name of ['telegram_send_photo','telegram_send_file']) {
      const sentMedia=await tool(name,mediaArgs);
      assert.equal(sentMedia.reply_to_message_id,20);
      await tool('telegram_delete_message',{message_reference:sentMedia.message_reference});
    }
    const reactionParams={...params,name:'telegram.message.reaction_changed'};
    await rpc('events/subscribe',reactionParams);
    const beforeReaction=callbacks, beforeTyping=typing;
    await ingress({update_id:13,message_reaction:{chat:envelope.chat,user:envelope.from,message_id:99,date:1794000100,
      old_reaction:[],new_reaction:[{type:'emoji',emoji:'👍'}]}});
    const reactionDeadline=Date.now()+2000;
    while(callbacks===beforeReaction&&Date.now()<reactionDeadline) await pause(10);
    assert.equal(callbacks,beforeReaction+1);assert.equal(typing,beforeTyping);assert.equal(notices,0);
    await rpc('events/unsubscribe',{name:reactionParams.name,arguments:{},delivery:{mode:'webhook',url:params.delivery.url}});
    await ingress({update_id:14,message:{...envelope,document:{file_id:'synthetic_text',file_name:'synthetic.txt',mime_type:'text/plain'}}});
    const fileDeadline=Date.now()+2000;
    while(!fileReference&&Date.now()<fileDeadline) await pause(10);
    assert.ok(fileReference);
    const fileResult=await rpc('tools/call',{name:'telegram_read_file',arguments:{file_reference:fileReference}});
    assert.equal(fileResult.content[1]?.resource?.text,'Synthetic document');
    const availableIcons=await tool('telegram_list_topic_icons');
    assert.deepEqual(availableIcons.icons,[{custom_emoji_id:'765',emoji:'⭐'}]);
    const topic=await tool('telegram_manage_topic',{action:'create',name:'Synthetic topic',icon_custom_emoji_id:'765'});
    assert.equal(topic.topic_id,51);
    for (const [action,name] of [['rename','Renamed synthetic topic'],['close',undefined],['reopen',undefined]])
      await tool('telegram_manage_topic',{action,topic_reference:topic.topic_reference,name});
    const sentToTopic=await tool('telegram_send_message',{text:'Synthetic topic response',topic_reference:topic.topic_reference});
    assert.equal(sentToTopic.chat_id,String(forum.id));assert.equal(sentToTopic.topic_id,51);
    await tool('telegram_manage_topic',{action:'edit',topic_id:51,icon_custom_emoji_id:''});
    for(const action of ['pin','unpin']) await tool('telegram_manage_topic',{action,message_reference:sentToTopic.message_reference});
    for(const id of [1,51]) await tool('telegram_manage_topic',{action:'unpin_all',topic_id:id});
    for(const action of ['hide','unhide']) await tool('telegram_manage_topic',{action,topic_id:1});
    for(const thread of [51,52]) await rpc('events/subscribe',{...params,arguments:{topic_id:thread},
      delivery:{...params.delivery,url:`https://receiver.example.com/thread-${thread}`}});
    const beforeTopics=callbacks;
    for(const thread of [51,52]) await ingress({update_id:thread,message:{...update.message,message_id:500+thread,
      chat:forum,message_thread_id:thread,is_topic_message:true}});
    const topicDeadline=Date.now()+2000;
    while(callbacks<beforeTopics+2&&Date.now()<topicDeadline) await pause(10);
    assert.equal(callbacks,beforeTopics+2);
    for (const id of [553,554]) {
      await ingress({update_id:id,message:{...update.message,message_id:id,
        chat:forum,message_thread_id:53,is_topic_message:true}});
      const deadline=Date.now()+2000;
      while(!receivedTopics.some(data=>data.message_id===id)&&Date.now()<deadline) await pause(10);
      assert.ok(receivedTopics.some(data=>data.message_id===id));
    }
    const newTopic=receivedTopics.find(data=>data.message_id===554).topic;
    assert.deepEqual(newTopic.context.map(entry=>entry.message_id),[553]);
    const ordinaryReply=await tool('telegram_send_message',{text:'Synthetic contextual reply',topic_reference:newTopic.topic_reference});
    assert.equal(ordinaryReply.topic_id,53);
    assert.equal(ordinaryReply.reply_to_message_id,554);
    const removed=await tool('telegram_manage_topic',{action:'delete',topic_id:52,confirm_delete:true});
    assert.deepEqual(removed,{chat_id:String(forum.id),topic_id:52,confirmed:true});
    assert.deepEqual(topicWrites,['createForumTopic','editForumTopic','closeForumTopic','reopenForumTopic',
      'editForumTopic','pinChatMessage','unpinChatMessage','unpinAllGeneralForumTopicMessages',
      'unpinAllForumTopicMessages','hideGeneralForumTopic','unhideGeneralForumTopic','deleteForumTopic']);
    const refresh=await rpc('events/subscribe',params);assert.equal(refresh.id,sub.id);
    await rpc('events/unsubscribe',{name:editParams.name,arguments:{},delivery:{mode:'webhook',url:params.delivery.url}});
  }
  await rpc('events/unsubscribe',{name:params.name,arguments:{},delivery:{mode:'webhook',url:params.delivery.url}});
  console.log(JSON.stringify({scenario,ackMs,callbacks,typing,notices,maxInflight,result:'pass'}));
  }
} finally {release();await runtime.dispose();}
