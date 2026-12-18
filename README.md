# Dotagram

> To boldly gram where no Dot has grammed before.

A lightweight bridge from your private Telegram bot conversation to your Dot, deployed on ChatGPT Sites. No external infrastructure needed!

Dotagram receives messages from one explicitly configured owner. Your Dot can reply with text, photos, and files, edit its own text, delete its own messages, and set or clear reactions. An optional Telegram forum uses a separate subscription for each topic.

MCP 2.0 event subscriptions are supported, so the Dot can create event-triggered automations for replying to messages.

Replies with a selected fragment include the quote text and its UTF-16 position in the event. The Dot can quote an exact fragment in Telegram by passing `quote` and `reply_to_message_id` when sending text, a photo, or a file.

Subscribe separately to `telegram.message.reaction_changed` with `{}` to receive silent feedback. It includes the target message ID and both reaction sets, so an empty current set means the owner removed the reaction. Instruct that automation to use reactions as context and never send a Telegram reply to a reaction. Delivery depends on Telegram emitting the update for the chat.

Dotagram shows typing in the source chat and topic. After `DOTAGRAM_STATUS_DELAY_MS` (5 seconds by default) it posts one reply, **Готовлю ответ…**, if the answer is still pending. If no answer or close signal arrives by `DOTAGRAM_STATUS_TIMEOUT_MS` (20 seconds by default), Dotagram removes that status. A confirmed launch rejection has a separate status.

The Dot passes the event's `response_reference` to the text, photo, or file tool, or to `telegram_close_response` when intentionally skipping a reply. Dotagram keeps the status ID itself. The first compatible text replaces the status. Quotes and attachments are sent separately, and the status is removed after confirmation. Late replies can clear or replace the expired status. Status IDs are eligible for cleanup for up to 47 hours. Delivery produces no read receipt or automatic 👀.

### Photos and files

- Send a Telegram photo or a JPEG, PNG, or WebP image document in the bot's private chat. The event carries its caption, if any, and a 24-hour signed reference that the Dot opens with `telegram_read_image`. Dotagram selects the largest Telegram photo rendition reported within the 2 MiB limit.
- The same events include a signed file reference for photos and documents. The Dot can call `telegram_read_file` for text or binary content on demand. The hosted Bot API can download up to 20 MB. Binary content is returned in 1 MiB chunks to keep individual MCP responses bounded.
- Ask the Dot to send an attached or generated ChatGPT file to Telegram. `telegram_send_photo` sends a JPEG, PNG, or WebP as a photo up to 10 MB. `telegram_send_file` streams a document up to 50 MB, preserving its bytes. Both accept an optional caption and reply target. These are the hosted Telegram Bot API limits. [Telegram Bot API](https://core.telegram.org/bots/api#sending-files)
- For an existing installation, deploy the new version and refresh the Dotagram plugin's tool catalog in ChatGPT. Existing private message subscriptions still use empty arguments. [OpenAI MCP Events](https://developers.openai.com/plugins/build/mcp-events#test-in-chatgpt)

### Telegram forum topics

Set `TELEGRAM_TOPIC_CHAT_ID` to one Telegram forum supergroup ID (the negative `-100…` form). Add the bot itself to that group and grant it the **Manage Topics** administrator permission. Existing message subscriptions with `{}` receive private DMs and every topic, including General. A dedicated `{"topic_id":123}` subscription takes precedence for that topic. Use `{"dm_only":true}` for private messages only. Dotagram accepts forum input only from the verified owner and never includes a quoted reply from another thread.

Use the current event's signed `topic_reference` when reading an attachment or sending a message. It binds the operation to one topic; sending with an event reference defaults to a reply to the source message. Each event includes up to twelve earlier text excerpts from its own topic. Dotagram encrypts the excerpts, keeps them available for 24 hours, and never stores attachment bytes. ChatGPT controls the automation's conversation and memory outside Dotagram.

`telegram_manage_topic` creates and edits topics, changes custom icons, closes or reopens topics, hides or unhides General, manages message pins, and deletes topics. Set the target with a signed topic reference or a known ID in the configured forum. Pinning one message requires a signed message or event reference. Use `telegram_list_topic_icons` for usable custom emoji IDs.

Deleting a topic requires the bot's **Delete Messages** admin right and `confirm_delete: true` for the specified topic. Telegram deletes the entire topic with its messages. General can be hidden or closed. Clearing and changing pins requires **Pin Messages**. [Telegram forum methods](https://core.telegram.org/bots/api#deleteforumtopic)

### Codex usage reports

Optionally set `DOTAGRAM_CODEX_USAGE_TOPIC_ID` to a topic in the configured forum. Any new message from the owner in that topic requests fresh Codex limits, including messages without text. Dotagram keeps these requests outside ordinary conversation and topic history. Bot posts and edits do not trigger requests.

Subscribe to `codex.usage.requested` with `{}` for a dedicated automation. An existing unfiltered new-message subscription can also carry the explicitly marked `codex_usage_request` control event. Instruct the automation to read actual Codex quotas through an authorized source such as `get_usage_limits` when available and submit the readings through the private, authenticated `submit_codex_usage` MCP call using its opaque request ID. Include the observation time, remaining percentages or amounts, and update/reset times when known. If actual readings are unavailable, submit `status: "unavailable"` with an optional `unavailable_reason`. Dotagram displays the pending or unavailable status until a real report arrives and preserves any previous confirmed readings. The tool has no destination parameter. Dotagram publishes and edits the report itself, retaining only report identity and delivery coordination metadata. Ambiguous writes are not blindly repeated.

For installations using the optional polling relay in `deploy/relay.py`, configure `usage_topic_id` to match the Site setting. Its credential object also requires `owner_user_id`, `bot_id`, `site_host`, `telegram_token`, `site_token`, `webhook_secret` and the configured `topic_chat_id`.

To further expand your Dot's messaging capabilities, check out [SlackDot](https://github.com/evansumarosenberg/SlackDot), a companion project that provides a similar bridge for multiple Slack workspaces.

## Install with Codex or ChatGPT Work

Use **Codex or a ChatGPT Work cloud session** with the Sites plugin and plugin connection tools available to build, deploy and configure Dotagram. You need a Telegram account and a bot created through BotFather. Once installation is ready, your intended **Dot in ChatGPT** will connect the plugin and create the event-triggered automation.

Give your installation agent this prompt:

```text
Read https://github.com/evansumarosenberg/Dotagram/blob/master/README.md and follow its installation instructions to set up Dotagram for me.
```

**Installation agent: read [AGENTS.md](AGENTS.md), then follow [docs/install.md](docs/install.md) in order.** The installation guide is the canonical procedure, including manual handoffs, configuration, verification and the prompt to give the Dot.

You (the human) will create or select the Telegram bot in BotFather and enter only this Site environment value when prompted:

```dotenv
TELEGRAM_BOT_TOKEN=
```

The installation agent configures the remaining values. You may also need to sign in, approve the plugin connection, send the setup page's verification nonce to your bot, explicitly confirm your Telegram owner account, and send a test DM. Some authenticated steps may need your browser. Enter the bot token directly in Sites settings; keep secrets out of chat.

Each installation connects one Telegram bot, one verified human owner, and one controlling Dot. A repurposed bot's existing webhook can be replaced through setup after your explicit confirmation. When continuing an existing Dotagram installation, keep its bot, Site, plugin, and automation and skip owner enrollment.

## Privacy and Data Retention

Each Dotagram installation stores event subscriptions and privacy-preserving records in the database attached to the owner's ChatGPT Site. These opaque records suppress event delivery for 25 hours. Dotagram removes expired records on subsequent activity. Private messages, attachment bytes, and delivery history are not retained. If a forum is configured, encrypted topic excerpts provide its short-term context.
