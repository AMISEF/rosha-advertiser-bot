// Checks: turn part of your balance into a code/link someone else can redeem.
// While active, the amount sits in sys:checks; redeem or cancel moves it out.

import { btn, urlBtn, kb, esc, LINE, faDate, STATUS } from '../ui.js';
import { BOT_USERNAME_FALLBACK, BRAND } from '../config.js';
import { botUsername } from '../io.js';
import { normalize } from '../digits.js';
import { parseUsdt, formatUsdt, MoneyError } from '../money.js';
import { getSettings } from '../settings.js';
import { post, transferLegs, acct, balances, InsufficientFunds, DuplicateTx } from '../ledger.js';
import { get, all, run } from '../db.js';
import { setSession, clearSession } from '../session.js';
import { getUser, displayName } from '../users.js';
import { randomCode, newKey } from '../ids.js';
import { CANCEL_ROW } from './wallet.js';

async function enabled(c) {
  const s = await getSettings(['check.enabled']);
  if (!s['check.enabled']) {
    await c.io.toast('⛔️ چک فعلاً غیرفعال است.', true);
    return false;
  }
  return true;
}

export async function checksMenu(c) {
  if (!(await enabled(c))) return;
  await c.io.toast();
  await c.io.edit(
    `🧾 <b>چک ${BRAND}</b>\n\n` +
      `با چک می‌توانید بخشی از موجودی‌تان را به شکل یک <b>کد</b> یا <b>لینک</b> به هر کسی بدهید.\n\n` +
      `${LINE}\n` +
      `➕ <b>صدور چک:</b> مبلغ از موجودی شما کسر و چک ساخته می‌شود.\n` +
      `📥 <b>نقد کردن:</b> کد چک را وارد کنید تا مبلغ به کیف پولتان برود.\n` +
      `↩️ چک نقد‌نشده را هر وقت خواستید باطل کنید تا مبلغ برگردد.`,
    {
      reply_markup: kb([
        [btn('➕ صدور چک', 'k:new'), btn('📥 نقد کردن چک', 'k:red')],
        [btn('📜 چک‌های من', 'k:list')],
        [btn('🔙 کیف پول', 'w:menu')],
      ]),
    },
  );
}

export async function onState(c, msg) {
  const { state } = c.session;
  if (state === 'chk.amt') {
    let amount;
    try {
      amount = parseUsdt(msg.text, { allowZero: false });
    } catch (e) {
      if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. دوباره بنویسید:`);
      throw e;
    }
    const bal = await balances(c.user.tgId);
    if (amount > bal.main) return c.io.send(`⚠️ موجودی کافی نیست (${formatUsdt(bal.main)}). مبلغ کمتری بنویسید:`);
    await setSession(c.user.tgId, 'chk.cf', { amount, key: newKey('chk') });
    return c.io.send(
      `🧾 <b>تایید صدور چک</b>\n\n💵 مبلغ چک: <b>${formatUsdt(amount)}</b>\n💰 موجودی بعد از صدور: ${formatUsdt(bal.main - amount)}`,
      { reply_markup: kb([[btn('✅ صدور چک', 'k:ok'), btn('❌ انصراف', 'x')]]) },
    );
  }
  if (state === 'chk.code') {
    await clearSession(c.user.tgId);
    return redeem(c, msg.text);
  }
  return false;
}

async function issue(c) {
  const { state, data } = c.session;
  if (state !== 'chk.cf') return c.io.toast('⌛️ این درخواست منقضی شده.', true);
  await clearSession(c.user.tgId);
  const code = randomCode(10);
  try {
    await post({
      key: data.key,
      kind: 'check_issue',
      legs: transferLegs(acct.main(c.user.tgId), acct.CHECKS, data.amount),
      memo: `چک ${code}`,
      actor: c.user.tgId,
    });
  } catch (e) {
    if (e instanceof InsufficientFunds) return c.io.edit('❌ موجودی کافی نیست. چک صادر نشد.');
    if (e instanceof DuplicateTx) return c.io.toast('این چک قبلاً صادر شده ✅', true);
    throw e;
  }
  await run(
    `INSERT INTO checks (code, creator_id, amount, status, created_at) VALUES (:code, :u, :a, 'active', unixepoch())`,
    { code, u: c.user.tgId, a: data.amount },
  );
  await c.io.toast('✅ چک صادر شد');
  const username = await botUsername(BOT_USERNAME_FALLBACK);
  const link = `https://t.me/${username}?start=chk_${code}`;
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`🎁 یک چک ${formatUsdt(data.amount)} برایت فرستادم!`)}`;
  await c.io.edit(
    `✅ <b>چک صادر شد</b>\n\n` +
      `💵 مبلغ: <b>${formatUsdt(data.amount)}</b>\n` +
      `🔑 کد چک: <code>${code}</code>\n\n` +
      `🔗 لینک نقد کردن:\n<code>${link}</code>\n\n` +
      `<i>هر کس زودتر این لینک یا کد را استفاده کند، مبلغ را دریافت می‌کند. آن را فقط برای شخص مورد نظر بفرستید.</i>`,
    { reply_markup: kb([[urlBtn('📤 ارسال چک', share)], [btn('📜 چک‌های من', 'k:list')]]) },
  );
}

export async function redeem(c, rawCode) {
  const text = normalize(rawCode);
  const fromLink = /chk_([A-Za-z0-9]+)/i.exec(text); // a pasted t.me/...?start=chk_CODE link
  const code = (fromLink ? fromLink[1] : text).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 32);
  const check = code ? await get('SELECT * FROM checks WHERE code = :code', { code }) : null;
  if (!check) return c.io.send('🔍 چکی با این کد پیدا نشد. کد را بررسی کنید.');
  if (check.status !== 'active') return c.io.send(`⚠️ این چک قبلاً ${check.status === 'redeemed' ? 'نقد' : 'باطل'} شده است.`);
  if (Number(check.creator_id) === c.user.tgId) {
    return c.io.send('🙂 این چک را خودتان صادر کرده‌اید. اگر می‌خواهید مبلغ برگردد، آن را از «📜 چک‌های من» باطل کنید.', {
      reply_markup: kb([[btn('📜 چک‌های من', 'k:list')]]),
    });
  }
  const claimed = await run(
    "UPDATE checks SET status = 'redeemed', redeemed_by = :u, closed_at = unixepoch() WHERE id = :id AND status = 'active'",
    { id: check.id, u: c.user.tgId },
  );
  if (claimed.rowsAffected !== 1) return c.io.send('⚠️ این چک همین الان استفاده شد.');
  try {
    await post({
      key: `chk:${check.id}:redeem`,
      kind: 'check_redeem',
      legs: transferLegs(acct.CHECKS, acct.main(c.user.tgId), Number(check.amount)),
      memo: `چک ${check.code}`,
      actor: c.user.tgId,
    });
  } catch (e) {
    if (!(e instanceof DuplicateTx)) {
      await run("UPDATE checks SET status = 'active', redeemed_by = NULL, closed_at = NULL WHERE id = :id", { id: check.id });
      throw e;
    }
  }
  await c.io.send(`🎉 <b>چک نقد شد!</b>\n\n💵 <b>${formatUsdt(Number(check.amount))}</b> به کیف پول شما اضافه شد.`, {
    reply_markup: kb([[btn('👛 کیف پول', 'w:menu'), btn('🚀 ثبت سفارش', 'o:new')]]),
  });
  await c.io.notify(
    Number(check.creator_id),
    `🧾 چک <code>${check.code}</code> به مبلغ ${formatUsdt(Number(check.amount))} توسط <b>${esc(displayName(c.user))}</b> نقد شد.`,
  );
  return true;
}

async function myChecks(c) {
  await c.io.toast();
  const rows = await all('SELECT * FROM checks WHERE creator_id = :u ORDER BY id DESC LIMIT 8', { u: c.user.tgId });
  const lines = ['📜 <b>چک‌های صادرشده شما</b>', ''];
  const buttons = [];
  if (!rows.length) lines.push('هنوز چکی صادر نکرده‌اید. 🌱');
  for (const r of rows) {
    lines.push(`🔑 <code>${r.code}</code>  •  ${STATUS[r.status] || (r.status === 'active' ? '🟢 فعال' : r.status)}`);
    lines.push(`      💵 ${formatUsdt(Number(r.amount))}  •  🕒 ${faDate(Number(r.created_at))}`);
    lines.push('');
    if (r.status === 'active') buttons.push([btn(`↩️ ابطال ${r.code}`, `k:c:${r.id}`)]);
  }
  await c.io.edit(lines.join('\n'), { reply_markup: kb([...buttons, [btn('🔙 چک', 'k:menu')]]) });
}

async function cancelCheck(c, id) {
  const check = await get('SELECT * FROM checks WHERE id = :id', { id });
  if (!check || Number(check.creator_id) !== c.user.tgId) return c.io.toast('چک پیدا نشد.', true);
  const res = await run(
    "UPDATE checks SET status = 'canceled', closed_at = unixepoch() WHERE id = :id AND status = 'active' AND creator_id = :u",
    { id, u: c.user.tgId },
  );
  if (res.rowsAffected !== 1) return c.io.toast('این چک دیگر فعال نیست.', true);
  try {
    await post({
      key: `chk:${id}:cancel`,
      kind: 'check_cancel',
      legs: transferLegs(acct.CHECKS, acct.main(c.user.tgId), Number(check.amount)),
      memo: `ابطال چک ${check.code}`,
      actor: c.user.tgId,
    });
  } catch (e) {
    if (!(e instanceof DuplicateTx)) {
      await run("UPDATE checks SET status = 'active', closed_at = NULL WHERE id = :id", { id });
      throw e;
    }
  }
  await c.io.toast(`↩️ ${formatUsdt(Number(check.amount))} به کیف پول برگشت`, true);
  return myChecks(c);
}

export async function onCallback(c, parts) {
  const [, action, arg] = parts;
  if (action === 'menu') return checksMenu(c);
  if (!(await enabled(c))) return;
  if (action === 'new') {
    await c.io.toast();
    const bal = await balances(c.user.tgId);
    await setSession(c.user.tgId, 'chk.amt');
    return c.io.send(`➕ <b>صدور چک</b>\n\nمبلغ چک را به USDT بنویسید:\n💰 موجودی: ${formatUsdt(bal.main)}`, {
      reply_markup: kb([CANCEL_ROW]),
    });
  }
  if (action === 'ok') return issue(c);
  if (action === 'red') {
    await c.io.toast();
    await setSession(c.user.tgId, 'chk.code');
    return c.io.send('📥 <b>نقد کردن چک</b>\n\nکد چک را بفرستید:', { reply_markup: kb([CANCEL_ROW]) });
  }
  if (action === 'list') return myChecks(c);
  if (action === 'c') return cancelCheck(c, Number(arg));
  return c.io.toast();
}
