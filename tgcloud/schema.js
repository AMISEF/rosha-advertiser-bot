// Database schema. All times are unix seconds. Money is integer micro-USDT.
// No foreign keys on this platform: links between tables are enforced in lib/.

import { table, integer, text, index, uniqueIndex } from 'sdk/db';

export const probe = table('probe', {
  id: integer('id').primaryKey({ autoIncrement: true }),
}).deprecated('platform probe from setup, no longer used');

export const users = table('users', {
  tgId: integer('tg_id').primaryKey(),
  username: text('username'),
  firstName: text('first_name').notNull().default(''),
  referrerId: integer('referrer_id'),
  isBanned: integer('is_banned').notNull().default(0),
  isAdmin: integer('is_admin').notNull().default(0),
  blocked: integer('blocked').notNull().default(0), // user blocked the bot
  source: text('source'),
  createdAt: integer('created_at').notNull().default(0),
  lastSeenAt: integer('last_seen_at').notNull().default(0),
}, (t) => ({
  referrerIdx: index('idx_users_referrer').on(t.referrerId),
  usernameIdx: index('idx_users_username').on(t.username),
}));

// One open form per user (what the old bot kept in Redis FSM).
export const sessions = table('sessions', {
  tgId: integer('tg_id').primaryKey(),
  state: text('state'),
  data: text('data').notNull().default('{}'),
  updatedAt: integer('updated_at').notNull().default(0),
});

// Double-entry ledger. A transaction is all rows sharing tx_key; they sum to zero.
// A balance is SUM(amount) of an account. Rows are only ever inserted.
export const ledger = table('ledger', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  txKey: text('tx_key').notNull(),
  account: text('account').notNull(),
  amount: integer('amount').notNull(),
  kind: text('kind').notNull(),
  memo: text('memo').notNull().default(''),
  actor: integer('actor'),
  createdAt: integer('created_at').notNull().default(0),
}, (t) => ({
  txAcct: uniqueIndex('uq_ledger_tx_account').on(t.txKey, t.account),
  acctIdx: index('idx_ledger_account').on(t.account, t.id),
}));

export const settings = table('settings', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  scope: text('scope').notNull(),
  scopeId: text('scope_id').notNull().default(''),
  key: text('key').notNull(),
  value: text('value').notNull(), // JSON
  updatedBy: integer('updated_by'),
  updatedAt: integer('updated_at').notNull().default(0),
}, (t) => ({
  uq: uniqueIndex('uq_settings_scope_key').on(t.scope, t.scopeId, t.key),
}));

export const campaigns = table('campaigns', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  adType: text('ad_type').notNull(),
  status: text('status').notNull(), // draft | pending | active | done | rejected | canceled | failed
  target: text('target').notNull().default(''),
  note: text('note').notNull().default(''),
  quantity: integer('quantity').notNull().default(0),
  unitPrice: integer('unit_price').notNull().default(0),
  per: integer('per').notNull().default(1),
  budget: integer('budget').notNull().default(0),
  delivered: integer('delivered').notNull().default(0),
  guarantee: integer('guarantee').notNull().default(0),
  guaranteeDays: integer('guarantee_days').notNull().default(0),
  refills: integer('refills').notNull().default(0),
  refillDue: integer('refill_due').notNull().default(0),
  adminNote: text('admin_note').notNull().default(''),
  // Update 2: money already taken from the reserve (refund is always budget - charged),
  // grade (A/B/C) for view and daily posts, run window, and per-type details as JSON.
  charged: integer('charged').notNull().default(0),
  grade: text('grade').notNull().default(''),
  startsAt: integer('starts_at').notNull().default(0),
  endsAt: integer('ends_at').notNull().default(0),
  meta: text('meta').notNull().default('{}'),
  createdAt: integer('created_at').notNull().default(0),
  updatedAt: integer('updated_at').notNull().default(0),
}, (t) => ({
  userIdx: index('idx_campaigns_user').on(t.userId, t.id),
  statusIdx: index('idx_campaigns_status').on(t.status, t.id),
}));

export const deposits = table('deposits', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  network: text('network').notNull(), // tron | bep20
  amount: integer('amount').notNull(),
  txid: text('txid').notNull(),
  status: text('status').notNull(), // pending | approved | rejected
  note: text('note').notNull().default(''),
  reviewedBy: integer('reviewed_by'),
  createdAt: integer('created_at').notNull().default(0),
  updatedAt: integer('updated_at').notNull().default(0),
}, (t) => ({
  txidUq: uniqueIndex('uq_deposits_txid').on(t.txid),
  statusIdx: index('idx_deposits_status').on(t.status, t.id),
  userIdx: index('idx_deposits_user').on(t.userId, t.id),
}));

// Removed feature (checks). Kept only so `tgcloud migrate` drops the table.
export const checks = table('checks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull(),
  creatorId: integer('creator_id').notNull(),
  amount: integer('amount').notNull(),
  status: text('status').notNull(), // active | redeemed | canceled
  redeemedBy: integer('redeemed_by'),
  createdAt: integer('created_at').notNull().default(0),
  closedAt: integer('closed_at'),
}, (t) => ({
  codeUq: uniqueIndex('uq_checks_code').on(t.code),
  creatorIdx: index('idx_checks_creator').on(t.creatorId, t.id),
})).deprecated('check feature removed');

export const channels = table('channels', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  username: text('username').notNull(), // without @, lower case
  title: text('title').notNull().default(''),
  chatId: integer('chat_id'),
  createdAt: integer('created_at').notNull().default(0),
}, (t) => ({
  uq: uniqueIndex('uq_channels_user_username').on(t.userId, t.username),
}));

export const auditLog = table('audit_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  actor: integer('actor').notNull(),
  action: text('action').notNull(),
  target: text('target').notNull().default(''),
  before: text('before'),
  after: text('after'),
  reason: text('reason').notNull().default(''),
  createdAt: integer('created_at').notNull().default(0),
}, (t) => ({
  createdIdx: index('idx_audit_created').on(t.createdAt),
}));

// Events received from the publisher bot (lib/bridge.js), kept so each is applied once.
export const bridgeEvents = table('bridge_events', {
  eventId: text('event_id').primaryKey(),
  createdAt: integer('created_at').notNull().default(0),
});

// Every bridge message to or from the other bot (lib bridge), for checking the link.
export const bridgeLog = table('bridge_log', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  dir: text('dir').notNull(), // in | out
  path: text('path').notNull().default(''),
  result: text('result').notNull().default(''),
  createdAt: integer('created_at').notNull().default(0),
}, (t) => ({
  createdIdx: index('idx_bridge_log_created').on(t.createdAt),
}));

// Advertising requests: the advertiser names the ad type, channel and category; the team
// negotiates the price and runs the campaign outside the bot.
export const requests = table('requests', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  userId: integer('user_id').notNull(),
  adType: text('ad_type').notNull(),
  target: text('target').notNull().default(''), // @channel or link
  title: text('title').notNull().default(''), // channel title when it could be looked up
  category: text('category').notNull().default(''),
  note: text('note').notNull().default(''),
  status: text('status').notNull().default('new'), // new | talking | done | closed
  handledBy: integer('handled_by'),
  createdAt: integer('created_at').notNull().default(0),
  updatedAt: integer('updated_at').notNull().default(0),
}, (t) => ({
  userIdx: index('idx_requests_user').on(t.userId, t.id),
  statusIdx: index('idx_requests_status').on(t.status, t.id),
}));
