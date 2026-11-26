// "My channels": saved channels the user can pick when ordering.

import { btn, kb, esc } from '../ui.js';
import { LIMITS } from '../config.js';
import { faNum } from '../digits.js';
import { all, get, run, isUniqueError } from '../db.js';
import { setSession, clearSession } from '../session.js';
import { parseTarget } from '../targets.js';
import { CANCEL_ROW } from './wallet.js';

export const listChannels = (tgId) =>
  all('SELECT * FROM channels WHERE user_id = :u ORDER BY id DESC', { u: tgId });

export async function channelsMenu(c, { edit = false } = {}) {
  const rows = await listChannels(c.user.tgId);
  const lines = ['📢 <b>کانال‌های من</b>', ''];
  if (!rows.length) {
    lines.push('هنوز کانالی ثبت نکرده‌اید. 🌱', '', 'کانال‌هایتان را اینجا ذخیره کنید تا موقع ثبت سفارش با یک کلیک انتخابشان کنید.');
  } else {
    rows.forEach((r, i) => lines.push(`${faNum(i + 1)}. <b>${esc(r.title || r.username)}</b>\n      🔗 @${esc(r.username)}`));
  }
  const markup = kb([
    [btn('➕ افزودن کانال', 'c:add')],
    ...rows.map((r) => [btn(`🚀 سفارش برای @${r.username}`, `o:ch:${r.id}`), btn('🗑 حذف', `c:del:${r.id}`)]),
  ]);
  if (edit) await c.io.edit(lines.join('\n'), { reply_markup: markup });
  else await c.io.send(lines.join('\n'), { reply_markup: markup });
}

/** Look a public channel up via the Bot API. Returns { username, title, id } or null. */
export async function lookupChannel(io, username) {
  try {
    const chat = await io.call('getChat', { chat_id: `@${username}` });
    if (!chat || (chat.type !== 'channel' && chat.type !== 'supergroup')) return null;
    return { username: (chat.username || username).toLowerCase(), title: chat.title || username, id: Number(chat.id) };
  } catch {
    return null;
  }
}

export async function onState(c, msg) {
  if (c.session.state !== 'ch.add') return false;
  let username = null;
  const origin = msg.forward_origin;
  if (origin && origin.type === 'channel' && origin.chat) username = origin.chat.username || null;
  else if (msg.forward_from_chat) username = msg.forward_from_chat.username || null;
  if (!username) {
    const t = parseTarget(msg.text || '', 'channel');
    if (!t.ok || !t.username) return c.io.send('⚠️ یوزرنیم کانال عمومی را بفرستید (مثال: @mychannel) یا یک پست از کانال را فوروارد کنید.');
    username = t.username;
  }
  const count = await get('SELECT COUNT(*) AS n FROM channels WHERE user_id = :u', { u: c.user.tgId });
  if (Number(count.n) >= LIMITS.channelsPerUser) {
    await clearSession(c.user.tgId);
    return c.io.send(`⚠️ حداکثر ${faNum(LIMITS.channelsPerUser)} کانال می‌توانید ذخیره کنید. یکی را حذف کنید.`);
  }
  const chat = await lookupChannel(c.io, username);
  if (!chat) return c.io.send('🔍 این کانال پیدا نشد.\nمطمئن شوید کانال <b>عمومی</b> است و یوزرنیم را درست نوشته‌اید:');
  try {
    await run(
      'INSERT INTO channels (user_id, username, title, chat_id, created_at) VALUES (:u, :n, :t, :cid, unixepoch())',
      { u: c.user.tgId, n: chat.username, t: chat.title.slice(0, 128), cid: chat.id },
    );
  } catch (e) {
    if (!isUniqueError(e)) throw e;
    await clearSession(c.user.tgId);
    return c.io.send('ℹ️ این کانال قبلاً در لیست شما هست.', { reply_markup: kb([[btn('📢 کانال‌های من', 'c:list')]]) });
  }
  await clearSession(c.user.tgId);
  await c.io.send(`✅ کانال <b>${esc(chat.title)}</b> ذخیره شد.`);
  return channelsMenu(c);
}

export async function onCallback(c, parts) {
  const [, action, arg] = parts;
  if (action === 'list') {
    await c.io.toast();
    return channelsMenu(c, { edit: true });
  }
  if (action === 'add') {
    await c.io.toast();
    await setSession(c.user.tgId, 'ch.add');
    return c.io.send(
      '➕ <b>افزودن کانال</b>\n\nیوزرنیم کانال عمومی را بفرستید (مثال: @mychannel)\nیا یک پست از کانال را همینجا فوروارد کنید.',
      { reply_markup: kb([CANCEL_ROW]) },
    );
  }
  if (action === 'del') {
    await run('DELETE FROM channels WHERE id = :id AND user_id = :u', { id: Number(arg), u: c.user.tgId });
    await c.io.toast('🗑 حذف شد');
    return channelsMenu(c, { edit: true });
  }
  return c.io.toast();
}
