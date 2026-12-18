import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
export const subscriptions = sqliteTable('subscriptions', {
  id:text('id').primaryKey(), owner:text('owner').notNull(), name:text('name').notNull(), args:text('args').notNull(),
  botId:text('bot_id').notNull(), telegramOwner:text('telegram_owner').notNull(),
  callback:text('callback').notNull(), secret:text('secret'), secretHash:text('secret_hash').notNull(),
  previousSecret:text('previous_secret'), previousSecretExpiresAt:integer('previous_secret_expires_at'),
  verifiedAt:integer('verified_at').notNull(), createdAt:integer('created_at').notNull(),
  expiresAt:integer('expires_at').notNull(), active:integer('active').notNull(),
});
export const eventDedup = sqliteTable('event_dedup', {
  key:text('key').primaryKey(), state:text('state',{enum:['processing','delivered','failed']}).notNull(),
  claimToken:text('claim_token'), claimExpiresAt:integer('claim_expires_at').notNull(), expiresAt:integer('expires_at').notNull(),
}, table=>[index('event_dedup_expiry').on(table.expiresAt)]);
export const topicContext = sqliteTable('topic_context', {
  key:text('key').primaryKey(), scope:text('scope').notNull(),
  messageId:integer('message_id').notNull(), updatedAt:integer('updated_at').notNull(),
  expiresAt:integer('expires_at').notNull(), content:text('content').notNull(),
}, table=>[index('topic_context_scope_message').on(table.scope,table.messageId),
  index('topic_context_expiry').on(table.expiresAt)]);
export const replyStatus = sqliteTable('reply_status', {
  key:text('key').primaryKey(), state:text('state').notNull(),
  bannerId:integer('banner_id'), bannerStage:text('banner_stage'), attempted:integer('attempted').notNull(),
  lockToken:text('lock_token'), lockUntil:integer('lock_until').notNull(), expiresAt:integer('expires_at').notNull(),
}, table=>[index('reply_status_expiry').on(table.expiresAt)]);
export const codexUsageReport=sqliteTable('codex_usage_report',{
  key:text('key').primaryKey(),messageId:integer('message_id'),observedAt:integer('observed_at'),
  creating:integer('creating').notNull(),lockToken:text('lock_token'),lockUntil:integer('lock_until').notNull(),
});
