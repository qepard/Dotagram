import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { Env } from '../runtime/config';
import { decrypt, encrypt } from '../runtime/crypto';
import { binding, encryptionKey } from './config';
import type { Destination } from './topic';

const WINDOW = 12;
const MAX_EXCERPT = 1500;
const LIFETIME_MS = 24 * 60 * 60 * 1000;
const entrySchema=z.object({role:z.enum(['owner','bot']),text:z.string()}).strict();
type Entry=z.infer<typeof entrySchema>;
type Row={key:string;message_id:number;content:string};

function scope(env:Env,destination:Destination) {
  const {botId,ownerId}=binding(env);
  return createHmac('sha256',encryptionKey(env))
    .update(JSON.stringify(['telegram-topic-context-v1',env.OWNER_USER_ID,botId,ownerId,destination.chatId,destination.topicId]))
    .digest('hex');
}

export async function rememberTopicMessage(env:Env,destination:Destination,id:number,entry:Entry,updatedAt:number,now=Date.now()) {
  if(destination.topicId===undefined||!entry.text) return;
  const bindingKey=scope(env,destination);
  const key=`${bindingKey}:${id}`;
  const text=Array.from(entry.text).slice(0,MAX_EXCERPT).join('');
  const content=await encrypt(JSON.stringify({...entry,text}),env.SUBSCRIPTION_ENCRYPTION_KEY,key);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO topic_context(key,scope,message_id,updated_at,expires_at,content) VALUES (?,?,?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET updated_at=excluded.updated_at,expires_at=excluded.expires_at,content=excluded.content
      WHERE excluded.updated_at>topic_context.updated_at`)
      .bind(key,bindingKey,id,updatedAt,now+LIFETIME_MS,content),
    env.DB.prepare(`DELETE FROM topic_context WHERE key IN
      (SELECT key FROM topic_context WHERE scope=? ORDER BY message_id DESC LIMIT -1 OFFSET ?)`).bind(bindingKey,WINDOW+1),
    env.DB.prepare(`DELETE FROM topic_context WHERE key IN
      (SELECT key FROM topic_context WHERE expires_at<=? ORDER BY expires_at LIMIT 50)`).bind(now),
  ]);
}

export async function readTopicContext(env:Env,destination:Destination,before:number,now=Date.now()) {
  if(destination.topicId===undefined) return [];
  const {results}=await env.DB.prepare(`SELECT key,message_id,content FROM topic_context
    WHERE scope=? AND message_id<? AND expires_at>? ORDER BY message_id DESC LIMIT ?`)
    .bind(scope(env,destination),before,now,WINDOW).all<Row>();
  return Promise.all(results.reverse().map(async row=>{
    const restored=entrySchema.parse(JSON.parse(await decrypt(row.content,env.SUBSCRIPTION_ENCRYPTION_KEY,row.key)));
    return {...restored,message_id:row.message_id};
  }));
}

export async function forgetTopicMessage(env:Env,destination:Destination,id:number) {
  if(destination.topicId===undefined) return;
  await env.DB.prepare('DELETE FROM topic_context WHERE scope=? AND message_id=?').bind(scope(env,destination),id).run();
}
export async function forgetTopicContext(env:Env,destination:Destination) {
  if(destination.topicId===undefined) return;
  await env.DB.prepare('DELETE FROM topic_context WHERE scope=?').bind(scope(env,destination)).run();
}
