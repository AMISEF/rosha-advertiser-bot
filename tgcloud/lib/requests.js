// Advertising requests (lead capture). No money moves here: the team agrees the price with the
// advertiser through the contact account and runs the campaign itself.

import { all, get, run } from './db.js';
import { esc, faDate } from './ui.js';
import { faNum } from './digits.js';

/** Ad types an advertiser can ask for, in menu order. */
export const REQUEST_TYPES = {
  member: { label: 'ممبری', emoji: '👥' },
  view: { label: 'ویویی', emoji: '👁' },
  uploader: { label: 'آپلودری', emoji: '📥' },
  tg_ads: { label: 'تلگرام ادز', emoji: '📣' },
  proxy: { label: 'اسپانسری پروکسی', emoji: '🛡' },
};

export const REQUEST_STATUS = {
  new: '⏳ در انتظار هماهنگی',
  talking: '🤝 در حال هماهنگی',
  done: '✅ انجام شد',
  closed: '✖️ بسته شد',
};

export const typeLabel = (code) => {
  const t = REQUEST_TYPES[code];
  return t ? `${t.emoji} ${t.label}` : code;
};

export async function createRequest({ userId, adType, target, title = '', category = '', note = '' }) {
  if (!REQUEST_TYPES[adType]) throw new Error(`unknown ad type ${adType}`);
  const res = await run(
    `INSERT INTO requests (user_id, ad_type, target, title, category, note, status, created_at, updated_at)
     VALUES (:u, :t, :g, :ti, :c, :n, 'new', unixepoch(), unixepoch())`,
    { u: userId, t: adType, g: target, ti: title, c: category, n: note },
  );
  return getRequest(Number(res.lastInsertRowid));
}

export const getRequest = (id) => get('SELECT * FROM requests WHERE id = :id', { id });

export const userRequests = (userId, limit = 10) =>
  all('SELECT * FROM requests WHERE user_id = :u ORDER BY id DESC LIMIT :l', { u: userId, l: limit });

/** One page of requests in the given statuses (limit + 1 rows, to know if there is a next page). */
export const requestsByStatus = (statuses, { limit, offset }) =>
  all(
    `SELECT * FROM requests WHERE status IN (${statuses.map((_, i) => `:s${i}`).join(', ')}) ORDER BY id DESC LIMIT :l OFFSET :o`,
    { ...Object.fromEntries(statuses.map((s, i) => [`s${i}`, s])), l: limit + 1, o: offset },
  );

export async function countByStatus() {
  const rows = await all('SELECT status, COUNT(*) AS n FROM requests GROUP BY status', {});
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** Change the status; returns the updated row, or null if it did not exist. */
export async function setRequestStatus(id, status, adminId) {
  if (!REQUEST_STATUS[status]) throw new Error(`unknown status ${status}`);
  const res = await run('UPDATE requests SET status = :s, handled_by = :a, updated_at = unixepoch() WHERE id = :id', { s: status, a: adminId, id });
  return res.rowsAffected ? getRequest(id) : null;
}

/** Card of one request; `owner` (admin view) adds who sent it. */
export function requestCard(r, { owner = null, referrer = null } = {}) {
  const lines = [
    `📄 <b>درخواست #${faNum(r.id)}</b>`,
    '',
    `🏷 نوع تبلیغ: <b>${typeLabel(r.ad_type)}</b>`,
    `📢 کانال: ${esc(r.target)}${r.title && r.title.toLowerCase() !== String(r.target).replace(/^@/, '').toLowerCase() ? ` (${esc(r.title)})` : ''}`,
    r.category ? `🗂 دسته کانال: ${esc(r.category)}` : null,
    r.note ? `📝 توضیحات: ${esc(r.note)}` : null,
    owner ? `👤 درخواست‌دهنده: ${owner}` : null,
    referrer ? `🤝 معرف: ${referrer}` : null,
    `📌 وضعیت: ${REQUEST_STATUS[r.status] || esc(r.status)}`,
    `🕒 ثبت: ${faDate(Number(r.created_at))}`,
  ];
  return lines.filter((l) => l !== null).join('\n');
}
