// One open form per user: which step they are on and what they typed so far.

import { get, run, now, parseJson } from './db.js';
import { LIMITS } from './config.js';

export async function getSession(tgId) {
  const row = await get('SELECT state, data, updated_at FROM sessions WHERE tg_id = :id', { id: tgId });
  if (!row || !row.state) return { state: null, data: {} };
  if (now() - Number(row.updated_at) > LIMITS.sessionTtlSeconds) {
    await clearSession(tgId);
    return { state: null, data: {} };
  }
  return { state: row.state, data: parseJson(row.data, {}) };
}

export async function setSession(tgId, state, data = {}) {
  await run(
    `INSERT INTO sessions (tg_id, state, data, updated_at) VALUES (:id, :s, :d, unixepoch())
     ON CONFLICT(tg_id) DO UPDATE SET state = excluded.state, data = excluded.data, updated_at = excluded.updated_at`,
    { id: tgId, s: state, d: JSON.stringify(data) },
  );
}

export async function clearSession(tgId) {
  await run('UPDATE sessions SET state = NULL, data = :d, updated_at = unixepoch() WHERE tg_id = :id', {
    id: tgId,
    d: '{}',
  });
}
