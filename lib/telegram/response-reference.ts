import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { Failure, type Env } from '../runtime/config';
import { equal } from '../runtime/crypto';
import { binding, decimalId, encryptionKey } from './config';
import { chatIdSchema, topicGroup, topicIdSchema, type Destination } from './topic';

export type Source = Destination & {messageId:number};
export const responseReferenceSchema=z.string().min(1).max(2048);
export const responseFields={response_reference:responseReferenceSchema.optional()};
const scope=z.object({v:z.literal(1),bot:decimalId,owner:decimalId,principal:z.string().min(1),
  chat:chatIdSchema,topic:topicIdSchema.optional(),message:topicIdSchema}).strict();
function signature(env:Env,payload:string) {
  return createHmac('sha256',encryptionKey(env)).update('telegram-response-reference-v1:').update(payload).digest('base64url');
}
export function issueResponseReference(env:Env,source:Source) {
  const {botId,ownerId}=binding(env);
  const value=scope.parse({v:1,bot:botId,owner:ownerId,principal:env.OWNER_USER_ID,chat:source.chatId,
    topic:source.topicId,message:source.messageId});
  const payload=Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${payload}.${signature(env,payload)}`;
}
export function readResponseReference(env:Env,principal:string,reference:string):Source {
  try {
    const [payload,mac,...rest]=responseReferenceSchema.parse(reference).split('.');
    if(!payload||!mac||rest.length||!equal(signature(env,payload),mac)) throw new Error();
    const data=scope.parse(JSON.parse(Buffer.from(payload,'base64url').toString('utf8')));
    const {botId,ownerId}=binding(env);
    if(principal!==env.OWNER_USER_ID||data.principal!==principal||data.bot!==botId||data.owner!==ownerId||
      data.chat!==(data.topic===undefined?ownerId:topicGroup(env))) throw new Error();
    return {chatId:data.chat,topicId:data.topic,messageId:data.message};
  } catch {throw new Failure('invalid_response_reference');}
}
