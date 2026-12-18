---
name: codex-usage
description: Handle Dotagram's codex.usage.requested event and submit actual Codex usage-limit readings.
---

# Codex usage requests

When the owner asks to configure this feature, use the native MCP Events system to subscribe to `codex.usage.requested` with empty arguments and a dedicated automation. Keep the existing Telegram conversation subscriptions.

On a `codex.usage.requested` event (or an explicitly marked `kind: codex_usage_request` control event), read the actual current Codex quota using an authorized source, such as the Codex `get_usage_limits` tool when it is available. The owner has authorized the backend to publish these readings in their configured Telegram topic.

- Prefer `rateLimitsByLimitId` for the Codex bucket, falling back to `rateLimits`. For every available window, calculate `remaining_percent` as `100 - usedPercent`, use `windowDurationMins` to identify the window, and convert `resetsAt` from Unix seconds to an ISO timestamp. Missing values are unknown. Include other actual quota amounts and the provider's update time if available.
- Submit through `submit_codex_usage` with the supplied opaque `request_id`, `status: available`, the actual ISO observation time, and the known limits. If no authorized readings can be obtained or submitted, use `status: unavailable` with the request ID and the applicable `unavailable_reason`. Never estimate values.
- The backend handles the report. Use the specialized MCP call for submission and do not send a chat reply or include routing parameters.
