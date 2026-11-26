// Double-entry ledger: the only code that moves money.
//
// The platform has no multi-statement transactions, so every money movement is
// ONE `INSERT ... SELECT ... UNION ALL ...` statement. SQLite runs a single
// statement atomically: either all legs are written or none. The balance checks
// sit in each leg's WHERE clause, inside that same statement, so two concurrent
// spends can never both pass. A repeated tx_key hits the unique index, which
// makes every operation idempotent (a double-tapped confirm posts once).

import { run, all, get, isUniqueError } from './db.js';

export class LedgerError extends Error {}
export class InsufficientFunds extends LedgerError {
  constructor() {
    super('موجودی کافی نیست');
  }
}
export class DuplicateTx extends LedgerError {
  constructor() {
    super('این تراکنش قبلاً ثبت شده');
  }
}

export const acct = {
  main: (tgId) => `u:${tgId}:main`,
  locked: (tgId) => `u:${tgId}:locked`,
  REVENUE: 'sys:revenue',
  CHARITY: 'sys:charity',
  ADJUST: 'sys:adjust',
  CHECKS: 'sys:checks',
  ext: (network) => `ext:${network}`,
};

// Accounts that mirror the outside world or admin corrections may go negative.
const mayGoNegative = (a) => a === acct.ADJUST || a.startsWith('ext:');

export function validateLegs(legs) {
  if (!Array.isArray(legs) || legs.length < 2) throw new LedgerError('هر تراکنش حداقل دو طرف دارد');
  const seen = new Set();
  let sum = 0;
  for (const leg of legs) {
    if (!Number.isSafeInteger(leg.amount) || leg.amount === 0) throw new LedgerError('مبلغ هر طرف باید عدد صحیح غیرصفر باشد');
    if (typeof leg.account !== 'string' || !leg.account) throw new LedgerError('حساب نامعتبر');
    if (seen.has(leg.account)) throw new LedgerError('یک حساب دو بار در یک تراکنش آمده');
    seen.add(leg.account);
    sum += leg.amount;
  }
  if (sum !== 0) throw new LedgerError('جمع تراکنش صفر نیست');
}

/** Move money between two accounts. */
export const transferLegs = (from, to, amount) => {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new LedgerError('مبلغ انتقال باید مثبت باشد');
  if (from === to) throw new LedgerError('مبدا و مقصد یکی است');
  return [
    { account: from, amount: -amount },
    { account: to, amount },
  ];
};

/** Atomically post a balanced transaction. Throws InsufficientFunds / DuplicateTx. */
export async function post({ key, kind, legs, memo = '', actor = null }) {
  validateLegs(legs);
  if (!key) throw new LedgerError('کلید تراکنش لازم است');
  const params = { k: key, kind, memo: String(memo).slice(0, 300), actor };
  const checks = [];
  legs.forEach((leg, i) => {
    params[`a${i}`] = leg.account;
    params[`m${i}`] = leg.amount;
    if (leg.amount < 0 && !mayGoNegative(leg.account)) {
      params[`d${i}`] = -leg.amount;
      checks.push(`(SELECT COALESCE(SUM(amount), 0) FROM ledger WHERE account = :a${i}) >= :d${i}`);
    }
  });
  const cond = checks.length ? checks.join(' AND ') : '1';
  const selects = legs.map(
    (_, i) => `SELECT :k, :a${i}, :m${i}, :kind, :memo, :actor, unixepoch() WHERE ${cond}`,
  );
  const q = `INSERT INTO ledger (tx_key, account, amount, kind, memo, actor, created_at) ${selects.join(' UNION ALL ')}`;
  let res;
  try {
    res = await run(q, params);
  } catch (e) {
    if (isUniqueError(e)) throw new DuplicateTx();
    throw e;
  }
  if (res.rowsAffected === 0) throw new InsufficientFunds();
  if (res.rowsAffected !== legs.length) throw new LedgerError('ثبت ناقص تراکنش'); // should be impossible
  return key;
}

export async function txExists(key) {
  return !!(await get('SELECT 1 AS x FROM ledger WHERE tx_key = :k LIMIT 1', { k: key }));
}

export async function balanceOf(account) {
  const row = await get('SELECT COALESCE(SUM(amount), 0) AS b FROM ledger WHERE account = :a', { a: account });
  return Number(row ? row.b : 0);
}

export async function balances(tgId) {
  const rows = await all(
    'SELECT account, COALESCE(SUM(amount), 0) AS b FROM ledger WHERE account IN (:m, :l) GROUP BY account',
    { m: acct.main(tgId), l: acct.locked(tgId) },
  );
  const out = { main: 0, locked: 0 };
  for (const r of rows) {
    if (r.account === acct.main(tgId)) out.main = Number(r.b);
    else out.locked = Number(r.b);
  }
  return out;
}

/** Latest movements of a user's spendable balance. */
export async function history(tgId, { limit = 8, offset = 0 } = {}) {
  return all(
    `SELECT id, tx_key, amount, kind, memo, created_at FROM ledger
     WHERE account = :a ORDER BY id DESC LIMIT :lim OFFSET :off`,
    { a: acct.main(tgId), lim: limit + 1, off: offset },
  );
}

/** Sum of a user's movements of one kind (e.g. total deposits), as a positive number. */
export async function sumKind(tgId, kind) {
  const row = await get('SELECT COALESCE(SUM(amount), 0) AS s FROM ledger WHERE account = :a AND kind = :k', {
    a: acct.main(tgId),
    k: kind,
  });
  return Number(row ? row.s : 0);
}

export const KIND_LABELS = {
  deposit: '💵 شارژ کیف پول',
  transfer: '💸 انتقال وجه',
  charity: '🕊 کمک به خیریه',
  adjust: '🛠 اصلاح توسط مدیریت',
  order_lock: '🔒 رزرو هزینه سفارش',
  order_refund: '↩️ بازگشت وجه سفارش',
  ref_commission: '🎁 پورسانت زیرمجموعه',
  check_issue: '🧾 صدور چک',
  check_redeem: '🧾 نقد کردن چک',
  check_cancel: '🧾 ابطال چک',
};
