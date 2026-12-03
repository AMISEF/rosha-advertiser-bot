// User side of ordering, for every ad type:
//   member / uploader : channel -> quantity -> bid per member (>= floor) -> note -> invoice
//   view              : grade -> views -> post -> (publish mode) -> invoice
//   daily             : slot -> date -> grade -> channels -> post -> (publish mode) -> invoice
//   proxy             : public channel -> thousands of connections -> hours -> date -> start hour -> invoice
//   tg_ads            : link -> text (<= 160) -> audience -> budget -> invoice

import { btn, kb, esc, LINE, pager, STATUS, STYLE } from '../ui.js';
import { syncOrder } from '../bridge.js';
import { LIMITS } from '../config.js';
import { faNum, parseInteger } from '../digits.js';
import { formatUsdt, orderTotal, parseUsdt, MoneyError } from '../money.js';
import { AD_TYPES, JOIN_TYPES, GRADES, SLOTS } from '../registry.js';
import { getSetting, getSettings } from '../settings.js';
import { balances, InsufficientFunds } from '../ledger.js';
import { get } from '../db.js';
import { setSession, clearSession } from '../session.js';
import { adminIds, displayName } from '../users.js';
import { parseTarget, TARGET_HINTS } from '../targets.js';
import {
  createOrder, getOrder, ordersOf, refundOrder, pauseOrder, resumeOrder, refundableAmount, orderCard,
  canCancel, canPause, metaOf, MODE_LABEL,
} from '../orders.js';
import { upcomingDays, slotBounds, dayLabel, clock, tehranUnix, nowUnix, isIsoDate } from '../time.js';
import { listChannels } from './channels.js';
import { CANCEL_ROW } from './wallet.js';

const save = (c, state, data) => setSession(c.user.tgId, state, data);
const expired = (c) => c.io.toast('⌛️ منقضی شده. دوباره شروع کنید.', true);
const pairs = (buttons, n = 2) => {
  const rows = [];
  for (let i = 0; i < buttons.length; i += n) rows.push(buttons.slice(i, i + n));
  return rows;
};

async function dailyTimes() {
  const s = await getSettings(['daily.time.day', 'daily.time.prenight', 'daily.time.night', 'daily.night_end']);
  return { day: s['daily.time.day'], prenight: s['daily.time.prenight'], night: s['daily.time.night'], night_end: s['daily.night_end'] };
}

/** Is this type on sale (priced)? */
export async function priced(type) {
  if (JOIN_TYPES.includes(type)) return Number(await getSetting('price.per_unit', { adType: type })) > 0;
  if (type === 'view') return Object.keys((await getSetting('view.price')) || {}).length > 0;
  if (type === 'daily') {
    for (const s of Object.keys(SLOTS)) if (Object.keys((await getSetting(`daily.price.${s}`)) || {}).length) return true;
    return false;
  }
  if (type === 'proxy') return Number(await getSetting('proxy.price')) > 0;
  return true; // tg_ads: any budget
}

// ------------------------------------------------------------ choosing the type

export async function chooseType(c, { edit = false, presetTarget = null } = {}) {
  const lines = ['🚀 <b>ثبت سفارش جدید</b>', ''];
  if (presetTarget) lines.push(`🎯 کانال: <b>${esc(presetTarget)}</b>`, '');
  lines.push('چه نوع تبلیغی می‌خواهید؟ 👇');
  const label = async (t) => ((await priced(t)) ? AD_TYPES[t].label : `${AD_TYPES[t].label} 🔜`);
  const rows = presetTarget
    ? [[btn(await label('member'), 'o:t:member', STYLE.SUCCESS), btn(await label('uploader'), 'o:t:uploader')]]
    : [
        [btn(await label('member'), 'o:t:member', STYLE.SUCCESS)],
        [btn('👁 ویویی', 'o:t:views'), btn(await label('uploader'), 'o:t:uploader')],
        [btn(await label('tg_ads'), 'o:t:tg_ads'), btn(await label('proxy'), 'o:t:proxy')],
      ];
  rows.push(CANCEL_ROW);
  await save(c, 'ord.type', presetTarget ? { target: presetTarget } : {});
  const text = lines.join('\n');
  if (edit) await c.io.edit(text, { reply_markup: kb(rows) });
  else await c.io.send(text, { reply_markup: kb(rows) });
}

async function pickType(c, type) {
  if (type === 'views') {
    await c.io.toast();
    await save(c, 'ord.pick', {});
    return c.io.edit('👁 <b>ویویی</b>\n\nکدام سرویس؟', {
      reply_markup: kb([[btn(AD_TYPES.view.label, 'o:t:view', STYLE.PRIMARY)], [btn(AD_TYPES.daily.label, 'o:t:daily')], CANCEL_ROW]),
    });
  }
  if (!AD_TYPES[type]) return c.io.toast();
  if (!(await priced(type))) return c.io.toast('🔜 این نوع تبلیغ به‌زودی فعال می‌شود.', true);
  await c.io.toast();
  const preset = c.session.state === 'ord.type' ? c.session.data.target : null;
  if (JOIN_TYPES.includes(type)) {
    if (preset) return askQty(c, { type, target: preset });
    await save(c, 'ord.target', { type });
    const rows = (await listChannels(c.user.tgId)).slice(0, 8).map((ch) => [btn(`📢 @${ch.username}`, `o:pc:${ch.id}`)]);
    rows.push(CANCEL_ROW);
    return c.io.edit(
      `${AD_TYPES[type].label}\n${LINE}\n\n${TARGET_HINTS.channel}` + (rows.length > 1 ? '\n\n📌 یا از کانال‌های ذخیره‌شده انتخاب کنید:' : ''),
      { reply_markup: kb(rows) },
    );
  }
  if (type === 'view') return askGrade(c, { type }, 'view.price', 'هر ۱۰۰۰ بازدید');
  if (type === 'daily') {
    const times = await dailyTimes();
    await save(c, 'ord.pick', { type });
    const rows = Object.entries(SLOTS).map(([slot, name]) => [
      btn(`${name} | ${times[slot]}` + (slot === 'night' ? ` تا ${times.night_end}` : ' (۲۴ ساعت)'), `o:sl:${slot}`, slot === 'day' ? STYLE.PRIMARY : null),
    ]);
    return c.io.edit('🗓 <b>پست روزانه</b>\n\nکدام بازه؟\n\n<i>پست شبانه تا پایان بازه آخرین پست کانال می‌ماند.</i>', {
      reply_markup: kb([...rows, CANCEL_ROW]),
    });
  }
  if (type === 'proxy') {
    await save(c, 'ord.px.ch', { type });
    return c.io.edit('🛡 <b>اسپانسری پروکسی</b> | ۱ از ۵\n\nیوزرنیم کانال عمومی را بفرستید (مثال: @mychannel) یا یک پست از آن فوروارد کنید.', {
      reply_markup: kb([CANCEL_ROW]),
    });
  }
  await save(c, 'ord.tg.link', { type });
  return c.io.edit('📣 <b>تلگرام ادز</b> | ۱ از ۴\n\nلینک مقصد تبلیغ را بفرستید (کانال، ربات یا پست).\n<i>مثال: https://t.me/mychannel</i>', {
    reply_markup: kb([CANCEL_ROW]),
  });
}

// ------------------------------------------------------------ grades (view, daily)

async function askGrade(c, data, priceKey, unit) {
  const prices = (await getSetting(priceKey)) || {};
  if (!Object.keys(prices).length) return c.io.send('🔜 این بخش هنوز قیمت‌گذاری نشده است.');
  const lines = [AD_TYPES[data.type].label, LINE, '', 'گرید کانال‌ها را انتخاب کنید:', ''];
  for (const g of GRADES) {
    const cats = (await getSetting(`grade.${g}`)) || [];
    lines.push(`🏷 <b>گرید ${g}</b> | ${prices[g] ? `${formatUsdt(prices[g])} ${unit}` : 'قیمت‌گذاری نشده'}`);
    lines.push(`      <i>${esc(cats.join('، '))}</i>`);
  }
  await save(c, 'ord.pick', { ...data, priceKey });
  const row = GRADES.filter((g) => prices[g]).map((g) => btn(`گرید ${g}`, `o:g:${g}`, g === 'A' ? STYLE.PRIMARY : null));
  return c.io.edit(lines.join('\n'), { reply_markup: kb([row, CANCEL_ROW]) });
}

async function pickGrade(c, grade) {
  const { state, data } = c.session;
  if (state !== 'ord.pick' || !data.priceKey) return expired(c);
  const prices = (await getSetting(data.priceKey)) || {};
  if (!GRADES.includes(grade) || !prices[grade]) return c.io.toast('این گرید قیمت‌گذاری نشده است.', true);
  await c.io.toast();
  return askQty(c, { ...data, grade, unitPrice: prices[grade] }, { edit: true });
}

// ------------------------------------------------------------ quantity

const QTY = {
  member: { presets: [100, 500, 1000, 5000], ask: '👥 چند عضو می‌خواهید؟' },
  uploader: { presets: [100, 500, 1000, 5000], ask: '👥 چند عضو می‌خواهید؟' },
  view: { presets: [1000, 5000, 10000, 50000], ask: '👁 چند بازدید می‌خواهید؟' },
  daily: { presets: [1, 3, 5, 10], ask: '📢 پست در چند کانال منتشر شود؟' },
};

async function qtyLimits(type) {
  const s = await getSettings(['order.min_qty', 'order.max_qty'], { adType: type });
  return { min: Math.max(1, Number(s['order.min_qty']) || 1), max: Number(s['order.max_qty']) || 0 };
}

async function askQty(c, data, { edit = false } = {}) {
  const { min, max } = await qtyLimits(data.type);
  await save(c, 'ord.qty', data);
  const head = data.target ? `🎯 کانال: <b>${esc(data.target)}</b>\n` : data.grade ? `🏷 گرید <b>${data.grade}</b>\n` : '';
  const p = QTY[data.type].presets.filter((n) => n >= min && (!max || n <= max));
  const text =
    `${AD_TYPES[data.type].label}\n${head}${LINE}\n\n${QTY[data.type].ask}\nعدد را بنویسید یا یکی از گزینه‌ها را بزنید.\n\n` +
    `🔻 حداقل: ${faNum(min)}` + (max ? `   🔺 حداکثر: ${faNum(max)}` : '');
  const markup = { reply_markup: kb([p.map((n) => btn(faNum(n), `o:q:${n}`)), CANCEL_ROW]) };
  return edit ? c.io.edit(text, markup) : c.io.send(text, markup);
}

async function takeQty(c, qty) {
  const { data } = c.session;
  const { min, max } = await qtyLimits(data.type);
  if (!Number.isSafeInteger(qty) || qty < min) return c.io.send(`⚠️ حداقل تعداد ${faNum(min)} است. دوباره بنویسید:`);
  if (max && qty > max) return c.io.send(`⚠️ حداکثر تعداد ${faNum(max)} است. دوباره بنویسید:`);
  if (qty > 100_000_000) return c.io.send('⚠️ تعداد بیش از حد بزرگ است.');
  const next = { ...data, qty };
  if (JOIN_TYPES.includes(data.type)) return askBid(c, next);
  return askPost(c, next);
}

// ------------------------------------------------------------ member / uploader: bid and note

async function askBid(c, data) {
  const floor = Number(await getSetting('price.per_unit', { adType: data.type }));
  await save(c, 'ord.bid', data);
  return c.io.send(
    `${AD_TYPES[data.type].label}\n${LINE}\n\n💵 قیمت پیشنهادی شما برای <b>هر عضو</b> چقدر است؟ (به تتر)\n\n` +
      `📉 کف قیمت: <b>${formatUsdt(floor)}</b>\n<i>قیمت بالاتر = اولویت بالاتر = تحویل سریع‌تر</i>`,
    { reply_markup: kb([[btn(`💵 همان کف قیمت (${formatUsdt(floor)})`, 'o:bp')], CANCEL_ROW]) },
  );
}

async function takeBid(c, price) {
  const { data } = c.session;
  const floor = Number(await getSetting('price.per_unit', { adType: data.type }));
  if (!floor) {
    await clearSession(c.user.tgId);
    return c.io.send('🔜 فروش این نوع تبلیغ همین الان متوقف شد.');
  }
  if (price < floor) return c.io.send(`⚠️ قیمت نمی‌تواند کمتر از ${formatUsdt(floor)} باشد. دوباره بفرستید:`);
  await save(c, 'ord.note', { ...data, unitPrice: price });
  return c.io.send(
    '📝 <b>توضیحات سفارش (اختیاری)</b>\n\nاگر نکته‌ای برای اجرای سفارش دارید بنویسید؛ در غیر این صورت دکمه زیر را بزنید 👇',
    { reply_markup: kb([[btn('⏭ بدون توضیحات، ادامه', 'o:skip')], CANCEL_ROW]) },
  );
}

async function joinInvoice(c, data) {
  const s = await getSettings(['guarantee.enabled', 'guarantee.days'], { adType: data.type });
  const guarantee = s['guarantee.enabled'] && Number(s['guarantee.days']) > 0 ? 1 : 0;
  const guaranteeDays = guarantee ? Number(s['guarantee.days']) : 0;
  const order = {
    adType: data.type, target: data.target, quantity: data.qty, unitPrice: data.unitPrice,
    budget: orderTotal(data.unitPrice, data.qty, 1), note: data.note || '', guarantee, guaranteeDays,
  };
  const rows = [
    `📦 نوع: ${AD_TYPES[data.type].label}`,
    `🎯 کانال: ${esc(data.target)}`,
    `👥 تعداد: <b>${faNum(data.qty)}</b> عضو`,
    `💵 قیمت هر عضو: ${formatUsdt(data.unitPrice)}`,
  ];
  if (guarantee) rows.push(`🛡 ضمانت ریزش: ${faNum(guaranteeDays)} روز`);
  if (data.note) rows.push(`📝 توضیحات: ${esc(data.note)}`);
  return invoice(c, data, order, rows, 'بودجه رزرو می‌شود و فقط برای عضوهای تحویل‌شده کم می‌شود. با لغو، باقی‌مانده برمی‌گردد.');
}

// ------------------------------------------------------------ view / daily: the post

async function askPost(c, data) {
  await save(c, 'ord.post', data);
  return c.io.send(
    `${AD_TYPES[data.type].label}\n${LINE}\n\n📝 پست تبلیغ را بفرستید (متن، عکس یا ویدیو).\n\n` +
      '<i>اگر می‌خواهید بازدید روی پست اصلی کانالتان جمع شود، پست را از کانال عمومی‌تان فوروارد کنید.</i>',
    { reply_markup: kb([CANCEL_ROW]) },
  );
}

function readPost(msg) {
  const hasContent = msg.text || msg.caption || msg.photo || msg.video || msg.animation || msg.document || msg.audio || msg.voice;
  if (!hasContent) return null;
  const o = msg.forward_origin;
  const src = o && o.type === 'channel' && o.chat && o.chat.username ? { username: o.chat.username, msgId: o.message_id } : null;
  const title = src
    ? `https://t.me/${src.username}/${src.msgId}`
    : String(msg.text || msg.caption || 'پست تبلیغ').split(/\s+/).join(' ').slice(0, 40);
  const post = { chat_id: msg.chat.id, message_id: msg.message_id, mode: 'copy', title };
  if (src) Object.assign(post, { src_username: src.username, src_msg_id: src.msgId });
  return post;
}

async function takePost(c, msg) {
  const post = readPost(msg);
  if (!post) return c.io.send('⚠️ این پیام قابل ثبت نیست. یک پست معمولی (متن، عکس یا ویدیو) بفرستید.');
  const data = { ...c.session.data, post };
  if (post.src_username) {
    await save(c, 'ord.pick', data);
    return c.io.send(
      '📤 <b>نحوه انتشار</b>\n\nپست چطور در کانال‌ها منتشر شود؟\n\n' +
        '📤 <b>فوروارد از کانال شما</b>: بازدیدها روی پست اصلی‌تان جمع می‌شود.\n' +
        '📋 <b>انتشار در کانال‌ها</b>: هر کانال پست را جداگانه منتشر می‌کند.',
      { reply_markup: kb([[btn('📤 فوروارد از کانال من', 'o:m:forward', STYLE.PRIMARY)], [btn('📋 انتشار در کانال‌ها', 'o:m:copy')], CANCEL_ROW]) },
    );
  }
  return postInvoice(c, data);
}

async function postInvoice(c, data) {
  const meta = { post: data.post };
  const base = { adType: data.type, target: data.post.title, quantity: data.qty, unitPrice: data.unitPrice, grade: data.grade };
  if (data.type === 'view') {
    const order = { ...base, budget: orderTotal(data.unitPrice, data.qty, 1000), meta };
    const rows = [
      `📦 نوع: ${AD_TYPES.view.label}`, `🏷 گرید: ${data.grade}`, `👁 بازدید: <b>${faNum(data.qty)}</b>`,
      `💵 هر ۱۰۰۰ بازدید: ${formatUsdt(data.unitPrice)}`, `📤 انتشار: ${MODE_LABEL[data.post.mode]}`,
    ];
    return invoice(c, data, order, rows, 'هزینه به اندازه بازدید تحویل‌شده کم می‌شود و باقی بودجه برمی‌گردد.');
  }
  const [start, end] = slotBounds(data.slot, data.date, await dailyTimes());
  const order = { ...base, budget: data.qty * data.unitPrice, startsAt: start, endsAt: end, meta: { ...meta, slot: data.slot } };
  const rows = [
    `📦 نوع: 🗓 ${SLOTS[data.slot]}`, `⏰ زمان: ${dayLabel(start)} ${clock(start)} تا ${dayLabel(end)} ${clock(end)}`,
    `🏷 گرید: ${data.grade}`, `📢 تعداد کانال: <b>${faNum(data.qty)}</b>`, `💵 هر کانال: ${formatUsdt(data.unitPrice)}`,
    `📤 انتشار: ${MODE_LABEL[data.post.mode]}`,
  ];
  return invoice(c, data, order, rows, 'فقط برای کانال‌هایی که پست را به‌موقع منتشر و تا پایان بازه نگه دارند هزینه کم می‌شود.');
}

// ------------------------------------------------------------ daily: slot and date; proxy: date and hour

async function pickSlot(c, slot) {
  const { state, data } = c.session;
  if (state !== 'ord.pick' || data.type !== 'daily' || !SLOTS[slot]) return expired(c);
  const times = await dailyTimes();
  const days = upcomingDays(Number(await getSetting('daily.days_ahead')))
    .filter((d) => slotBounds(slot, d, times)[0] > nowUnix() + 3600);
  await c.io.toast();
  await save(c, 'ord.pick', { ...data, slot });
  const rows = pairs(days.map((d) => btn(dayLabel(d), `o:dt:${d}`)));
  return c.io.edit(`🗓 <b>${SLOTS[slot]}</b>\n\nکدام روز؟`, { reply_markup: kb([...rows, CANCEL_ROW]) });
}

async function pickDate(c, date) {
  const { state, data } = c.session;
  if (state !== 'ord.pick' || !isIsoDate(date)) return expired(c);
  if (data.type === 'daily' && data.slot) {
    const prices = (await getSetting(`daily.price.${data.slot}`)) || {};
    if (!Object.keys(prices).length) return c.io.toast('این بازه هنوز قیمت‌گذاری نشده است.', true);
    await c.io.toast();
    return askGrade(c, { ...data, date }, `daily.price.${data.slot}`, 'هر کانال');
  }
  if (data.type === 'proxy' && data.hours) {
    const hours = [];
    for (let h = 0; h < 24; h++) if (tehranUnix(date, `${String(h).padStart(2, '0')}:00`) > nowUnix()) hours.push(h);
    if (!hours.length) return c.io.toast('این روز گذشته است. روز دیگری انتخاب کنید.', true);
    await c.io.toast();
    await save(c, 'ord.pick', { ...data, date });
    const rows = pairs(hours.map((h) => btn(`${faNum(String(h).padStart(2, '0'))}:۰۰`, `o:hr:${h}`)), 4);
    return c.io.edit(`🛡 <b>اسپانسری پروکسی</b> | ۵ از ۵\n\n${dayLabel(date)}، ساعت شروع؟`, { reply_markup: kb([...rows, CANCEL_ROW]) });
  }
  return expired(c);
}

async function pickHour(c, hour) {
  const { state, data } = c.session;
  if (state !== 'ord.pick' || data.type !== 'proxy' || !data.date || !(hour >= 0 && hour < 24)) return expired(c);
  const start = tehranUnix(data.date, `${String(hour).padStart(2, '0')}:00`);
  if (start <= nowUnix()) return c.io.toast('این زمان گذشته است.', true);
  const rate = Number(await getSetting('proxy.price'));
  if (!rate) return c.io.toast('اسپانسری پروکسی هنوز قیمت‌گذاری نشده است.', true);
  await c.io.toast();
  const budget = data.thousands * data.hours * rate;
  const order = {
    adType: 'proxy', target: `@${data.username}`, quantity: 1, unitPrice: budget, budget,
    startsAt: start, endsAt: start + data.hours * 3600, meta: { username: data.username, thousands: data.thousands, hours: data.hours },
  };
  const rows = [
    `📢 کانال: @${esc(data.username)}`, `🛡 کانکشن: ${faNum(data.thousands)} هزار`, `⏳ مدت: ${faNum(data.hours)} ساعت`,
    `⏰ شروع: ${dayLabel(start)} ساعت ${clock(start)}`, `💵 هر ۱۰۰۰ کانکشن در ساعت: ${formatUsdt(rate)}`,
  ];
  return invoice(c, data, order, rows, 'بعد از تایید تیم، اسپانسری روی سرورهای پروکسی شبکه اجرا می‌شود.');
}

// ------------------------------------------------------------ invoice and pay (all types)

async function invoice(c, data, order, rows, note) {
  const bal = await balances(c.user.tgId);
  const total = order.budget;
  const enough = bal.main >= total;
  await save(c, 'ord.cf', { ...data, order });
  const text =
    `🧾 <b>پیش‌فاکتور سفارش</b>\n${LINE}\n\n${rows.join('\n')}\n\n` +
    `💰 <b>مبلغ قابل پرداخت: ${formatUsdt(total)}</b>\n👛 موجودی شما: ${formatUsdt(bal.main)}\n\n` +
    (enough ? `✅ ${note}` : `⚠️ موجودی کافی نیست. <b>${formatUsdt(total - bal.main)}</b> کم دارید.`);
  const editRow = QTY[data.type] ? [btn('✏️ تغییر تعداد', 'o:eq'), btn('❌ انصراف', 'x', STYLE.DANGER)] : [btn('❌ انصراف', 'x', STYLE.DANGER)];
  const rowsKb = enough
    ? [[btn('✅ تایید و پرداخت', 'o:ok', STYLE.SUCCESS)], editRow]
    : [[btn('💵 شارژ کیف پول', 'd:new', STYLE.PRIMARY)], editRow];
  return c.io.send(text, { reply_markup: kb(rowsKb) });
}

async function pay(c) {
  const { state, data } = c.session;
  if (state !== 'ord.cf' || !data.order) return c.io.toast('⌛️ این پیش‌فاکتور منقضی شده. دوباره سفارش دهید.', true);
  await clearSession(c.user.tgId);
  const o = data.order;
  if (o.startsAt && o.startsAt <= nowUnix() + (o.adType === 'daily' ? 3600 : 0)) {
    await c.io.toast();
    return c.io.edit('⌛️ این زمان گذشته یا خیلی نزدیک است. لطفاً دوباره سفارش دهید و زمان دیگری انتخاب کنید.');
  }
  let order;
  try {
    order = await createOrder({ userId: c.user.tgId, ...o });
  } catch (e) {
    if (e instanceof InsufficientFunds) {
      return c.io.edit('❌ موجودی کافی نیست؛ سفارش ثبت نشد.', { reply_markup: kb([[btn('💵 شارژ کیف پول', 'd:new')]]) });
    }
    throw e;
  }
  await c.io.toast('✅ سفارش ثبت شد');
  await c.io.edit(
    `🎉 <b>سفارش شما ثبت شد!</b>\n\n🔖 شماره سفارش: <b>#${faNum(order.id)}</b>\n💰 مبلغ رزرو شده: ${formatUsdt(Number(order.budget))}\n\n` +
      '⏳ سفارش پس از بررسی توسط تیم ما شروع می‌شود و نتیجه را به شما اطلاع می‌دهیم.\n' +
      '↩️ تا قبل از تایید، می‌توانید سفارش را لغو کنید و مبلغ کامل برمی‌گردد.',
    { reply_markup: kb([[btn('📋 مشاهده سفارش', `o:v:${order.id}`), btn('🚀 سفارش جدید', 'o:new')]]) },
  );
  const card = orderCard(order, { forAdmin: true, owner: displayName(c.user) });
  const markup = kb([[btn('✅ تایید و شروع', `a:oa:${order.id}`), btn('⛔️ رد و بازگشت وجه', `a:or:${order.id}`)]]);
  const post = metaOf(order).post;
  for (const admin of await adminIds()) {
    await c.io.notify(admin, `🆕 <b>سفارش جدید</b>\n\n${card}`, { reply_markup: markup });
    if (post) {
      try {
        await c.io.call('copyMessage', { chat_id: admin, from_chat_id: post.chat_id, message_id: post.message_id });
      } catch (e) {
        console.warn('copy post to admin failed', e && e.description);
      }
    }
  }
}

// ------------------------------------------------------------ my orders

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

async function own(c, id) {
  const o = await getOrder(id);
  return o && Number(o.user_id) === c.user.tgId && o.status !== 'draft' ? o : null;
}

async function view(c, id) {
  const o = await own(c, id);
  if (!o) return c.io.toast('سفارش پیدا نشد.', true);
  await c.io.toast();
  const rows = [];
  const row = [];
  if (canPause(o)) row.push(o.status === 'active' ? btn('⏸ توقف', `o:ps:${o.id}`) : btn('▶️ ادامه', `o:rs:${o.id}`, STYLE.SUCCESS));
  if (canCancel(o)) row.push(btn('✖️ لغو سفارش', `o:x:${o.id}`, STYLE.DANGER));
  if (row.length) rows.push(row);
  if (o.ad_type === 'tg_ads' && o.status === 'done' && metaOf(o).report) rows.push([btn('📄 گزارش تلگرام ادز', `o:rp:${o.id}`, STYLE.PRIMARY)]);
  if (JOIN_TYPES.includes(o.ad_type) && ['done', 'active', 'paused', 'canceled', 'rejected'].includes(o.status)) {
    rows.push([btn('🔁 سفارش مجدد با همین مشخصات', `o:re:${o.id}`)]);
  }
  rows.push([btn('🔄 بروزرسانی', `o:v:${o.id}`), btn('🔙 لیست سفارش‌ها', 'o:list:0')]);
  await c.io.edit(orderCard(o), { reply_markup: kb(rows) });
}

async function report(c, id) {
  const o = await own(c, id);
  const m = o ? metaOf(o) : {};
  if (!o || !m.report) return c.io.toast('گزارشی پیدا نشد.', true);
  await c.io.toast();
  return c.io.send(
    `📄 <b>گزارش تلگرام ادز #${faNum(o.id)}</b>\n${LINE}\n\n💰 بودجه: ${formatUsdt(Number(o.budget))}\n💸 هزینه‌شده: ${formatUsdt(Number(o.charged))}\n` +
      `↩️ برگشت به کیف پول: ${formatUsdt(Math.max(0, Number(o.budget) - Number(o.charged)))}\n\n${esc(m.report)}`,
  );
}

async function setPaused(c, id, pause) {
  const o = await own(c, id);
  if (!o) return c.io.toast('سفارش پیدا نشد.', true);
  if (!canPause(o)) return c.io.toast('این سفارش قابل توقف یا ادامه نیست.', true);
  const ok = pause ? await pauseOrder(id) : await resumeOrder(id);
  if (!ok) return c.io.toast('وضعیت این سفارش قابل تغییر نیست.', true);
  if (!c.io.test) await syncOrder(id);
  await c.io.toast(pause ? '⏸ سفارش متوقف شد.' : '▶️ سفارش ادامه پیدا کرد.', true);
  return view(c, id);
}

async function cancelAsk(c, id) {
  const o = await own(c, id);
  if (!o) return c.io.toast('سفارش پیدا نشد.', true);
  if (!canCancel(o)) return c.io.toast('این سفارش بعد از شروع قابل لغو نیست.', true);
  await c.io.toast();
  await c.io.edit(`❓ <b>لغو سفارش #${faNum(o.id)}</b>\n\nمبلغ <b>${formatUsdt(refundableAmount(o))}</b> به کیف پول شما برمی‌گردد.\nمطمئن هستید؟`, {
    reply_markup: kb([[btn('✅ بله، لغو شود', `o:xy:${o.id}`, STYLE.DANGER), btn('🔙 خیر', `o:v:${o.id}`)]]),
  });
}

async function cancelDo(c, id) {
  const o = await own(c, id);
  if (!o) return c.io.toast('سفارش پیدا نشد.', true);
  if (!canCancel(o)) return c.io.toast('این سفارش دیگر قابل لغو نیست.', true);
  const done = await refundOrder(id, { status: 'canceled', from: ['pending', 'active', 'paused'], actor: c.user.tgId, reason: 'لغو توسط کاربر' });
  if (!done) return c.io.toast('این سفارش دیگر قابل لغو نیست.', true);
  if (!c.io.test) await syncOrder(id);
  await c.io.toast(`↩️ لغو شد و ${formatUsdt(done.refunded)} برگشت`, true);
  return view(c, id);
}

async function reorder(c, id) {
  const o = await own(c, id);
  if (!o) return c.io.toast('سفارش پیدا نشد.', true);
  await c.io.toast();
  if (!JOIN_TYPES.includes(o.ad_type)) return chooseType(c);
  return askQty(c, { type: o.ad_type, target: o.target });
}

// ------------------------------------------------------------ typed input

function channelFrom(msg) {
  const o = msg.forward_origin;
  if (o && o.type === 'channel' && o.chat && o.chat.username) return o.chat.username;
  const t = parseTarget(msg.text || '', 'channel');
  return t.ok && t.username ? t.username : null;
}

async function readInt(c, msg, hint = 'فقط عدد بفرستید.') {
  try {
    return parseInteger(msg.text || '');
  } catch {
    await c.io.send(`⚠️ ${hint}`);
    return null;
  }
}

export async function onState(c, msg) {
  const { state, data } = c.session;
  switch (state) {
    case 'ord.target': {
      const t = parseTarget(msg.text || '', 'channel');
      if (!t.ok) return c.io.send(`⚠️ ${t.error}`);
      return askQty(c, { type: data.type, target: t.value });
    }
    case 'ord.qty': {
      const qty = await readInt(c, msg, 'تعداد را به عدد بنویسید. مثال: 1000');
      return qty === null ? undefined : takeQty(c, qty);
    }
    case 'ord.bid': {
      let price;
      try {
        price = parseUsdt(msg.text || '', { allowZero: false });
      } catch (e) {
        if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. دوباره بفرستید:`);
        throw e;
      }
      return takeBid(c, price);
    }
    case 'ord.note': {
      const note = String(msg.text || '').trim().slice(0, LIMITS.noteMaxLength);
      if (!note) return c.io.send('📝 توضیحات را به صورت متن بنویسید یا «⏭ بدون توضیحات» را بزنید.');
      return joinInvoice(c, { ...data, note });
    }
    case 'ord.post':
      return takePost(c, msg);
    case 'ord.px.ch': {
      const username = channelFrom(msg);
      if (!username) return c.io.send('⚠️ یوزرنیم کانال عمومی (مثل @mychannel) را بفرستید یا یک پست از آن فوروارد کنید. آیدی عددی پذیرفته نمی‌شود.');
      await save(c, 'ord.px.k', { ...data, username });
      return c.io.send('🛡 <b>اسپانسری پروکسی</b> | ۲ از ۵\n\nچند هزار کانکشن؟ (مثلاً ۵۰)', { reply_markup: kb([CANCEL_ROW]) });
    }
    case 'ord.px.k': {
      const k = await readInt(c, msg, 'فقط عدد بفرستید (به هزار).');
      if (k === null) return undefined;
      if (k <= 0 || k > 1_000_000) return c.io.send('⚠️ عدد معتبر نیست.');
      await save(c, 'ord.px.h', { ...data, thousands: k });
      return c.io.send('🛡 <b>اسپانسری پروکسی</b> | ۳ از ۵\n\nچند ساعت؟ (مثلاً ۶)', { reply_markup: kb([CANCEL_ROW]) });
    }
    case 'ord.px.h': {
      const hours = await readInt(c, msg);
      if (hours === null) return undefined;
      if (hours < 1 || hours > 24 * 7) return c.io.send('⚠️ تعداد ساعت باید بین ۱ تا ۱۶۸ باشد.');
      await save(c, 'ord.pick', { ...data, hours });
      const days = upcomingDays(Number(await getSetting('proxy.days_ahead')));
      const rows = pairs(days.map((d) => btn(dayLabel(d), `o:dt:${d}`)));
      return c.io.send('🛡 <b>اسپانسری پروکسی</b> | ۴ از ۵\n\nچه روزی؟', { reply_markup: kb([...rows, CANCEL_ROW]) });
    }
    case 'ord.tg.link': {
      const link = String(msg.text || '').trim();
      if (!/^(https:\/\/t\.me\/|t\.me\/|@)\S{3,}$/i.test(link) || link.length > 256) return c.io.send('⚠️ لینک تلگرامی بفرستید، مثل https://t.me/mychannel');
      await save(c, 'ord.tg.text', { ...data, link });
      return c.io.send('📣 <b>تلگرام ادز</b> | ۲ از ۴\n\nمتن تبلیغ را بفرستید.\n<i>حداکثر ۱۶۰ کاراکتر، طبق قوانین تلگرام ادز.</i>', { reply_markup: kb([CANCEL_ROW]) });
    }
    case 'ord.tg.text': {
      const text = String(msg.text || '').trim();
      if (!text || text.length > 160) return c.io.send(`⚠️ متن باید بین ۱ تا ۱۶۰ کاراکتر باشد (الان ${faNum(text.length)}).`);
      await save(c, 'ord.tg.aud', { ...data, text });
      return c.io.send('📣 <b>تلگرام ادز</b> | ۳ از ۴\n\nمخاطب هدف را بنویسید.\n<i>مثلاً: کانال‌های خبری و اقتصادی فارسی</i>', { reply_markup: kb([CANCEL_ROW]) });
    }
    case 'ord.tg.aud': {
      const audience = String(msg.text || '').trim();
      if (audience.length < 3) return c.io.send('⚠️ مخاطب هدف را کمی کامل‌تر بنویسید.');
      await save(c, 'ord.tg.bud', { ...data, audience: audience.slice(0, 1000) });
      const min = Number(await getSetting('tg_ads.min_budget'));
      return c.io.send('📣 <b>تلگرام ادز</b> | ۴ از ۴\n\nبودجه کمپین چقدر است؟ (به تتر)' + (min ? `\n\n🔻 حداقل بودجه: ${formatUsdt(min)}` : ''), {
        reply_markup: kb([CANCEL_ROW]),
      });
    }
    case 'ord.tg.bud': {
      let budget;
      try {
        budget = parseUsdt(msg.text || '', { allowZero: false });
      } catch (e) {
        if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. دوباره بفرستید:`);
        throw e;
      }
      const min = Number(await getSetting('tg_ads.min_budget'));
      if (min && budget < min) return c.io.send(`⚠️ حداقل بودجه ${formatUsdt(min)} است.`);
      const order = {
        adType: 'tg_ads', target: data.link, quantity: 1, unitPrice: budget, budget,
        meta: { link: data.link, text: data.text, audience: data.audience },
      };
      const rows = [`🔗 لینک مقصد: ${esc(data.link)}`, `🎯 مخاطب هدف: ${esc(data.audience.slice(0, 200))}`, `📝 متن تبلیغ:\n<i>${esc(data.text)}</i>`];
      return invoice(c, data, order, rows, 'تیم روشا کمپین را اجرا می‌کند؛ در پایان گزارش و هزینه واقعی ثبت و باقی بودجه برگردانده می‌شود.');
    }
    case 'ord.type':
    case 'ord.pick':
      return c.io.send('👆 از دکمه‌های بالا انتخاب کنید.');
    case 'ord.cf':
      return c.io.send('👆 پیش‌فاکتور را از دکمه‌های بالا تایید یا لغو کنید.');
    default:
      return false;
  }
}

// ------------------------------------------------------------ buttons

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
      if (state !== 'ord.target') return expired(c);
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
    case 'g':
      return pickGrade(c, arg);
    case 'sl':
      return pickSlot(c, arg);
    case 'dt':
      return pickDate(c, arg);
    case 'hr':
      return pickHour(c, Number(arg));
    case 'm': {
      if (state !== 'ord.pick' || !data.post || !MODE_LABEL[arg]) return expired(c);
      await c.io.toast();
      return postInvoice(c, { ...data, post: { ...data.post, mode: arg } });
    }
    case 'q':
      if (state !== 'ord.qty') return expired(c);
      await c.io.toast();
      return takeQty(c, Number(arg));
    case 'bp':
      if (state !== 'ord.bid') return expired(c);
      await c.io.toast();
      return takeBid(c, Number(await getSetting('price.per_unit', { adType: data.type })));
    case 'skip':
      if (state !== 'ord.note') return expired(c);
      await c.io.toast();
      return joinInvoice(c, { ...data, note: '' });
    case 'eq': {
      if (state !== 'ord.cf' || !QTY[data.type]) return expired(c);
      await c.io.toast();
      const { order, qty, ...rest } = data;
      return askQty(c, rest);
    }
    case 'ok':
      return pay(c);
    case 'list':
      await c.io.toast();
      return myOrders(c, Math.max(0, Number(arg) || 0));
    case 'v':
      return view(c, Number(arg));
    case 'rp':
      return report(c, Number(arg));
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
