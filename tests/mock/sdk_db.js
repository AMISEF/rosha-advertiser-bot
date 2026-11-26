// Minimal schema DSL compatible with tgcloud/schema.js, producing SQLite DDL for tests.

function column(type, name) {
  const col = { type, name, mods: [], kind: 'column' };
  const chain = {
    _col: col,
    primaryKey(opts = {}) {
      col.mods.push(opts.autoIncrement ? 'PRIMARY KEY AUTOINCREMENT' : 'PRIMARY KEY');
      return chain;
    },
    notNull() {
      col.mods.push('NOT NULL');
      return chain;
    },
    unique() {
      col.mods.push('UNIQUE');
      return chain;
    },
    default(v) {
      col.mods.push(`DEFAULT ${typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : typeof v === 'boolean' ? (v ? 1 : 0) : v}`);
      return chain;
    },
    deprecated() {
      col.deprecated = true;
      return chain;
    },
  };
  return chain;
}

export const integer = (name) => column('INTEGER', name);
export const text = (name) => column('TEXT', name);
export const real = (name) => column('REAL', name);
export const boolean = (name) => column('INTEGER', name);
export const json = (name) => column('TEXT', name);

function indexBuilder(unique, name) {
  return {
    on(...cols) {
      return { kind: 'index', unique, name, cols: cols.map((c) => c._col.name) };
    },
  };
}
export const index = (name) => indexBuilder(false, name);
export const uniqueIndex = (name) => indexBuilder(true, name);

export function table(name, columns, extras) {
  const t = { kind: 'table', name, columns, deprecatedTable: false };
  t.extras = extras ? extras(columns) : {};
  t.deprecated = () => {
    t.deprecatedTable = true;
    return t;
  };
  return t;
}

export function ddl(t) {
  if (t.deprecatedTable) return [];
  const cols = Object.values(t.columns).map((c) => `${c._col.name} ${c._col.type} ${c._col.mods.join(' ')}`.trim());
  const out = [`CREATE TABLE ${t.name} (${cols.join(', ')})`];
  for (const x of Object.values(t.extras)) {
    if (x.kind === 'index') out.push(`CREATE ${x.unique ? 'UNIQUE ' : ''}INDEX ${x.name} ON ${t.name} (${x.cols.join(', ')})`);
  }
  return out;
}

export const sql = (strings, ...values) => ({ strings, values });
