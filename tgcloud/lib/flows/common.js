// Home, help, support and referral.

import { B, btn, urlBtn, kb, mainMenu, esc, LINE } from '../ui.js';
import { BRAND, BOT_USERNAME_FALLBACK } from '../config.js';
import { botUsername } from '../io.js';
import { fa, faNum } from '../digits.js';
import { getSetting } from '../settings.js';
import { countReferrals } from '../users.js';
import { clearSession } from '../session.js';

export async function home(c, { greet = false } = {}) {
  await clearSession(c.user.tgId);
  const name = esc(c.user.firstName || 'دوست عزیز');
  const text = greet
    ? `👋 سلام <b>${name}</b>، خوش آمدید!\n\n` +
      `اینجا <b>آژانس تبلیغاتی ${BRAND}</b> است؛ تبلیغ کانال و کسب‌وکارتان در تلگرام. 🚀\n\n` +
      `${LINE}\n` +
      `۱️⃣  کانال یا لینک کانالتان را بفرستید\n` +
      `۲️⃣  نوع تبلیغ را انتخاب کنید\n` +
      `۳️⃣  قیمت را با کارشناس ${BRAND} هماهنگ کنید\n` +
      `${LINE}\n\n` +
      `👇 برای شروع «${B.NEW_REQUEST}» را بزنید.`
    : `🏠 <b>منوی اصلی</b>\n\nیک بخش را انتخاب کنید 👇`;
  await c.io.send(text, { reply_markup: mainMenu(c.isAdmin) });
}

export async function help(c) {
  await c.io.send(
    `📖 <b>راهنما</b>\n\n` +
      `<b>${B.NEW_REQUEST}</b>\n` +
      `یوزرنیم یا لینک کانال را بفرستید، نوع تبلیغ (ممبری، ویویی، آپلودری، تلگرام ادز یا اسپانسری پروکسی) را انتخاب کنید و اگر خواستید توضیح کوتاهی بنویسید. بعد آیدی کارشناس به شما داده می‌شود.\n\n` +
      `<b>💬 قیمت و هماهنگی</b>\n` +
      `قیمت به نوع تبلیغ و موضوع کانال بستگی دارد؛ برای همین بعد از ثبت، با کارشناس ${BRAND} توافق می‌کنید.\n\n` +
      `<b>${B.MY_REQUESTS}</b>\n` +
      `وضعیت درخواست‌هایتان را ببینید.\n\n` +
      `${LINE}\n` +
      `⌨️ دستورات: /start منوی اصلی | /requests درخواست‌ها | /cancel لغو`,
    { reply_markup: kb([[btn('🚀 ثبت درخواست', 'r:new', 'success'), btn('🎧 پشتیبانی', 'sup')]]) },
  );
}

export async function support(c) {
  const username = await getSetting('support.username');
  if (!username) {
    await c.io.send('🎧 <b>پشتیبانی</b>\n\nپشتیبانی به‌زودی فعال می‌شود. 🙏');
    return;
  }
  await c.io.send(
    `🎧 <b>پشتیبانی ${BRAND}</b>\n\n` +
      `سوال یا مشکلی دارید؟ مستقیم پیام بدهید 👇\n` +
      `👤 @${esc(username)}\n\n` +
      `🆔 آیدی عددی شما: <code>${c.user.tgId}</code>`,
    { reply_markup: kb([[urlBtn('✉️ پیام به پشتیبانی', `https://t.me/${username}`)]]) },
  );
}

export async function referral(c) {
  const username = await botUsername(BOT_USERNAME_FALLBACK);
  const link = `https://t.me/${username}?start=ref_${c.user.tgId}`;
  const [count, percent] = await Promise.all([countReferrals(c.user.tgId), getSetting('referral.percent')]);
  const pct = Number(percent) > 0
    ? `\nاز هر تبلیغی که دوستانتان انجام بدهند <b>${fa(String(percent))}٪</b> پورسانت می‌گیرید 🎁\n<i>پورسانت با هماهنگی پشتیبانی پرداخت می‌شود.</i>\n\n`
    : '';
  const share = `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent(`🚀 تبلیغ کانال و کسب‌وکارت در تلگرام با آژانس ${BRAND}`)}`;
  await c.io.send(
    `🤝 <b>دعوت دوستان</b>\n\n` +
      `${BRAND} را به دوستانی که تبلیغ لازم دارند معرفی کنید.\n` +
      (pct || '\n') +
      `🔗 لینک اختصاصی شما:\n<code>${link}</code>\n\n` +
      `👥 دعوت‌شده‌ها: <b>${faNum(count)}</b> نفر`,
    { reply_markup: kb([[urlBtn('📤 ارسال لینک برای دوستان', share)]]) },
  );
}
