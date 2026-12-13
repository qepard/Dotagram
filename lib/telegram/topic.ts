import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { Failure, type Env } from '../runtime/config';
import { equal } from '../runtime/crypto';
import { binding, decimalId, encryptionKey } from './config';

export const topicIdSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const supergroupId = z.string().regex(/^-100[0-9]+$/).refine(value=>Number.isSafeInteger(Number(value)));
export const chatIdSchema = z.union([decimalId,supergroupId]);
export const topicReferenceSchema = z.string().min(1).max(2048);
export const topicFields = {topic_reference:topicReferenceSchema.optional()};
export type Topic = {chatId:string;topicId:number;messageId?:number};
export type Destination = {chatId:string;topicId?:number};
export const GENERAL_TOPIC_ID=1;
export const telegramThread=(target:Destination)=>target.topicId===GENERAL_TOPIC_ID?undefined:target.topicId;

export function topicGroup(env:Env) {
  if(!env.TELEGRAM_TOPIC_CHAT_ID) return undefined;
  const parsed=supergroupId.safeParse(env.TELEGRAM_TOPIC_CHAT_ID);
  if(!parsed.success) throw new Failure('invalid_topic_chat_configuration');
  return parsed.data;
}

const scope=z.object({v:z.literal(1),bot:decimalId,owner:decimalId,principal:z.string().min(1),
  chat:supergroupId,topic:topicIdSchema,message:topicIdSchema.optional()}).strict();

function sign(env:Env,payload:string) {
  return createHmac('sha256',encryptionKey(env)).update('telegram-topic-v1:').update(payload).digest('base64url');
}

export function issueTopicReference(env:Env,topic:Topic) {
  const {botId,ownerId}=binding(env);
  const data=scope.parse({v:1,bot:botId,owner:ownerId,principal:env.OWNER_USER_ID,
    chat:topic.chatId,topic:topic.topicId,message:topic.messageId});
  const payload=Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${payload}.${sign(env,payload)}`;
}

export function readTopicReference(env:Env,principal:string,value:string):Topic {
  try {
    const [payload,signature,...extra]=topicReferenceSchema.parse(value).split('.');
    if(!payload||!signature||extra.length||!equal(sign(env,payload),signature)) throw new Error();
    const data=scope.parse(JSON.parse(Buffer.from(payload,'base64url').toString('utf8')));
    const {botId,ownerId}=binding(env);
    if(data.chat!==topicGroup(env)||data.bot!==botId||data.owner!==ownerId||
      data.principal!==principal||principal!==env.OWNER_USER_ID) throw new Error();
    return {chatId:data.chat,topicId:data.topic,messageId:data.message};
  } catch {throw new Failure('invalid_topic_reference');}
}

export function eventDestination(env:Env,data:{chat_id:string;topic?:{topic_id:number}}):Destination {
  const {ownerId}=binding(env);
  if(!data.topic && data.chat_id===ownerId) return {chatId:ownerId};
  if(data.topic && data.chat_id===topicGroup(env)) return {chatId:data.chat_id,topicId:data.topic.topic_id};
  throw new Failure('installation_mismatch');
}
