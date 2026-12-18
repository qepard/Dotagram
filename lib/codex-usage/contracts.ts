import { z } from 'zod';

export const usageEventName='codex.usage.requested';
export const usageInstructions='Read the real current Codex limits available to this Dot. Call only submit_codex_usage for this request, with its request_id. If the readings are unavailable, submit status unavailable. Do not estimate values or send a Telegram message.';
export const usageRequestSchema=z.object({
  kind:z.literal('codex_usage_request'),
  request_id:z.string().max(160),
  requested_at:z.iso.datetime(),
  instructions:z.literal(usageInstructions),
}).strict();

const dateTime=z.iso.datetime({offset:true});
const limit=z.object({
  window:z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/u),
  remaining_percent:z.number().min(0).max(100).optional(),
  remaining:z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  total:z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  unit:z.enum(['tokens','requests','messages','credits','units']).optional(),
  updated_at:dateTime.optional(),
  resets_at:dateTime.optional(),
}).strict().refine(value=>(value.remaining_percent!==undefined||value.remaining!==undefined)&&
  (value.total===undefined||value.remaining!==undefined&&value.remaining<=value.total)&&
  (value.unit===undefined||value.remaining!==undefined));

export const submitUsageSchema=z.object({
  request_id:z.string().min(1).max(160).optional(),
  status:z.enum(['available','unavailable']),
  observed_at:dateTime.optional(),
  limits:z.array(limit).min(1).max(12).optional(),
}).strict().refine(value=>value.status==='available'
  ? value.observed_at!==undefined&&value.limits!==undefined
  : value.observed_at===undefined&&value.limits===undefined);

export const usageResultSchema=z.object({
  status:z.enum(['published','unchanged','stale','unavailable']),
}).strict();
export type UsageStatus=z.infer<typeof usageResultSchema>['status'];
export type UsageSubmission=z.infer<typeof submitUsageSchema>;
