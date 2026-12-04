// Every configurable value of the bot, with its type, scope and default.
//
// Values resolve in layers: a campaign's own value, then its ad type's value,
// then the global value, then the default below. Admins set all of it from
// /admin; nothing here is a business decision baked into code.

import { normalize } from './digits.js';
import { parseUsdt, formatUsdt, MoneyError } from './money.js';

export const GLOBAL = 'g';
export const ADTYPE = 't';
export const CAMPAIGN = 'c';
const ALL = [GLOBAL, ADTYPE, CAMPAIGN];
const GLOBAL_ONLY = [GLOBAL];
const JOIN = ['member', 'uploader'];
const NO_CAMPAIGN = [GLOBAL, ADTYPE];

export const SCOPE_LABELS = { c: 'همین کمپین', t: 'نوع تبلیغ', g: 'تنظیمات کل', default: 'پیش‌فرض سیستم' };

// word: what one delivered unit is called in progress lines.
export const AD_TYPES = {
  member: { label: '👥 ممبری', unit: 'هر عضو', per: 1, word: 'عضو' },
  uploader: { label: '📥 آپلودری', unit: 'هر عضو', per: 1, word: 'عضو' },
  view: { label: '👁 بازدید پست', unit: 'هر ۱۰۰۰ بازدید', per: 1000, word: 'بازدید' },
  daily: { label: '🗓 پست روزانه', unit: 'هر کانال', per: 1, word: 'کانال' },
  tg_ads: { label: '📣 تلگرام ادز', unit: 'بودجه دلخواه', per: 1, word: 'اجرا' },
  proxy: { label: '🛡 اسپانسری پروکسی', unit: 'هر ۱۰۰۰ کانکشن در ساعت', per: 1, word: 'اجرا' },
};

// Join types: the advertiser bids a price per member, at or above the floor (price.per_unit).
export const JOIN_TYPES = ['member', 'uploader'];
export const GRADES = ['A', 'B', 'C'];
export const SLOTS = { day: 'پست روزانه', prenight: 'پست قبل از شبانه', night: 'پست شبانه' };

export const MEDIA_TYPES = { bot: 'ربات', channel: 'کانال', proxy: 'سرور پروکسی' };

export const NETWORKS = {
  tron: { label: 'TRON (TRC20)', addressRe: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, txRe: /^[0-9a-fA-F]{64}$/ },
  bep20: { label: 'BNB Smart Chain (BEP20)', addressRe: /^0x[0-9a-fA-F]{40}$/, txRe: /^0x[0-9a-fA-F]{64}$/ },
};

export class SettingError extends Error {}

const def = (key, label, help, type, dflt, scopes = ALL, extra = {}) => ({
  key, label, help, type, default: dflt, scopes, appliesTo: null, required: false, choices: [], ...extra,
});

// Admin buttons refer to settings by position: add new settings at the END.
export const REGISTRY = [
  def('network.tron.enabled', 'شبکه TRON فعال', 'واریز روی شبکه TRON (TRC20)', 'bool', true, GLOBAL_ONLY),
  def('network.bep20.enabled', 'شبکه BEP20 فعال', 'واریز روی شبکه BNB Smart Chain (BEP20)', 'bool', true, GLOBAL_ONLY),
  def('deposit.address.tron', 'آدرس کیف پول TRON', 'آدرس USDT روی TRC20 که کاربران به آن واریز می‌کنند', 'address_tron', '', GLOBAL_ONLY, { required: true }),
  def('deposit.address.bep20', 'آدرس کیف پول BEP20', 'آدرس USDT روی BEP20 که کاربران به آن واریز می‌کنند', 'address_bep20', '', GLOBAL_ONLY, { required: true }),
  def('deposit.min.tron', 'حداقل شارژ TRON', 'کمترین مبلغ واریز روی TRON', 'usdt', 0, GLOBAL_ONLY, { required: true }),
  def('deposit.min.bep20', 'حداقل شارژ BEP20', 'کمترین مبلغ واریز روی BEP20', 'usdt', 0, GLOBAL_ONLY, { required: true }),
  def('referral.percent', 'درصد پورسانت معرف', 'درصدی از مبلغ تبلیغ انجام‌شده زیرمجموعه که به معرف می‌رسد (تیم دستی پرداخت می‌کند). صفر یعنی پورسانت نمایش داده نشود', 'percent', '0', GLOBAL_ONLY),
  def('support.username', 'یوزرنیم پشتیبانی', 'یوزرنیم تلگرام پشتیبانی، بدون @', 'username', '', GLOBAL_ONLY, { required: true }),
  def('bridge.peer_bot', 'ربات نمایش‌دهنده', 'یوزرنیم ربات نمایش‌دهنده (شبکه) که کمپین‌ها برایش فرستاده می‌شود و رویدادهای جوین را می‌فرستد. خالی یعنی خاموش', 'username', 'AdsRoshabot', GLOBAL_ONLY),
  def('bridge.secret', 'کلید مشترک دو ربات', 'اختیاری: همان bridge.secret ربات نمایش‌دهنده (حداقل ۳۲ کاراکتر). اگر تنظیم شود پیام‌های بین دو ربات امضا و بررسی می‌شوند', 'secret', '', GLOBAL_ONLY),
  def('transfer.enabled', 'انتقال وجه بین کاربران', 'امکان انتقال موجودی به کاربر دیگر', 'bool', true, GLOBAL_ONLY),
  def('ads.categories', 'دسته‌بندی‌ها', 'دسته‌هایی که رسانه‌ها و کمپین‌ها انتخاب می‌کنند', 'str_list', ['خبری', 'پروکسی', 'قیمت دلار و طلا', 'ورزشی', 'فیلم و سریال', 'موسیقی', 'توییت', 'ادبی', 'تکنولوژی', 'عاشقانه', 'فان', 'سرگرمی', 'عمومی'], GLOBAL_ONLY),
  def('ads.banned_categories', 'دسته‌های ممنوع', 'تبلیغ در این موضوع‌ها پذیرفته نمی‌شود', 'str_list', [], GLOBAL_ONLY),
  // ---- per ad type, overridable per campaign ----
  def('price.per_unit', 'کف قیمت هر عضو', 'تبلیغ‌دهنده نمی‌تواند کمتر از این مبلغ برای هر عضو پیشنهاد بدهد. صفر یعنی این نوع فعلاً فروخته نمی‌شود', 'usdt', 0, ALL, { required: true, appliesTo: JOIN }),
  def('order.min_qty', 'حداقل تعداد سفارش', 'کمترین تعدادی که می‌شود سفارش داد (عضو، بازدید یا کانال)', 'int', 1, NO_CAMPAIGN, { appliesTo: ['member', 'uploader', 'view', 'daily'] }),
  def('order.max_qty', 'حداکثر تعداد سفارش', 'بیشترین تعداد در یک سفارش. صفر یعنی بدون سقف', 'int', 0, NO_CAMPAIGN, { appliesTo: ['member', 'uploader', 'view', 'daily'] }),
  def('guarantee.enabled', 'ضمانت ریزش', 'جبران خودکار عضوهایی که لفت می‌دهند', 'bool', false, ALL, { appliesTo: JOIN }),
  def('guarantee.days', 'مدت ضمانت ریزش (روز)', 'تا این مدت بعد از جوین، لفت جبران می‌شود', 'int', 0, ALL, { appliesTo: JOIN }),
  def('speed.per_hour', 'سقف نتیجه در ساعت', 'صفر یعنی بدون محدودیت', 'int', 0),
  def('speed.per_day', 'سقف نتیجه در روز', 'صفر یعنی بدون محدودیت', 'int', 0),
  def('targeting.categories', 'دسته‌های هدف', 'فقط رسانه‌های این دسته‌ها. خالی یعنی همه', 'str_list', []),
  def('targeting.media_types', 'نوع رسانه هدف', 'از بین: ' + Object.entries(MEDIA_TYPES).map(([k, v]) => `${v} (${k})`).join('، ') + '. خالی یعنی همه', 'str_list', []),
  // Removed ad types (bot_start, timed_post): kept hidden so later settings keep their positions.
  def('bot_start.verify_method', 'روش تایید رباتی', 'استارت ربات تبلیغ‌دهنده چطور تایید شود', 'enum', 'both', ALL, {
    appliesTo: ['bot_start'], hidden: true,
    choices: [['callback', 'کالبک'], ['token', 'توکن'], ['both', 'هر دو']],
  }),
  def('timed_post.hours', 'مدت ماندن پست (ساعت)', 'پست بعد از این مدت حذف می‌شود', 'int', 24, ALL, { appliesTo: ['timed_post'], hidden: true }),
  def('timed_post.pin', 'پین پست', 'پست در کانال پین شود یا نه', 'bool', false, ALL, { appliesTo: ['timed_post'], hidden: true }),
  // ---- Update 2: grades, post views, daily posts, proxy sponsorship, Telegram Ads ----
  def('grade.A', 'دسته‌های گرید A', 'دسته‌بندی‌هایی که گرید A حساب می‌شوند', 'str_list', ['خبری', 'پروکسی', 'قیمت دلار و طلا', 'ورزشی'], GLOBAL_ONLY),
  def('grade.B', 'دسته‌های گرید B', 'دسته‌بندی‌هایی که گرید B حساب می‌شوند', 'str_list', ['فیلم و سریال', 'موسیقی', 'توییت', 'ادبی', 'تکنولوژی'], GLOBAL_ONLY),
  def('grade.C', 'دسته‌های گرید C', 'بقیه دسته‌ها هم گرید C حساب می‌شوند', 'str_list', ['عاشقانه', 'فان', 'سرگرمی', 'عمومی'], GLOBAL_ONLY),
  def('view.price', 'قیمت هر ۱۰۰۰ بازدید', 'برای هر گرید، مثل A=1.5, B=1, C=0.6', 'grade_usdt_map', {}, GLOBAL_ONLY, { required: true }),
  def('daily.time.day', 'ساعت پست روزانه', 'به وقت تهران، مثل 14:00', 'hhmm', '14:00', GLOBAL_ONLY),
  def('daily.time.prenight', 'ساعت پست قبل از شبانه', 'به وقت تهران، مثل 21:00', 'hhmm', '21:00', GLOBAL_ONLY),
  def('daily.time.night', 'ساعت شروع پست شبانه', 'به وقت تهران، مثل 00:00', 'hhmm', '00:00', GLOBAL_ONLY),
  def('daily.night_end', 'پایان پست شبانه', 'تا این ساعت پست تبلیغ باید آخرین پست کانال بماند', 'hhmm', '09:00', GLOBAL_ONLY),
  def('daily.days_ahead', 'رزرو پست روزانه تا چند روز آینده', 'چند روز آینده برای انتخاب نمایش داده شود', 'int', 7, GLOBAL_ONLY),
  def('daily.price.day', 'قیمت پست روزانه (هر کانال)', 'برای هر گرید، مثل A=5, B=3, C=2', 'grade_usdt_map', {}, GLOBAL_ONLY, { required: true }),
  def('daily.price.prenight', 'قیمت پست قبل از شبانه (هر کانال)', 'برای هر گرید', 'grade_usdt_map', {}, GLOBAL_ONLY, { required: true }),
  def('daily.price.night', 'قیمت پست شبانه (هر کانال)', 'برای هر گرید', 'grade_usdt_map', {}, GLOBAL_ONLY, { required: true }),
  def('proxy.price', 'قیمت هر ۱۰۰۰ کانکشن در ساعت', 'قیمت اسپانسری پروکسی برای تبلیغ‌دهنده', 'usdt', 0, GLOBAL_ONLY, { required: true }),
  def('proxy.days_ahead', 'رزرو پروکسی تا چند روز آینده', 'چند روز آینده برای انتخاب نمایش داده شود', 'int', 7, GLOBAL_ONLY),
  def('tg_ads.min_budget', 'حداقل بودجه تلگرام ادز', 'کمترین بودجه قابل سفارش', 'usdt', 0, GLOBAL_ONLY, { required: true }),
  // ---- Requests (the bot takes requests; price is agreed with the team) ----
  def('request.contact', 'آیدی هماهنگی', 'یوزرنیم کارشناسی که تبلیغ‌دهنده برای قیمت و هماهنگی به او پیام می‌دهد، بدون @. خالی یعنی همان یوزرنیم پشتیبانی', 'username', '', GLOBAL_ONLY),
  def('request.categories', 'دسته‌های کانال تبلیغ‌دهنده', 'دسته‌هایی که تبلیغ‌دهنده هنگام ثبت درخواست انتخاب می‌کند (قیمت بر اساس دسته توافق می‌شود)', 'str_list', ['ارز دیجیتال و بازار مالی', 'عمومی'], GLOBAL_ONLY),
];

// The bot no longer sells, charges or takes deposits: these settings stay in place (admin buttons
// refer to settings by position) but are hidden from the panel.
const RETIRED = new Set([
  'network.tron.enabled', 'network.bep20.enabled', 'deposit.address.tron', 'deposit.address.bep20', 'deposit.min.tron',
  'deposit.min.bep20', 'transfer.enabled', 'ads.categories', 'ads.banned_categories', 'price.per_unit',
  'order.min_qty', 'order.max_qty', 'guarantee.enabled', 'guarantee.days', 'speed.per_hour', 'speed.per_day',
  'targeting.categories', 'targeting.media_types', 'grade.A', 'grade.B', 'grade.C', 'view.price', 'daily.time.day',
  'daily.time.prenight', 'daily.time.night', 'daily.night_end', 'daily.days_ahead', 'daily.price.day',
  'daily.price.prenight', 'daily.price.night', 'proxy.price', 'proxy.days_ahead', 'tg_ads.min_budget',
  'request.categories', // the team checks the channel itself; no category step
]);
for (const d of REGISTRY) if (RETIRED.has(d.key)) d.hidden = true;

export const BY_KEY = Object.fromEntries(REGISTRY.map((d) => [d.key, d]));
if (Object.keys(BY_KEY).length !== REGISTRY.length) throw new Error('duplicate setting key');

export const indexOfKey = (key) => REGISTRY.findIndex((d) => d.key === key);

export function getDef(key) {
  const d = BY_KEY[key];
  if (!d) throw new SettingError(`تنظیم ناشناخته: ${key}`);
  return d;
}

export const applies = (d, adType) => !adType || !d.appliesTo || d.appliesTo.includes(adType);

/** Settings that can be set at a scope (and are relevant to the ad type). */
export const keysForScope = (scope, adType = null) =>
  REGISTRY.filter((d) => !d.hidden && d.scopes.includes(scope) && (scope === GLOBAL || applies(d, adType)));

// ------------------------------------------------------------ parsing

const TRUE = new Set(['1', 'on', 'true', 'yes', 'روشن', 'بله', 'اره', 'آره', 'فعال']);
const FALSE = new Set(['0', 'off', 'false', 'no', 'خاموش', 'خیر', 'نه', 'غیرفعال']);
const EMPTY = new Set(['', '-', 'خالی', 'هیچ', 'none']);

const split = (text) => normalize(text).split(',').map((p) => p.trim()).filter(Boolean);

function percent(text) {
  const s = normalize(text).replace(/[%٪]/g, '').trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new SettingError('درصد معتبر نیست');
  const v = Number(s);
  if (v < 0 || v > 100) throw new SettingError('درصد باید بین ۰ تا ۱۰۰ باشد');
  return String(v);
}

/** Turn admin-typed text into the stored value. */
export function parseValue(d, raw) {
  const text = normalize(raw);
  const low = text.toLowerCase();
  switch (d.type) {
    case 'bool':
      if (TRUE.has(low)) return true;
      if (FALSE.has(low)) return false;
      throw new SettingError('بنویسید «روشن» یا «خاموش»');
    case 'int':
      if (!/^\d{1,9}$/.test(text)) throw new SettingError('یک عدد صحیح و مثبت بفرستید');
      return Number(text);
    case 'usdt':
      try {
        return parseUsdt(text);
      } catch (e) {
        if (e instanceof MoneyError) throw new SettingError(e.message);
        throw e;
      }
    case 'percent':
      return percent(text);
    case 'enum': {
      const hit = d.choices.find(([v, l]) => low === v || text === l);
      if (!hit) throw new SettingError('یکی از این‌ها را بنویسید: ' + d.choices.map(([, l]) => l).join('، '));
      return hit[0];
    }
    case 'str_list': {
      if (EMPTY.has(low)) return [];
      const seen = [];
      for (const p of split(text)) if (!seen.includes(p)) seen.push(p.slice(0, 40));
      if (seen.length > 30) throw new SettingError('حداکثر ۳۰ مورد');
      if (d.key === 'targeting.media_types') {
        const bad = seen.filter((p) => !(p in MEDIA_TYPES));
        if (bad.length) throw new SettingError('نوع رسانه نامعتبر: ' + bad.join('، ') + '. مجاز: ' + Object.keys(MEDIA_TYPES).join('، '));
      }
      return seen;
    }
    case 'username': {
      if (EMPTY.has(low)) return '';
      const u = text.replace(/^@/, '').replace(/^https?:\/\/t\.me\//i, '');
      if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(u)) throw new SettingError('یوزرنیم معتبر نیست. مثال: rosha_support');
      return u;
    }
    case 'grade_usdt_map': {
      if (EMPTY.has(low)) return {};
      const out = {};
      for (const part of split(text)) {
        if (!part.includes('=')) throw new SettingError('هر مورد باید به شکل گرید=مبلغ باشد، مثل A=1.5');
        const [g, amount] = part.split('=', 2).map((x) => x.trim());
        const name = g.toUpperCase();
        if (!GRADES.includes(name)) throw new SettingError('گرید فقط A، B یا C');
        try {
          out[name] = parseUsdt(amount);
        } catch (e) {
          if (e instanceof MoneyError) throw new SettingError(`${name}: ${e.message}`);
          throw e;
        }
      }
      return out;
    }
    case 'secret': {
      if (EMPTY.has(low)) return '';
      if (!/^[!-~]{32,256}$/.test(text)) throw new SettingError('کلید باید حداقل ۳۲ کاراکتر انگلیسی بدون فاصله باشد');
      return text;
    }
    case 'hhmm': {
      const m = /^(\d{1,2}):(\d{2})$/.exec(text);
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new SettingError('ساعت را به شکل 14:00 بنویسید');
      return `${m[1].padStart(2, '0')}:${m[2]}`;
    }
    case 'address_tron':
    case 'address_bep20': {
      if (EMPTY.has(low)) return '';
      const net = d.type === 'address_tron' ? 'tron' : 'bep20';
      if (!NETWORKS[net].addressRe.test(text)) throw new SettingError(`آدرس ${NETWORKS[net].label} معتبر نیست`);
      return text;
    }
    default:
      throw new SettingError(`نوع تنظیم پشتیبانی نمی‌شود: ${d.type}`);
  }
}

export function formatValue(d, value) {
  switch (d.type) {
    case 'bool':
      return value ? 'روشن ✅' : 'خاموش ⭕️';
    case 'usdt':
      return formatUsdt(Number(value));
    case 'percent':
      return `${value}٪`;
    case 'enum':
      return (d.choices.find(([v]) => v === value) || [value, String(value)])[1];
    case 'str_list':
      return value && value.length ? value.join('، ') : 'خالی';
    case 'grade_usdt_map': {
      const e = Object.entries(value || {});
      return e.length ? e.map(([g, v]) => `${g}=${formatUsdt(Number(v), { unit: false })}`).join('، ') : 'تنظیم نشده';
    }
    case 'username':
      return value ? `@${value}` : 'تنظیم نشده';
    case 'secret':
      return value ? `•••• ${String(value).slice(-4)}` : 'تنظیم نشده';
    case 'address_tron':
    case 'address_bep20':
      return value ? `${value.slice(0, 6)}…${value.slice(-4)}` : 'تنظیم نشده';
    default:
      return String(value);
  }
}

export const isUnset = (d, v) =>
  d.required &&
  (v === 0 || v === '' || v === null || v === undefined || (Array.isArray(v) && !v.length) ||
    (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length));

const HINTS = {
  bool: 'بنویسید «روشن» یا «خاموش».',
  int: 'یک عدد صحیح بفرستید. مثال: 7',
  usdt: 'مبلغ به تتر. مثال: 0.015',
  percent: 'درصد بین ۰ تا ۱۰۰. مثال: 10',
  str_list: 'مقادیر را با ویرگول جدا کنید. مثال: سرگرمی, آموزشی (برای خالی: خالی)',
  username: 'یوزرنیم بدون @. مثال: rosha_support',
  address_tron: 'آدرس TRC20 که با T شروع می‌شود (۳۴ کاراکتر).',
  address_bep20: 'آدرس BEP20 که با 0x شروع می‌شود (۴۲ کاراکتر).',
  grade_usdt_map: 'برای هر گرید گرید=مبلغ به تتر. مثال: A=1.5, B=1, C=0.6',
  hhmm: 'ساعت به وقت تهران. مثال: 14:00',
  secret: 'حداقل ۳۲ کاراکتر انگلیسی بدون فاصله، همان مقدار در هر دو ربات (برای خالی: خالی)',
};

export const formatHint = (d) =>
  d.type === 'enum' ? 'یکی از این‌ها: ' + d.choices.map(([, l]) => l).join('، ') : HINTS[d.type] || '';

// ------------------------------------------------------------ resolving

export const MISSING = Symbol('missing');

/** Pick the most specific value that is set. Returns [value, source]. */
export function resolve(d, { g = MISSING, t = MISSING, c = MISSING } = {}) {
  for (const [value, source] of [[c, CAMPAIGN], [t, ADTYPE], [g, GLOBAL]]) {
    if (value !== MISSING && d.scopes.includes(source)) return [value, source];
  }
  return [d.default, 'default'];
}
