// Button labels, keyboards and small formatting helpers.

import { fa } from './digits.js';
import { jalaliDate } from './time.js';

export const B = {
  NEW_REQUEST: '🚀 ثبت درخواست تبلیغ',
  MY_REQUESTS: '📋 درخواست‌های من',
  REFERRAL: '🤝 دعوت دوستان',
  HELP: '📖 راهنما',
  SUPPORT: '🎧 پشتیبانی',
  ADMIN: '⚙️ پنل مدیریت',
  CANCEL: '✖️ انصراف',
  PICK_USER: '👤 انتخاب کاربر از مخاطبین',
};

export const MENU_BUTTONS = new Set(Object.values(B).filter((v) => v !== B.PICK_USER && v !== B.CANCEL));

// Labels of the old menu that may still sit on users' keyboards: each one opens its new place.
export const LEGACY_BUTTONS = {
  '🚀 ثبت سفارش جدید': B.NEW_REQUEST,
  '📋 سفارش‌های من': B.MY_REQUESTS,
  '👥 زیرمجموعه‌گیری': B.REFERRAL,
  '🧑‍🏫 راهنما': B.HELP,
  '💬 پشتیبانی': B.SUPPORT,
  '🛠 پنل مدیریت': B.ADMIN,
  '👛 کیف پول': null,
  '📊 گزارش‌ها': null,
  '💲 تعرفه‌ها': null,
  '📢 کانال‌های من': null,
};

export const STYLE = { PRIMARY: 'primary', SUCCESS: 'success', DANGER: 'danger' };

export const EXPLORERS = {
  tron: 'https://tronscan.org/#/transaction/',
  bep20: 'https://bscscan.com/tx/',
};

// Telegram callback_data is limited to 64 bytes: keep these short.
export const btn = (text, data, style = null) => (style ? { text, callback_data: data, style } : { text, callback_data: data });
export const urlBtn = (text, url, style = null) => (style ? { text, url, style } : { text, url });
export const kb = (rows) => ({ inline_keyboard: rows.filter((r) => r && r.length) });

export function mainMenu(isAdmin) {
  const rows = [
    [{ text: B.NEW_REQUEST, style: STYLE.SUCCESS }],
    [B.MY_REQUESTS, B.REFERRAL],
    [B.HELP, B.SUPPORT],
  ];
  if (isAdmin) rows.push([{ text: B.ADMIN, style: STYLE.PRIMARY }]);
  return {
    keyboard: rows.map((r) => r.map((cell) => (typeof cell === 'string' ? { text: cell } : cell))),
    resize_keyboard: true,
    is_persistent: false, // the user can fold the menu away
    input_field_placeholder: 'از منوی زیر انتخاب کنید 👇',
  };
}

export const cancelKeyboard = () => ({
  keyboard: [[{ text: B.CANCEL }]],
  resize_keyboard: true,
  one_time_keyboard: false,
});

export const pickUserKeyboard = () => ({
  keyboard: [
    [{ text: B.PICK_USER, request_users: { request_id: 1, user_is_bot: false, max_quantity: 1 } }],
    [{ text: B.CANCEL }],
  ],
  resize_keyboard: true,
});

export function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const LINE = '➖➖➖➖➖➖➖➖➖➖';

/** Persian date + time in Tehran, falling back to UTC ISO if Intl lacks the calendar. */
export function faDate(unix) {
  if (!unix) return '—';
  return jalaliDate(Number(unix), { withTime: true }).replace('، ', ' | '); // ۱۳ آذر ۱۴۰۵ | ۱۹:۰۷
}

/** Row of ◀️ ▶️ buttons for a paged list. */
export function pager(prefix, page, hasNext) {
  const row = [];
  if (page > 0) row.push(btn('▶️ قبلی', `${prefix}:${page - 1}`));
  if (hasNext) row.push(btn('بعدی ◀️', `${prefix}:${page + 1}`));
  return row;
}

export const STATUS = {
  draft: '📝 پیش‌نویس',
  pending: '⏳ در انتظار تایید',
  active: '🟢 در حال اجرا',
  paused: '⏸ متوقف شده',
  done: '✅ تکمیل شده',
  rejected: '⛔️ رد شده',
  canceled: '✖️ لغو شده',
  failed: '⚠️ ناموفق',
  approved: '✅ تایید شده',
  redeemed: '✅ نقد شده',
};

export function progressBar(done, total, width = 10) {
  if (!total) return '';
  const ratio = Math.max(0, Math.min(1, done / total));
  const full = Math.round(ratio * width);
  return '▰'.repeat(full) + '▱'.repeat(width - full) + ` ${fa(Math.floor(ratio * 100))}٪`;
}
