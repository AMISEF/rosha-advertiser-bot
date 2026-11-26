// Thin wrapper over the platform database: raw SQL with named parameters.
// The platform rejects parameters a query does not use, so `bind` keeps only
// the ones that appear in the SQL text. Booleans are stored as 0/1.

import { db } from 'sdk';

function bind(q, params) {
  const out = {};
  if (!params) return out;
  for (const [k, v] of Object.entries(params)) {
    if (!new RegExp(':' + k + '(?![A-Za-z0-9_])').test(q)) continue;
    out[':' + k] = v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v;
  }
  return out;
}

export const all = (q, p) => db.all(q, bind(q, p));
export const get = (q, p) => db.get(q, bind(q, p));
export const run = (q, p) => db.run(q, bind(q, p));

export const isUniqueError = (e) => /UNIQUE constraint failed/i.test(String(e && e.message));

export const now = () => Math.floor(Date.now() / 1000);

export function parseJson(s, fallback) {
  if (s === null || s === undefined || s === '') return fallback;
  try {
    return JSON.parse(s);
  } catch {
    return fallback;
  }
}
