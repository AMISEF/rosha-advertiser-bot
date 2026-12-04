// "🚀 ثبت درخواست تبلیغ": channel or link → ad type → optional note → the contact ID is shown.
// The advertiser then talks to the team's contact account about price; nothing is paid in the bot.

import { btn, urlBtn, kb, esc, faDate } from '../ui.js';
import { LIMITS } from '../config.js';
import { faNum } from '../digits.js';
import { getSetting } from '../settings.js';
import { setSession, clearSession } from '../session.js';
import { parseTarget } from '../targets.js';
import { adminIds, getUser } from '../users.js';
import { lookupChannel } from './channels.js';
import {
  REQUEST_TYPES, REQUEST_STATUS, createRequest, userRequests, requestCard, typeLabel,
} from '../requests.js';

const CANCEL = [btn('✖️ انصراف', 'x')];

/** The account advertisers talk to: request.contact, or the support username. */
export async function contactUsername() {
  return (await getSetting('request.contact')) || (await getSetting('support.username')) || '';
}

function contactButton(username) {
  return username ? [urlBtn('💬 گفتگو با کارشناس روشا', `https://t.me/${username}`, 'success')] : null;
}

/** "@name (id)" of the user who invited this one, for the team's commission; null if none. */
export async function referrerLabel(referrerId) {
  if (!referrerId) return null;
  const ref = await getUser(Number(referrerId));
  const name = ref && ref.username ? `@${esc(ref.username)}` : esc((ref && ref.firstName) || 'کاربر');
  return `${name} (<code>${referrerId}</code>)`;
}

// ------------------------------------------------------------ steps

/** Step 1: the channel (username, link or a forwarded post). */
export async function startRequest(c) {
  await setSession(c.user.tgId, 'rq.target', {});
  await c.io.send(
    `🚀 <b>ثبت درخواست تبلیغ</b>\n\n` +
      `📢 یوزرنیم یا لینک <b>کانالتان</b> را بفرستید، یا یک پست از کانال را همین‌جا فوروارد کنید.\n` +
      `<i>مثال: @mychannel یا https://t.me/mychannel</i>`,
    { reply_markup: kb([CANCEL]) },
  );
}

/** Step 2: the ad type. */
async function chooseType(c, data) {
  await setSession(c.user.tgId, 'rq.type', data);
  const b = (code) => btn(`${REQUEST_TYPES[code].emoji} ${REQUEST_TYPES[code].label}`, `r:t:${code}`, code === 'member' ? 'success' : null);
  const name = data.title ? `${esc(data.title)} (${esc(data.target)})` : esc(data.target);
  await c.io.send(`📢 ${name}\n\n🏷 <b>چه نوع تبلیغی می‌خواهید؟</b> 👇`, {
    reply_markup: kb([[b('member')], [b('view'), b('uploader')], [b('tg_ads'), b('proxy')], CANCEL]),
  });
}

/** Step 3: an optional note. */
async function askNote(c, data) {
  await setSession(c.user.tgId, 'rq.note', data);
  await c.io.edit(
    `${typeLabel(data.type)}\n\n` +
      `📝 <b>توضیحات (اختیاری)</b>\n` +
      `اگر چیزی هست که کارشناس باید بداند بنویسید؛ مثلاً تعداد، بودجه تقریبی یا زمان دلخواه.`,
    { reply_markup: kb([[btn('⏭ بدون توضیحات', 'r:skip')], CANCEL]) },
  );
}

/** Step 4: save, hand over the contact ID, tell the admins. */
async function submit(c, data, { edit = false } = {}) {
  await clearSession(c.user.tgId);
  const r = await createRequest({
    userId: c.user.tgId, adType: data.type, target: data.target, title: data.title || '', category: data.category || '', note: data.note || '',
  });
  const contact = await contactUsername();
  await (edit ? c.io.edit : c.io.send)(
    `✅ <b>درخواست #${faNum(r.id)} ثبت شد</b>\n\n` +
      (contact
        ? `برای قیمت و هماهنگی، به کارشناس روشا پیام بدهید 👇\n👤 @${esc(contact)}\n\n<i>شماره درخواست (#${faNum(r.id)}) را در پیامتان بنویسید تا سریع‌تر پیگیری شود.</i>`
        : 'کارشناس روشا به‌زودی برای قیمت و هماهنگی با شما تماس می‌گیرد.'),
    { reply_markup: kb([contactButton(contact)]) },
  );
  const who = c.user.username ? `@${esc(c.user.username)}` : `<a href="tg://user?id=${c.user.tgId}">${esc(c.user.firstName || c.user.tgId)}</a>`;
  const card = `🆕 <b>درخواست تبلیغ جدید</b>\n\n${requestCard(r, { owner: `${who} (<code>${c.user.tgId}</code>)`, referrer: await referrerLabel(c.user.referrerId) })}`;
  const markup = kb([
    [btn('🤝 در حال هماهنگی', `a:rs:${r.id}:talking`, 'primary')],
    [btn('✅ انجام شد', `a:rs:${r.id}:done`, 'success'), btn('✖️ بستن', `a:rs:${r.id}:closed`, 'danger')],
    c.user.username ? [urlBtn('💬 پیام به درخواست‌دهنده', `https://t.me/${c.user.username}`)] : null,
  ]);
  for (const admin of await adminIds()) await c.io.notify(admin, card, { reply_markup: markup });
}

// ------------------------------------------------------------ my requests

export async function myRequests(c) {
  const rows = await userRequests(c.user.tgId, 10);
  const contact = await contactUsername();
  if (!rows.length) {
    return c.io.send('📋 <b>درخواست‌های من</b>\n\nهنوز درخواستی ثبت نکرده‌اید.', {
      reply_markup: kb([[btn('🚀 ثبت اولین درخواست', 'r:new', 'success')]]),
    });
  }
  const lines = ['📋 <b>درخواست‌های من</b>', ''];
  for (const r of rows) {
    lines.push(`<b>#${faNum(r.id)}</b> | ${typeLabel(r.ad_type)} | ${esc(r.target)}`);
    lines.push(`      ${REQUEST_STATUS[r.status] || esc(r.status)} | ${faDate(Number(r.created_at))}`);
  }
  if (contact) lines.push('', `💬 پیگیری: @${esc(contact)}`);
  await c.io.send(lines.join('\n'), { reply_markup: kb([contactButton(contact), [btn('🚀 درخواست جدید', 'r:new')]]) });
}

// ------------------------------------------------------------ router hooks

const EXPIRED = '⌛️ منقضی شده. دوباره شروع کنید.';

export async function onCallback(c, parts) {
  const [, action, arg] = parts;
  switch (action) {
    case 'new':
      await c.io.toast();
      return startRequest(c);
    case 't':
      if (c.session.state !== 'rq.type' || !REQUEST_TYPES[arg]) return c.io.toast(EXPIRED, true);
      await c.io.toast();
      return askNote(c, { ...c.session.data, type: arg });
    case 'skip':
      if (c.session.state !== 'rq.note') return c.io.toast(EXPIRED, true);
      await c.io.toast('✅ ثبت شد');
      return submit(c, { ...c.session.data, note: '' }, { edit: true });
    case 'list':
      await c.io.toast();
      return myRequests(c);
    default: // includes 'ok' and 'c' of older versions
      return c.io.toast(EXPIRED, true);
  }
}

export async function onState(c, msg) {
  const { state, data } = c.session;
  if (state === 'rq.target') {
    let target = null;
    let username = null;
    const origin = msg.forward_origin;
    if (origin && origin.type === 'channel' && origin.chat) {
      username = origin.chat.username || null;
      if (!username) return c.io.send('⚠️ این کانال خصوصی است. یوزرنیم کانال یا لینک دعوت آن را بفرستید.');
      target = `@${username}`;
    } else {
      const t = parseTarget(msg.text || '', 'any');
      if (!t.ok) return c.io.send(`⚠️ ${t.error}`);
      target = t.value;
      username = t.username || null;
    }
    let title = '';
    if (username) {
      const chat = await lookupChannel(c.io, username);
      if (chat) title = chat.title;
    }
    await chooseType(c, { target, title });
    return true;
  }
  if (state === 'rq.note') {
    const note = String(msg.text || '').trim();
    if (!note) return c.io.send('✍️ توضیحات را بنویسید یا «⏭ بدون توضیحات» را بزنید.');
    if (note.length > LIMITS.noteMaxLength) return c.io.send(`⚠️ توضیحات حداکثر ${faNum(LIMITS.noteMaxLength)} کاراکتر باشد.`);
    await submit(c, { ...data, note });
    return true;
  }
  if (state === 'rq.type') {
    await c.io.send('👆 نوع تبلیغ را با دکمه‌های پیام بالا انتخاب کنید.');
    return true;
  }
  return false;
}
