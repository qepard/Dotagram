import { z } from 'zod';

const position = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const style = z.object({
  type: z.enum(['bold', 'italic', 'underline', 'strikethrough', 'spoiler']),
  offset: position, length: z.number().int().positive(),
});
const customEmoji = z.object({
  type: z.literal('custom_emoji'), offset: position, length: z.number().int().positive(),
  custom_emoji_id: z.string().regex(/^[0-9]{1,32}$/),
});
const entity = z.discriminatedUnion('type', [style, customEmoji]);
const text = z.string().min(1).max(2048)
  .refine(value => value.isWellFormed() && Array.from(value).length <= 1024)
  .meta({ maxLength: 1024 });

export const replyFields = {
  quote: z.object({ text, position: position.optional(), entities: z.array(entity).max(128).optional() }).strict().optional(),
};

export const eventQuote = z.object({
  text: z.string(), position, is_manual: z.boolean().optional(), entities: z.array(entity).optional(),
}).strict();

export function normalizeQuote(value: unknown) {
  const parsed = eventQuote.extend({ entities: z.array(z.unknown()).optional() }).strip().safeParse(value);
  if (!parsed.success) return undefined;
  const { entities, ...quote } = parsed.data;
  const supported = entities?.flatMap(value => {
    const result = entity.safeParse(value);
    return result.success ? [result.data] : [];
  });
  return { ...quote, ...(supported?.length ? { entities: supported } : {}) };
}

export function validQuote(input: { reply_to_message_id?: number; response_reference?:string; quote?: z.infer<typeof replyFields.quote> }) {
  if (!input.quote) return true;
  const { text, entities } = input.quote;
  return (input.reply_to_message_id !== undefined || input.response_reference!==undefined) &&
    (entities?.every(item => item.offset + item.length <= text.length) ?? true);
}

export function replyParameters(input: { reply_to_message_id?: number; quote?: z.infer<typeof replyFields.quote> }) {
  if (input.reply_to_message_id === undefined) return undefined;
  return {
    message_id: input.reply_to_message_id,
    allow_sending_without_reply: false,
    ...(input.quote ? { quote: input.quote.text, quote_position: input.quote.position,
      quote_entities: input.quote.entities } : {}),
  };
}
