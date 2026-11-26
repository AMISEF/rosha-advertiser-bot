// Wallet: balance, history, transfer between users, charity.

import { btn, kb, esc, LINE, faDate, pager, mainMenu, pickUserKeyboard } from '../ui.js';
import { LIMITS } from '../config.js';
import { faNum, parseInteger } from '../digits.js';
import { parseUsdt, formatUsdt, MoneyError } from '../money.js';
import { balances, history, post, transferLegs, acct, KIND_LABELS, InsufficientFunds, DuplicateTx, LedgerError } from '../ledger.js';
import { getSettings } from '../settings.js';
import { getUser, findByUsername, displayName } from '../users.js';
import { setSession, clearSession } from '../session.js';
import { newKey } from '../ids.js';

export const CANCEL_ROW = [btn('✖️ انصراف', 'x')];

export async function walletMenu(c, { edit = false } = {}) {
  const [bal, s] = await Promise.all([balances(c.user.tgId), getSettings(['transfer.enabled', 'check.enabled'])]);
  const text =
    `👛 <b>کیف پول شما</b>\n\n` +
    `💰 موجودی قابل استفاده:\n` +
    `        <b>${formatUsdt(bal.main)}</b>\n\n` +
    `🔒 رزرو سفارش‌های باز: ${formatUsdt(bal.locked)}\n` +
    `${LINE}\n` +
    `🆔 آیدی کیف پول: <code>${c.user.tgId}</code>`;
  const row2 = [];
  if (s['transfer.enabled']) row2.push(btn('💸 انتقال وجه', 'w:tr'));
  if (s['check.enabled']) row2.push(btn('🧾 چک', 'k:menu'));
  const markup = kb([
    [btn('💵 شارژ کیف پول', 'd:new')],
    row2,
    [btn('📜 تراکنش‌ها', 'w:h:0'), btn('🕊 خیریه', 'w:ch')],
    [btn('🔄 بروزرسانی', 'w:menu')],
  ]);
  if (edit) await c.io.edit(text, { reply_markup: markup });
  else await c.io.send(text, { reply_markup: markup });
}

export async function historyPage(c, page) {
  const size = LIMITS.historyPageSize;
  const rows = await history(c.user.tgId, { limit: size, offset: page * size });
  const hasNext = rows.length > size;
  const lines = [`📜 <b>تراکنش‌های کیف پول</b>  (صفحه ${faNum(page + 1)})`, ''];
  if (!rows.length) lines.push('هنوز تراکنشی ثبت نشده. 🌱');
  for (const r of rows.slice(0, size)) {
    const amount = Number(r.amount);
    const sign = amount > 0 ? '🟢 +' : '🔴 −';
    lines.push(`${KIND_LABELS[r.kind] || r.kind}`);
    lines.push(`      ${sign}${formatUsdt(Math.abs(amount))}`);
    if (r.memo) lines.push(`      📝 ${esc(r.memo)}`);
    lines.push(`      🕒 ${faDate(Number(r.created_at))}`);
    lines.push('');
  }
  await c.io.edit(lines.join('\n'), {
    reply_markup: kb([pager('w:h', page, hasNext), [btn('🔙 کیف پول', 'w:menu')]]),
  });
}

// ------------------------------------------------------------ transfer

export async function transferStart(c) {
  const s = await getSettings(['transfer.enabled']);
  if (!s['transfer.enabled']) return c.io.toast('⛔️ انتقال وجه فعلاً غیرفعال است.', true);
  await c.io.toast();
  await setSession(c.user.tgId, 'tr.rcpt');
  await c.io.send(
    `💸 <b>انتقال وجه</b>\n\n` +
      `گیرنده را مشخص کنید:\n\n` +
      `🔢 آیدی عددی گیرنده را بفرستید\n` +
      `یا\n` +
      `👤 یوزرنیم او را بفرستید (مثال: @username)\n` +
      `یا\n` +
      `📱 با دکمه پایین از مخاطبین انتخابش کنید.\n\n` +
      `<i>گیرنده باید قبلاً ربات را استارت کرده باشد.</i>`,
    { reply_markup: pickUserKeyboard() },
  );
}

async function resolveRecipient(msg) {
  if (msg.users_shared && msg.users_shared.users && msg.users_shared.users.length) {
    return getUser(Number(msg.users_shared.users[0].user_id));
  }
  const text = String(msg.text || '').trim();
  if (text.startsWith('@') || /^[A-Za-z]/.test(text)) return findByUsername(text);
  try {
    return getUser(parseInteger(text));
  } catch {
    return undefined; // not a number
  }
}

export async function onState(c, msg) {
  const { state, data } = c.session;
  if (state === 'tr.rcpt') {
    const to = await resolveRecipient(msg);
    if (to === undefined) return c.io.send('⚠️ آیدی عددی یا یوزرنیم معتبر بفرستید.');
    if (!to) return c.io.send('🔍 این کاربر پیدا نشد.\nمطمئن شوید گیرنده ربات را استارت کرده است، سپس دوباره تلاش کنید.');
    if (to.tgId === c.user.tgId) return c.io.send('🙂 نمی‌توانید به خودتان انتقال بدهید. گیرنده دیگری وارد کنید.');
    if (to.isBanned) return c.io.send('⛔️ حساب این کاربر مسدود است.');
    const bal = await balances(c.user.tgId);
    await setSession(c.user.tgId, 'tr.amt', { to: to.tgId });
    // Restore the main keyboard here; the inline button cancels.
    await c.io.send(
      `👤 گیرنده: <b>${esc(displayName(to))}</b>\n🆔 <code>${to.tgId}</code>\n\n` +
        `💰 موجودی قابل انتقال: <b>${formatUsdt(bal.main)}</b>\n\n` +
        `مبلغ انتقال را به USDT بنویسید:\n<i>مثال: 5 یا 2.5</i>`,
      { reply_markup: mainMenu(c.isAdmin) },
    );
    return c.io.send('👇 یا انصراف دهید:', { reply_markup: kb([CANCEL_ROW]) });
  }
  if (state === 'tr.amt') {
    let amount;
    try {
      amount = parseUsdt(msg.text, { allowZero: false });
    } catch (e) {
      if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. دوباره بنویسید:`);
      throw e;
    }
    const bal = await balances(c.user.tgId);
    if (amount > bal.main) {
      return c.io.send(`⚠️ موجودی کافی نیست.\n💰 موجودی شما: ${formatUsdt(bal.main)}\nمبلغ کمتری بنویسید:`);
    }
    const to = await getUser(data.to);
    await setSession(c.user.tgId, 'tr.cf', { to: data.to, amount, key: newKey('tr') });
    return c.io.send(
      `🧾 <b>تایید انتقال</b>\n\n` +
        `👤 گیرنده: <b>${esc(displayName(to))}</b>  (<code>${to.tgId}</code>)\n` +
        `💸 مبلغ: <b>${formatUsdt(amount)}</b>\n` +
        `💰 موجودی بعد از انتقال: ${formatUsdt(bal.main - amount)}\n\n` +
        `آیا تایید می‌کنید؟`,
      { reply_markup: kb([[btn('✅ تایید و انتقال', 'w:trok'), btn('❌ انصراف', 'x')]]) },
    );
  }
  if (state === 'char.amt') {
    let amount;
    try {
      amount = parseUsdt(msg.text, { allowZero: false });
    } catch (e) {
      if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. دوباره بنویسید:`);
      throw e;
    }
    const bal = await balances(c.user.tgId);
    if (amount > bal.main) return c.io.send(`⚠️ موجودی کافی نیست (${formatUsdt(bal.main)}). مبلغ کمتری بنویسید:`);
    await setSession(c.user.tgId, 'char.cf', { amount, key: newKey('ch') });
    return c.io.send(`🕊 اهدای <b>${formatUsdt(amount)}</b> به صندوق خیریه؟`, {
      reply_markup: kb([[btn('✅ تایید اهدا', 'w:chok'), btn('❌ انصراف', 'x')]]),
    });
  }
  return false;
}

export async function transferConfirm(c) {
  const { state, data } = c.session;
  if (state !== 'tr.cf') return c.io.toast('⌛️ این درخواست منقضی شده. دوباره شروع کنید.', true);
  await clearSession(c.user.tgId);
  const to = await getUser(data.to);
  try {
    await post({
      key: data.key,
      kind: 'transfer',
      legs: transferLegs(acct.main(c.user.tgId), acct.main(to.tgId), data.amount),
      memo: `از ${c.user.tgId} به ${to.tgId}`,
      actor: c.user.tgId,
    });
  } catch (e) {
    if (e instanceof InsufficientFunds) return c.io.edit('❌ موجودی کافی نیست. انتقال انجام نشد.');
    if (e instanceof DuplicateTx) return c.io.toast('این انتقال قبلاً انجام شده ✅', true);
    if (e instanceof LedgerError) return c.io.edit(`❌ ${esc(e.message)}`);
    throw e;
  }
  await c.io.toast('✅ انجام شد');
  const bal = await balances(c.user.tgId);
  await c.io.edit(
    `✅ <b>انتقال انجام شد</b>\n\n` +
      `💸 ${formatUsdt(data.amount)}\n` +
      `👤 به: <b>${esc(displayName(to))}</b>  (<code>${to.tgId}</code>)\n\n` +
      `💰 موجودی جدید شما: <b>${formatUsdt(bal.main)}</b>`,
    { reply_markup: kb([[btn('👛 کیف پول', 'w:menu')]]) },
  );
  await c.io.notify(
    to.tgId,
    `💸 <b>واریز جدید</b>\n\n<b>${formatUsdt(data.amount)}</b> از طرف <b>${esc(displayName(c.user))}</b> به کیف پول شما منتقل شد. 🎉`,
  );
}

// ------------------------------------------------------------ charity

export async function charityStart(c) {
  await c.io.toast();
  const bal = await balances(c.user.tgId);
  await setSession(c.user.tgId, 'char.amt');
  await c.io.send(
    `🕊 <b>کمک به خیریه</b>\n\n` +
      `مبلغی که می‌خواهید به صندوق خیریه اهدا کنید را به USDT بنویسید.\n\n` +
      `💰 موجودی قابل استفاده: ${formatUsdt(bal.main)}`,
    { reply_markup: kb([CANCEL_ROW]) },
  );
}

export async function charityConfirm(c) {
  const { state, data } = c.session;
  if (state !== 'char.cf') return c.io.toast('⌛️ این درخواست منقضی شده.', true);
  await clearSession(c.user.tgId);
  try {
    await post({
      key: data.key,
      kind: 'charity',
      legs: transferLegs(acct.main(c.user.tgId), acct.CHARITY, data.amount),
      actor: c.user.tgId,
    });
  } catch (e) {
    if (e instanceof InsufficientFunds) return c.io.edit('❌ موجودی کافی نیست.');
    if (e instanceof DuplicateTx) return c.io.toast('قبلاً ثبت شده ✅', true);
    throw e;
  }
  await c.io.toast('🤍 ممنون');
  await c.io.edit(`✅ <b>${formatUsdt(data.amount)}</b> به صندوق خیریه اهدا شد.\n\nممنون از همراهی شما 🤍`, {
    reply_markup: kb([[btn('👛 کیف پول', 'w:menu')]]),
  });
}

export async function onCallback(c, parts) {
  const [, action, arg] = parts;
  if (action === 'menu') {
    await c.io.toast();
    return walletMenu(c, { edit: true });
  }
  if (action === 'h') {
    await c.io.toast();
    return historyPage(c, Math.max(0, Number(arg) || 0));
  }
  if (action === 'tr') return transferStart(c);
  if (action === 'trok') return transferConfirm(c);
  if (action === 'ch') return charityStart(c);
  if (action === 'chok') return charityConfirm(c);
  return c.io.toast();
}
