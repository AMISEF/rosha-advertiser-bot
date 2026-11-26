// Local stand-in for the platform `sdk`, for tests only (never deployed).
// db: node:sqlite in memory, with the platform's strict named-parameter rules.
// api: records calls; getMe/getChat answer from fixtures.

import { DatabaseSync } from 'node:sqlite';

export class BotApiError extends Error {
  constructor(method, code, description) {
    super(`${method}: ${description}`);
    this.method = method;
    this.code = code;
    this.description = description;
    this.parameters = {};
  }
}
export class EndpointError extends Error {}
export class InputFile {}

export const sqlite = new DatabaseSync(':memory:');

function check(q, params) {
  const bare = q.replace(/'[^']*'/g, "''");
  const used = new Set([...bare.matchAll(/:([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]));
  for (const k of Object.keys(params || {})) {
    if (!k.startsWith(':')) throw new Error(`Unknown named argument: ${k}`);
    if (!used.has(k.slice(1))) throw new Error(`Unknown named argument: ${k.slice(1)}`);
  }
  for (const u of used) if (!(':' + u in (params || {}))) throw new Error(`Missing named argument: ${u}`);
  if (/;\s*\S/.test(q.replace(/'[^']*'/g, ''))) throw new Error('Failed to prepare query [23] not authorized');
}

function wrapError(e) {
  const err = new Error(`Sqlite query failed ${e.message}`);
  err.cause = e;
  return err;
}

export const db = {
  async run(q, params = {}) {
    check(q, params);
    try {
      const st = sqlite.prepare(q);
      if (/\bRETURNING\b/i.test(q)) {
        const rows = st.all(params);
        return { rowsAffected: rows.length, lastInsertRowid: 0, rows };
      }
      const r = st.run(params);
      return { rowsAffected: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid), rows: [] };
    } catch (e) {
      throw wrapError(e);
    }
  },
  async all(q, params = {}) {
    check(q, params);
    try {
      return sqlite.prepare(q).all(params).map((r) => ({ ...r }));
    } catch (e) {
      throw wrapError(e);
    }
  },
  async get(q, params = {}) {
    check(q, params);
    try {
      const r = sqlite.prepare(q).get(params);
      return r ? { ...r } : null;
    } catch (e) {
      throw wrapError(e);
    }
  },
};

export const apiCalls = [];
export const fixtures = {
  me: { id: 9197665535, is_bot: true, first_name: 'Rosha', username: 'RoshaAgencybot' },
  chats: {
    '@goodchannel': { id: -1001234567890, type: 'channel', title: 'Good Channel', username: 'GoodChannel' },
  },
};

export const api = new Proxy(
  {},
  {
    get(_, method) {
      return async (params = {}) => {
        apiCalls.push({ method, ...params });
        if (method === 'getMe') return fixtures.me;
        if (method === 'getChat') {
          const chat = fixtures.chats[String(params.chat_id).toLowerCase()];
          if (!chat) throw new BotApiError(method, 400, 'Bad Request: chat not found');
          return chat;
        }
        return true;
      };
    },
  },
);

export const fetch = async () => {
  throw new Error('fetch is not mocked');
};
