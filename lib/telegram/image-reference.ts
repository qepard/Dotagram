import { createHmac } from 'node:crypto';
import { z } from 'zod';
import { Failure, type Env } from '../runtime/config';
import { equal } from '../runtime/crypto';
import { binding, decimalId, encryptionKey } from './config';
import { topicIdSchema, chatIdSchema, type Topic } from './topic';

export const telegramFileId = z.string().regex(/^[A-Za-z0-9_-]{1,512}$/);
export const imageReference = z.string().min(1).max(2048);
const referenceData = z.object({
  v: z.literal(1), bot_id: decimalId, owner_id: decimalId, principal: z.string().min(1),
  file_id: telegramFileId, expires_at: z.number().int().positive(),
  topic_chat:chatIdSchema.optional(),topic_id:topicIdSchema.optional(),
}).strict();
const DAY_MS = 24 * 60 * 60 * 1000;

function sign(env: Env, payload: string) {
  const key = createHmac('sha256', encryptionKey(env)).update('dotagram-image-reference-key-v1').digest();
  return createHmac('sha256', key).update(payload).digest('base64url');
}

export function issueImageReference(env: Env, fileId: string, now: number, topic?:Topic) {
  const { botId, ownerId } = binding(env);
  const data = referenceData.parse({
    v: 1, bot_id: botId, owner_id: ownerId, principal: env.OWNER_USER_ID, file_id: fileId,
    expires_at: now + DAY_MS,...(topic?{topic_chat:topic.chatId,topic_id:topic.topicId}:{}),
  });
  const payload = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${payload}.${sign(env, payload)}`;
}

export function readImageReference(env: Env, principal: string, value: string, now: number, topic?:Topic) {
  try {
    const [payload, signature, ...rest] = imageReference.parse(value).split('.');
    if (!payload || !signature || rest.length || !equal(sign(env, payload), signature)) throw new Error();
    const data = referenceData.parse(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')));
    const { botId, ownerId } = binding(env);
    if (data.bot_id !== botId || data.owner_id !== ownerId || data.principal !== principal ||
        principal !== env.OWNER_USER_ID || data.expires_at <= now ||
        data.topic_chat!==topic?.chatId || data.topic_id!==topic?.topicId) throw new Error();
    return data.file_id;
  } catch {
    throw new Failure('invalid_image_reference');
  }
}
