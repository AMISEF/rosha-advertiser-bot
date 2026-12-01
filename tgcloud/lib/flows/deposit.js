// Deposits: the user sends USDT to the platform address and submits the TXID;
// an admin checks it on the blockchain and approves, which credits the wallet.

import { btn, kb, esc, LINE, faDate, STATUS, STYLE, EXPLORERS } from '../ui.js';
import { faNum } from '../digits.js';
import { parseUsdt, formatUsdt, MoneyError } from '../money.js';
import { NETWORKS } from '../registry.js';
import { getSettings } from '../settings.js';
import { post, transferLegs, acct, DuplicateTx } from '../ledger.js';
import { get, all, run, isUniqueError } from '../db.js';
import { setSession, clearSession } from '../session.js';
import { adminIds, getUser, displayName } from '../users.js';
import { CANCEL_ROW } from './wallet.js';

const KEYS = [
  'network.tron.enabled', 'network.bep20.enabled',
  'deposit.address.tron', 'deposit.address.bep20',
  'deposit.min.tron', 'deposit.min.bep20',
];

async function availableNetworks() {
  const s = await getSettings(KEYS);
  return Object.keys(NETWORKS)
    .filter((n) => s[`network.${n}.enabled`] && s[`deposit.address.${n}`])
    .map((n) => ({ code: n, ...NETWORKS[n], address: s[`deposit.address.${n}`], min: s[`deposit.min.${n}`] }));
}

export async function depositMenu(c) {
  await c.io.toast();
  const nets = await availableNetworks();
  if (!nets.length) {
    return c.io.edit('💵 <b>شارژ کیف پول</b>\n\n🔧 واریز در حال حاضر در دسترس نیست.\nلطفاً با پشتیبانی تماس بگیرید. 🙏', {
      reply_markup: kb([[btn('💬 پشتیبانی', 'sup')], [btn('🔙 کیف پول', 'w:menu')]]),
    });
  }
  const recent = await all('SELECT * FROM deposits WHERE user_id = :u ORDER BY id DESC LIMIT 3', { u: c.user.tgId });
  const recentText = recent.length
    ? '\n\n<b>شارژهای اخیر:</b>\n' +
      recent
        .map((r) =>
          `#${faNum(r.id)} • ${formatUsdt(Number(r.amount))} • ${STATUS[r.status] || r.status}` +
          (r.status === 'rejected' && r.note ? `\n      📝 ${esc(r.note)}` : ''),
        )
        .join('\n')
    : '';
  await c.io.edit(
    `💵 <b>شارژ کیف پول با USDT</b>\n\n` +
      `شبکه انتقال را انتخاب کنید 👇\n\n` +
      `<i>⚠️ فقط USDT و فقط روی همان شبکه‌ای که انتخاب می‌کنید بفرستید؛ ارسال اشتباه قابل بازگشت نیست.</i>` +
      recentText,
    {
      reply_markup: kb([
        ...nets.map((n) => [btn(`🔗 ${n.label}`, `d:n:${n.code}`, STYLE.PRIMARY)]),
        [btn('🗂 واریزهای من', 'd:list')],
        [btn('🔙 کیف پول', 'w:menu')],
      ]),
    },
  );
}

async function chooseNetwork(c, code) {
  const net = (await availableNetworks()).find((n) => n.code === code);
  if (!net) return c.io.toast('این شبکه فعلاً فعال نیست.', true);
  await c.io.toast();
  await setSession(c.user.tgId, 'dep.amt', { net: code });
  await c.io.edit(
    `💵 <b>واریز روی ${net.label}</b>\n\n` +
      `۱️⃣ USDT را به این آدرس بفرستید (روی آدرس بزنید تا کپی شود):\n\n` +
      `<code>${esc(net.address)}</code>\n\n` +
      `${LINE}\n` +
      (net.min ? `🔻 حداقل واریز: <b>${formatUsdt(net.min)}</b>\n\n` : '') +
      `۲️⃣ بعد از ارسال، <b>مبلغ واریزی</b> را به USDT اینجا بنویسید:`,
    { reply_markup: kb([CANCEL_ROW]) },
  );
}

export async function onState(c, msg) {
  const { state, data } = c.session;
  if (state === 'dep.amt') {
    let amount;
    try {
      amount = parseUsdt(msg.text, { allowZero: false });
    } catch (e) {
      if (e instanceof MoneyError) return c.io.send(`⚠️ ${e.message}. دوباره بنویسید:`);
      throw e;
    }
    const net = (await availableNetworks()).find((n) => n.code === data.net);
    if (!net) {
      await clearSession(c.user.tgId);
      return c.io.send('⛔️ این شبکه دیگر فعال نیست. دوباره از کیف پول شروع کنید.');
    }
    if (net.min && amount < net.min) return c.io.send(`⚠️ حداقل واریز ${formatUsdt(net.min)} است. مبلغ را دوباره بنویسید:`);
    await setSession(c.user.tgId, 'dep.tx', { net: data.net, amount });
    return c.io.send(
      `🧾 مبلغ: <b>${formatUsdt(amount)}</b>\n\n` +
        `۳️⃣ حالا <b>هش تراکنش (TXID)</b> را بفرستید.\n` +
        `<i>${data.net === 'tron' ? 'هش TRON یک رشته ۶۴ کاراکتری است.' : 'هش BEP20 با 0x شروع می‌شود (۶۶ کاراکتر).'}</i>`,
      { reply_markup: kb([CANCEL_ROW]) },
    );
  }
  if (state === 'dep.tx') {
    const txid = String(msg.text || '').trim().replace(/^https?:\/\/\S+\/(?:tx|transaction)\/(?:#\/)?/i, '');
    if (!NETWORKS[data.net].txRe.test(txid)) return c.io.send('⚠️ هش تراکنش معتبر نیست. دوباره بررسی و ارسال کنید:');
    let id;
    try {
      const res = await run(
        `INSERT INTO deposits (user_id, network, amount, txid, status, created_at, updated_at)
         VALUES (:u, :n, :a, :t, 'pending', unixepoch(), unixepoch())`,
        { u: c.user.tgId, n: data.net, a: data.amount, t: txid.toLowerCase() },
      );
      id = Number(res.lastInsertRowid);
    } catch (e) {
      if (isUniqueError(e)) return c.io.send('⚠️ این هش تراکنش قبلاً ثبت شده است.\nاگر فکر می‌کنید اشتباهی رخ داده با پشتیبانی تماس بگیرید.');
      throw e;
    }
    await clearSession(c.user.tgId);
    await c.io.send(
      `✅ <b>درخواست واریز ثبت شد</b>\n\n` +
        `🔖 شماره پیگیری: <b>#${faNum(id)}</b>\n` +
        `💵 مبلغ: ${formatUsdt(data.amount)}\n` +
        `🔗 شبکه: ${NETWORKS[data.net].label}\n\n` +
        `⏳ بعد از تایید تراکنش توسط تیم ما، موجودی شما شارژ می‌شود و خبرتان می‌کنیم.`,
      { reply_markup: kb([[btn('🗂 واریزهای من', 'd:list'), btn('👛 کیف پول', 'w:menu')]]) },
    );
    const explorer = EXPLORERS[data.net] ? `\n🔍 <a href="${EXPLORERS[data.net]}${esc(txid)}">بررسی در اکسپلورر</a>` : '';
    const text =
      `💵 <b>واریز جدید #${id}</b>\n\n` +
      `👤 ${esc(displayName(c.user))}  (<code>${c.user.tgId}</code>)\n` +
      `💰 ${formatUsdt(data.amount)}\n` +
      `🔗 ${NETWORKS[data.net].label}\n` +
      `🧾 TXID:\n<code>${esc(txid)}</code>` +
      explorer;
    const markup = kb([
      [btn('✅ تایید و شارژ', `a:da:${id}`, STYLE.SUCCESS)],
      [btn('✏️ تایید با مبلغ دیگر', `a:dam:${id}`), btn('⛔️ رد', `a:dr:${id}`, STYLE.DANGER)],
    ]);
    for (const admin of await adminIds()) await c.io.notify(admin, text, { reply_markup: markup });
    return true;
  }
  return false;
}

async function myDeposits(c) {
  await c.io.toast();
  const rows = await all('SELECT * FROM deposits WHERE user_id = :u ORDER BY id DESC LIMIT 8', { u: c.user.tgId });
  const lines = ['🗂 <b>واریزهای اخیر شما</b>', ''];
  if (!rows.length) lines.push('هنوز واریزی ثبت نکرده‌اید. 🌱');
  for (const r of rows) {
    lines.push(`#${faNum(r.id)}  •  ${STATUS[r.status] || r.status}`);
    lines.push(`      💵 ${formatUsdt(Number(r.amount))}  •  ${r.network.toUpperCase()}`);
    lines.push(`      🕒 ${faDate(Number(r.created_at))}`);
    lines.push('');
  }
  await c.io.edit(lines.join('\n'), { reply_markup: kb([[btn('➕ واریز جدید', 'd:new')], [btn('🔙 کیف پول', 'w:menu')]]) });
}

export async function onCallback(c, parts) {
  const [, action, arg] = parts;
  if (action === 'new') return depositMenu(c);
  if (action === 'n') return chooseNetwork(c, arg);
  if (action === 'list') return myDeposits(c);
  return c.io.toast();
}

// ------------------------------------------------------------ admin side

export async function getDeposit(id) {
  return get('SELECT * FROM deposits WHERE id = :id', { id });
}

/** Approve a pending deposit and credit the user. Returns 'ok' | 'not_pending' | 'missing'. */
export async function approveDeposit(io, id, adminId, actualAmount = null) {
  const dep = await getDeposit(id);
  if (!dep) return 'missing';
  const amount = actualAmount !== null && actualAmount > 0 ? actualAmount : Number(dep.amount);
  const claimed = await run(
    "UPDATE deposits SET status = 'approved', amount = :amt, reviewed_by = :a, updated_at = unixepoch() WHERE id = :id AND status = 'pending'",
    { id, a: adminId, amt: amount },
  );
  if (claimed.rowsAffected !== 1) return 'not_pending';
  try {
    await post({
      key: `dep:${id}`,
      kind: 'deposit',
      legs: transferLegs(acct.ext(dep.network), acct.main(Number(dep.user_id)), amount),
      memo: `واریز #${id}`,
      actor: adminId,
    });
  } catch (e) {
    if (!(e instanceof DuplicateTx)) {
      await run("UPDATE deposits SET status = 'pending', amount = :orig WHERE id = :id", { id, orig: Number(dep.amount) });
      throw e;
    }
  }
  await io.notify(
    Number(dep.user_id),
    `🎉 <b>کیف پول شما شارژ شد</b>\n\n💵 <b>${formatUsdt(amount)}</b> (واریز #${faNum(id)}) به موجودی‌تان اضافه شد.\n\n🚀 حالا می‌توانید سفارش ثبت کنید.`,
    { reply_markup: kb([[btn('🚀 ثبت سفارش', 'o:new', STYLE.SUCCESS), btn('👛 کیف پول', 'w:menu')]]) },
  );
  return 'ok';
}

export async function rejectDeposit(io, id, adminId, reason = '') {
  const dep = await getDeposit(id);
  if (!dep) return 'missing';
  const cleanReason = String(reason || '').trim().slice(0, 300);
  const res = await run(
    "UPDATE deposits SET status = 'rejected', note = :note, reviewed_by = :a, updated_at = unixepoch() WHERE id = :id AND status = 'pending'",
    { id, a: adminId, note: cleanReason },
  );
  if (res.rowsAffected !== 1) return 'not_pending';
  await io.notify(
    Number(dep.user_id),
    `⛔️ <b>درخواست واریز #${faNum(id)} تایید نشد</b>\n\n` +
      (cleanReason ? `📝 دلیل: ${esc(cleanReason)}\n\n` : 'تراکنش در شبکه پیدا نشد یا با اطلاعات ثبت‌شده مطابقت نداشت.\n') +
      `اگر مطمئن هستید واریز کرده‌اید، با پشتیبانی تماس بگیرید. 💬`,
    { reply_markup: kb([[btn('💬 پشتیبانی', 'sup')]]) },
  );
  return 'ok';
}

export async function depositCard(dep) {
  const u = await getUser(Number(dep.user_id));
  const explorer = EXPLORERS[dep.network] ? `\n🔍 <a href="${EXPLORERS[dep.network]}${esc(dep.txid)}">بررسی در اکسپلورر</a>` : '';
  return (
    `💵 <b>واریز #${dep.id}</b>  •  ${STATUS[dep.status] || dep.status}\n\n` +
    `👤 ${esc(u ? displayName(u) : dep.user_id)}  (<code>${dep.user_id}</code>)\n` +
    `💰 ${formatUsdt(Number(dep.amount))}\n` +
    `🔗 ${NETWORKS[dep.network] ? NETWORKS[dep.network].label : dep.network}\n` +
    `🧾 <code>${esc(dep.txid)}</code>` +
    explorer +
    (dep.note ? `\n📝 دلیل: ${esc(dep.note)}` : '') +
    `\n🕒 ${faDate(Number(dep.created_at))}`
  );
}
