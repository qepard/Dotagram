import { z } from 'zod';

export const usageEventName='codex.usage.requested';
export const usageInstructions='Read current Codex usage using an authorized source, such as get_usage_limits when available. Convert usedPercent to remaining_percent (100 minus usedPercent), and Unix reset seconds to ISO timestamps. Submit only actual readings with request_id through submit_codex_usage; include the observation time. The owner authorizes the backend to publish the usage report in their configured Telegram topic. If readings cannot be obtained or submitted, report status unavailable with an applicable reason. Do not estimate values or send a chat reply.';
export const usageRequestSchema=z.object({
  kind:z.literal('codex_usage_request'),
  request_id:z.string().max(160),
  requested_at:z.iso.datetime(),
  instructions:z.literal(usageInstructions),
}).strict();

const dateTime=z.iso.datetime({offset:true});
const limit=z.object({
  window:z.string().trim().min(1).max(64).regex(/^[^\x00-\x1f\x7f]+$/u).describe('Actual quota window, e.g. 5 hours or 7 days.'),
  remaining_percent:z.number().min(0).max(100).optional().describe('Percentage remaining, not percentage consumed.'),
  remaining:z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  total:z.number().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  unit:z.enum(['tokens','requests','messages','credits','units']).optional(),
  updated_at:dateTime.optional(),
  resets_at:dateTime.optional().describe('Provider reset time as an ISO timestamp when available.'),
}).strict().refine(value=>(value.remaining_percent!==undefined||value.remaining!==undefined)&&
  (value.total===undefined||value.remaining!==undefined&&value.remaining<=value.total)&&
  (value.unit===undefined||value.remaining!==undefined));

export const submitUsageSchema=z.object({
  request_id:z.string().min(1).max(160).optional().describe('Opaque request ID from the usage event, if responding to one.'),
  status:z.enum(['available','unavailable']).describe('Use available for real readings; unavailable if they cannot be obtained or submitted.'),
  unavailable_reason:z.enum(['source_unavailable','source_error','no_readings','access_denied','other']).optional().describe('Reason for unavailable, if known.'),
  observed_at:dateTime.optional().describe('Actual observation time as an ISO timestamp.'),
  limits:z.array(limit).min(1).max(12).optional(),
}).strict().refine(value=>value.status==='available'
  ? value.observed_at!==undefined&&value.limits!==undefined&&value.unavailable_reason===undefined
  : value.observed_at===undefined&&value.limits===undefined);

export const usageResultSchema=z.object({
  status:z.enum(['published','unchanged','stale','unavailable']),
}).strict();
export type UsageStatus=z.infer<typeof usageResultSchema>['status'];
export type UsageSubmission=z.infer<typeof submitUsageSchema>;
