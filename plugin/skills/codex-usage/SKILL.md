---
name: codex-usage
description: Handle Dotagram's codex.usage.requested event and submit actual Codex usage-limit readings.
---

# Codex usage requests

When the owner asks to configure this feature, use the native MCP Events system to subscribe to `codex.usage.requested` with empty arguments and a dedicated automation. Keep the existing Telegram conversation subscriptions.

On a `codex.usage.requested` event (or an explicitly marked `kind: codex_usage_request` control event), use the actual current Codex quota readings available through authorized sources. Call only `submit_codex_usage` to deliver the data, with the supplied opaque `request_id`. Include the actual observation time, remaining percentages or amounts for each window and the provider's update and reset times when available. If there is no authorized source for those readings, call the tool with `status: "unavailable"` and the request ID. Never estimate values. The backend manages report delivery. Do not send a Telegram message in response to a usage request.
