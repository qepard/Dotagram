import { z } from 'zod';
import { hash } from '../runtime/crypto';
import type { Env } from '../runtime/config';
import { binding, numericId, decimalId } from './config';
import { issueImageReference, telegramFileId, imageReference } from './image-reference';
import { imageMime, MAX_IMAGE_BYTES, mimeType } from './media';
import { eventQuote, normalizeQuote } from './quote';
import { verifiedRetry } from './retry';
import { chatIdSchema, GENERAL_TOPIC_ID, issueTopicReference, topicGroup, topicIdSchema, topicReferenceSchema } from './topic';
import { responseReferenceSchema } from './response-reference';
import { usageEventName, usageRequestSchema } from '../codex-usage/contracts';
import { usageDestination } from '../codex-usage/scope';

export const messageId=z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
export const updateId=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const unixTime=z.number().int().positive().max(253402300799);
export const filterSchema=z.object({topic_id:topicIdSchema.optional(),dm_only:z.literal(true).optional()}).strict()
  .refine(filter=>!(filter.topic_id!==undefined&&filter.dm_only));
const telegramEventNames=['telegram.message.created','telegram.message.updated','telegram.message.reaction_changed'] as const;
export const eventNames=[...telegramEventNames,usageEventName] as const;
export const telegramUpdateTypes=['message','edited_message','message_reaction','callback_query'] as const;
const reactionType=z.discriminatedUnion('type',[
  z.object({type:z.literal('emoji'),emoji:z.string().min(1).max(64)}),
  z.object({type:z.literal('custom_emoji'),custom_emoji_id:z.string().regex(/^[0-9]{1,32}$/)}),
  z.object({type:z.literal('paid')}),
]);
const reactionPayload=z.object({previous:z.array(reactionType),current:z.array(reactionType)}).strict();
const common={bot_id:decimalId,chat_id:chatIdSchema,sender_user_id:decimalId,message_id:messageId,update_id:updateId,
  text:z.string(),image:z.object({image_reference:imageReference}).strict().optional(),
  file:z.object({file_reference:imageReference,file_name:z.string(),mime_type:mimeType,size_bytes:z.number().int().nonnegative().optional()}).strict().optional(),
  message_date:z.iso.datetime(),reply_to_message_id:messageId.nullable(),quote:eventQuote.optional(),
  topic:z.object({topic_id:topicIdSchema,topic_reference:topicReferenceSchema,
    context:z.array(z.object({role:z.enum(['owner','bot']),text:z.string(),message_id:messageId}).strict()).optional(),
  }).strict().optional(),
  reaction:reactionPayload.optional(),response_reference:responseReferenceSchema.optional()};
export const payloadSchema=z.object(common).strict();
export const updatedPayloadSchema=z.object({...common,edit_date:z.iso.datetime()}).strict();
export const reactionEventSchema=payloadSchema.extend({text:z.literal(''),reply_to_message_id:z.null(),reaction:reactionPayload});
const eventDetails=[
  {description:'New Telegram message from the owner, or an explicitly marked Codex usage control request. For kind codex_usage_request read actual quota from an authorized source and submit with submit_codex_usage. For ordinary messages pass response_reference to your reply tool, or call telegram_close_response with it when intentionally not replying. For forum history use only topic.context.',schema:z.union([payloadSchema,usageRequestSchema])},
  {description:'Current edited Telegram message from the owner. For a forum message, use only topic.context for earlier Telegram turns and pass topic.topic_reference to replies and attachment tools.',schema:updatedPayloadSchema},
  {description:'Silent reaction change from the Telegram owner. Use the message ID and previous/current reactions as context. Do not send a reply solely because of this event.',schema:reactionEventSchema},
];
export const eventDefinitions=()=>[...telegramEventNames.map((name,index)=>({name,
  description:eventDetails[index].description,
  delivery:['webhook'],inputSchema:z.toJSONSchema(filterSchema),
  payloadSchema:{type:'object',...z.toJSONSchema(eventDetails[index].schema)}})),{name:usageEventName,
  description:'Request current Codex quota readings from an authorized source for owner-configured reporting. Submit with submit_codex_usage and request_id.',
  delivery:['webhook'],inputSchema:z.toJSONSchema(z.object({}).strict()),payloadSchema:z.toJSONSchema(usageRequestSchema)}];
export type TelegramEvent={eventId:string;name:typeof telegramEventNames[number];timestamp:string;
  data:z.infer<typeof payloadSchema> & {edit_date?:string};cursor:null;retry_ack?:string};

// Upstream objects deliberately strip unknown fields. Only MCP inputs are strict.
const upstreamFile=z.object({file_id:telegramFileId,file_size:z.number().int().nonnegative().optional()});
const upstreamPhoto=upstreamFile.extend({width:z.number().int().positive(),height:z.number().int().positive()});
const upstreamMessage=z.object({message_id:messageId,date:unixTime,edit_date:unixTime.optional(),
  chat:z.object({id:z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),type:z.string(),
    is_forum:z.boolean().optional()}),
  from:z.object({id:numericId,is_bot:z.boolean()}).optional(),text:z.string().optional(),
  caption:z.string().optional(),photo:z.array(upstreamPhoto).max(16).optional(),
  document:upstreamFile.extend({mime_type:z.string().optional(),file_name:z.string().optional()}).optional(),
  reply_to_message:z.object({message_id:messageId,message_thread_id:messageId.optional(),is_topic_message:z.boolean().optional()}).optional(),quote:z.unknown().optional(),
  business_connection_id:z.string().optional(),sender_business_bot:z.object({id:numericId}).optional(),
  sender_chat:z.object({id:z.number().int().safe()}).optional(),message_thread_id:messageId.optional(),
  is_topic_message:z.boolean().optional(),direct_messages_topic:z.object({topic_id:z.number().int().safe()}).optional(),
  is_paid_post:z.boolean().optional()});
const upstreamReaction=z.object({
  chat:z.object({id:z.number().int().safe(),type:z.string()}),message_id:messageId,date:unixTime,
  user:z.object({id:numericId,is_bot:z.boolean()}).optional(),actor_chat:z.unknown().optional(),
  old_reaction:z.array(reactionType).max(64),new_reaction:z.array(reactionType).max(64),
});
const upstreamRetry=z.object({
  id:z.string().min(1).max(128),data:z.string().max(64).optional(),
  from:z.object({id:numericId,is_bot:z.boolean()}),
  message:z.object({message_id:messageId,chat:z.object({type:z.string(),id:z.number().int().safe()}),
    from:z.object({id:numericId,is_bot:z.boolean()}).optional(),reply_to_message:upstreamMessage.optional()}).optional(),
});
const updateSchema=z.object({update_id:updateId,message:upstreamMessage.optional(),edited_message:upstreamMessage.optional(),
  message_reaction:upstreamReaction.optional(),callback_query:upstreamRetry.optional()});
export function normalize(value:unknown,env:Env,now=Date.now()):TelegramEvent|null {
  const update=updateSchema.parse(value);
  if([update.message,update.edited_message,update.message_reaction,update.callback_query].filter(Boolean).length>1) throw new Error('invalid_update');
  if(update.callback_query) {
    const clicked=update.callback_query, notice=clicked.message, original=notice?.reply_to_message;
    const {botId,ownerId}=binding(env);
    if(!original||!clicked.data||notice.chat.type!=='private'||String(notice.chat.id)!==ownerId||
      !notice.from?.is_bot||String(notice.from.id)!==botId||clicked.from.is_bot||String(clicked.from.id)!==ownerId||
      !verifiedRetry(env,clicked.data,original.message_id)) return null;
    const event=normalize({update_id:update.update_id,...(original.edit_date?{edited_message:original}:{message:original})},env,now);
    return event?{...event,eventId:`evt_${hash(JSON.stringify(['telegram-manual-retry-v1',botId,notice.message_id]))}`,
      retry_ack:clicked.id}:null;
  }
  const reaction=update.message_reaction;
  if(reaction) {
    const {ownerId,botId}=binding(env);
    if(reaction.chat.type!=='private'||String(reaction.chat.id)!==ownerId||!reaction.user||
      String(reaction.user.id)!==ownerId||reaction.user.is_bot||reaction.actor_chat!==undefined) return null;
    const timestamp=new Date(reaction.date*1000).toISOString();
    return {eventId:`evt_${hash(JSON.stringify(['dotagram-event-v1',botId,update.update_id]))}`,
      name:eventNames[2],timestamp,cursor:null,data:{bot_id:botId,chat_id:ownerId,sender_user_id:ownerId,
        message_id:reaction.message_id,update_id:update.update_id,text:'',reply_to_message_id:null,message_date:timestamp,
        reaction:{previous:reaction.old_reaction,current:reaction.new_reaction}}};
  }
  const m=update.message??update.edited_message;
  if(!m) return null;
  const {ownerId,botId}=binding(env);
  if(!m.from || String(m.from.id)!==ownerId || m.from.is_bot || m.business_connection_id!==undefined ||
    m.sender_business_bot || m.sender_chat || m.direct_messages_topic || m.is_paid_post) return null;
  const chatId=String(m.chat.id);
  const isForum=m.chat.type==='supergroup'&&m.chat.is_forum===true&&chatId===topicGroup(env);
  const thread=isForum?(m.is_topic_message?m.message_thread_id:GENERAL_TOPIC_ID):undefined;
  if(thread===undefined && (m.chat.type!=='private'||chatId!==ownerId||m.message_thread_id!==undefined||m.is_topic_message)) return null;
  const usage=usageDestination(env);
  if(usage&&chatId===usage.chatId&&thread===usage.topicId) return null;
  const target=thread===undefined?undefined:{chatId,topicId:thread,messageId:m.message_id};
  const photos=m.photo?.slice().sort((a,b)=>b.width*b.height-a.width*a.height);
  const photo=photos?.find(size=>size.file_size===undefined || size.file_size<=MAX_IMAGE_BYTES);
  const document=imageMime.safeParse(m.document?.mime_type).success?m.document:undefined;
  const attachment=photo??document;
  const source=m.document??photos?.[0];
  if(!m.text && !source) return null;
  const edited=!!update.edited_message;
  if(edited && m.edit_date===undefined) throw new Error('invalid_edit_date');
  const messageDate=new Date(m.date*1000).toISOString();
  const editDate=edited?new Date(m.edit_date!*1000).toISOString():undefined;
  const parent=m.reply_to_message;
  const sameThread=thread===GENERAL_TOPIC_ID?!parent?.is_topic_message&&(parent?.message_thread_id===undefined||
    parent.message_thread_id===GENERAL_TOPIC_ID):parent?.message_thread_id===thread;
  const reply=thread===undefined||sameThread?parent:undefined;
  const quote=reply?normalizeQuote(m.quote):undefined;
  const declaredMime=mimeType.safeParse(m.document?.mime_type);
  const file=source?{
    file_reference:issueImageReference(env,source.file_id,now,target),
    file_name:m.document?.file_name?.slice(0,255)|| (m.document?'telegram-file':'telegram-photo.jpg'),
    mime_type:declaredMime.success?declaredMime.data:m.document?'application/octet-stream':'image/jpeg',
    ...(source.file_size===undefined?{}:{size_bytes:source.file_size}),
  }:undefined;
  const data={bot_id:botId,chat_id:chatId,sender_user_id:ownerId,message_id:m.message_id,update_id:update.update_id,
    text:m.text??m.caption??'',message_date:messageDate,reply_to_message_id:reply?.message_id??null,
    ...(target?{topic:{topic_id:target.topicId,topic_reference:issueTopicReference(env,target)}}:{}),
    ...(quote?{quote}:{}),
    ...(file?{file}:{}),
    ...(attachment?{image:{image_reference:issueImageReference(env,attachment.file_id,now,target)}}:{}),
    ...(edited?{edit_date:editDate}:{})};
  return {eventId:`evt_${hash(JSON.stringify(['dotagram-event-v1',botId,update.update_id]))}`,
    name:edited?eventNames[1]:eventNames[0],timestamp:editDate??messageDate,data,cursor:null};
}
export function matchesEvent(event:TelegramEvent,name:string,args:unknown) {
  const filter=filterSchema.safeParse(args);
  if(name!==event.name||!filter.success) return false;
  const topic=event.data.topic?.topic_id;
  if(filter.data.dm_only) return topic===undefined;
  return filter.data.topic_id===undefined||filter.data.topic_id===topic;
}
