// Routes every update to a flow. Flows get `c` = { io, user, isAdmin, session, msg|cb }.

import { makeIo } from './io.js';
import { isFromPeer, receive } from './bridge.js';
import { B, MENU_BUTTONS, mainMenu, kb, btn } from './ui.js';
import { TEST_ID_MIN } from './config.js';
import { upsertUser, setReferrer, setSource, setFlag } from './users.js';
import { getSession, clearSession } from './session.js';
import { balances } from './ledger.js';
import { formatUsdt } from './money.js';
import { run } from './db.js';
import { backfillCharged } from './orders.js';
import * as common from './flows/common.js';
import * as wallet from './flows/wallet.js';
import * as deposit from './flows/deposit.js';
import * as channels from './flows/channels.js';
import * as orders from './flows/orders.js';
import * as admin from './flows/admin.js';

const BANNED = '⛔️ حساب شما مسدود شده است.\nبرای پیگیری با پشتیبانی در تماس باشید.';

// State prefix -> flow that owns it.
const STATE_OWNERS = [
  ['tr.', wallet], ['dep.', deposit],
  ['ch.', channels], ['ord.', orders], ['a.', admin],
];

async function context(ctx, from, chatId, extra) {
  const io = makeIo(ctx, { chatId, callback: extra.callback || null });
  const { user, isNew } = await upsertUser(from);
  const session = await getSession(user.tgId);
  return { io, user, isNew, isAdmin: user.isAdmin, session, ...extra };
}

async function startCommand(c, args) {
  if (c.isNew && args) {
    if (args.startsWith('ref_')) {
      const ref = Number(args.slice(4));
      if (Number.isSafeInteger(ref) && ref > 0) {
        await setReferrer(c.user, ref);
        await setSource(c.user, 'referral');
      }
    } else if (args.startsWith('src_')) {
      await setSource(c.user, args.slice(4));
    }
  }
  await common.home(c, { greet: true });
}

async function menuButton(c, text) {
  await clearSession(c.user.tgId);
  c.session = { state: null, data: {} };
  switch (text) {
    case B.NEW_ORDER: return orders.chooseType(c);
    case B.WALLET: return wallet.walletMenu(c);
    case B.MY_ORDERS: return orders.myOrders(c, 0, { edit: false });
    case B.REPORTS: return common.reports(c);
    case B.PRICES: return common.prices(c);
    case B.REFERRAL: return common.referral(c);
    case B.CHANNELS: return channels.channelsMenu(c);
    case B.HELP: return common.help(c);
    case B.SUPPORT: return common.support(c);
    case B.ADMIN: return c.isAdmin ? admin.adminHome(c) : common.home(c);
    default: return common.home(c);
  }
}

async function command(c, text) {
  const [raw, ...rest] = text.split(/\s+/);
  const cmd = raw.slice(1).split('@')[0].toLowerCase();
  const args = rest.join(' ').trim();
  switch (cmd) {
    case 'start': return startCommand(c, args);
    case 'menu':
    case 'cancel': return common.home(c);
    case 'help': return common.help(c);
    case 'balance': {
      const bal = await balances(c.user.tgId);
      return c.io.send(`💰 موجودی شما: <b>${formatUsdt(bal.main)}</b>\n🔒 رزرو: ${formatUsdt(bal.locked)}`, {
        reply_markup: kb([[btn('👛 کیف پول', 'w:menu')]]),
      });
    }
    case 'orders': return orders.myOrders(c, 0, { edit: false });
    case 'wallet': return wallet.walletMenu(c);
    case 'id': return c.io.send(`🆔 آیدی عددی شما:\n<code>${c.user.tgId}</code>`);
    case 'admin': return c.isAdmin ? admin.adminHome(c) : c.io.send('⛔️ این بخش فقط برای مدیران است.');
    default: return c.io.send('🤔 این دستور را نمی‌شناسم. از منوی پایین استفاده کنید 👇', { reply_markup: mainMenu(c.isAdmin) });
  }
}

/** Test-only cleanup: deletes rows of test users (ids >= TEST_ID_MIN). Reachable only via `tgcloud run`. */
async function purgeTestData(io) {
  const p = { min: TEST_ID_MIN };
  await run("DELETE FROM ledger WHERE tx_key IN (SELECT tx_key FROM ledger WHERE account LIKE 'u:9%' AND CAST(substr(account, 3, instr(substr(account, 3), ':') - 1) AS INTEGER) >= :min)", p);
  for (const q of [
    'DELETE FROM campaigns WHERE user_id >= :min',
    'DELETE FROM deposits WHERE user_id >= :min',
    'DELETE FROM channels WHERE user_id >= :min',
    'DELETE FROM sessions WHERE tg_id >= :min',
    'DELETE FROM audit_log WHERE actor >= :min',
    "DELETE FROM audit_log WHERE target LIKE 'user:%' AND CAST(substr(target, 6) AS INTEGER) >= :min",
    'DELETE FROM settings WHERE updated_by >= :min',
    'DELETE FROM users WHERE tg_id >= :min',
  ]) await run(q, p);
  console.log('[TEST] purged test data');
  return { purged: true, outbox: io.outbox };
}

export async function handleMessage(msg, ctx) {
  if (msg && msg.from && msg.from.is_bot) return (await isFromPeer(msg)) ? receive(msg) : undefined;
  if (!msg || !msg.from) return;
  if (!msg.chat || msg.chat.type !== 'private') return; // the bot works in private chats only

  const c = await context(ctx, msg.from, msg.chat.id, { msg });
  if (c.io.test && msg.text === '/__purge_test') return purgeTestData(c.io);
  if (c.io.test && msg.text === '/__backfill_charged') return { backfilled: await backfillCharged() };
  if (c.user.isBanned) {
    await c.io.send(BANNED);
    return c.io.outbox;
  }
  const text = typeof msg.text === 'string' ? msg.text.trim() : '';

  if (text === B.CANCEL) {
    await common.home(c);
  } else if (MENU_BUTTONS.has(text)) {
    await menuButton(c, text);
  } else if (text.startsWith('/')) {
    // /start during a form cancels the form; other commands too.
    await clearSession(c.user.tgId);
    c.session = { state: null, data: {} };
    await command(c, text);
  } else if (c.session.state) {
    const owner = STATE_OWNERS.find(([p]) => c.session.state.startsWith(p));
    const handled = owner ? await owner[1].onState(c, msg) : false;
    if (handled === false) {
      await clearSession(c.user.tgId);
      await common.home(c);
    }
  } else {
    await c.io.send('🤔 متوجه نشدم.\n\nلطفاً از دکمه‌های منوی پایین استفاده کنید 👇', { reply_markup: mainMenu(c.isAdmin) });
  }
  return c.io.outbox;
}

export async function handleCallback(cq, ctx) {
  if (!cq || !cq.from) return;
  const chatId = cq.message ? cq.message.chat.id : cq.from.id;
  const c = await context(ctx, cq.from, chatId, {
    cb: cq,
    callback: { id: cq.id, messageId: cq.message ? cq.message.message_id : null },
  });
  if (c.user.isBanned) {
    await c.io.toast(BANNED, true);
    return c.io.outbox;
  }
  const parts = String(cq.data || '').split(':');
  const ns = parts[0];
  try {
    if (ns === 'x') {
      await clearSession(c.user.tgId);
      await c.io.toast('✖️ لغو شد');
      await c.io.edit('✖️ عملیات لغو شد.');
      await common.home(c);
    } else if (ns === 'sup') {
      await c.io.toast();
      await common.support(c);
    } else if (ns === 'w') await wallet.onCallback(c, parts);
    else if (ns === 'd') await deposit.onCallback(c, parts);
    else if (ns === 'c') await channels.onCallback(c, parts);
    else if (ns === 'o') await orders.onCallback(c, parts);
    else if (ns === 'a') await admin.onCallback(c, parts);
    else await c.io.toast();
  } finally {
    if (!c.io.answered) await c.io.toast();
  }
  return c.io.outbox;
}

/** The user blocked or unblocked the bot. */
export async function handleMyChatMember(upd) {
  if (!upd || !upd.chat || upd.chat.type !== 'private' || !upd.new_chat_member) return;
  const status = upd.new_chat_member.status;
  await setFlag(upd.chat.id, 'blocked', status === 'kicked');
}
