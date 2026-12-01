// Users: registration on first contact, lookups, referrals, roles.

import { get, all, run, now } from './db.js';
import { ADMIN_IDS } from './config.js';

function shape(row) {
  if (!row) return null;
  return {
    tgId: Number(row.tg_id),
    username: row.username || null,
    firstName: row.first_name || '',
    referrerId: row.referrer_id === null || row.referrer_id === undefined ? null : Number(row.referrer_id),
    isBanned: !!Number(row.is_banned),
    isAdmin: !!Number(row.is_admin) || ADMIN_IDS.includes(Number(row.tg_id)),
    blocked: !!Number(row.blocked),
    source: row.source || null,
    createdAt: Number(row.created_at),
    lastSeenAt: Number(row.last_seen_at),
  };
}

const fullName = (from) => [from.first_name, from.last_name].filter(Boolean).join(' ').slice(0, 128);

/** Create the user on first contact. Returns { user, isNew }. */
export async function upsertUser(from) {
  const name = fullName(from);
  const username = from.username || null;
  const ins = await run(
    `INSERT INTO users (tg_id, username, first_name, created_at, last_seen_at)
     VALUES (:id, :u, :n, unixepoch(), unixepoch())
     ON CONFLICT(tg_id) DO NOTHING`,
    { id: from.id, u: username, n: name },
  );
  const isNew = ins.rowsAffected === 1;
  let user = shape(await get('SELECT * FROM users WHERE tg_id = :id', { id: from.id }));
  if (!isNew) {
    // Avoid a write on every message: only when the name changed, or every 10 minutes.
    const stale = now() - user.lastSeenAt > 600;
    if (stale || user.username !== username || user.firstName !== name || user.blocked) {
      await run('UPDATE users SET username = :u, first_name = :n, last_seen_at = unixepoch(), blocked = 0 WHERE tg_id = :id', {
        id: from.id,
        u: username,
        n: name,
      });
      user = { ...user, username, firstName: name, blocked: false };
    }
  }
  return { user, isNew };
}

export async function getUser(tgId) {
  return shape(await get('SELECT * FROM users WHERE tg_id = :id', { id: tgId }));
}

export async function findByUsername(username) {
  const u = String(username || '').replace(/^@/, '').toLowerCase();
  if (!u) return null;
  return shape(await get('SELECT * FROM users WHERE lower(username) = :u LIMIT 1', { u }));
}

/** Attach a referrer once, only for brand-new users, never to themselves. */
export async function setReferrer(user, referrerTgId) {
  if (user.referrerId !== null || referrerTgId === user.tgId) return false;
  const ref = await getUser(referrerTgId);
  if (!ref) return false;
  const res = await run('UPDATE users SET referrer_id = :r WHERE tg_id = :id AND referrer_id IS NULL', {
    r: referrerTgId,
    id: user.tgId,
  });
  if (res.rowsAffected === 1) user.referrerId = referrerTgId;
  return res.rowsAffected === 1;
}

export async function countReferrals(tgId) {
  const row = await get('SELECT COUNT(*) AS c FROM users WHERE referrer_id = :id', { id: tgId });
  return Number(row.c);
}

export async function adminIds() {
  const rows = await all('SELECT tg_id FROM users WHERE is_admin = 1', {});
  return [...new Set([...ADMIN_IDS, ...rows.map((r) => Number(r.tg_id))])];
}

export async function setFlag(tgId, flag, value) {
  if (!['is_banned', 'is_admin', 'blocked'].includes(flag)) throw new Error('bad flag');
  await run(`UPDATE users SET ${flag} = :v WHERE tg_id = :id`, { v: value ? 1 : 0, id: tgId });
}

export async function setSource(user, source) {
  const clean = String(source || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!clean || user.source) return false;
  const res = await run('UPDATE users SET source = :s WHERE tg_id = :id AND source IS NULL', { s: clean, id: user.tgId });
  if (res.rowsAffected === 1) user.source = clean;
  return res.rowsAffected === 1;
}

/** Make sure a user row exists (e.g. an admin added before they started the bot). Updates name/username if given. */
export async function ensureUser({ tgId, firstName = '', username = null }) {
  await run(
    `INSERT INTO users (tg_id, username, first_name, created_at, last_seen_at)
     VALUES (:id, :u, :n, unixepoch(), 0)
     ON CONFLICT(tg_id) DO UPDATE SET
       username = COALESCE(excluded.username, users.username),
       first_name = CASE WHEN excluded.first_name <> '' THEN excluded.first_name ELSE users.first_name END`,
    { id: tgId, u: username ? String(username).replace(/^@/, '') : null, n: String(firstName || '').slice(0, 128) },
  );
  return getUser(tgId);
}

export async function listAdmins() {
  const ids = await adminIds();
  const out = [];
  for (const id of ids) out.push((await getUser(id)) || { tgId: id, firstName: '', username: null, isAdmin: true });
  return out;
}

export const displayName =(u) => (u.username ? `@${u.username}` : u.firstName || String(u.tgId));
