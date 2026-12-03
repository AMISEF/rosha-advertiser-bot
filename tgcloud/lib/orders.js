// Order (campaign) lifecycle and its money.
//
//   create  : main -> locked, the whole budget    (status draft -> pending)
//   approve :                                     (pending -> active)
//   progress: locked -> revenue, only for what was delivered so far (campaigns.charged)
//   finish  : charge what is owed, then refund budget - charged: locked -> main
//             (active|paused -> done | canceled, pending -> rejected | canceled)
//   done    : the referrer gets a commission on what was charged
//
// Every money step has a fixed tx key, so retries and double taps never double-post.

import { get, all, run, parseJson } from './db.js';
import { post, transferLegs, acct, DuplicateTx } from './ledger.js';
import { orderTotal, percentOf, formatUsdt } from './money.js';
import { AD_TYPES, JOIN_TYPES, SLOTS } from './registry.js';
import { getSetting } from './settings.js';
import { getUser } from './users.js';
import { esc, STATUS, progressBar, LINE } from './ui.js';
import { faNum } from './digits.js';
import { jalaliDate, dayLabel, clock } from './time.js';

export const getOrder = (id) => get('SELECT * FROM campaigns WHERE id = :id', { id: Number(id) });

export const metaOf = (o) => parseJson(o && o.meta, {}) || {};

async function postOnce(args) {
  try {
    await post(args);
    return true;
  } catch (e) {
    if (e instanceof DuplicateTx) return false;
    throw e;
  }
}

/** What `delivered` units cost, capped at the order (same rounding as the budget). */
export function chargeTotal(o, delivered) {
  const qty = Number(o.quantity);
  const d = Math.max(0, Math.min(Number(delivered) || 0, qty));
  if (d >= qty) return Number(o.budget);
  return Math.min(Number(o.budget), orderTotal(Number(o.unit_price), d, Number(o.per || 1)));
}

/** Create a pending order and reserve its budget. Throws InsufficientFunds (order marked failed). */
export async function createOrder({
  userId, adType, target, quantity, unitPrice, budget = null, note = '', guarantee = 0, guaranteeDays = 0,
  grade = '', startsAt = 0, endsAt = 0, meta = {},
}) {
  const per = AD_TYPES[adType].per;
  const total = budget === null ? orderTotal(unitPrice, quantity, per) : budget;
  const res = await run(
    `INSERT INTO campaigns (user_id, ad_type, status, target, note, quantity, unit_price, per, budget, guarantee, guarantee_days,
       grade, starts_at, ends_at, meta, created_at, updated_at)
     VALUES (:u, :t, 'draft', :tg, :n, :q, :p, :per, :b, :g, :gd, :gr, :sa, :ea, :meta, unixepoch(), unixepoch())`,
    {
      u: userId, t: adType, tg: String(target).slice(0, 256), n: note || '', q: quantity, p: unitPrice, per, b: total,
      g: guarantee ? 1 : 0, gd: Number(guaranteeDays) || 0, gr: grade || '', sa: startsAt || 0, ea: endsAt || 0,
      meta: JSON.stringify(meta || {}),
    },
  );
  const id = Number(res.lastInsertRowid);
  try {
    await post({
      key: `lock:${id}`,
      kind: 'order_lock',
      legs: transferLegs(acct.main(userId), acct.locked(userId), total),
      memo: `سفارش #${id}`,
      actor: userId,
    });
  } catch (e) {
    await run("UPDATE campaigns SET status = 'failed', updated_at = unixepoch() WHERE id = :id", { id });
    throw e;
  }
  await run("UPDATE campaigns SET status = 'pending', updated_at = unixepoch() WHERE id = :id AND status = 'draft'", { id });
  return getOrder(id);
}

async function moveStatus(id, from, to, extra = '') {
  const placeholders = from.map((_, i) => `:f${i}`).join(', ');
  const params = { id: Number(id), to };
  from.forEach((s, i) => (params[`f${i}`] = s));
  const res = await run(
    `UPDATE campaigns SET status = :to, updated_at = unixepoch()${extra} WHERE id = :id AND status IN (${placeholders})`,
    params,
  );
  return res.rowsAffected === 1;
}

export const approveOrder = (id) => moveStatus(id, ['pending'], 'active');
export const pauseOrder = (id) => moveStatus(id, ['active'], 'paused');
export const resumeOrder = (id) => moveStatus(id, ['paused'], 'active');

/**
 * Raise what the order has paid to `target` (micro-USDT, capped at the budget): locked -> revenue.
 * One charge per starting point (`charge:<id>:<from>`), so two racing calls cannot both charge.
 */
export async function chargeTo(id, target, actor = null) {
  const o = await getOrder(id);
  if (!o) return 0;
  const from = Number(o.charged);
  const amount = Math.min(Number(target), Number(o.budget)) - from;
  if (amount <= 0) return 0;
  const key = `charge:${o.id}:${from}`;
  let paid = amount;
  const fresh = await postOnce({
    key,
    kind: 'order_charge',
    legs: transferLegs(acct.locked(Number(o.user_id)), acct.REVENUE, amount),
    memo: `هزینه سفارش #${o.id}`,
    actor,
  });
  if (!fresh) {
    // An earlier attempt posted this step but did not record it: record what was posted.
    const row = await get('SELECT amount FROM ledger WHERE tx_key = :k AND account = :a', { k: key, a: acct.REVENUE });
    paid = row ? Number(row.amount) : 0;
  }
  await run('UPDATE campaigns SET charged = :to, updated_at = unixepoch() WHERE id = :id AND charged = :from', {
    id: o.id, from, to: from + paid,
  });
  return paid;
}

/** Admin records how much was delivered; the advertiser pays for it as it happens. */
export async function setDelivered(id, delivered, actor = null) {
  const o = await getOrder(id);
  if (!o || !['active', 'paused'].includes(o.status)) return { ok: false, error: 'inactive' };
  if (delivered < Number(o.delivered)) return { ok: false, error: 'decrease' };
  await run("UPDATE campaigns SET delivered = :d, updated_at = unixepoch() WHERE id = :id AND status IN ('active', 'paused')", {
    d: delivered, id: Number(id),
  });
  const charged = await chargeTo(id, chargeTotal(o, delivered), actor);
  return { ok: true, charged };
}

/** What the advertiser gets back if the order ends now. */
export function refundableAmount(o) {
  const owed = Math.max(Number(o.charged || 0), chargeTotal(o, o.delivered));
  return Math.max(0, Number(o.budget) - owed);
}

async function refundRest(id, actor) {
  const o = await getOrder(id);
  const rest = Math.max(0, Number(o.budget) - Number(o.charged));
  if (rest > 0) {
    await postOnce({
      key: `refund:${id}`,
      kind: 'order_refund',
      legs: transferLegs(acct.locked(Number(o.user_id)), acct.main(Number(o.user_id)), rest),
      memo: `سفارش #${id}`,
      actor,
    });
  }
  return rest;
}

async function payCommission(o, actor) {
  const charged = Number(o.charged);
  const user = await getUser(Number(o.user_id));
  if (!user || !user.referrerId || charged <= 0) return { commission: 0, referrerId: null };
  const commission = percentOf(charged, await getSetting('referral.percent'));
  if (commission > 0) {
    await postOnce({
      key: `refcom:${o.id}`,
      kind: 'ref_commission',
      legs: transferLegs(acct.REVENUE, acct.main(user.referrerId), commission),
      memo: `سفارش #${o.id} زیرمجموعه`,
      actor,
    });
  }
  return { commission, referrerId: user.referrerId };
}

/**
 * End an order. The status move happens first, so only one caller ever settles it.
 *   chargeAll: the whole order was delivered (admin "complete")
 *   spent    : Telegram Ads, what the team actually spent
 * Otherwise the advertiser pays for `delivered` and gets the rest back.
 */
async function finish(id, { status, from, actor, reason = '', chargeAll = false, spent = null, extra = '' }) {
  const before = await getOrder(id);
  if (!before) return null;
  const sets = chargeAll ? `${extra}, delivered = MAX(delivered, quantity)` : extra;
  if (!(await moveStatus(id, from, status, sets))) return null;
  if (reason) await run('UPDATE campaigns SET admin_note = :r WHERE id = :id', { r: reason.slice(0, 300), id: Number(id) });
  const target = chargeAll ? Number(before.budget) : spent !== null ? spent : chargeTotal(before, before.delivered);
  await chargeTo(id, target, actor);
  const refunded = await refundRest(id, actor);
  const order = await getOrder(id);
  const ref = status === 'done' ? await payCommission(order, actor) : { commission: 0, referrerId: null };
  return { ...order, order, refunded, spent: Number(order.charged), ...ref };
}

/** Reject (pending) or cancel (pending, active, paused): pay for what was delivered, refund the rest. */
export const refundOrder = (id, { status, from, actor, reason = '' }) => finish(id, { status, from, actor, reason });

/** The whole order was delivered. */
export const completeOrder = (id, actor) => finish(id, { status: 'done', from: ['active', 'paused'], actor, chargeAll: true });

/** End early as done: pay for what was delivered, refund the rest (views, daily posts, proxy). */
export const closeOrder = (id, actor) => finish(id, { status: 'done', from: ['active', 'paused'], actor });

/** Telegram Ads: charge what was spent, refund the rest, keep the report for the advertiser. */
export async function finishTgAds(id, spent, report, actor) {
  const o = await getOrder(id);
  if (!o || o.ad_type !== 'tg_ads') return null;
  const meta = { ...metaOf(o), report: String(report).slice(0, 3000), spent };
  await run("UPDATE campaigns SET meta = :m WHERE id = :id AND status = 'active'", { m: JSON.stringify(meta), id: o.id });
  return finish(id, { status: 'done', from: ['active'], actor, spent, extra: ', delivered = 1' });
}

/** The advertiser may cancel before review, and join orders also while they run. */
export const canCancel = (o) => o.status === 'pending' || (JOIN_TYPES.includes(o.ad_type) && ['active', 'paused'].includes(o.status));
/** Join orders and post views can be paused by the advertiser. */
export const canPause = (o) => [...JOIN_TYPES, 'view'].includes(o.ad_type) && ['active', 'paused'].includes(o.status);

export async function ordersOf(userId, { limit, offset }) {
  return all('SELECT * FROM campaigns WHERE user_id = :u AND status <> :d ORDER BY id DESC LIMIT :l OFFSET :o', {
    u: userId, d: 'draft', l: limit + 1, o: offset,
  });
}

export async function ordersByStatus(status, { limit, offset }) {
  const statuses = status === 'active' ? ['active', 'paused'] : [status];
  const ph = statuses.map((_, i) => `:s${i}`).join(', ');
  const params = { l: limit + 1, o: offset };
  statuses.forEach((s, i) => (params[`s${i}`] = s));
  return all(`SELECT * FROM campaigns WHERE status IN (${ph}) ORDER BY id ASC LIMIT :l OFFSET :o`, params);
}

export const MODE_LABEL = { forward: 'فوروارد از کانال تبلیغ‌دهنده', copy: 'انتشار جداگانه در هر کانال' };

/** Type-specific lines of an order (shared by the user and admin cards). */
export function typeLines(o) {
  const m = metaOf(o);
  const ad = AD_TYPES[o.ad_type] || { word: '' };
  const qty = Number(o.quantity);
  const delivered = Number(o.delivered);
  const lines = [];
  const started = ['active', 'paused', 'done'].includes(o.status) || delivered > 0;
  if (JOIN_TYPES.includes(o.ad_type)) {
    lines.push(`🎯 کانال: ${esc(o.target)}`);
    lines.push(`👥 تعداد: <b>${faNum(qty)}</b> عضو  •  هر عضو ${formatUsdt(Number(o.unit_price))}`);
  } else if (o.ad_type === 'view') {
    lines.push(`📝 پست: ${esc(o.target)}`);
    lines.push(`👁 تعداد: <b>${faNum(qty)}</b> بازدید  •  گرید ${esc(o.grade)}  •  هر ۱۰۰۰ بازدید ${formatUsdt(Number(o.unit_price))}`);
    if (m.post && m.post.mode) lines.push(`📤 انتشار: ${MODE_LABEL[m.post.mode] || m.post.mode}`);
  } else if (o.ad_type === 'daily') {
    lines.push(`📝 پست: ${esc(o.target)}`);
    lines.push(`🗓 ${SLOTS[m.slot] || ''}  •  گرید ${esc(o.grade)}`);
    if (Number(o.starts_at)) lines.push(`⏰ ${dayLabel(Number(o.starts_at))} ${clock(Number(o.starts_at))} تا ${dayLabel(Number(o.ends_at))} ${clock(Number(o.ends_at))}`);
    lines.push(`📢 تعداد کانال: <b>${faNum(qty)}</b>  •  هر کانال ${formatUsdt(Number(o.unit_price))}`);
    if (m.post && m.post.mode) lines.push(`📤 انتشار: ${MODE_LABEL[m.post.mode] || m.post.mode}`);
  } else if (o.ad_type === 'proxy') {
    lines.push(`📢 کانال: ${esc(o.target)}`);
    lines.push(`🛡 ${faNum(m.thousands)} هزار کانکشن  •  ${faNum(m.hours)} ساعت`);
    if (Number(o.starts_at)) lines.push(`⏰ شروع: ${dayLabel(Number(o.starts_at))} ساعت ${clock(Number(o.starts_at))}`);
  } else if (o.ad_type === 'tg_ads') {
    lines.push(`🔗 لینک: ${esc(m.link || o.target)}`);
    if (m.text) lines.push(`📝 متن: <i>${esc(m.text)}</i>`);
    if (m.audience) lines.push(`🎯 مخاطب: ${esc(m.audience)}`);
  } else {
    lines.push(`🎯 مقصد: ${esc(o.target)}`, `🔢 تعداد: <b>${faNum(qty)}</b>`);
  }
  if (started && ['member', 'uploader', 'view', 'daily'].includes(o.ad_type)) {
    lines.push(`📈 پیشرفت: ${progressBar(delivered, qty)}`);
    lines.push(`      ${faNum(delivered)} از ${faNum(qty)} ${ad.word}`);
  }
  return lines;
}

export function orderCard(o, { forAdmin = false, owner = null } = {}) {
  const ad = AD_TYPES[o.ad_type] || { label: o.ad_type };
  const lines = [`🧾 <b>سفارش #${faNum(o.id)}</b>  ${ad.label}`, LINE, ...typeLines(o)];
  lines.push(`💰 بودجه: <b>${formatUsdt(Number(o.budget))}</b>`);
  if (Number(o.charged) > 0) lines.push(`💸 هزینه‌شده: ${formatUsdt(Number(o.charged))}`);
  if (Number(o.guarantee) && Number(o.guarantee_days) > 0) lines.push(`🛡 ضمانت ریزش: ${faNum(o.guarantee_days)} روز`);
  if (Number(o.refills) > 0) {
    const doneRefill = Number(o.refills) - Number(o.refill_due || 0);
    lines.push(`♻️ جبران ریزش: ${faNum(doneRefill)} از ${faNum(o.refills)}`);
  }
  lines.push(`📍 وضعیت: <b>${STATUS[o.status] || o.status}</b>`);
  if (o.note) lines.push(`📝 توضیحات: ${esc(o.note)}`);
  if (o.admin_note) lines.push(`💬 پیام مدیریت: ${esc(o.admin_note)}`);
  lines.push(`🕒 ثبت: ${jalaliDate(Number(o.created_at), { withTime: true })}`);
  if (forAdmin && owner) lines.push(`👤 سفارش‌دهنده: ${esc(owner)}  (<code>${o.user_id}</code>)`);
  return lines.join('\n');
}

/** One-off for update 2: fill `charged` of orders that were settled before the column existed. Idempotent. */
export async function backfillCharged() {
  const res = await run(
    `UPDATE campaigns SET charged = (
       SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE tx_key = 'settle:' || campaigns.id AND account = :rev)
     WHERE charged = 0 AND status IN ('done', 'canceled', 'rejected')
       AND EXISTS (SELECT 1 FROM ledger WHERE tx_key = 'settle:' || campaigns.id AND account = :rev)`,
    { rev: acct.REVENUE },
  );
  return Number(res.rowsAffected || 0);
}
