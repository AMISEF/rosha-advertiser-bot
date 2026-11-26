// Order (campaign) lifecycle and its money:
//   create  : main -> locked            (status draft -> pending)
//   approve :                           (pending -> active)
//   refund  : locked -> main            (pending|active -> rejected|canceled)
//   complete: locked -> revenue, then revenue -> referrer (commission)   (active -> done)
// Each money step has a fixed tx key per order, so retries never double-post.

import { get, all, run } from './db.js';
import { post, transferLegs, acct, DuplicateTx } from './ledger.js';
import { orderTotal, percentOf, formatUsdt } from './money.js';
import { AD_TYPES } from './registry.js';
import { getSetting } from './settings.js';
import { getUser } from './users.js';
import { esc, faDate, STATUS, progressBar, LINE } from './ui.js';
import { faNum } from './digits.js';

export const getOrder = (id) => get('SELECT * FROM campaigns WHERE id = :id', { id: Number(id) });

async function postOnce(args) {
  try {
    await post(args);
    return true;
  } catch (e) {
    if (e instanceof DuplicateTx) return false;
    throw e;
  }
}

/** Create a pending order and reserve its cost. Throws InsufficientFunds (order marked failed). */
export async function createOrder({ userId, adType, target, quantity, unitPrice, note }) {
  const per = AD_TYPES[adType].per;
  const budget = orderTotal(unitPrice, quantity, per);
  const res = await run(
    `INSERT INTO campaigns (user_id, ad_type, status, target, note, quantity, unit_price, per, budget, created_at, updated_at)
     VALUES (:u, :t, 'draft', :tg, :n, :q, :p, :per, :b, unixepoch(), unixepoch())`,
    { u: userId, t: adType, tg: target, n: note || '', q: quantity, p: unitPrice, per, b: budget },
  );
  const id = Number(res.lastInsertRowid);
  try {
    await post({
      key: `lock:${id}`,
      kind: 'order_lock',
      legs: transferLegs(acct.main(userId), acct.locked(userId), budget),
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

export async function approveOrder(id) {
  return moveStatus(id, ['pending'], 'active');
}

/** Return the reserved money. `status` is rejected (by admin) or canceled (by user/admin). */
export async function refundOrder(id, { status, from, actor, reason = '' }) {
  const order = await getOrder(id);
  if (!order) return null;
  if (!(await moveStatus(id, from, status))) return null;
  if (reason) await run('UPDATE campaigns SET admin_note = :r WHERE id = :id', { r: reason.slice(0, 300), id: Number(id) });
  await postOnce({
    key: `refund:${id}`,
    kind: 'order_refund',
    legs: transferLegs(acct.locked(Number(order.user_id)), acct.main(Number(order.user_id)), Number(order.budget)),
    memo: `سفارش #${id}`,
    actor,
  });
  return getOrder(id);
}

/** Finish an active order: the platform earns it, the referrer gets a commission. */
export async function completeOrder(id, actor) {
  const order = await getOrder(id);
  if (!order) return null;
  if (!(await moveStatus(id, ['active'], 'done', ', delivered = MAX(delivered, quantity)'))) return null;
  const userId = Number(order.user_id);
  const budget = Number(order.budget);
  await postOnce({
    key: `settle:${id}`,
    kind: 'order_settle',
    legs: transferLegs(acct.locked(userId), acct.REVENUE, budget),
    memo: `سفارش #${id}`,
    actor,
  });
  let commission = 0;
  const user = await getUser(userId);
  if (user && user.referrerId) {
    commission = percentOf(budget, await getSetting('referral.percent'));
    if (commission > 0) {
      await postOnce({
        key: `refcom:${id}`,
        kind: 'ref_commission',
        legs: transferLegs(acct.REVENUE, acct.main(user.referrerId), commission),
        memo: `سفارش #${id} زیرمجموعه`,
        actor,
      });
    }
  }
  return { order: await getOrder(id), commission, referrerId: user ? user.referrerId : null };
}

export async function setDelivered(id, delivered) {
  const res = await run(
    "UPDATE campaigns SET delivered = :d, updated_at = unixepoch() WHERE id = :id AND status IN ('active', 'pending')",
    { d: delivered, id: Number(id) },
  );
  return res.rowsAffected === 1;
}

export async function ordersOf(userId, { limit, offset }) {
  return all('SELECT * FROM campaigns WHERE user_id = :u AND status <> :d ORDER BY id DESC LIMIT :l OFFSET :o', {
    u: userId, d: 'draft', l: limit + 1, o: offset,
  });
}

export async function ordersByStatus(status, { limit, offset }) {
  return all('SELECT * FROM campaigns WHERE status = :s ORDER BY id ASC LIMIT :l OFFSET :o', {
    s: status, l: limit + 1, o: offset,
  });
}

export function orderCard(o, { forAdmin = false, owner = null } = {}) {
  const ad = AD_TYPES[o.ad_type] || { label: o.ad_type, unit: '' };
  const qty = Number(o.quantity);
  const delivered = Number(o.delivered);
  const lines = [
    `🧾 <b>سفارش #${faNum(o.id)}</b>`,
    LINE,
    `📦 نوع: ${ad.label}`,
    `🎯 مقصد: ${esc(o.target)}`,
    `🔢 تعداد: <b>${faNum(qty)}</b>`,
    `💰 هزینه: <b>${formatUsdt(Number(o.budget))}</b>`,
    `🏷 قیمت واحد: ${formatUsdt(Number(o.unit_price))} (${ad.unit})`,
  ];
  if (o.status === 'active' || o.status === 'done' || delivered > 0) {
    lines.push(`📈 پیشرفت: ${progressBar(delivered, qty)}`);
    lines.push(`      ${faNum(delivered)} از ${faNum(qty)}`);
  }
  lines.push(`📍 وضعیت: <b>${STATUS[o.status] || o.status}</b>`);
  if (o.note) lines.push(`📝 توضیحات: ${esc(o.note)}`);
  if (o.admin_note) lines.push(`💬 پیام مدیریت: ${esc(o.admin_note)}`);
  lines.push(`🕒 ثبت: ${faDate(Number(o.created_at))}`);
  if (forAdmin && owner) lines.push(`👤 سفارش‌دهنده: ${esc(owner)}  (<code>${o.user_id}</code>)`);
  return lines.join('\n');
}
