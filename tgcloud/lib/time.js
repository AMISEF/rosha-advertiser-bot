// Tehran time, Jalali dates and daily-post slots. Pure functions (no Intl), so tests are exact.
// Iran has had no daylight saving since 2022: Tehran is always UTC+03:30.

import { fa } from './digits.js';

export const TEHRAN_OFFSET = 12_600; // seconds
const DAY = 86_400;

const MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];
// Index by JS getUTCDay(): 0 = Sunday.
const WEEKDAYS = ['یکشنبه', 'دوشنبه', 'سه‌شنبه', 'چهارشنبه', 'پنج‌شنبه', 'جمعه', 'شنبه'];

export const nowUnix = () => Math.floor(Date.now() / 1000);

/** Gregorian -> Jalali (Solar Hijri) [year, month, day]. */
export function toJalali(gy, gm, gd) {
  const gDays = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days = 355666 + 365 * gy + Math.floor((gy2 + 3) / 4) - Math.floor((gy2 + 99) / 100) + Math.floor((gy2 + 399) / 400) + gd + gDays[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  if (days < 186) return [jy, 1 + Math.floor(days / 31), 1 + (days % 31)];
  return [jy, 7 + Math.floor((days - 186) / 30), 1 + ((days - 186) % 30)];
}

/** Tehran wall-clock parts of a unix time. */
function local(unix) {
  const d = new Date((unix + TEHRAN_OFFSET) * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), min: d.getUTCMinutes(), wd: d.getUTCDay() };
}

/** Tehran calendar date of a unix time, as 'YYYY-MM-DD'. */
export function tehranDate(unix) {
  const t = local(unix);
  return `${t.y}-${String(t.m).padStart(2, '0')}-${String(t.d).padStart(2, '0')}`;
}

/** Unix time of a Tehran wall-clock moment. date: 'YYYY-MM-DD', hhmm: 'HH:MM'. */
export function tehranUnix(date, hhmm = '00:00') {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  return Date.UTC(y, m - 1, d, h, min) / 1000 - TEHRAN_OFFSET;
}

export const isIsoDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));

/** '۱۳ آذر ۱۴۰۵' (with '، ۱۷:۰۹' when withTime). */
export function jalaliDate(unix, { withTime = false } = {}) {
  const t = local(unix);
  const [jy, jm, jd] = toJalali(t.y, t.m, t.d);
  const text = `${fa(jd)} ${MONTHS[jm - 1]} ${fa(jy)}`;
  return withTime ? `${text}، ${clock(unix)}` : text;
}

/** 'پنج‌شنبه ۱۳ آذر' for a unix time or a Tehran 'YYYY-MM-DD'. */
export function dayLabel(when) {
  const unix = typeof when === 'string' ? tehranUnix(when, '12:00') : when;
  const t = local(unix);
  const [, jm, jd] = toJalali(t.y, t.m, t.d);
  return `${WEEKDAYS[t.wd]} ${fa(jd)} ${MONTHS[jm - 1]}`;
}

/** '۱۷:۰۹' in Tehran. */
export function clock(unix) {
  const t = local(unix);
  return fa(`${String(t.h).padStart(2, '0')}:${String(t.min).padStart(2, '0')}`);
}

/** The next n Tehran dates starting today, as 'YYYY-MM-DD'. */
export function upcomingDays(n, now = nowUnix()) {
  const first = tehranUnix(tehranDate(now), '12:00');
  return Array.from({ length: Math.max(1, n) }, (_, i) => tehranDate(first + i * DAY));
}

/**
 * Start and end (unix) of a daily-post slot on a Tehran date.
 * day and prenight last 24 hours; night runs from its start to night_end (next morning).
 * times: { day, prenight, night, night_end } as 'HH:MM'.
 */
export function slotBounds(slot, date, times) {
  const start = tehranUnix(date, times[slot]);
  if (slot === 'night') {
    let end = tehranUnix(date, times.night_end);
    if (end <= start) end += DAY;
    return [start, end];
  }
  return [start, start + DAY];
}
