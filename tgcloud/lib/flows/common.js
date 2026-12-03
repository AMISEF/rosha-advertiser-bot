// Home, help, support, prices, referral and reports.

import { B, btn, urlBtn, kb, mainMenu, esc, LINE } from '../ui.js';
import { BRAND, BOT_USERNAME_FALLBACK } from '../config.js';
import { botUsername } from '../io.js';
import { faNum } from '../digits.js';
import { formatUsdt } from '../money.js';
import { AD_TYPES, JOIN_TYPES, GRADES, SLOTS } from '../registry.js';
import { getSetting, getSettings } from '../settings.js';
import { balances, sumKind } from '../ledger.js';
import { countReferrals } from '../users.js';
import { get, all } from '../db.js';
import { clearSession } from '../session.js';

export async function home(c, { greet = false } = {}) {
  await clearSession(c.user.tgId);
  const name = esc(c.user.firstName || 'دوست عزیز');
  const text = greet
    ? `👋 سلام <b>${name}</b>، خوش اومدی!\n\n` +
      `🚀 اینجا <b>ربات تبلیغات ${BRAND}</b> است.\n` +
      `کانال، ربات یا پست خودت را با چند کلیک تبلیغ کن.\n\n` +
      `${LINE}\n` +
      `۱️⃣  کیف پولت را شارژ کن  💵\n` +
      `۲️⃣  سفارش ثبت کن  🚀\n` +
      `۳️⃣  پیشرفت را زنده دنبال کن  📊\n` +
      `${LINE}\n\n` +
      `👇 از منوی پایین شروع کن.`
    : `🏠 <b>منوی اصلی</b>\n\nاز دکمه‌های پایین یک بخش را انتخاب کنید 👇`;
  await c.io.send(text, { reply_markup: mainMenu(c.isAdmin) });
}

export async function help(c) {
  await c.io.send(
    `🧑‍🏫 <b>راهنمای استفاده</b>\n\n` +
      `<b>💵 شارژ کیف پول</b>\n` +
      `از «👛 کیف پول ← 💵 شارژ» شبکه را انتخاب کن، USDT را به آدرس نمایش داده‌شده بفرست و هش تراکنش (TXID) را ارسال کن. بعد از تایید، موجودی شارژ می‌شود.\n\n` +
      `<b>🚀 ثبت سفارش</b>\n` +
      `نوع تبلیغ ← لینک یا یوزرنیم ← تعداد ← تایید. هزینه از موجودی رزرو می‌شود و بعد از تایید مدیریت اجرا می‌شود.\n\n` +
      `<b>📋 پیگیری</b>\n` +
      `در «سفارش‌های من» وضعیت و پیشرفت هر سفارش را ببین. سفارشی که هنوز تایید نشده را می‌توانی لغو کنی و وجهش برمی‌گردد.\n\n` +
      `<b>👥 زیرمجموعه‌گیری</b>\n` +
      `با لینک اختصاصی‌ات دوستانت را دعوت کن و از سفارش‌هایشان پورسانت بگیر.\n\n` +
      `${LINE}\n` +
      `⌨️ دستورات سریع:\n` +
      `/start منوی اصلی\n/balance موجودی\n/orders سفارش‌ها\n/cancel لغو عملیات\n/id آیدی عددی شما`,
    { reply_markup: kb([[btn('💬 پشتیبانی', 'sup')]]) },
  );
}

export async function support(c) {
  const username = await getSetting('support.username');
  if (!username) {
    await c.io.send('💬 <b>پشتیبانی</b>\n\nپشتیبانی به‌زودی فعال می‌شود. 🙏');
    return;
  }
  await c.io.send(
    `💬 <b>پشتیبانی ${BRAND}</b>\n\n` +
      `سوال یا مشکلی داری؟ مستقیم پیام بده 👇\n\n` +
      `👤 @${esc(username)}\n\n` +
      `🆔 آیدی عددی شما: <code>${c.user.tgId}</code>\n` +
      `<i>(این آیدی را برای پیگیری سریع‌تر همراه پیامت بفرست)</i>`,
    { reply_markup: kb([[urlBtn('✉️ پیام به پشتیبانی', `https://t.me/${username}`)]]) },
  );
}

const gradeLine = (map) =>
  GRADES.filter((g) => map && map[g]).map((g) => `${g}: ${formatUsdt(map[g])}`).join('  |  ');

export async function prices(c) {
  const lines = [`💲 <b>تعرفه‌های ${BRAND}</b>`, ''];
  const soon = (ad) => lines.push(`${ad.label}\n      🔜 به‌زودی`, '');
  for (const code of JOIN_TYPES) {
    const ad = AD_TYPES[code];
    const s = await getSettings(['price.per_unit', 'order.min_qty'], { adType: code });
    if (!s['price.per_unit']) soon(ad);
    else lines.push(`${ad.label}\n      📉 کف قیمت هر عضو: <b>${formatUsdt(s['price.per_unit'])}</b> (قیمت را خودتان پیشنهاد می‌دهید)\n      📦 حداقل سفارش: ${faNum(s['order.min_qty'])}`, '');
  }
  const view = await getSetting('view.price');
  if (!gradeLine(view)) soon(AD_TYPES.view);
  else lines.push(`${AD_TYPES.view.label} (هر ۱۰۰۰ بازدید)\n      ${gradeLine(view)}`, '');
  const daily = [];
  for (const [slot, name] of Object.entries(SLOTS)) {
    const g = gradeLine(await getSetting(`daily.price.${slot}`));
    if (g) daily.push(`      ${name}: ${g}`);
  }
  if (!daily.length) soon(AD_TYPES.daily);
  else lines.push(`${AD_TYPES.daily.label} (هر کانال)\n${daily.join('\n')}`, '');
  const proxy = await getSetting('proxy.price');
  if (!proxy) soon(AD_TYPES.proxy);
  else lines.push(`${AD_TYPES.proxy.label}\n      💰 <b>${formatUsdt(proxy)}</b>  •  هر ۱۰۰۰ کانکشن در ساعت`, '');
  const minAds = await getSetting('tg_ads.min_budget');
  lines.push(`${AD_TYPES.tg_ads.label}\n      💰 بودجه دلخواه` + (minAds ? ` (حداقل ${formatUsdt(minAds)})` : ''), '');
  lines.push('🏷 گرید A، B و C بر اساس دسته کانال‌هاست؛ جزئیات هنگام سفارش نمایش داده می‌شود.', '');
  lines.push('🚀 برای سفارش روی دکمه زیر بزن.');
  await c.io.send(lines.join('\n'), { reply_markup: kb([[btn(B.NEW_ORDER, 'o:new')]]) });
}

export async function referral(c) {
  const username = await botUsername(BOT_USERNAME_FALLBACK);
  const link = `https://t.me/${username}?start=ref_${c.user.tgId}`;
  const [count, earned, percent] = await Promise.all([
    countReferrals(c.user.tgId),
    sumKind(c.user.tgId, 'ref_commission'),
    getSetting('referral.percent'),
  ]);
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`🚀 با ربات تبلیغات ${BRAND} کانال و رباتت را تبلیغ کن!`)}`;
  await c.io.send(
    `👥 <b>زیرمجموعه‌گیری</b>\n\n` +
      `دوستانت را دعوت کن و از هر سفارش تکمیل‌شده‌شان <b>${esc(percent)}٪</b> پورسانت بگیر 🎁\n\n` +
      `🔗 لینک اختصاصی شما:\n<code>${link}</code>\n\n` +
      `${LINE}\n` +
      `👤 تعداد زیرمجموعه‌ها: <b>${faNum(count)}</b> نفر\n` +
      `💰 درآمد از پورسانت: <b>${formatUsdt(earned)}</b>`,
    { reply_markup: kb([[urlBtn('📤 ارسال لینک برای دوستان', share)]]) },
  );
}

export async function reports(c) {
  const id = c.user.tgId;
  const rows = await all(
    'SELECT status, COUNT(*) AS n, COALESCE(SUM(charged), 0) AS b, COALESCE(SUM(delivered), 0) AS d FROM campaigns WHERE user_id = :u GROUP BY status',
    { u: id },
  );
  const by = Object.fromEntries(rows.map((r) => [r.status, { n: Number(r.n), b: Number(r.b), d: Number(r.d) }]));
  const n = (s) => (by[s] ? by[s].n : 0);
  const total = rows.reduce((a, r) => a + Number(r.n), 0);
  const spent = rows.reduce((a, r) => a + Number(r.b), 0);
  const delivered = rows.reduce((a, r) => a + Number(r.d), 0);
  const [bal, deposited] = await Promise.all([balances(id), sumKind(id, 'deposit')]);
  const pendingDeps = await get("SELECT COUNT(*) AS n FROM deposits WHERE user_id = :u AND status = 'pending'", { u: id });

  await c.io.send(
    `📊 <b>گزارش حساب شما</b>\n\n` +
      `<b>📋 سفارش‌ها</b>\n` +
      `   • کل سفارش‌ها: ${faNum(total)}\n` +
      `   • ⏳ در انتظار تایید: ${faNum(n('pending'))}\n` +
      `   • 🟢 در حال اجرا: ${faNum(n('active') + n('paused'))}\n` +
      `   • ✅ تکمیل شده: ${faNum(n('done'))}\n` +
      `   • ⛔️ رد یا لغو شده: ${faNum(n('rejected') + n('canceled'))}\n` +
      `   • 📈 مجموع نتایج تحویل‌شده: ${faNum(delivered)}\n\n` +
      `<b>💰 مالی</b>\n` +
      `   • موجودی قابل استفاده: <b>${formatUsdt(bal.main)}</b>\n` +
      `   • 🔒 رزرو سفارش‌های باز: ${formatUsdt(bal.locked)}\n` +
      `   • 💵 مجموع شارژها: ${formatUsdt(deposited)}\n` +
      `   • 🧾 هزینه تبلیغات (تحویل‌شده): ${formatUsdt(spent)}\n` +
      `   • ⏳ واریزهای در انتظار بررسی: ${faNum(pendingDeps ? pendingDeps.n : 0)}`,
    { reply_markup: kb([[btn('📋 سفارش‌های من', 'o:list:0'), btn('🧾 تراکنش‌ها', 'w:h:0')]]) },
  );
}
