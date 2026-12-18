import { createHmac } from 'node:crypto';
import { Failure, type Env } from '../runtime/config';
import { equal } from '../runtime/crypto';
import { binding, encryptionKey } from '../telegram/config';
import { topicGroup, topicIdSchema } from '../telegram/topic';

export function usageDestination(env:Env) {
  if(!env.DOTAGRAM_CODEX_USAGE_TOPIC_ID) return undefined;
  if(!/^[1-9][0-9]*$/.test(env.DOTAGRAM_CODEX_USAGE_TOPIC_ID)) throw new Failure('codex_usage_destination_invalid');
  const topic=topicIdSchema.safeParse(Number(env.DOTAGRAM_CODEX_USAGE_TOPIC_ID));
  const chatId=topicGroup(env);
  if(!topic.success||!chatId) throw new Failure('codex_usage_destination_invalid');
  return {chatId,topicId:topic.data};
}

function sign(env:Env,domain:string,value:string) {
  const {botId,ownerId}=binding(env);
  const {chatId,topicId}=usageDestination(env)??{};
  return createHmac('sha256',encryptionKey(env)).update(JSON.stringify([
    domain,env.OWNER_USER_ID,botId,ownerId,chatId,topicId,value,
  ])).digest('base64url');
}
export const reportKey=(env:Env)=>sign(env,'codex-usage-report-v1','');
export function issueUsageRequest(env:Env,eventId:string,now:number) {
  const value=`${now}.${eventId}`;
  return `${value}.${sign(env,'codex-usage-request-v1',value)}`;
}
export function verifyUsageRequest(env:Env,request:string,now:number) {
  const match=/^([0-9]{13})\.(evt_[0-9a-f]{64})\.([A-Za-z0-9_-]{43})$/.exec(request);
  const timestamp=Number(match?.[1]);
  if(!match||timestamp>now+1000||now-timestamp>20*60*1000||
    !equal(match[3],sign(env,'codex-usage-request-v1',`${match[1]}.${match[2]}`))) {
    throw new Failure('invalid_codex_usage_request');
  }
  return timestamp;
}
