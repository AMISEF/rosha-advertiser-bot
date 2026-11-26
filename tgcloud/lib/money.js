// USDT amounts are integers in micro-units (1 USDT = 1_000_000).
// Integers avoid floating-point errors in financial records.

import { normalize } from './digits.js';

export const MICRO = 1_000_000;
const DECIMALS = 6;
const MAX_WHOLE_DIGITS = 9; // up to 999,999,999 USDT, far inside Number's safe range

export class MoneyError extends Error {}

/** Parse a user-typed USDT amount into micro-units. */
export function parseUsdt(text, { allowNegative = false, allowZero = true } = {}) {
  let s = normalize(String(text ?? '')).replace(/\s+/g, '');
  s = s.replace(/usdt/gi, '').replace(/تتر/g, '').replace(/\$/g, '');
  // A single comma with no dot is a decimal separator ("0,5"); otherwise commas group thousands.
  const commas = (s.match(/,/g) || []).length;
  if (commas === 1 && !s.includes('.') && s.split(',')[1].length !== 3) s = s.replace(',', '.');
  else s = s.replace(/,/g, '');

  const m = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m || (m[2] === '' && !m[3])) throw new MoneyError('مبلغ معتبر نیست');
  const [, sign, wholeRaw, fracRaw = ''] = m;
  const whole = wholeRaw.replace(/^0+(?=\d)/, '') || '0';
  if (fracRaw.length > DECIMALS) throw new MoneyError('حداکثر ۶ رقم اعشار مجاز است');
  if (whole.length > MAX_WHOLE_DIGITS) throw new MoneyError('مبلغ بیش از حد بزرگ است');

  let micro = Number(whole) * MICRO + Number(fracRaw.padEnd(DECIMALS, '0') || '0');
  if (sign === '-' && micro !== 0) micro = -micro;
  if (micro < 0 && !allowNegative) throw new MoneyError('مبلغ نمی‌تواند منفی باشد');
  if (micro === 0 && !allowZero) throw new MoneyError('مبلغ باید بیشتر از صفر باشد');
  return micro;
}

/** 12_500_000 -> "12.50 USDT" */
export function formatUsdt(micro, { unit = true } = {}) {
  const n = Math.trunc(Number(micro || 0));
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const whole = Math.floor(abs / MICRO);
  let frac = String(abs % MICRO).padStart(DECIMALS, '0').replace(/0+$/, '');
  frac = frac.padEnd(2, '0');
  const text = `${sign}${whole.toLocaleString('en-US')}.${frac}`;
  return unit ? `${text} USDT` : text;
}

/** percent% of an amount, rounded down to a micro-unit. percent is a decimal string like "12.5". */
export function percentOf(micro, percent) {
  const p = Math.round(Number(percent || 0) * 10_000); // 4 decimal places of a percent
  if (!Number.isFinite(p) || p <= 0) return 0;
  return Number((BigInt(Math.trunc(micro)) * BigInt(p)) / 1_000_000n);
}

/** Price of `qty` units when `unitPrice` is per `per` units, rounded up to a micro-unit. */
export function orderTotal(unitPrice, qty, per = 1) {
  const num = BigInt(Math.trunc(unitPrice)) * BigInt(Math.trunc(qty));
  const den = BigInt(per);
  return Number((num + den - 1n) / den);
}
