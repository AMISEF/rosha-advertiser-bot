// Normalize Persian/Arabic digits and separators typed by users.

const MAP = {};
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((c, i) => (MAP[c] = String(i)));
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((c, i) => (MAP[c] = String(i)));
MAP['٫'] = '.'; // Persian decimal separator
MAP['٬'] = ''; // Persian thousands separator
MAP['،'] = ','; // Persian comma
MAP['‏'] = ''; // RTL mark
MAP['‎'] = ''; // LTR mark

export function normalize(text) {
  let out = '';
  for (const ch of String(text ?? '')) out += ch in MAP ? MAP[ch] : ch;
  return out.trim();
}

/** Parse a non-negative or negative integer typed by a user. Throws on anything else. */
export function parseInteger(text) {
  const cleaned = normalize(text).replace(/[,\s]/g, '');
  if (!/^-?\d{1,15}$/.test(cleaned)) throw new Error('عدد صحیح معتبر نیست');
  return Number(cleaned);
}

const FA = '۰۱۲۳۴۵۶۷۸۹';
/** ASCII digits -> Persian digits, for counts and dates shown in text. */
export function fa(value) {
  return String(value).replace(/\d/g, (d) => FA[Number(d)]);
}

/** 12345 -> ۱۲٬۳۴۵ */
export function faNum(n) {
  return fa(Number(n || 0).toLocaleString('en-US')).replace(/,/g, '٬');
}
