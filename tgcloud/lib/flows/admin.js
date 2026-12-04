// Admin panel: advertising requests, settings, users, admins, broadcast, stats.
// Orders and deposits from the old paid flow stay reachable only while such records are open.

import { btn, kb, esc, LINE, faDate, pager, STATUS, STYLE, mainMenu } from '../ui.js';
import { syncOrder } from '../bridge.js';
import { LIMITS, OWNER_ID } from '../config.js';
import { faNum, parseInteger } from '../digits.js';
import { parseUsdt, formatUsdt, MoneyError } from '../money.js';
import * as R from '../registry.js';
import { effectiveAll, setSetting, clearSetting, audit } from '../settings.js';
import { post, transferLegs, acct, balances, InsufficientFunds, DuplicateTx } from '../ledger.js';
import { get, all } from '../db.js';
import { setSession, clearSession } from '../session.js';
import {
  getUser, findByUsername, displayName, setFlag, countReferrals, listAdmins, ensureUser,
} from '../users.js';
import { newKey } from '../ids.js';
import {
  getOrder, approveOrder, pauseOrder, resumeOrder, refundOrder, completeOrder, closeOrder, finishTgAds, setDelivered,
  ordersByStatus, orderCard, metaOf,
} from '../orders.js';
import { approveDeposit, rejectDeposit, getDeposit, depositCard } from './deposit.js';
import { CANCEL_ROW } from './wallet.js';
import {
  REQUEST_STATUS, getRequest, requestsByStatus, countByStatus, setRequestStatus, requestCard, typeLabel,
} from '../requests.js';
import { referrerLabel } from './requests.js';

const isOwner = (c) => c.user.tgId === OWNER_ID;
const back = (data, label = '↩️ بازگشت') => [btn(label, data)];

// ------------------------------------------------------------ home

async function counts() {
  const [po, ao, pd, rq] = await Promise.all([
    get("SELECT COUNT(*) AS n FROM campaigns WHERE status = 'pending'", {}),
    get("SELECT COUNT(*) AS n FROM campaigns WHERE status IN ('active', 'paused')", {}),
    get("SELECT COUNT(*) AS n FROM deposits WHERE status = 'pending'", {}),
    countByStatus(),
  ]);
  return { po: Number(po.n), ao: Number(ao.n), pd: Number(pd.n), rNew: rq.new || 0, rTalk: rq.talking || 0 };
}

export async function adminHome(c, { edit = false } = {}) {
  await clearSession(c.user.tgId);
  const n = await counts();
  const text =
    `⚙️ <b>پنل مدیریت</b>\n\n` +
    `👋 سلام ${esc(c.user.firstName)}${isOwner(c) ? ' (مالک ربات 👑)' : ''}\n\n` +
    `📥 درخواست‌های جدید: <b>${faNum(n.rNew)}</b>\n` +
    `🤝 در حال هماهنگی: <b>${faNum(n.rTalk)}</b>\n\n` +
    `یک بخش را انتخاب کنید 👇`;
  const rows = [
    [btn(`📥 درخواست‌های جدید (${faNum(n.rNew)})`, 'a:rl:n:0', n.rNew ? STYLE.PRIMARY : null)],
    [btn(`🤝 در حال هماهنگی (${faNum(n.rTalk)})`, 'a:rl:t:0'), btn('🗄 بایگانی', 'a:rl:x:0')],
  ];
  // Leftovers of the old paid flow: shown only while something is still open.
  if (n.po || n.ao) rows.push([btn(`🧾 سفارش‌های قدیمی در انتظار (${faNum(n.po)})`, 'a:po:0'), btn(`🟢 قدیمی فعال (${faNum(n.ao)})`, 'a:ao:0')]);
  if (n.pd) rows.push([btn(`💵 واریزهای قدیمی در انتظار (${faNum(n.pd)})`, 'a:pd:0', STYLE.PRIMARY)]);
  rows.push(
    [btn('🛠 تنظیمات', `a:sc:${R.GLOBAL}:-`)],
    [btn('👤 مدیریت کاربر', 'a:u'), btn('👮 مدیران', 'a:adm')],
    [btn('📣 پیام همگانی', 'a:bc'), btn('📈 آمار', 'a:st')],
  );
  const markup = kb(rows);
  if (edit) await c.io.edit(text, { reply_markup: markup });
  else await c.io.send(text, { reply_markup: markup });
}

// ------------------------------------------------------------ requests

const BUCKETS = {
  n: { title: '📥 <b>درخواست‌های جدید</b>', statuses: ['new'] },
  t: { title: '🤝 <b>در حال هماهنگی</b>', statuses: ['talking'] },
  x: { title: '🗄 <b>بایگانی درخواست‌ها</b>', statuses: ['done', 'closed'] },
};

async function requestList(c, bucket, page) {
  const b = BUCKETS[bucket] || BUCKETS.n;
  const size = LIMITS.pageSize;
  const rows = await requestsByStatus(b.statuses, { limit: size, offset: page * size });
  const list = rows.slice(0, size);
  const lines = [b.title, ''];
  if (!list.length) lines.push('موردی نیست. ✨');
  for (const r of list) {
    lines.push(`<b>#${faNum(r.id)}</b> | ${typeLabel(r.ad_type)} | ${esc(r.target)}`);
    lines.push(`      ${r.category ? `🗂 ${esc(r.category)} | ` : ''}🕒 ${faDate(Number(r.created_at))}${bucket === 'x' ? ` | ${REQUEST_STATUS[r.status]}` : ''}`);
  }
  await c.io.edit(lines.join('\n'), {
    reply_markup: kb([
      ...list.map((r) => [btn(`🔎 درخواست #${faNum(r.id)}`, `a:rv:${r.id}`)]),
      pager(`a:rl:${bucket}`, page, rows.length > size),
      back('a:home'),
    ]),
  });
}

async function requestView(c, id, { prefix = '' } = {}) {
  const r = await getRequest(id);
  if (!r) return c.io.toast('درخواست پیدا نشد.', true);
  const u = await getUser(Number(r.user_id));
  const who = u && u.username ? `@${esc(u.username)}` : `<a href="tg://user?id=${r.user_id}">${esc((u && u.firstName) || r.user_id)}</a>`;
  const statusBtn = (status, label, style = null) => (r.status === status ? null : btn(label, `a:rs:${id}:${status}`, style));
  const rows = [
    [statusBtn('talking', '🤝 در حال هماهنگی', STYLE.PRIMARY)].filter(Boolean),
    [statusBtn('done', '✅ انجام شد', STYLE.SUCCESS), statusBtn('closed', '✖️ بستن', STYLE.DANGER)].filter(Boolean),
    u && u.username ? [{ text: '💬 پیام به درخواست‌دهنده', url: `https://t.me/${u.username}` }] : null,
    [btn('👤 پروفایل کاربر', `a:uv:${r.user_id}`)],
    back(r.status === 'new' ? 'a:rl:n:0' : r.status === 'talking' ? 'a:rl:t:0' : 'a:rl:x:0', '↩️ لیست'),
  ];
  const referrer = await referrerLabel(u && u.referrerId);
  await c.io.edit(prefix + requestCard(r, { owner: `${who} (<code>${r.user_id}</code>)`, referrer }), { reply_markup: kb(rows) });
}

const USER_STATUS_TEXT = {
  talking: 'کارشناس روشا در حال هماهنگی درخواست شماست. 🤝',
  done: 'درخواست شما انجام شد. از اعتمادتان ممنونیم 🌱',
  closed: 'درخواست شما بسته شد. برای درخواست تازه، «🚀 ثبت درخواست تبلیغ» را بزنید.',
};

async function requestSetStatus(c, id, status) {
  if (!REQUEST_STATUS[status]) return c.io.toast();
  const before = await getRequest(id);
  if (!before) return c.io.toast('درخواست پیدا نشد.', true);
  if (before.status === status) return c.io.toast('همین وضعیت را دارد.');
  const r = await setRequestStatus(id, status, c.user.tgId);
  await audit(c.user.tgId, 'request_status', `request:${id}`, before.status, status);
  await c.io.toast(REQUEST_STATUS[status]);
  await c.io.notify(Number(r.user_id), `📋 <b>درخواست #${faNum(id)}</b>\n\n${USER_STATUS_TEXT[status]}`);
  return requestView(c, id);
}

// ------------------------------------------------------------ settings

async function scopeTitle(scope, sid) {
  if (scope === R.GLOBAL) return '🛠 <b>تنظیمات</b>\nروی هر مورد بزنید تا مقدارش را ببینید یا تغییر دهید.';
  if (scope === R.ADTYPE) return `📦 <b>تنظیمات ${R.AD_TYPES[sid].label}</b>\nبرای همه کمپین‌های این نوع اعمال می‌شود.`;
  const o = await getOrder(sid);
  return `🎯 <b>تنظیمات کمپین #${faNum(sid)}</b> (${o ? (R.AD_TYPES[o.ad_type] || { label: o.ad_type }).label : '?'})\nفقط برای همین کمپین اعمال می‌شود.`;
}

async function renderScope(c, scope, sid) {
  const items = await effectiveAll(scope, sid);
  const rows = items.map((e) => {
    let text = `${e.unset ? '⚠️ ' : ''}${e.def.label}: ${e.display}${e.own || scope === R.GLOBAL ? '' : ' ↩︎'}`;
    if (text.length > 60) text = text.slice(0, 57) + '…';
    return [btn(text, `a:k:${scope}:${sid}:${R.indexOfKey(e.def.key)}`)];
  });
  rows.push(back(scope === R.ADTYPE ? 'a:at' : scope === R.CAMPAIGN ? `a:o:${sid}` : 'a:home'));
  const legend = scope === R.GLOBAL ? '\n\n⚠️ یعنی تنظیم ضروری هنوز مقدار نگرفته.' : '\n\n↩︎ یعنی مقدار از سطح بالاتر آمده.\n⚠️ یعنی تنظیم ضروری هنوز مقدار نگرفته.';
  await c.io.edit((await scopeTitle(scope, sid)) + legend, { reply_markup: kb(rows) });
}

async function renderKey(c, scope, sid, k, { prefix = '', send = false } = {}) {
  const d = R.REGISTRY[k];
  if (!d) return c.io.toast();
  const e = (await effectiveAll(scope, sid)).find((i) => i.def.key === d.key);
  if (!e) return c.io.toast('این تنظیم در این سطح وجود ندارد.', true);
  const text =
    `${prefix}⚙️ <b>${d.label}</b>\n${esc(d.help)}\n\n` +
    `📌 مقدار فعلی: <b>${esc(e.display)}</b>\n` +
    `📍 منبع: ${R.SCOPE_LABELS[e.source]}`;
  const rows = [[btn('✏️ تغییر مقدار', `a:ed:${scope}:${sid}:${k}`)]];
  if (d.type === 'bool') rows[0].unshift(btn(e.value ? '⭕️ خاموش کن' : '✅ روشن کن', `a:tg:${scope}:${sid}:${k}`));
  if (e.own) rows.push([btn(scope === R.GLOBAL ? '↩️ برگشت به پیش‌فرض' : '↩️ حذف مقدار این سطح', `a:cl:${scope}:${sid}:${k}`)]);
  rows.push(back(`a:sc:${scope}:${sid}`));
  if (send) await c.io.send(text, { reply_markup: kb(rows) });
  else await c.io.edit(text, { reply_markup: kb(rows) });
}

// ------------------------------------------------------------ orders

async function orderList(c, status, page) {
  const size = LIMITS.pageSize;
  const rows = await ordersByStatus(status, { limit: size, offset: page * size });
  const list = rows.slice(0, size);
  const title = status === 'pending' ? '🧾 <b>سفارش‌های در انتظار تایید</b>' : '🟢 <b>سفارش‌های در حال اجرا</b>';
  const lines = [title, ''];
  if (!list.length) lines.push('موردی نیست. ✨');
  for (const o of list) {
    lines.push(`#${faNum(o.id)}  ${(R.AD_TYPES[o.ad_type] || { label: o.ad_type }).label}  •  ${faNum(o.quantity)}  •  ${formatUsdt(Number(o.budget))}`);
    lines.push(`      🎯 ${esc(o.target)}   👤 <code>${o.user_id}</code>`);
  }
  await c.io.edit(lines.join('\n'), {
    reply_markup: kb([
      ...list.map((o) => [btn(`🔎 سفارش #${faNum(o.id)}`, `a:o:${o.id}`)]),
      pager(status === 'pending' ? 'a:po' : 'a:ao', page, rows.length > size),
      back('a:home'),
    ]),
  });
}

async function orderAdminView(c, id, { prefix = '', send = false } = {}) {
  const o = await getOrder(id);
  if (!o) return c.io.toast('سفارش پیدا نشد.', true);
  const owner = await getUser(Number(o.user_id));
  const rows = [];
  if (o.status === 'pending') rows.push([btn('✅ تایید و شروع', `a:oa:${id}`, STYLE.SUCCESS), btn('⛔️ رد و بازگشت وجه', `a:or:${id}`, STYLE.DANGER)]);
  const counted = ['member', 'uploader', 'view', 'daily'].includes(o.ad_type);
  if (o.status === 'active' && o.ad_type === 'tg_ads') {
    rows.push([btn('📣 ثبت هزینه واقعی و گزارش', `a:tga:${id}`, STYLE.SUCCESS)]);
    rows.push([btn('⛔️ لغو و بازگشت وجه', `a:oc:${id}`, STYLE.DANGER)]);
  } else if (o.status === 'active') {
    rows.push([counted ? btn('📈 ثبت پیشرفت', `a:op:${id}`) : null, btn('✅ تکمیل سفارش', `a:od:${id}`, STYLE.SUCCESS)].filter(Boolean));
    if (counted) rows.push([btn('🏁 پایان با تحویل فعلی و برگشت باقی‌مانده', `a:ocl:${id}`)]);
    rows.push([btn('⏸ توقف', `a:ops:${id}`), btn('⛔️ لغو و بازگشت وجه', `a:oc:${id}`, STYLE.DANGER)]);
  }
  if (o.status === 'paused') {
    rows.push([btn('▶️ ادامه', `a:ors:${id}`, STYLE.SUCCESS), btn('✅ تکمیل سفارش', `a:od:${id}`)]);
    if (counted) rows.push([btn('🏁 پایان با تحویل فعلی و برگشت باقی‌مانده', `a:ocl:${id}`)]);
    rows.push([btn('⛔️ لغو و بازگشت وجه', `a:oc:${id}`, STYLE.DANGER)]);
  }
  if (metaOf(o).post) rows.push([btn('📝 مشاهده پست تبلیغ', `a:opst:${id}`)]);
  rows.push([btn('🎯 تنظیمات این کمپین', `a:sc:${R.CAMPAIGN}:${id}`), btn('👤 سفارش‌دهنده', `a:uv:${o.user_id}`)]);
  rows.push([btn('🔄 بروزرسانی', `a:o:${id}`), btn('↩️ لیست', ['active', 'paused'].includes(o.status) ? 'a:ao:0' : 'a:po:0')]);
  const text = prefix + orderCard(o, { forAdmin: true, owner: owner ? displayName(owner) : String(o.user_id) });
  if (send) await c.io.send(text, { reply_markup: kb(rows) });
  else await c.io.edit(text, { reply_markup: kb(rows) });
}

async function orderApprove(c, id) {
  if (!(await approveOrder(id))) return c.io.toast('این سفارش دیگر در انتظار نیست.', true);
  const o = await getOrder(id);
  await audit(c.user.tgId, 'order_approve', `order:${id}`, 'pending', 'active');
  if (!c.io.test) await syncOrder(id);
  await c.io.toast('✅ تایید شد');
  await c.io.notify(
    Number(o.user_id),
    `🟢 <b>سفارش #${faNum(id)} تایید شد و در حال اجراست!</b>\n\nپیشرفت را از «📋 سفارش‌های من» دنبال کنید.`,
    { reply_markup: kb([[btn('📋 مشاهده سفارش', `o:v:${id}`)]]) },
  );
  return orderAdminView(c, id);
}

async function orderComplete(c, id, { partial = false, res = null, send = false } = {}) {
  res = res || (partial ? await closeOrder(id, c.user.tgId) : await completeOrder(id, c.user.tgId));
  if (!res) return send ? c.io.send('⚠️ فقط سفارش در حال اجرا قابل تکمیل است.') : c.io.toast('فقط سفارش در حال اجرا قابل تکمیل است.', true);
  await audit(c.user.tgId, partial ? 'order_close' : 'order_complete', `order:${id}`, 'active', 'done');
  if (!c.io.test) await syncOrder(id);
  await c.io.toast('✅ تکمیل شد');
  await c.io.notify(
    Number(res.order.user_id),
    `✅ <b>سفارش #${faNum(id)} تکمیل شد!</b> 🎉\n\n` +
      `💸 هزینه نهایی: <b>${formatUsdt(Number(res.order.charged))}</b>\n` +
      (res.refunded > 0 ? `↩️ برگشت به کیف پول: <b>${formatUsdt(res.refunded)}</b>\n` : '') +
      `\nممنون که روشا را انتخاب کردید. 🙏`,
    { reply_markup: kb([[btn('📋 جزئیات', `o:v:${id}`), btn('🚀 سفارش جدید', 'o:new')]]) },
  );
  if (res.commission > 0 && res.referrerId) {
    await c.io.notify(res.referrerId, `🎁 <b>پورسانت جدید!</b>\n\n<b>${formatUsdt(res.commission)}</b> از سفارش زیرمجموعه شما به کیف پولتان اضافه شد.`);
  }
  return orderAdminView(c, id, { send });
}

async function askReject(c, id, from) {
  const o = await getOrder(id);
  if (!o || !from.includes(o.status)) return c.io.toast('وضعیت سفارش تغییر کرده است.', true);
  await c.io.toast();
  await setSession(c.user.tgId, 'a.rej', { id, from });
  await c.io.send(`⛔️ <b>رد/لغو سفارش #${faNum(id)}</b>\n\nدلیل را بنویسید (برای کاربر ارسال می‌شود) یا بدون دلیل ادامه دهید:`, {
    reply_markup: kb([[btn('⏭ بدون دلیل', `a:rjs:${id}`)], CANCEL_ROW]),
  });
}

async function doReject(c, id, from, reason) {
  await clearSession(c.user.tgId);
  const status = from.includes('active') ? 'canceled' : 'rejected';
  const o = await refundOrder(id, { status, from, actor: c.user.tgId, reason });
  if (!o) return c.io.send('⚠️ وضعیت سفارش تغییر کرده؛ کاری انجام نشد.');
  await audit(c.user.tgId, 'order_refund', `order:${id}`, from, status, reason);
  if (!c.io.test) await syncOrder(id);
  await c.io.notify(
    Number(o.user_id),
    `⛔️ <b>سفارش #${faNum(id)} ${status === 'rejected' ? 'رد شد' : 'لغو شد'}</b>\n\n` +
      (reason ? `💬 دلیل: ${esc(reason)}\n\n` : '') +
      `↩️ مبلغ ${formatUsdt(o.refunded)} به کیف پول شما برگشت.`,
    { reply_markup: kb([[btn('💬 پشتیبانی', 'sup'), btn('🚀 سفارش جدید', 'o:new')]]) },
  );
  return orderAdminView(c, id, { prefix: '✅ انجام شد و وجه برگشت.\n\n', send: true });
}

// ------------------------------------------------------------ deposits

async function depositList(c, page) {
  const size = LIMITS.pageSize;
  const rows = await all("SELECT * FROM deposits WHERE status = 'pending' ORDER BY id ASC LIMIT :l OFFSET :o", {
    l: size + 1, o: page * size,
  });
  const list = rows.slice(0, size);
  const lines = ['💵 <b>واریزهای در انتظار بررسی</b>', ''];
  if (!list.length) lines.push('موردی نیست. ✨');
  for (const d of list) lines.push(`#${faNum(d.id)}  •  ${formatUsdt(Number(d.amount))}  •  ${d.network.toUpperCase()}  •  👤 <code>${d.user_id}</code>`);
  await c.io.edit(lines.join('\n'), {
    reply_markup: kb([
      ...list.map((d) => [btn(`🔎 واریز #${faNum(d.id)}`, `a:dv:${d.id}`)]),
      pager('a:pd', page, rows.length > size),
      back('a:home'),
    ]),
  });
}

async function depositView(c, id, prefix = '', { send = false } = {}) {
  const d = await getDeposit(id);
  if (!d) return send ? c.io.send('واریز پیدا نشد.') : c.io.toast('واریز پیدا نشد.', true);
  const rows = d.status === 'pending'
    ? [
        [btn('✅ تایید و شارژ', `a:da:${id}`, STYLE.SUCCESS)],
        [btn('✏️ تایید با مبلغ دیگر', `a:dam:${id}`), btn('⛔️ رد', `a:dr:${id}`, STYLE.DANGER)],
      ]
    : [];
  rows.push([btn('👤 کاربر', `a:uv:${d.user_id}`), btn('↩️ لیست', 'a:pd:0')]);
  const text = prefix + (await depositCard(d));
  if (send) await c.io.send(text, { reply_markup: kb(rows) });
  else await c.io.edit(text, { reply_markup: kb(rows) });
}

async function depositDecide(c, id, approve, { actualAmount = null, reason = '', send = false } = {}) {
  const result = approve
    ? await approveDeposit(c.io, id, c.user.tgId, actualAmount)
    : await rejectDeposit(c.io, id, c.user.tgId, reason);
  if (result === 'missing') return send ? c.io.send('واریز پیدا نشد.') : c.io.toast('واریز پیدا نشد.', true);
  if (result === 'not_pending') {
    if (!send) await c.io.toast('این واریز قبلاً بررسی شده.', true);
    return depositView(c, id, '', { send });
  }
  await audit(
    c.user.tgId,
    approve ? 'deposit_approve' : 'deposit_reject',
    `deposit:${id}`,
    'pending',
    approve ? (actualAmount ? { status: 'approved', amount: actualAmount } : 'approved') : 'rejected',
    reason,
  );
  if (!send) await c.io.toast(approve ? '✅ شارژ شد' : '⛔️ رد شد');
  return depositView(c, id, approve ? '✅ تایید شد و کیف پول کاربر شارژ شد.\n\n' : '⛔️ رد شد و به کاربر اطلاع داده شد.\n\n', { send });
}

// ------------------------------------------------------------ users

async function userCard(c, tgId, { send = false, prefix = '' } = {}) {
  const u = await getUser(tgId);
  if (!u) return send ? c.io.send('🔍 کاربر پیدا نشد.') : c.io.toast('کاربر پیدا نشد.', true);
  const [bal, refs, reqs] = await Promise.all([
    balances(tgId),
    countReferrals(tgId),
    get('SELECT COUNT(*) AS n FROM requests WHERE user_id = :u', { u: tgId }),
  ]);
  const text =
    `${prefix}👤 <b>اطلاعات کاربر</b>\n${LINE}\n` +
    `📛 نام: <b>${esc(u.firstName || '—')}</b>\n` +
    `🔗 یوزرنیم: ${u.username ? '@' + esc(u.username) : '—'}\n` +
    `🆔 آیدی عددی: <code>${u.tgId}</code>\n` +
    `📅 عضویت: ${faDate(u.createdAt)}\n` +
    `👁 آخرین فعالیت: ${faDate(u.lastSeenAt)}\n\n` +
    `📋 درخواست‌ها: ${faNum(reqs.n)}   👥 دعوت‌شده‌ها: ${faNum(refs)}\n` +
    (u.referrerId ? `🤝 معرف: ${await referrerLabel(u.referrerId)}\n` : '') +
    (bal.main || bal.locked ? `💰 موجودی قدیمی: ${formatUsdt(bal.main)}${bal.locked ? ` (رزرو ${formatUsdt(bal.locked)})` : ''}\n` : '') +
    `\n` +
    `وضعیت: ${u.isBanned ? '🚫 مسدود' : '✅ فعال'}${u.isAdmin ? '   👮 مدیر' : ''}${u.blocked ? '   📵 ربات را بلاک کرده' : ''}`;
  const rows = [
    bal.main ? [btn('💰 اصلاح موجودی قدیمی', `a:uj:${tgId}`)] : null,
    [btn(u.isBanned ? '✅ رفع مسدودی' : '🚫 مسدود کردن', `a:ub:${tgId}`), btn('✉️ پیام به کاربر', `a:um:${tgId}`)],
    [btn('🔄 بروزرسانی', `a:uv:${tgId}`), btn('↩️ پنل', 'a:home')],
  ];
  if (send) await c.io.send(text, { reply_markup: kb(rows) });
  else await c.io.edit(text, { reply_markup: kb(rows) });
}

/** A user given as users_shared, a forwarded message, @username or a numeric id. */
async function userFromMessage(c, msg) {
  if (msg.users_shared && msg.users_shared.users && msg.users_shared.users.length) {
    const s = msg.users_shared.users[0];
    return { tgId: Number(s.user_id), firstName: [s.first_name, s.last_name].filter(Boolean).join(' '), username: s.username || null };
  }
  const o = msg.forward_origin;
  if (o && o.type === 'user' && o.sender_user) {
    const s = o.sender_user;
    return { tgId: Number(s.id), firstName: [s.first_name, s.last_name].filter(Boolean).join(' '), username: s.username || null };
  }
  const text = String(msg.text || '').trim();
  if (/^@?[A-Za-z][A-Za-z0-9_]{3,31}$/.test(text)) {
    const u = await findByUsername(text);
    return u ? { tgId: u.tgId, firstName: u.firstName, username: u.username } : null;
  }
  try {
    const id = parseInteger(text);
    if (id <= 0) return null;
    const u = await getUser(id);
    if (u) return { tgId: u.tgId, firstName: u.firstName, username: u.username };
    // Not in our DB yet: ask Telegram for the name (works if they have talked to the bot).
    try {
      const chat = await c.io.call('getChat', { chat_id: id });
      return { tgId: id, firstName: [chat.first_name, chat.last_name].filter(Boolean).join(' '), username: chat.username || null };
    } catch {
      return { tgId: id, firstName: '', username: null };
    }
  } catch {
    return null;
  }
}

const pickKeyboard = (requestId) => ({
  keyboard: [
    [{ text: '👤 انتخاب از مخاطبین', request_users: { request_id: requestId, user_is_bot: false, max_quantity: 1, request_name: true, request_username: true } }],
    [{ text: '✖️ انصراف' }],
  ],
  resize_keyboard: true,
});

// ------------------------------------------------------------ admins (owner manages)

async function adminsView(c, { send = false, prefix = '' } = {}) {
  const admins = await listAdmins();
  const lines = [`${prefix}👮 <b>مدیران ربات</b>`, ''];
  admins.forEach((a, i) => {
    lines.push(`${faNum(i + 1)}. <b>${esc(a.firstName || 'بدون نام')}</b>${a.tgId === OWNER_ID ? '  👑 مالک' : ''}`);
    lines.push(`      🔗 ${a.username ? '@' + esc(a.username) : '— بدون یوزرنیم'}`);
    lines.push(`      🆔 <code>${a.tgId}</code>`);
    lines.push('');
  });
  if (!isOwner(c)) lines.push('<i>فقط مالک ربات می‌تواند مدیر اضافه یا حذف کند.</i>');
  const rows = [];
  if (isOwner(c)) {
    rows.push([btn('➕ افزودن مدیر', 'a:ada')]);
    for (const a of admins) if (a.tgId !== OWNER_ID) rows.push([btn(`🗑 حذف ${a.username ? '@' + a.username : a.firstName || a.tgId}`, `a:adr:${a.tgId}`)]);
  }
  rows.push(back('a:home'));
  if (send) await c.io.send(lines.join('\n'), { reply_markup: kb(rows) });
  else await c.io.edit(lines.join('\n'), { reply_markup: kb(rows) });
}

// ------------------------------------------------------------ stats

async function stats(c) {
  const q = (sql, p = {}) => get(sql, p);
  const [users, today, active, banned, blocked, reqs, reqToday, byType] = await Promise.all([
    q('SELECT COUNT(*) AS n FROM users'),
    q('SELECT COUNT(*) AS n FROM users WHERE created_at >= unixepoch() - 86400'),
    q('SELECT COUNT(*) AS n FROM users WHERE last_seen_at >= unixepoch() - 86400'),
    q('SELECT COUNT(*) AS n FROM users WHERE is_banned = 1'),
    q('SELECT COUNT(*) AS n FROM users WHERE blocked = 1'),
    countByStatus(),
    q('SELECT COUNT(*) AS n FROM requests WHERE created_at >= unixepoch() - 86400'),
    all('SELECT ad_type, COUNT(*) AS n FROM requests GROUP BY ad_type ORDER BY n DESC'),
  ]);
  const total = Object.values(reqs).reduce((a, n) => a + n, 0);
  const types = byType.map((r) => `   • ${typeLabel(r.ad_type)}: ${faNum(r.n)}`).join('\n') || '   • —';
  await c.io.edit(
    `📈 <b>آمار ربات</b>\n\n` +
      `<b>👥 کاربران</b>\n` +
      `   • کل: ${faNum(users.n)}\n   • جدید ۲۴ ساعت: ${faNum(today.n)}\n   • فعال ۲۴ ساعت: ${faNum(active.n)}\n` +
      `   • مسدود: ${faNum(banned.n)}   • بلاک کرده: ${faNum(blocked.n)}\n\n` +
      `<b>📋 درخواست‌ها</b>\n` +
      `   • کل: ${faNum(total)}   • ۲۴ ساعت: ${faNum(reqToday.n)}\n` +
      `   • ⏳ جدید: ${faNum(reqs.new || 0)}   • 🤝 هماهنگی: ${faNum(reqs.talking || 0)}\n` +
      `   • ✅ انجام شد: ${faNum(reqs.done || 0)}   • ✖️ بسته: ${faNum(reqs.closed || 0)}\n\n` +
      `<b>🏷 بر اساس نوع</b>\n${types}`,
    { reply_markup: kb([[btn('🔄 بروزرسانی', 'a:st'), btn('↩️ پنل', 'a:home')]]) },
  );
}

async function salesReport(c) {
  const [delivDay, delivMonth, depMonth, revRow, advRow, byStatus] = await Promise.all([
    get("SELECT COALESCE(SUM(delivered), 0) AS d FROM campaigns WHERE status IN ('active', 'paused', 'done') AND updated_at >= unixepoch() - 86400"),
    get("SELECT COALESCE(SUM(delivered), 0) AS d FROM campaigns WHERE status IN ('active', 'paused', 'done') AND updated_at >= unixepoch() - 2592000"),
    get("SELECT COALESCE(SUM(amount), 0) AS s FROM deposits WHERE status = 'approved' AND created_at >= unixepoch() - 2592000"),
    get('SELECT COALESCE(SUM(amount), 0) AS b FROM ledger WHERE account = :rev', { rev: acct.REVENUE }),
    get("SELECT COUNT(DISTINCT user_id) AS n FROM campaigns WHERE status IN ('active', 'paused', 'done')"),
    all("SELECT status, COUNT(*) AS n FROM campaigns WHERE status <> 'draft' GROUP BY status"),
  ]);
  const statusSummary = byStatus.map((r) => `${STATUS[r.status] || r.status}: ${faNum(r.n)}`).join(' | ') || '—';
  await c.io.edit(
    `📊 <b>گزارش فروش</b>\n\n` +
      `📈 تحویل‌شده ۲۴ ساعت: <b>${faNum(delivDay.d)}</b> | ۳۰ روز: <b>${faNum(delivMonth.d)}</b>\n` +
      `💵 شارژ تاییدشده ۳۰ روز: <b>${formatUsdt(Number(depMonth.s))}</b>\n` +
      `💰 موجودی حساب درآمد (فروش + کارمزد): <b>${formatUsdt(Number(revRow.b))}</b>\n\n` +
      `👥 تبلیغ‌دهنده با سفارش تاییدشده: <b>${faNum(advRow.n)}</b>\n` +
      `📋 سفارش‌ها: ${statusSummary}`,
    { reply_markup: kb([[btn('🔄 بروزرسانی', 'a:sr'), btn('↩️ پنل', 'a:home')]]) },
  );
}

// ------------------------------------------------------------ broadcast

async function broadcastRun(c, data) {
  const users = await all(
    'SELECT tg_id FROM users WHERE is_banned = 0 AND blocked = 0 AND tg_id > :after ORDER BY tg_id LIMIT :l',
    { after: data.cursor || 0, l: LIMITS.broadcastMaxPerRun },
  );
  let ok = data.ok || 0;
  let fail = data.fail || 0;
  let cursor = data.cursor || 0;
  for (const u of users) {
    cursor = Number(u.tg_id);
    try {
      await c.io.call('copyMessage', { chat_id: cursor, from_chat_id: data.from, message_id: data.mid });
      ok++;
    } catch (e) {
      fail++;
      if (e && e.code === 403) await setFlag(cursor, 'blocked', true);
      if (e && e.code === 429) break; // rate limited: let the admin continue later
    }
  }
  const more = users.length === LIMITS.broadcastMaxPerRun;
  const text = `📣 <b>پیام همگانی</b>\n\n✅ ارسال موفق: ${faNum(ok)}\n❌ ناموفق: ${faNum(fail)}\n` + (more ? '\n⏸ بخشی ارسال شد. برای ادامه دکمه زیر را بزنید.' : '\n🏁 ارسال تمام شد.');
  if (more) {
    await setSession(c.user.tgId, 'a.bc.run', { ...data, ok, fail, cursor });
    return c.io.edit(text, { reply_markup: kb([[btn('▶️ ادامه ارسال', 'a:bcok')], back('a:home')]) });
  }
  await clearSession(c.user.tgId);
  await audit(c.user.tgId, 'broadcast', `msg:${data.mid}`, null, { ok, fail });
  return c.io.edit(text, { reply_markup: kb([back('a:home', '↩️ پنل')]) });
}

// ------------------------------------------------------------ states (text input)

export async function onState(c, msg) {
  if (!c.isAdmin) return false;
  const { state, data } = c.session;
  if (!state || !state.startsWith('a.')) return false;

  if (state === 'a.set') {
    try {
      await setSetting({ scope: data.scope, sid: data.sid, key: R.REGISTRY[data.k].key, raw: msg.text || '', actor: c.user.tgId });
    } catch (e) {
      if (e instanceof R.SettingError) return c.io.send(`❌ ${esc(e.message)}\n\nدوباره بفرستید یا انصراف دهید.`);
      throw e;
    }
    await clearSession(c.user.tgId);
    return renderKey(c, data.scope, data.sid, data.k, { prefix: '✅ ذخیره شد.\n\n', send: true });
  }
  if (state === 'a.cmp') {
    let id;
    try {
      id = parseInteger(msg.text || '');
    } catch {
      return c.io.send('⚠️ شماره کمپین را به عدد بفرستید.');
    }
    if (!(await getOrder(id))) return c.io.send('🔍 کمپین پیدا نشد. شماره را بررسی کنید:');
    await clearSession(c.user.tgId);
    return orderAdminView(c, id, { send: true });
  }
  if (state === 'a.rej') {
    const reason = String(msg.text || '').trim().slice(0, LIMITS.reasonMaxLength);
    if (!reason) return c.io.send('دلیل را به صورت متن بنویسید.');
    return doReject(c, data.id, data.from, reason);
  }
  if (state === 'a.dep.amt') {
    let amount;
    try {
      amount = parseUsdt(msg.text, { allowZero: false });
    } catch (e) {
      if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. مبلغ را دوباره بفرستید:`);
      throw e;
    }
    await clearSession(c.user.tgId);
    return depositDecide(c, data.id, true, { actualAmount: amount, send: true });
  }
  if (state === 'a.dep.rs') {
    const reason = String(msg.text || '').trim().slice(0, LIMITS.reasonMaxLength);
    if (!reason) return c.io.send('دلیل را به صورت متن بنویسید.');
    await clearSession(c.user.tgId);
    return depositDecide(c, data.id, false, { reason, send: true });
  }
  if (state === 'a.prog') {
    let n;
    try {
      n = parseInteger(msg.text || '');
    } catch {
      return c.io.send('⚠️ تعداد تحویل‌شده را به عدد بفرستید.');
    }
    if (n < 0) return c.io.send('⚠️ عدد منفی مجاز نیست.');
    const o = await getOrder(data.id);
    const res = await setDelivered(data.id, n, c.user.tgId);
    if (!res.ok && res.error === 'decrease') return c.io.send(`⚠️ کمتر از مقدار قبلی (${faNum(o.delivered)}) نمی‌شود. دوباره بفرستید:`);
    await clearSession(c.user.tgId);
    if (!res.ok) return c.io.send('⚠️ این سفارش دیگر فعال نیست.');
    await c.io.notify(
      Number(o.user_id),
      `📈 <b>پیشرفت سفارش #${faNum(data.id)}</b>\n\n${faNum(n)} از ${faNum(o.quantity)} انجام شد.`,
      { reply_markup: kb([[btn('📋 مشاهده سفارش', `o:v:${data.id}`)]]) },
    );
    const hint = n >= Number(o.quantity) ? '✅ تعداد کامل شد؛ می‌توانید سفارش را تکمیل کنید.\n\n' : '✅ ثبت شد.\n\n';
    return orderAdminView(c, data.id, { prefix: hint, send: true });
  }
  if (state === 'a.tga.amt') {
    let spent;
    try {
      spent = parseUsdt(msg.text);
    } catch (e) {
      if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. مبلغ را دوباره بفرستید:`);
      throw e;
    }
    const o = await getOrder(data.id);
    if (!o || spent > Number(o.budget)) return c.io.send(`⚠️ هزینه نمی‌تواند بیشتر از بودجه (${formatUsdt(Number(o && o.budget))}) باشد.`);
    await setSession(c.user.tgId, 'a.tga.rep', { ...data, spent });
    return c.io.send('📄 گزارش کمپین را بنویسید (برای تبلیغ‌دهنده نمایش داده می‌شود): نمایش، کلیک، نتیجه…', { reply_markup: kb([CANCEL_ROW]) });
  }
  if (state === 'a.tga.rep') {
    const text = String(msg.text || '').trim();
    if (text.length < 3) return c.io.send('گزارش را کامل‌تر بنویسید.');
    await clearSession(c.user.tgId);
    const res = await finishTgAds(data.id, data.spent, text, c.user.tgId);
    if (!res) return c.io.send('⚠️ این سفارش دیگر در حال اجرا نیست.');
    return orderComplete(c, data.id, { res, send: true });
  }
  if (state === 'a.user') {
    const who = await userFromMessage(c, msg);
    if (!who || !(await getUser(who.tgId))) return c.io.send('🔍 کاربر پیدا نشد. آیدی عددی یا یوزرنیم را بررسی کنید:', { reply_markup: mainMenu(true) });
    await clearSession(c.user.tgId);
    await c.io.send('🔎 کاربر پیدا شد:', { reply_markup: mainMenu(true) });
    return userCard(c, who.tgId, { send: true });
  }
  if (state === 'a.addadm') {
    if (!isOwner(c)) return false;
    const who = await userFromMessage(c, msg);
    if (!who) return c.io.send('⚠️ آیدی عددی، یوزرنیم یا انتخاب از مخاطبین. دوباره بفرستید:');
    if (who.tgId === OWNER_ID) return c.io.send('👑 مالک همیشه مدیر است.');
    const u = await ensureUser(who);
    await setFlag(u.tgId, 'is_admin', true);
    await clearSession(c.user.tgId);
    await audit(c.user.tgId, 'admin_add', `user:${u.tgId}`, false, true);
    await c.io.notify(u.tgId, '👮 <b>شما به عنوان مدیر ربات اضافه شدید.</b>\n\nبا /admin یا دکمه «🛠 پنل مدیریت» وارد پنل شوید.', {
      reply_markup: mainMenu(true),
    });
    await c.io.send(`✅ <b>${esc(u.firstName || u.tgId)}</b> به مدیران اضافه شد.`, { reply_markup: mainMenu(true) });
    return adminsView(c, { send: true });
  }
  if (state === 'a.adj.amt') {
    let amount;
    try {
      amount = parseUsdt(msg.text, { allowNegative: true, allowZero: false });
    } catch (e) {
      if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. مثال: 5 یا -2.5`);
      throw e;
    }
    await setSession(c.user.tgId, 'a.adj.rs', { ...data, amount });
    return c.io.send('📝 دلیل این اصلاح را بنویسید (در گزارش ثبت می‌شود و به کاربر نمایش داده می‌شود):', { reply_markup: kb([CANCEL_ROW]) });
  }
  if (state === 'a.adj.rs') {
    const reason = String(msg.text || '').trim().slice(0, LIMITS.reasonMaxLength);
    if (reason.length < 3) return c.io.send('دلیل را کامل‌تر بنویسید.');
    const u = await getUser(data.tg);
    await setSession(c.user.tgId, 'a.adj.cf', { ...data, reason, key: newKey('adj') });
    return c.io.send(
      `🧾 <b>تایید اصلاح موجودی</b>\n\n👤 ${esc(displayName(u))} (<code>${u.tgId}</code>)\n` +
        `${data.amount > 0 ? '➕ افزایش' : '➖ کاهش'}: <b>${formatUsdt(Math.abs(data.amount))}</b>\n📝 دلیل: ${esc(reason)}`,
      { reply_markup: kb([[btn('✅ تایید', 'a:ujok'), btn('❌ انصراف', 'x')]]) },
    );
  }
  if (state === 'a.msg') {
    await clearSession(c.user.tgId);
    try {
      await c.io.call('sendMessage', { chat_id: data.tg, text: '📩 <b>پیام از طرف پشتیبانی:</b>', parse_mode: 'HTML' });
      await c.io.call('copyMessage', { chat_id: data.tg, from_chat_id: c.io.chatId, message_id: msg.message_id });
    } catch (e) {
      return c.io.send(`❌ ارسال نشد: ${esc((e && e.description) || 'خطای نامشخص')}`);
    }
    return c.io.send('✅ پیام برای کاربر ارسال شد.', { reply_markup: kb([[btn('👤 کاربر', `a:uv:${data.tg}`)]]) });
  }
  if (state === 'a.bc') {
    const n = await get('SELECT COUNT(*) AS n FROM users WHERE is_banned = 0 AND blocked = 0', {});
    await setSession(c.user.tgId, 'a.bc.cf', { from: c.io.chatId, mid: msg.message_id });
    return c.io.send(`📣 این پیام برای <b>${faNum(n.n)}</b> کاربر ارسال شود؟`, {
      reply_markup: kb([[btn('✅ ارسال', 'a:bcok'), btn('❌ انصراف', 'x')]]),
    });
  }
  return false;
}

// ------------------------------------------------------------ callbacks

export async function onCallback(c, parts) {
  if (!c.isAdmin) return c.io.toast('⛔️ دسترسی ندارید.', true);
  const [, action, a1, a2, a3] = parts;
  const id = Number(a1);
  switch (action) {
    case 'home':
      await c.io.toast();
      return adminHome(c, { edit: true });
    case 'at':
      await c.io.toast();
      return c.io.edit('📦 <b>نوع تبلیغ را انتخاب کنید:</b>', {
        reply_markup: kb([
          ...Object.entries(R.AD_TYPES).map(([code, ad]) => [btn(ad.label, `a:sc:${R.ADTYPE}:${code}`)]),
          back('a:home'),
        ]),
      });
    case 'sc':
      await clearSession(c.user.tgId);
      await c.io.toast();
      return renderScope(c, a1, a2);
    case 'k':
      return renderKey(c, a1, a2, Number(a3));
    case 'ed': {
      const d = R.REGISTRY[Number(a3)];
      if (!d) return c.io.toast();
      await c.io.toast();
      await setSession(c.user.tgId, 'a.set', { scope: a1, sid: a2, k: Number(a3) });
      return c.io.send(`✏️ مقدار جدید «<b>${d.label}</b>» را بفرستید.\n\n💡 ${esc(R.formatHint(d))}`, { reply_markup: kb([CANCEL_ROW]) });
    }
    case 'tg': {
      const d = R.REGISTRY[Number(a3)];
      const e = (await effectiveAll(a1, a2)).find((i) => i.def.key === d.key);
      await setSetting({ scope: a1, sid: a2, key: d.key, raw: e.value ? 'خاموش' : 'روشن', actor: c.user.tgId });
      await c.io.toast(e.value ? '⭕️ خاموش شد' : '✅ روشن شد');
      return renderKey(c, a1, a2, Number(a3));
    }
    case 'cl': {
      const d = R.REGISTRY[Number(a3)];
      await clearSetting({ scope: a1, sid: a2, key: d.key, actor: c.user.tgId });
      await c.io.toast('↩️ حذف شد؛ مقدار سطح بالاتر اعمال می‌شود.');
      return renderKey(c, a1, a2, Number(a3));
    }
    case 'cmp':
      await c.io.toast();
      await setSession(c.user.tgId, 'a.cmp');
      return c.io.send('🎯 شماره کمپین (سفارش) را بفرستید:', { reply_markup: kb([CANCEL_ROW]) });

    case 'rl':
      await c.io.toast();
      return requestList(c, a1, Math.max(0, Number(a2) || 0));
    case 'rv':
      return requestView(c, id);
    case 'rs':
      return requestSetStatus(c, id, a2);

    case 'po':
      await c.io.toast();
      return orderList(c, 'pending', Math.max(0, id || 0));
    case 'ao':
      await c.io.toast();
      return orderList(c, 'active', Math.max(0, id || 0));
    case 'o':
      return orderAdminView(c, id);
    case 'oa':
      return orderApprove(c, id);
    case 'or':
      return askReject(c, id, ['pending']);
    case 'oc':
      return askReject(c, id, ['active', 'paused']);
    case 'ops': {
      if (!(await pauseOrder(id))) return c.io.toast('فقط سفارش فعال قابل توقف است.', true);
      await audit(c.user.tgId, 'order_pause', `order:${id}`, 'active', 'paused');
      if (!c.io.test) await syncOrder(id);
      await c.io.toast('⏸ متوقف شد');
      return orderAdminView(c, id);
    }
    case 'ors': {
      if (!(await resumeOrder(id))) return c.io.toast('فقط سفارش متوقف قابل ادامه است.', true);
      await audit(c.user.tgId, 'order_resume', `order:${id}`, 'paused', 'active');
      if (!c.io.test) await syncOrder(id);
      await c.io.toast('▶️ ادامه پیدا کرد');
      return orderAdminView(c, id);
    }
    case 'rjs':
      if (c.session.state !== 'a.rej' || c.session.data.id !== id) return c.io.toast('⌛️ منقضی شده.', true);
      await c.io.toast();
      return doReject(c, id, c.session.data.from, '');
    case 'od':
      return orderComplete(c, id);
    case 'ocl':
      return orderComplete(c, id, { partial: true });
    case 'tga': {
      const o = await getOrder(id);
      if (!o || o.ad_type !== 'tg_ads' || o.status !== 'active') return c.io.toast('فقط سفارش تلگرام ادز در حال اجرا.', true);
      await c.io.toast();
      await setSession(c.user.tgId, 'a.tga.amt', { id });
      return c.io.send(`📣 هزینه واقعی سفارش #${faNum(id)} را به تتر بفرستید (حداکثر ${formatUsdt(Number(o.budget))}).\nباقی بودجه به تبلیغ‌دهنده برمی‌گردد.`, {
        reply_markup: kb([CANCEL_ROW]),
      });
    }
    case 'opst': {
      const o = await getOrder(id);
      const p = o && metaOf(o).post;
      if (!p) return c.io.toast('پستی ثبت نشده.', true);
      await c.io.toast();
      try {
        await c.io.call('copyMessage', { chat_id: c.io.chatId, from_chat_id: p.chat_id, message_id: p.message_id });
      } catch {
        return c.io.send('⚠️ پست در دسترس نیست (احتمالاً تبلیغ‌دهنده آن را حذف کرده).');
      }
      return undefined;
    }
    case 'op': {
      const o = await getOrder(id);
      if (!o || !['active', 'paused'].includes(o.status)) return c.io.toast('فقط سفارش فعال.', true);
      await c.io.toast();
      await setSession(c.user.tgId, 'a.prog', { id });
      return c.io.send(`📈 تعداد انجام‌شده سفارش #${faNum(id)} را بفرستید (از ${faNum(o.quantity)}).\nالان: ${faNum(o.delivered)}`, {
        reply_markup: kb([CANCEL_ROW]),
      });
    }

    case 'pd':
      await c.io.toast();
      return depositList(c, Math.max(0, id || 0));
    case 'dv':
      return depositView(c, id);
    case 'da':
      return depositDecide(c, id, true);
    case 'dam': {
      const d = await getDeposit(id);
      if (!d) return c.io.toast('واریز پیدا نشد.', true);
      if (d.status !== 'pending') return c.io.toast('این واریز قبلاً بررسی شده.', true);
      await c.io.toast();
      await setSession(c.user.tgId, 'a.dep.amt', { id });
      return c.io.send(`✏️ مبلغی که واقعاً رسیده را برای واریز #${faNum(id)} به USDT بفرستید:`, { reply_markup: kb([CANCEL_ROW]) });
    }
    case 'dr': {
      const d = await getDeposit(id);
      if (!d) return c.io.toast('واریز پیدا نشد.', true);
      if (d.status !== 'pending') return c.io.toast('این واریز قبلاً بررسی شده.', true);
      await c.io.toast();
      await setSession(c.user.tgId, 'a.dep.rs', { id });
      return c.io.send(`⛔️ <b>رد واریز #${faNum(id)}</b>\n\nدلیل رد را بنویسید (برای کاربر ارسال می‌شود) یا بدون دلیل ادامه دهید:`, {
        reply_markup: kb([[btn('⏭ بدون دلیل', `a:drs:${id}`)], CANCEL_ROW]),
      });
    }
    case 'drs':
      if (c.session.state !== 'a.dep.rs' || c.session.data.id !== id) return c.io.toast('⌛️ منقضی شده.', true);
      await clearSession(c.user.tgId);
      return depositDecide(c, id, false, { reason: '' });

    case 'u':
      await c.io.toast();
      await setSession(c.user.tgId, 'a.user');
      return c.io.send('👤 <b>جستجوی کاربر</b>\n\nآیدی عددی، یوزرنیم (@username) را بفرستید، پیامی از او فوروارد کنید یا از مخاطبین انتخاب کنید:', {
        reply_markup: pickKeyboard(3),
      });
    case 'uv':
      return userCard(c, id);
    case 'ub': {
      const u = await getUser(id);
      if (!u) return c.io.toast('کاربر پیدا نشد.', true);
      if (id === OWNER_ID || (u.isAdmin && !isOwner(c))) return c.io.toast('⛔️ نمی‌توانید این کاربر را مسدود کنید.', true);
      await setFlag(id, 'is_banned', !u.isBanned);
      await audit(c.user.tgId, u.isBanned ? 'unban' : 'ban', `user:${id}`, u.isBanned, !u.isBanned);
      await c.io.toast(u.isBanned ? '✅ رفع مسدودی شد' : '🚫 مسدود شد');
      return userCard(c, id);
    }
    case 'uj':
      await c.io.toast();
      await setSession(c.user.tgId, 'a.adj.amt', { tg: id });
      return c.io.send('💰 مبلغ اصلاح را به USDT بفرستید:\n➕ مثبت برای افزایش  •  ➖ منفی برای کاهش\n<i>مثال: 5 یا -2.5</i>', {
        reply_markup: kb([CANCEL_ROW]),
      });
    case 'ujok': {
      const { state, data } = c.session;
      if (state !== 'a.adj.cf') return c.io.toast('⌛️ منقضی شده.', true);
      await clearSession(c.user.tgId);
      const legs = data.amount > 0
        ? transferLegs(acct.ADJUST, acct.main(data.tg), data.amount)
        : transferLegs(acct.main(data.tg), acct.ADJUST, -data.amount);
      try {
        await post({ key: data.key, kind: 'adjust', legs, memo: data.reason, actor: c.user.tgId });
      } catch (e) {
        if (e instanceof InsufficientFunds) return c.io.edit('❌ موجودی کاربر برای این کاهش کافی نیست.');
        if (e instanceof DuplicateTx) return c.io.toast('قبلاً ثبت شده ✅', true);
        throw e;
      }
      await audit(c.user.tgId, 'balance_adjust', `user:${data.tg}`, null, { amount: data.amount }, data.reason);
      await c.io.toast('✅ انجام شد');
      await c.io.notify(
        data.tg,
        `${data.amount > 0 ? '🟢' : '🔴'} <b>اصلاح موجودی توسط مدیریت</b>\n\n${data.amount > 0 ? '➕' : '➖'} ${formatUsdt(Math.abs(data.amount))}\n📝 ${esc(data.reason)}`,
      );
      return userCard(c, data.tg, { prefix: '✅ موجودی اصلاح شد.\n\n' });
    }
    case 'um':
      await c.io.toast();
      await setSession(c.user.tgId, 'a.msg', { tg: id });
      return c.io.send('✉️ پیام خود را برای کاربر بفرستید (متن، عکس، فایل…):', { reply_markup: kb([CANCEL_ROW]) });

    case 'adm':
      await c.io.toast();
      return adminsView(c);
    case 'ada':
      if (!isOwner(c)) return c.io.toast('⛔️ فقط مالک ربات.', true);
      await c.io.toast();
      await setSession(c.user.tgId, 'a.addadm');
      return c.io.send(
        '➕ <b>افزودن مدیر</b>\n\nیکی از این‌ها را بفرستید:\n\n🔢 آیدی عددی کاربر\n🔗 یوزرنیم (@username)\n↪️ پیامی از او را فوروارد کنید\n📱 یا با دکمه پایین از مخاطبین انتخاب کنید',
        { reply_markup: pickKeyboard(2) },
      );
    case 'adr': {
      if (!isOwner(c)) return c.io.toast('⛔️ فقط مالک ربات.', true);
      if (id === OWNER_ID) return c.io.toast('👑 مالک قابل حذف نیست.', true);
      await setFlag(id, 'is_admin', false);
      await audit(c.user.tgId, 'admin_remove', `user:${id}`, true, false);
      await c.io.notify(id, 'ℹ️ دسترسی مدیریت شما برداشته شد.', { reply_markup: mainMenu(false) });
      await c.io.toast('🗑 حذف شد');
      return adminsView(c);
    }

    case 'bc':
      await c.io.toast();
      await setSession(c.user.tgId, 'a.bc');
      return c.io.send('📣 <b>پیام همگانی</b>\n\nپیامی که می‌خواهید برای همه کاربران ارسال شود را بفرستید (متن، عکس، ویدیو…):', {
        reply_markup: kb([CANCEL_ROW]),
      });
    case 'bcok': {
      const { state, data } = c.session;
      if (state !== 'a.bc.cf' && state !== 'a.bc.run') return c.io.toast('⌛️ منقضی شده.', true);
      await c.io.toast('📤 در حال ارسال…');
      await setSession(c.user.tgId, 'a.bc.run', data);
      return broadcastRun(c, data);
    }
    case 'sr':
      await c.io.toast();
      return salesReport(c);
    case 'st':
      await c.io.toast();
      return stats(c);
    default:
      return c.io.toast();
  }
}
