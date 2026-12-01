// User side of ordering: pick type -> target -> quantity -> note -> invoice -> pay.

import { btn, kb, esc, LINE, pager, STATUS, STYLE } from '../ui.js';
import { LIMITS } from '../config.js';
import { faNum, parseInteger } from '../digits.js';
import { formatUsdt, orderTotal } from '../money.js';
import { AD_TYPES } from '../registry.js';
import { getSettings } from '../settings.js';
import { balances, InsufficientFunds } from '../ledger.js';
import { get } from '../db.js';
import { setSession, clearSession } from '../session.js';
import { adminIds, displayName } from '../users.js';
import { parseTarget, TARGET_HINTS } from '../targets.js';
import { createOrder, getOrder, ordersOf, refundOrder, pauseOrder, resumeOrder, refundableAmount, orderCard } from '../orders.js';
import { listChannels } from './channels.js';
import { CANCEL_ROW } from './wallet.js';

async function typeSettings(adType) {
  return getSettings(['price.per_unit', 'order.min_qty', 'order.max_qty'], { adType });
}

export async function chooseType(c, { edit = false, presetTarget = null } = {}) {
  const rows = [];
  const lines = ['🚀 <b>ثبت سفارش جدید</b>', ''];
  if (presetTarget) lines.push(`🎯 مقصد: <b>${esc(presetTarget)}</b>`, '');
  lines.push('نوع تبلیغ را انتخاب کنید 👇', '');
  let row = [];
  for (const [code, ad] of Object.entries(AD_TYPES)) {
    const s = await typeSettings(code);
    const price = s['price.per_unit'];
    lines.push(price ? `${ad.label}  •  ${formatUsdt(price)} ${ad.unit}` : `${ad.label}  •  🔜 به‌زودی`);
    row.push(btn(price ? ad.label : `${ad.label} 🔜`, `o:t:${code}`));
    if (row.length === 2) {
      rows.push(row);
      row = [];
    }
  }
  if (row.length) rows.push(row);
  rows.push(CANCEL_ROW);
  await setSession(c.user.tgId, 'ord.type', presetTarget ? { target: presetTarget } : {});
  const text = lines.join('\n');
  if (edit) await c.io.edit(text, { reply_markup: kb(rows) });
  else await c.io.send(text, { reply_markup: kb(rows) });
}

async function pickType(c, adType) {
  const ad = AD_TYPES[adType];
  if (!ad) return c.io.toast();
  const s = await typeSettings(adType);
  if (!s['price.per_unit']) return c.io.toast('🔜 این نوع تبلیغ به‌زودی فعال می‌شود.', true);
  await c.io.toast();
  const preset = c.session.state === 'ord.type' ? c.session.data.target : null;
  if (preset && (ad.target === 'channel' || ad.target === 'any')) {
    return askQty(c, { type: adType, target: preset });
  }
  await setSession(c.user.tgId, 'ord.target', { type: adType });
  const rows = [];
  if (ad.target === 'channel' || ad.target === 'any') {
    const saved = await listChannels(c.user.tgId);
    for (const ch of saved.slice(0, 8)) rows.push([btn(`📢 @${ch.username}`, `o:pc:${ch.id}`)]);
  }
  rows.push(CANCEL_ROW);
  await c.io.edit(
    `${ad.label}\n${LINE}\n\n${TARGET_HINTS[ad.target]}` + (rows.length > 1 ? '\n\n📌 یا از کانال‌های ذخیره‌شده انتخاب کنید:' : ''),
    { reply_markup: kb(rows) },
  );
}

function presets(adType, min, max) {
  const base = AD_TYPES[adType].per > 1 ? [1000, 5000, 10000, 50000] : ['timed_post', 'tg_ads', 'proxy'].includes(adType) ? [1, 3, 7, 30] : [100, 500, 1000, 5000];
  return base.filter((n) => n >= min && (!max || n <= max));
}

async function askQty(c, data) {
  const ad = AD_TYPES[data.type];
  const s = await typeSettings(data.type);
  const min = Math.max(1, Number(s['order.min_qty']) || 1);
  const max = Number(s['order.max_qty']) || 0;
  await setSession(c.user.tgId, 'ord.qty', { type: data.type, target: data.target });
  const p = presets(data.type, min, max);
  await c.io.send(
    `${ad.label}\n🎯 مقصد: <b>${esc(data.target)}</b>\n${LINE}\n\n` +
      `🔢 <b>تعداد</b> را بنویسید یا یکی از گزینه‌ها را بزنید:\n\n` +
      `🏷 قیمت: ${formatUsdt(s['price.per_unit'])} ${ad.unit}\n` +
      `🔻 حداقل: ${faNum(min)}` + (max ? `   🔺 حداکثر: ${faNum(max)}` : ''),
    { reply_markup: kb([p.map((n) => btn(faNum(n), `o:q:${n}`)), CANCEL_ROW]) },
  );
}

async function takeQty(c, qty) {
  const { data } = c.session;
  const s = await typeSettings(data.type);
  const min = Math.max(1, Number(s['order.min_qty']) || 1);
  const max = Number(s['order.max_qty']) || 0;
  if (!Number.isSafeInteger(qty) || qty < min) return c.io.send(`⚠️ حداقل تعداد ${faNum(min)} است. دوباره بنویسید:`);
  if (max && qty > max) return c.io.send(`⚠️ حداکثر تعداد ${faNum(max)} است. دوباره بنویسید:`);
  if (qty > 100_000_000) return c.io.send('⚠️ تعداد بیش از حد بزرگ است.');
  await setSession(c.user.tgId, 'ord.note', { ...data, qty });
  return c.io.send(
    `📝 <b>توضیحات سفارش (اختیاری)</b>\n\nاگر نکته‌ای برای اجرای سفارش دارید بنویسید؛ مثلاً زمان شروع، موضوع کانال یا متن پست.\n\nدر غیر این صورت دکمه زیر را بزنید 👇`,
    { reply_markup: kb([[btn('⏭ بدون توضیحات، ادامه', 'o:skip')], CANCEL_ROW]) },
  );
}

async function invoice(c, data) {
  const ad = AD_TYPES[data.type];
  const s = await getSettings(['price.per_unit', 'guarantee.enabled', 'guarantee.days'], { adType: data.type });
  const unitPrice = Number(s['price.per_unit']);
  if (!unitPrice) {
    await clearSession(c.user.tgId);
    return c.io.send('🔜 فروش این نوع تبلیغ همین الان متوقف شد. لطفاً بعداً تلاش کنید.');
  }
  const guarantee = data.type === 'member' && s['guarantee.enabled'] && Number(s['guarantee.days']) > 0 ? 1 : 0;
  const guaranteeDays = guarantee ? Number(s['guarantee.days']) : 0;
  const total = orderTotal(unitPrice, data.qty, ad.per);
  const bal = await balances(c.user.tgId);
  const enough = bal.main >= total;
  await setSession(c.user.tgId, 'ord.cf', { ...data, unitPrice, total, guarantee, guaranteeDays });
  const text =
    `🧾 <b>پیش‌فاکتور سفارش</b>\n${LINE}\n\n` +
    `📦 نوع: ${ad.label}\n` +
    `🎯 مقصد: ${esc(data.target)}\n` +
    `🔢 تعداد: <b>${faNum(data.qty)}</b>\n` +
    `🏷 قیمت واحد: ${formatUsdt(unitPrice)} (${ad.unit})\n` +
    (guarantee ? `🛡 ضمانت ریزش: ${faNum(guaranteeDays)} روز\n` : '') +
    (data.note ? `📝 توضیحات: ${esc(data.note)}\n` : '') +
    `\n💰 <b>مبلغ قابل پرداخت: ${formatUsdt(total)}</b>\n` +
    `👛 موجودی شما: ${formatUsdt(bal.main)}\n\n` +
    (enough
      ? `✅ موجودی کافی است. با تایید، مبلغ رزرو و سفارش برای بررسی ارسال می‌شود.`
      : `⚠️ موجودی کافی نیست. <b>${formatUsdt(total - bal.main)}</b> کم دارید.`);
  const rows = enough
    ? [[btn('✅ تایید و پرداخت', 'o:ok', STYLE.SUCCESS)], [btn('✏️ تغییر تعداد', 'o:eq'), btn('❌ انصراف', 'x', STYLE.DANGER)]]
    : [[btn('💵 شارژ کیف پول', 'd:new', STYLE.PRIMARY)], [btn('✏️ تغییر تعداد', 'o:eq'), btn('❌ انصراف', 'x', STYLE.DANGER)]];
  return c.io.send(text, { reply_markup: kb(rows) });
}

async function pay(c) {
  const { state, data } = c.session;
  if (state !== 'ord.cf') return c.io.toast('⌛️ این پیش‌فاکتور منقضی شده. دوباره سفارش دهید.', true);
  await clearSession(c.user.tgId);
  let order;
  try {
    order = await createOrder({
      userId: c.user.tgId,
      adType: data.type,
      target: data.target,
      quantity: data.qty,
      unitPrice: data.unitPrice,
      note: data.note,
      guarantee: data.guarantee || 0,
      guaranteeDays: data.guaranteeDays || 0,
    });
  } catch (e) {
    if (e instanceof InsufficientFunds) {
      return c.io.edit('❌ موجودی کافی نیست؛ سفارش ثبت نشد.', { reply_markup: kb([[btn('💵 شارژ کیف پول', 'd:new')]]) });
    }
    throw e;
  }
  await c.io.toast('✅ سفارش ثبت شد');
  await c.io.edit(
    `🎉 <b>سفارش شما ثبت شد!</b>\n\n` +
      `🔖 شماره سفارش: <b>#${faNum(order.id)}</b>\n` +
      `💰 مبلغ رزرو شده: ${formatUsdt(Number(order.budget))}\n\n` +
      `⏳ سفارش پس از بررسی توسط تیم ما شروع می‌شود و نتیجه را به شما اطلاع می‌دهیم.\n` +
      `↩️ تا قبل از تایید، می‌توانید سفارش را لغو کنید و مبلغ کامل برمی‌گردد.`,
    { reply_markup: kb([[btn('📋 مشاهده سفارش', `o:v:${order.id}`), btn('🚀 سفارش جدید', 'o:new')]]) },
  );
  const card = orderCard(order, { forAdmin: true, owner: displayName(c.user) });
  const markup = kb([[btn('✅ تایید و شروع', `a:oa:${order.id}`), btn('⛔️ رد و بازگشت وجه', `a:or:${order.id}`)]]);
  for (const admin of await adminIds()) await c.io.notify(admin, `🆕 <b>سفارش جدید</b>\n\n${card}`, { reply_markup: markup });
}

export async function myOrders(c, page = 0, { edit = true } = {}) {
  const size = LIMITS.pageSize;
  const rows = await ordersOf(c.user.tgId, { limit: size, offset: page * size });
  const hasNext = rows.length > size;
  const list = rows.slice(0, size);
  const lines = [`📋 <b>سفارش‌های من</b>  (صفحه ${faNum(page + 1)})`, ''];
  if (!list.length) lines.push('هنوز سفارشی ثبت نکرده‌اید. 🌱\n\nبرای شروع روی «🚀 ثبت سفارش» بزنید.');
  for (const o of list) {
    lines.push(`#${faNum(o.id)}  ${AD_TYPES[o.ad_type] ? AD_TYPES[o.ad_type].label : o.ad_type}`);
    lines.push(`      🎯 ${esc(o.target)}  •  🔢 ${faNum(o.quantity)}`);
    lines.push(`      ${STATUS[o.status] || o.status}`);
    lines.push('');
  }
  const markup = kb([
    ...list.map((o) => [btn(`🔎 جزئیات سفارش #${faNum(o.id)}`, `o:v:${o.id}`)]),
    pager('o:list', page, hasNext),
    [btn('🚀 سفارش جدید', 'o:new')],
  ]);
  if (edit) await c.io.edit(lines.join('\n'), { reply_markup: markup });
  else await c.io.send(lines.join('\n'), { reply_markup: markup });
}

async function view(c, id) {
  const o = await getOrder(id);
  if (!o || Number(o.user_id) !== c.user.tgId || o.status === 'draft') return c.io.toast('سفارش پیدا نشد.', true);
  await c.io.toast();
  const rows = [];
  if (o.status === 'active') rows.push([btn('⏸ توقف', `o:ps:${o.id}`), btn('✖️ لغو سفارش', `o:x:${o.id}`, STYLE.DANGER)]);
  else if (o.status === 'paused') rows.push([btn('▶️ ادامه', `o:rs:${o.id}`, STYLE.SUCCESS), btn('✖️ لغو سفارش', `o:x:${o.id}`, STYLE.DANGER)]);
  else if (o.status === 'pending') rows.push([btn('✖️ لغو سفارش', `o:x:${o.id}`, STYLE.DANGER)]);
  if (['done', 'active', 'paused', 'canceled', 'rejected'].includes(o.status)) {
    rows.push([btn('🔁 سفارش مجدد با همین مشخصات', `o:re:${o.id}`)]);
  }
  rows.push([btn('🔄 بروزرسانی', `o:v:${o.id}`), btn('🔙 لیست سفارش‌ها', 'o:list:0')]);
  await c.io.edit(orderCard(o), { reply_markup: kb(rows) });
}

async function setPaused(c, id, pause) {
  const o = await getOrder(id);
  if (!o || Number(o.user_id) !== c.user.tgId) return c.io.toast('سفارش پیدا نشد.', true);
  const ok = pause ? await pauseOrder(id) : await resumeOrder(id);
  if (!ok) return c.io.toast('وضعیت این سفارش قابل تغییر نیست.', true);
  await c.io.toast(pause ? '⏸ سفارش متوقف شد.' : '▶️ سفارش ادامه پیدا کرد.', true);
  return view(c, id);
}

async function cancelAsk(c, id) {
  const o = await getOrder(id);
  if (!o || Number(o.user_id) !== c.user.tgId) return c.io.toast('سفارش پیدا نشد.', true);
  if (!['pending', 'active', 'paused'].includes(o.status)) return c.io.toast('این سفارش قابل لغو نیست.', true);
  await c.io.toast();
  const ref = refundableAmount(o);
  await c.io.edit(`❓ <b>لغو سفارش #${faNum(o.id)}</b>\n\nمبلغ <b>${formatUsdt(ref)}</b> به کیف پول شما برمی‌گردد.\nمطمئن هستید؟`, {
    reply_markup: kb([[btn('✅ بله، لغو شود', `o:xy:${o.id}`, STYLE.DANGER), btn('🔙 خیر', `o:v:${o.id}`)]]),
  });
}

async function cancelDo(c, id) {
  const o = await getOrder(id);
  if (!o || Number(o.user_id) !== c.user.tgId) return c.io.toast('سفارش پیدا نشد.', true);
  const done = await refundOrder(id, { status: 'canceled', from: ['pending', 'active', 'paused'], actor: c.user.tgId, reason: 'لغو توسط کاربر' });
  if (!done) return c.io.toast('این سفارش دیگر قابل لغو نیست.', true);
  await c.io.toast(`↩️ لغو شد و ${formatUsdt(done.refunded)} برگشت`, true);
  return view(c, id);
}

async function reorder(c, id) {
  const o = await getOrder(id);
  if (!o || Number(o.user_id) !== c.user.tgId) return c.io.toast('سفارش پیدا نشد.', true);
  await c.io.toast();
  return askQty(c, { type: o.ad_type, target: o.target });
}

export async function onState(c, msg) {
  const { state, data } = c.session;
  if (state === 'ord.target') {
    const ad = AD_TYPES[data.type];
    const t = parseTarget(msg.text || '', ad.target);
    if (!t.ok) return c.io.send(`⚠️ ${t.error}`);
    return askQty(c, { type: data.type, target: t.value });
  }
  if (state === 'ord.qty') {
    let qty;
    try {
      qty = parseInteger(msg.text || '');
    } catch {
      return c.io.send('⚠️ تعداد را به عدد بنویسید. مثال: 1000');
    }
    return takeQty(c, qty);
  }
  if (state === 'ord.note') {
    const note = String(msg.text || '').trim().slice(0, LIMITS.noteMaxLength);
    if (!note) return c.io.send('📝 توضیحات را به صورت متن بنویسید یا «⏭ بدون توضیحات» را بزنید.');
    return invoice(c, { ...data, note });
  }
  if (state === 'ord.type') return c.io.send('👆 نوع تبلیغ را از دکمه‌های بالا انتخاب کنید.');
  if (state === 'ord.cf') return c.io.send('👆 پیش‌فاکتور را از دکمه‌های بالا تایید یا لغو کنید.');
  return false;
}

export async function onCallback(c, parts) {
  const [, action, arg] = parts;
  const { state, data } = c.session;
  switch (action) {
    case 'new':
      await c.io.toast();
      return chooseType(c, { edit: false });
    case 't':
      return pickType(c, arg);
    case 'pc': {
      if (state !== 'ord.target') return c.io.toast('⌛️ منقضی شده. دوباره شروع کنید.', true);
      const ch = await get('SELECT * FROM channels WHERE id = :id AND user_id = :u', { id: Number(arg), u: c.user.tgId });
      if (!ch) return c.io.toast('کانال پیدا نشد.', true);
      await c.io.toast();
      return askQty(c, { type: data.type, target: `@${ch.username}` });
    }
    case 'ch': {
      const ch = await get('SELECT * FROM channels WHERE id = :id AND user_id = :u', { id: Number(arg), u: c.user.tgId });
      if (!ch) return c.io.toast('کانال پیدا نشد.', true);
      await c.io.toast();
      return chooseType(c, { presetTarget: `@${ch.username}` });
    }
    case 'q':
      if (state !== 'ord.qty') return c.io.toast('⌛️ منقضی شده. دوباره شروع کنید.', true);
      await c.io.toast();
      return takeQty(c, Number(arg));
    case 'skip':
      if (state !== 'ord.note') return c.io.toast('⌛️ منقضی شده. دوباره شروع کنید.', true);
      await c.io.toast();
      return invoice(c, { ...data, note: '' });
    case 'eq':
      if (state !== 'ord.cf') return c.io.toast('⌛️ منقضی شده. دوباره شروع کنید.', true);
      await c.io.toast();
      return askQty(c, { type: data.type, target: data.target });
    case 'ok':
      return pay(c);
    case 'list':
      await c.io.toast();
      return myOrders(c, Math.max(0, Number(arg) || 0));
    case 'v':
      return view(c, Number(arg));
    case 'ps':
      return setPaused(c, Number(arg), true);
    case 'rs':
      return setPaused(c, Number(arg), false);
    case 'x':
      return cancelAsk(c, Number(arg));
    case 'xy':
      return cancelDo(c, Number(arg));
    case 're':
      return reorder(c, Number(arg));
    default:
      return c.io.toast();
  }
}
