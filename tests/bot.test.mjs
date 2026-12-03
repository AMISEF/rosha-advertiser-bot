// End-to-end tests of the bot through its real handlers, against the local mock sdk.
// Run: npm test

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sqlite, fixtures, apiCalls } from './mock/sdk.js';
import { ddl } from './mock/sdk_db.js';
import * as schema from '../tgcloud/schema.js';
import onMessage from '../tgcloud/handlers/message.js';
import onCallback from '../tgcloud/handlers/callback_query.js';
import onChatMember from '../tgcloud/handlers/my_chat_member.js';
import { parseUsdt, formatUsdt, percentOf, orderTotal, MoneyError } from '../tgcloud/lib/money.js';
import { normalize, parseInteger, faNum } from '../tgcloud/lib/digits.js';
import * as R from '../tgcloud/lib/registry.js';
import { parseTarget } from '../tgcloud/lib/targets.js';
import { toJalali, slotBounds, tehranUnix, dayLabel, upcomingDays, jalaliDate } from '../tgcloud/lib/time.js';
import { chargeTotal } from '../tgcloud/lib/orders.js';
import { post, transferLegs, acct, InsufficientFunds, DuplicateTx, LedgerError, validateLegs } from '../tgcloud/lib/ledger.js';

for (const t of Object.values(schema)) for (const q of ddl(t)) sqlite.exec(q);

const CTX = { test: true };
const OWNER = { id: 814256165, first_name: 'AMISEF', username: 'Alferd_NobeL' };
const A = { id: 900000000001, first_name: 'Ali', username: 'ali_test' };
const B = { id: 900000000002, first_name: 'Bahar', username: 'bahar_test' };
const C = { id: 900000000003, first_name: 'Cyrus' };
const F = { id: 900000000006, first_name: 'Farid', username: 'farid_test' };

let mid = 1;
async function say(from, text, extra = {}) {
  const out = await onMessage({ message_id: mid++, from, chat: { id: from.id, type: 'private' }, date: 0, text, ...extra }, CTX);
  return out || [];
}
async function tap(from, data) {
  const out = await onCallback({ id: String(mid++), from, data, message: { message_id: mid++, chat: { id: from.id, type: 'private' } } }, CTX);
  return out || [];
}
const texts = (out) => out.map((o) => o.text || '').join('\n---\n');
const toasts = (out) => out.filter((o) => o.method === 'answerCallbackQuery').map((o) => o.text).join(' | ');
const has = (out, s) => assert.ok(texts(out).includes(s) || toasts(out).includes(s), `expected "${s}" in:\n${texts(out)}\n[toasts] ${toasts(out)}`);
const q1 = (sql, p = {}) => sqlite.prepare(sql).get(p);
const bal = (acc) => Number(q1('SELECT COALESCE(SUM(amount),0) AS b FROM ledger WHERE account = :a', { ':a': acc }).b);

function invariants() {
  assert.equal(Number(q1('SELECT COALESCE(SUM(amount),0) AS s FROM ledger').s), 0, 'ledger must sum to zero');
  const neg = sqlite.prepare("SELECT account, SUM(amount) AS b FROM ledger WHERE account NOT LIKE 'ext:%' AND account <> 'sys:adjust' GROUP BY account HAVING b < 0").all();
  assert.deepEqual(neg, [], 'no protected account may go negative');
  const badTx = sqlite.prepare('SELECT tx_key FROM ledger GROUP BY tx_key HAVING SUM(amount) <> 0').all();
  assert.deepEqual(badTx, [], 'each transaction must balance');
}

// ------------------------------------------------------------------ pure logic

test('money parsing and formatting', () => {
  assert.equal(parseUsdt('1'), 1_000_000);
  assert.equal(parseUsdt('0.015'), 15_000);
  assert.equal(parseUsdt('۲٫۵'), 2_500_000);
  assert.equal(parseUsdt('12.5 USDT'), 12_500_000);
  assert.equal(parseUsdt('0,5'), 500_000);
  assert.equal(parseUsdt('1,000'), 1_000_000_000);
  assert.equal(parseUsdt('0.000001'), 1);
  assert.equal(parseUsdt('-3', { allowNegative: true }), -3_000_000);
  for (const bad of ['0.0000001', '-1', 'abc', '', '.', '1.2.3', '9999999999']) assert.throws(() => parseUsdt(bad), MoneyError, bad);
  assert.throws(() => parseUsdt('0', { allowZero: false }), MoneyError);
  assert.equal(formatUsdt(12_500_000), '12.50 USDT');
  assert.equal(formatUsdt(15_000), '0.015 USDT');
  assert.equal(formatUsdt(1_234_567_000_000), '1,234,567.00 USDT');
  assert.equal(formatUsdt(-1), '-0.000001 USDT');
  assert.equal(formatUsdt(0, { unit: false }), '0.00');
  assert.equal(percentOf(1_000_000, '60'), 600_000);
  assert.equal(percentOf(15_000, '33.3'), 4_995);
  assert.equal(percentOf(1, '50'), 0);
  assert.equal(percentOf(10_000_000, '0'), 0);
  assert.equal(orderTotal(10_000, 1000, 1), 10_000_000);
  assert.equal(orderTotal(500_000, 1500, 1000), 750_000);
  assert.equal(orderTotal(1, 1, 1000), 1); // rounds up
});

test('digits', () => {
  assert.equal(normalize('۱۲۳٫۵'), '123.5');
  assert.equal(parseInteger('۱۲۳۴۵۶۷۸۹'), 123456789);
  assert.equal(parseInteger(' ٤٢ '), 42);
  assert.throws(() => parseInteger('abc'));
  assert.throws(() => parseInteger('2.5'));
  assert.equal(faNum(12345), '۱۲٬۳۴۵');
});

test('settings registry', () => {
  const d = (k) => R.getDef(k);
  assert.equal(R.parseValue(d('guarantee.enabled'), 'روشن'), true);
  assert.equal(R.parseValue(d('guarantee.enabled'), 'خاموش'), false);
  assert.equal(R.parseValue(d('order.min_qty'), '۷'), 7);
  assert.equal(R.parseValue(d('price.per_unit'), '0.02'), 20_000);
  assert.equal(R.parseValue(d('referral.percent'), '12.5'), '12.5');
  assert.equal(R.parseValue(d('referral.percent'), '۱۰٪'), '10');
  assert.deepEqual(R.parseValue(d('ads.banned_categories'), 'قمار, فیشینگ, قمار'), ['قمار', 'فیشینگ']);
  assert.deepEqual(R.parseValue(d('ads.banned_categories'), 'خالی'), []);
  assert.equal(R.parseValue(d('bot_start.verify_method'), 'توکن'), 'token');
  assert.equal(R.parseValue(d('support.username'), '@Rosha_Support'), 'Rosha_Support');
  assert.equal(R.parseValue(d('deposit.address.tron'), 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'), 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
  for (const [k, raw] of [
    ['guarantee.enabled', 'شاید'], ['order.min_qty', '-1'], ['order.min_qty', '2.5'], ['referral.percent', '120'],
    ['bot_start.verify_method', 'ایمیل'], ['targeting.media_types', 'website'], ['support.username', 'a b'],
    ['deposit.address.tron', '0x1234'], ['deposit.address.bep20', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'],
  ]) assert.throws(() => R.parseValue(d(k), raw), R.SettingError, `${k}=${raw}`);
  const price = d('price.per_unit');
  assert.deepEqual(R.resolve(price), [0, 'default']);
  assert.deepEqual(R.resolve(price, { g: 5 }), [5, 'g']);
  assert.deepEqual(R.resolve(price, { g: 5, t: 7 }), [7, 't']);
  assert.deepEqual(R.resolve(price, { g: 5, t: 7, c: 9 }), [9, 'c']);
  assert.deepEqual(R.resolve(d('deposit.min.tron'), { g: 3, c: 1 }), [3, 'g']); // global-only ignores lower layers
  const memberKeys = R.keysForScope(R.ADTYPE, 'member').map((x) => x.key);
  assert.ok(memberKeys.includes('guarantee.enabled') && !memberKeys.includes('timed_post.hours') && !memberKeys.includes('deposit.min.tron'));
  for (const def of R.REGISTRY) assert.ok(`a:ed:c:999999999:${R.indexOfKey(def.key)}`.length <= 64);
  // Update 2 setting types.
  assert.deepEqual(R.parseValue(d('view.price'), 'a=1.5, B=1، C=۰٫۶'), { A: 1_500_000, B: 1_000_000, C: 600_000 });
  assert.deepEqual(R.parseValue(d('view.price'), 'خالی'), {});
  assert.equal(R.parseValue(d('daily.time.day'), '۹:۰۵'), '09:05');
  for (const [k, raw] of [['view.price', 'D=1'], ['view.price', 'A1'], ['daily.time.day', '25:00'], ['daily.time.day', '14']]) {
    assert.throws(() => R.parseValue(d(k), raw), R.SettingError, `${k}=${raw}`);
  }
  assert.equal(R.formatValue(d('view.price'), { A: 1_500_000 }), 'A=1.50');
  assert.ok(R.isUnset(d('view.price'), {}));
  assert.ok(!R.keysForScope(R.GLOBAL).some((x) => x.key.startsWith('bot_start') || x.key.startsWith('timed_post')), 'removed types hidden');
  assert.ok(!('bot_start' in R.AD_TYPES) && !('timed_post' in R.AD_TYPES));
  assert.ok(R.keysForScope(R.ADTYPE, 'uploader').some((x) => x.key === 'guarantee.days'));
  assert.ok(!R.keysForScope(R.ADTYPE, 'view').some((x) => x.key === 'price.per_unit'));
});

test('tehran time, jalali dates, slots, charge totals', () => {
  assert.deepEqual(toJalali(2026, 12, 3), [1405, 9, 12]);
  assert.deepEqual(toJalali(2025, 3, 21), [1404, 1, 1]);
  const t = tehranUnix('2026-12-03', '14:00');
  assert.equal(t, Date.UTC(2026, 11, 3, 10, 30) / 1000);
  assert.equal(jalaliDate(t, { withTime: true }), '۱۲ آذر ۱۴۰۵، ۱۴:۰۰');
  assert.equal(dayLabel('2026-12-03'), 'پنج‌شنبه ۱۲ آذر');
  const times = { day: '14:00', prenight: '21:00', night: '00:00', night_end: '09:00' };
  assert.deepEqual(slotBounds('day', '2026-12-03', times), [t, t + 86400]);
  const [ns, ne] = slotBounds('night', '2026-12-03', times);
  assert.equal(ne - ns, 9 * 3600);
  const [ps, pe] = slotBounds('night', '2026-12-03', { ...times, night: '23:00', night_end: '08:00' });
  assert.equal(pe - ps, 9 * 3600);
  assert.deepEqual(upcomingDays(3, Date.UTC(2026, 11, 3, 21, 0) / 1000), ['2026-12-04', '2026-12-05', '2026-12-06']); // 00:30 Tehran
  const view = { quantity: 1500, unit_price: 500_000, per: 1000, budget: 750_000 };
  assert.equal(chargeTotal(view, 1000), 500_000);
  assert.equal(chargeTotal(view, 9999), 750_000);
  assert.equal(chargeTotal({ quantity: 3, unit_price: 1, per: 1000, budget: 1 }, 1), 1);
});

test('target parsing', () => {
  assert.deepEqual(parseTarget('@mychannel', 'channel'), { ok: true, value: '@mychannel', username: 'mychannel' });
  assert.equal(parseTarget('https://t.me/mychannel', 'channel').value, '@mychannel');
  assert.equal(parseTarget('t.me/+AbCdEf12', 'channel').value, 'https://t.me/+AbCdEf12');
  assert.equal(parseTarget('https://t.me/mychannel/125', 'post').value, 'https://t.me/mychannel/125');
  assert.equal(parseTarget('t.me/c/123456/78', 'post').value, 'https://t.me/c/123456/78');
  assert.equal(parseTarget('@my_shop_bot', 'bot').value, '@my_shop_bot');
  assert.equal(parseTarget('@mychannel', 'bot').ok, false);
  assert.equal(parseTarget('@mychannel', 'post').ok, false);
  assert.equal(parseTarget('hello world', 'channel').ok, false);
  assert.equal(parseTarget('example.com/x', 'any').value, 'https://example.com/x');
});

test('ledger posts atomically and idempotently', async () => {
  assert.throws(() => validateLegs([{ account: 'a', amount: 5 }]), LedgerError);
  assert.throws(() => validateLegs([{ account: 'a', amount: -5 }, { account: 'b', amount: 4 }]), LedgerError);
  assert.throws(() => validateLegs([{ account: 'a', amount: -5 }, { account: 'a', amount: 5 }]), LedgerError);
  assert.throws(() => transferLegs('a', 'a', 5), LedgerError);
  assert.throws(() => transferLegs('a', 'b', 0), LedgerError);
  await post({ key: 't:seed', kind: 'adjust', legs: transferLegs(acct.ADJUST, 'u:1:main', 100) });
  await assert.rejects(post({ key: 't:over', kind: 'transfer', legs: transferLegs('u:1:main', 'u:2:main', 101) }), InsufficientFunds);
  await post({ key: 't:ok', kind: 'transfer', legs: transferLegs('u:1:main', 'u:2:main', 60) });
  await assert.rejects(post({ key: 't:ok', kind: 'transfer', legs: transferLegs('u:1:main', 'u:2:main', 10) }), DuplicateTx);
  await assert.rejects(post({ key: 't:over2', kind: 'transfer', legs: transferLegs('u:1:main', 'u:2:main', 41) }), InsufficientFunds);
  assert.equal(bal('u:1:main'), 40);
  assert.equal(bal('u:2:main'), 60);
  invariants();
  sqlite.exec("DELETE FROM ledger WHERE account IN ('u:1:main','u:2:main','sys:adjust')");
});

// ------------------------------------------------------------------ bot flows

test('start, registration, referral, menu', async () => {
  let out = await say(A, '/start');
  has(out, 'خوش اومدی');
  const reply = out[0].reply_markup;
  assert.ok(reply.keyboard.flat().some((b) => b.text === '🚀 ثبت سفارش جدید'));
  assert.ok(!reply.keyboard.flat().some((b) => b.text === '🛠 پنل مدیریت'), 'normal user has no admin button');
  const row = q1('SELECT * FROM users WHERE tg_id = :id', { ':id': A.id });
  assert.equal(row.first_name, 'Ali');
  assert.equal(row.username, 'ali_test');

  out = await say(B, `/start ref_${A.id}`);
  assert.equal(Number(q1('SELECT referrer_id AS r FROM users WHERE tg_id = :id', { ':id': B.id }).r), A.id);
  // A referral link opened by an existing user changes nothing; self-referral ignored.
  await say(B, `/start ref_${C.id}`);
  assert.equal(Number(q1('SELECT referrer_id AS r FROM users WHERE tg_id = :id', { ':id': B.id }).r), A.id);
  await say(C, `/start ref_${C.id}`);
  assert.equal(q1('SELECT referrer_id AS r FROM users WHERE tg_id = :id', { ':id': C.id }).r, null);

  // Username change is saved.
  await say({ ...A, username: 'ali_new' }, '/id');
  assert.equal(q1('SELECT username FROM users WHERE tg_id = :id', { ':id': A.id }).username, 'ali_new');
  await say(A, '/id');

  out = await say(OWNER, '/start');
  assert.ok(out[0].reply_markup.keyboard.flat().some((b) => b.text === '🛠 پنل مدیریت'), 'owner sees admin button');

  for (const btnText of ['👛 کیف پول', '📋 سفارش‌های من', '📊 گزارش‌ها', '💲 تعرفه‌ها', '👥 زیرمجموعه‌گیری', '📢 کانال‌های من', '🧑‍🏫 راهنما', '💬 پشتیبانی']) {
    out = await say(A, btnText);
    assert.ok(out.length >= 1, `menu "${btnText}" replied`);
  }
  has(await say(A, '👥 زیرمجموعه‌گیری'), `start=ref_${A.id}`);
  has(await say(A, '💬 پشتیبانی'), 'به‌زودی');
  has(await say(A, 'blah blah'), 'متوجه نشدم');
  has(await say(A, '/whatever'), 'نمی‌شناسم');
  has(await say(A, '/admin'), 'فقط برای مدیران');
  has(await tap(A, 'a:home'), 'دسترسی ندارید');
  has(await say(A, '/balance'), '0.00 USDT');
});

test('admin configures settings', async () => {
  let out = await say(OWNER, '/admin');
  has(out, 'پنل مدیریت');
  has(out, 'مالک ربات');
  out = await tap(OWNER, 'a:sc:g:-');
  has(out, 'تنظیمات کل');
  has(out, '⚠️');

  const set = async (scope, sid, key, value) => {
    await tap(OWNER, `a:ed:${scope}:${sid}:${R.indexOfKey(key)}`);
    return say(OWNER, value);
  };
  has(await set('g', '-', 'deposit.address.tron', 'not-an-address'), 'معتبر نیست');
  await say(OWNER, '✖️ انصراف');
  has(await set('g', '-', 'deposit.address.tron', 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'), 'ذخیره شد');
  has(await set('g', '-', 'deposit.min.tron', '5'), 'ذخیره شد');
  has(await set('g', '-', 'support.username', '@rosha_support'), 'ذخیره شد');
  has(await set('g', '-', 'referral.percent', '10'), 'ذخیره شد');
  has(await set('g', '-', 'price.per_unit', '0.005'), 'ذخیره شد');
  has(await set('t', 'member', 'price.per_unit', '0.01'), 'ذخیره شد');
  has(await set('t', 'member', 'order.min_qty', '100'), 'ذخیره شد');
  has(await set('t', 'member', 'order.max_qty', '100000'), 'ذخیره شد');
  has(await set('t', 'view', 'price.per_unit', '0.5'), 'کاربرد ندارد'); // views are priced per grade, not per unit
  await say(OWNER, '✖️ انصراف');
  has(await set('g', '-', 'view.price', 'A=1.5, B=1, C=0.5'), 'ذخیره شد');
  has(await set('g', '-', 'daily.price.day', 'A=5, B=3, C=2'), 'ذخیره شد');
  has(await set('g', '-', 'proxy.price', '0.2'), 'ذخیره شد');
  has(await set('g', '-', 'tg_ads.min_budget', '50'), 'ذخیره شد');
  has(await set('g', '-', 'daily.time.day', '۱۵:۳۰'), 'ذخیره شد');
  out = await tap(OWNER, `a:k:t:member:${R.indexOfKey('price.per_unit')}`);
  has(out, '0.01 USDT');
  has(out, 'نوع تبلیغ');
  // Bool toggle and clear.
  const bep = R.indexOfKey('network.bep20.enabled');
  has(await tap(OWNER, `a:tg:g:-:${bep}`), 'خاموش شد');
  has(await tap(OWNER, `a:cl:g:-:${bep}`), 'حذف شد');
  // Global-only key refused at ad type scope.
  out = await tap(OWNER, `a:k:t:member:${R.indexOfKey('deposit.min.tron')}`);
  has(out, 'وجود ندارد');
  const audits = Number(q1('SELECT COUNT(*) AS n FROM audit_log WHERE actor = :a', { ':a': OWNER.id }).n);
  assert.ok(audits >= 10, 'setting changes are audited');
  has(await say(A, '💬 پشتیبانی'), '@rosha_support');
  has(await say(A, '💲 تعرفه‌ها'), '0.01 USDT');
});

test('deposit request and admin approval', async () => {
  let out = await tap(A, 'd:new');
  assert.ok(JSON.stringify(out).includes('d:n:tron'), 'tron offered');
  assert.ok(!JSON.stringify(out).includes('d:n:bep20'), 'bep20 hidden without address');
  out = await tap(A, 'd:n:tron');
  has(out, 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE');
  has(await say(A, '2'), 'حداقل واریز');
  has(await say(A, 'abc'), 'معتبر نیست');
  has(await say(A, '50'), 'TXID');
  has(await say(A, 'not-a-hash'), 'معتبر نیست');
  const txid = 'a'.repeat(64);
  out = await say(A, txid);
  has(out, 'درخواست واریز ثبت شد');
  const notifyAdmin = out.find((o) => o.chat_id === OWNER.id);
  assert.ok(notifyAdmin, 'admin notified');
  assert.ok(JSON.stringify(notifyAdmin.reply_markup).includes('a:da:1'));
  // Same TXID again is refused.
  await tap(A, 'd:n:tron');
  await say(A, '50');
  has(await say(A, txid.toUpperCase()), 'قبلاً ثبت شده');
  await say(A, '/cancel');

  has(await tap(A, 'a:da:1'), 'دسترسی ندارید');
  out = await tap(OWNER, 'a:da:1');
  has(out, 'شارژ شد');
  assert.ok(out.some((o) => o.chat_id === A.id && /کیف پول شما شارژ شد/.test(o.text)), 'user notified');
  assert.equal(bal(acct.main(A.id)), 50_000_000);
  has(await tap(OWNER, 'a:da:1'), 'قبلاً بررسی شده'); // no double credit
  has(await tap(OWNER, 'a:dr:1'), 'قبلاً بررسی شده');
  assert.equal(bal(acct.main(A.id)), 50_000_000);

  // B deposits 20, C deposits and gets rejected.
  await tap(B, 'd:n:tron');
  await say(B, '20');
  await say(B, 'b'.repeat(64));
  await tap(OWNER, 'a:da:2');
  await tap(C, 'd:n:tron');
  await say(C, '10');
  await say(C, 'c'.repeat(64));
  await tap(OWNER, 'a:dr:3');
  out = await say(OWNER, 'تراکنش پیدا نشد');
  has(out, 'رد شد');
  assert.ok(out.some((o) => o.chat_id === C.id && /تراکنش پیدا نشد/.test(o.text)), 'user got rejection reason');
  assert.equal(bal(acct.main(C.id)), 0);
  has(await tap(A, 'd:list'), '#۱');

  // Approve deposit with a different actual amount.
  await tap(C, 'd:n:tron');
  await say(C, '10');
  await say(C, 'd'.repeat(64));
  await tap(OWNER, 'a:dam:4');
  out = await say(OWNER, '5');
  has(out, 'تایید شد');
  assert.equal(bal(acct.main(C.id)), 5_000_000);
  // Restore C's balance back to 0 so subsequent tests have unchanged starting balances.
  await tap(OWNER, 'a:uj:' + C.id);
  await say(OWNER, '-5');
  await say(OWNER, 'test cleanup');
  await tap(OWNER, 'a:ujok');
  invariants();
});

test('order: create, pay, approve, progress, complete, referral commission', async () => {
  let out = await say(B, '🚀 ثبت سفارش جدید');
  assert.ok(JSON.stringify(out).includes('👥 ممبری'));
  has(await tap(B, 'o:t:views'), 'کدام سرویس');
  has(await tap(B, 'o:t:proxy'), 'یوزرنیم کانال عمومی');
  has(await tap(B, 'o:t:uploader'), 'یوزرنیم کانال'); // global floor 0.005 is inherited by uploader
  out = await tap(B, 'o:t:member');
  has(out, 'یوزرنیم کانال');
  has(await say(B, 'hello world'), 'فاصله');
  out = await say(B, '@goodchannel');
  has(out, 'چند عضو');
  has(await say(B, '50'), 'حداقل تعداد');
  has(await say(B, '200000'), 'حداکثر تعداد');
  has(await say(B, 'abc'), 'به عدد');
  out = await tap(B, 'o:q:1000');
  has(out, 'کف قیمت');
  has(await say(B, '0.001'), 'کمتر از');
  out = await tap(B, 'o:bp');
  has(out, 'توضیحات');
  out = await tap(B, 'o:skip');
  has(out, 'پیش‌فاکتور');
  has(out, '10.00 USDT');
  out = await tap(B, 'o:ok');
  has(out, 'سفارش شما ثبت شد');
  assert.ok(out.some((o) => o.chat_id === OWNER.id && /سفارش جدید/.test(o.text)), 'admin notified');
  has(await tap(B, 'o:ok'), 'منقضی'); // double tap
  assert.equal(bal(acct.main(B.id)), 10_000_000);
  assert.equal(bal(acct.locked(B.id)), 10_000_000);

  out = await tap(B, 'o:list:0');
  has(out, 'در انتظار تایید');
  out = await tap(B, 'o:v:1');
  assert.ok(JSON.stringify(out).includes('o:x:1'), 'pending order can be canceled');
  has(await tap(A, 'o:v:1'), 'پیدا نشد'); // other users cannot see it

  out = await tap(OWNER, 'a:po:0');
  has(out, '#۱');
  out = await tap(OWNER, 'a:oa:1');
  has(out, 'در حال اجرا');
  assert.ok(out.some((o) => o.chat_id === B.id && /تایید شد/.test(o.text)));
  has(await tap(OWNER, 'a:oa:1'), 'دیگر در انتظار نیست');

  await tap(OWNER, 'a:op:1');
  out = await say(OWNER, '500');
  has(out, 'ثبت شد');
  has(await tap(B, 'o:v:1'), '۵۰٪');
  assert.equal(bal(acct.REVENUE), 5_000_000, 'delivered members are charged as they come');
  assert.equal(Number(q1('SELECT charged FROM campaigns WHERE id = 1').charged), 5_000_000);
  await tap(OWNER, 'a:op:1');
  has(await say(OWNER, '400'), 'کمتر از مقدار قبلی');
  await say(OWNER, '✖️ انصراف');

  out = await tap(OWNER, 'a:od:1');
  has(out, 'تکمیل شده');
  has(await tap(B, 'o:x:1'), 'قابل لغو نیست');
  assert.ok(out.some((o) => o.chat_id === A.id && /پورسانت/.test(o.text)), 'referrer notified');
  assert.equal(bal(acct.locked(B.id)), 0);
  assert.equal(bal(acct.main(A.id)), 51_000_000); // 50 + 10% of 10
  assert.equal(bal(acct.REVENUE), 9_000_000);
  has(await tap(OWNER, 'a:od:1'), 'فقط سفارش در حال اجرا');
  assert.equal(bal(acct.main(A.id)), 51_000_000); // no double commission
  invariants();
});

test('order: insufficient funds, cancel with refund, admin reject, reorder, view type', async () => {
  // C has 0: invoice shows the shortfall and a top-up button, never pays.
  await tap(C, 'o:new');
  await tap(C, 'o:t:member');
  await say(C, 'https://t.me/somechannel');
  await say(C, '100');
  await say(C, '0.01');
  let out = await say(C, 'لطفاً سریع شروع شود');
  has(out, 'موجودی کافی نیست');
  assert.ok(!JSON.stringify(out).includes('"o:ok"'));
  await say(C, '/cancel');

  // B orders 500 (5 USDT) then cancels it.
  await tap(B, 'o:new');
  await tap(B, 'o:t:member');
  await say(B, '@goodchannel');
  await tap(B, 'o:q:500');
  await tap(B, 'o:bp');
  await tap(B, 'o:skip');
  await tap(B, 'o:ok');
  assert.equal(bal(acct.main(B.id)), 5_000_000);
  out = await tap(B, 'o:x:2');
  has(out, 'مطمئن هستید');
  out = await tap(B, 'o:xy:2');
  has(out, 'لغو شد');
  assert.equal(bal(acct.main(B.id)), 10_000_000);
  has(await tap(B, 'o:xy:2'), 'دیگر قابل لغو نیست');
  assert.equal(bal(acct.main(B.id)), 10_000_000);

  // Reorder from a finished order, then admin rejects with a reason.
  out = await tap(B, 'o:re:1');
  has(out, '@goodchannel');
  await tap(B, 'o:q:100');
  await tap(B, 'o:bp');
  await say(B, 'note for admin');
  await tap(B, 'o:ok');
  assert.equal(bal(acct.main(B.id)), 9_000_000);
  await tap(OWNER, 'a:or:3');
  out = await say(OWNER, 'کانال با قوانین مطابقت ندارد');
  has(out, 'وجه برگشت');
  assert.ok(out.some((o) => o.chat_id === B.id && /کانال با قوانین مطابقت ندارد/.test(o.text)));
  assert.equal(bal(acct.main(B.id)), 10_000_000);

  // F is funded directly so these orders leave A and B balances alone.
  await say(F, '/start');
  await post({ key: 'fund:F', kind: 'adjust', legs: transferLegs(acct.ADJUST, acct.main(F.id), 100_000_000) });
  // View order: grade C (0.5 per 1000), 1500 views = 0.75, post sent directly (copy mode).
  await tap(F, 'o:new');
  await tap(F, 'o:t:views');
  out = await tap(F, 'o:t:view');
  has(out, 'گرید A');
  has(out, 'خبری');
  has(await tap(F, 'o:g:D'), 'قیمت‌گذاری نشده');
  await tap(F, 'o:g:C');
  has(await say(F, '1500'), 'پست تبلیغ');
  has(await say(F, '', { text: undefined, sticker: { file_id: 's' } }), 'قابل ثبت نیست');
  out = await say(F, 'بهترین فروشگاه آنلاین');
  has(out, '0.75 USDT');
  has(out, 'انتشار جداگانه');
  out = await tap(F, 'o:ok');
  has(out, 'سفارش شما ثبت شد');
  assert.ok(out.some((o) => o.method === 'copyMessage' && o.chat_id === OWNER.id), 'admins get a copy of the post');
  const viewId = Number(q1("SELECT MAX(id) AS id FROM campaigns WHERE ad_type = 'view'").id);
  const vo = q1('SELECT * FROM campaigns WHERE id = ?', viewId);
  assert.equal(vo.grade, 'C');
  assert.equal(Number(vo.budget), 750_000);
  assert.equal(JSON.parse(vo.meta).post.mode, 'copy');
  // Admin approves, records 1000 views (0.50 charged), then ends early: 0.25 back.
  await tap(OWNER, `a:oa:${viewId}`);
  await tap(OWNER, `a:op:${viewId}`);
  await say(OWNER, '1000');
  const aMain = bal(acct.main(F.id));
  has(await tap(F, `o:x:${viewId}`), 'قابل لغو نیست'); // running views cannot be canceled by the user
  out = await tap(OWNER, `a:ocl:${viewId}`);
  assert.ok(out.some((o) => o.chat_id === F.id && /0\.25 USDT/.test(o.text)), 'advertiser told about the refund');
  assert.equal(bal(acct.main(F.id)), aMain + 250_000);

  // Forwarded from a public channel: choose forward mode.
  await tap(F, 'o:new');
  await tap(F, 'o:t:view');
  await tap(F, 'o:g:A');
  await say(F, '1000');
  out = await say(F, 'promo', { forward_origin: { type: 'channel', chat: { id: -1001, username: 'goodchannel', type: 'channel' }, message_id: 77 } });
  has(out, 'نحوه انتشار');
  out = await tap(F, 'o:m:forward');
  has(out, 'فوروارد از کانال');
  has(out, '1.50 USDT');
  await say(F, '/cancel');
  invariants();
});

test('daily post, proxy and telegram ads orders', async () => {
  // Daily post: slot -> date -> grade -> channels -> post.
  await tap(F, 'o:new');
  await tap(F, 'o:t:views');
  let out = await tap(F, 'o:t:daily');
  assert.ok(JSON.stringify(out).includes('15:30'), 'slot time on the button');
  out = await tap(F, 'o:sl:day');
  const dates = JSON.stringify(out).match(/o:dt:(\d{4}-\d{2}-\d{2})/g);
  assert.ok(dates && dates.length >= 6, 'upcoming days offered');
  const date = dates[1].slice(5);
  out = await tap(F, `o:dt:${date}`);
  has(out, 'هر کانال');
  await tap(F, 'o:g:B');
  has(await say(F, '2'), 'پست تبلیغ');
  out = await say(F, 'تخفیف ویژه');
  has(out, '6.00 USDT');
  has(out, '۱۵:۳۰');
  out = await tap(F, 'o:ok');
  const dId = Number(q1("SELECT MAX(id) AS id FROM campaigns WHERE ad_type = 'daily'").id);
  const d = q1('SELECT * FROM campaigns WHERE id = ?', dId);
  assert.equal(Number(d.starts_at), tehranUnix(date, '15:30'));
  assert.equal(JSON.parse(d.meta).slot, 'day');
  has(await tap(F, 'o:sl:day'), 'منقضی');

  // Proxy: channel -> thousands -> hours -> date -> hour; 50k * 10h * 0.2 = 100 (more than F has).
  await tap(F, 'o:new');
  await tap(F, 'o:t:proxy');
  has(await say(F, '-1001234567890'), 'آیدی عددی');
  await say(F, '@goodchannel');
  await say(F, '50');
  has(await say(F, '500'), 'بین ۱ تا ۱۶۸');
  out = await say(F, '10');
  const pdates = JSON.stringify(out).match(/o:dt:(\d{4}-\d{2}-\d{2})/g);
  out = await tap(F, `o:dt:${pdates[1].slice(5)}`);
  has(out, 'ساعت شروع');
  out = await tap(F, 'o:hr:10');
  has(out, '100.00 USDT');
  has(out, 'موجودی کافی نیست');
  await say(F, '/cancel');

  // Telegram Ads: A has enough; admin records 45 spent + report, the rest comes back.
  await tap(F, 'o:new');
  await tap(F, 'o:t:tg_ads');
  has(await say(F, 'google.com'), 'لینک تلگرامی');
  await say(F, 'https://t.me/goodchannel');
  has(await say(F, 'x'.repeat(161)), '۱۶۱');
  await say(F, 'بهترین کانال خبری');
  await say(F, 'علاقه‌مندان به اخبار اقتصادی');
  has(await say(F, '10'), 'حداقل بودجه');
  out = await say(F, '50');
  has(out, '50.00 USDT');
  await tap(F, 'o:ok');
  const tId = Number(q1("SELECT MAX(id) AS id FROM campaigns WHERE ad_type = 'tg_ads'").id);
  assert.ok(tId > 0, 'tg_ads order created');
  await tap(OWNER, `a:oa:${tId}`);
  const before = bal(acct.main(F.id));
  out = await tap(OWNER, `a:tga:${tId}`);
  has(out, 'هزینه واقعی');
  has(await say(OWNER, '70'), 'بیشتر از بودجه');
  await say(OWNER, '45');
  out = await say(OWNER, '120 هزار نمایش، 900 کلیک');
  assert.ok(out.some((o) => o.chat_id === F.id && /5\.00 USDT/.test(o.text)));
  assert.equal(bal(acct.main(F.id)), before + 5_000_000);
  assert.equal(q1('SELECT status FROM campaigns WHERE id = ?', tId).status, 'done');
  out = await tap(F, `o:v:${tId}`);
  assert.ok(JSON.stringify(out).includes(`o:rp:${tId}`));
  out = await tap(F, `o:rp:${tId}`);
  has(out, '900 کلیک');
  has(out, '45.00 USDT');
  invariants();
});

test('transfers', async () => {
  let out = await tap(A, 'w:tr');
  has(out, 'گیرنده');
  has(await say(A, String(A.id)), 'نمی‌توانید به خودتان');
  has(await say(A, '123456'), 'پیدا نشد');
  out = await say(A, '@bahar_test');
  has(out, 'Bahar'.length ? 'bahar_test' : '');
  has(await say(A, '1000'), 'موجودی کافی نیست');
  out = await say(A, '5');
  has(out, 'تایید انتقال');
  out = await tap(A, 'w:trok');
  has(out, 'انتقال انجام شد');
  assert.ok(out.some((o) => o.chat_id === B.id && /واریز جدید/.test(o.text)));
  has(await tap(A, 'w:trok'), 'منقضی');
  assert.equal(bal(acct.main(A.id)), 46_000_000);
  assert.equal(bal(acct.main(B.id)), 15_000_000);

  // Pick recipient through the native user picker (users_shared).
  await tap(B, 'w:tr');
  await say(B, '', { text: undefined, users_shared: { request_id: 1, users: [{ user_id: A.id }] } });
  await say(B, '1');
  await tap(B, 'w:trok');
  assert.equal(bal(acct.main(A.id)), 47_000_000);

  // Cancel mid-way via inline button.
  await tap(A, 'w:tr');
  await say(A, String(B.id));
  out = await tap(A, 'x');
  has(out, 'لغو شد');
  has(await say(A, '5'), 'متوجه نشدم');

  out = await tap(A, 'w:h:0');
  has(out, 'انتقال وجه');
  invariants();
});

test('channels: add, duplicate, unknown, order from saved channel, delete', async () => {
  await tap(A, 'c:add');
  has(await say(A, '@nochannelhere'), 'پیدا نشد');
  let out = await say(A, '@goodchannel');
  has(out, 'ذخیره شد');
  await tap(A, 'c:add');
  has(await say(A, 'https://t.me/GoodChannel'), 'قبلاً');
  out = await say(A, '📢 کانال‌های من');
  has(out, 'Good Channel');
  const chId = Number(q1('SELECT id FROM channels WHERE user_id = :u', { ':u': A.id }).id);
  out = await tap(A, `o:ch:${chId}`);
  has(out, '@goodchannel');
  out = await tap(A, 'o:t:member');
  has(out, 'چند عضو'); // target was preset, straight to quantity
  await say(A, '/cancel');
  // Forwarded post from a channel adds it too.
  sqlite.exec('DELETE FROM channels');
  await tap(A, 'c:add');
  out = await say(A, '', { text: undefined, forward_origin: { type: 'channel', chat: { id: -1001234567890, username: 'goodchannel', type: 'channel' } } });
  has(out, 'ذخیره شد');
  out = await tap(A, `c:del:${Number(q1('SELECT id FROM channels').id)}`);
  has(out, 'حذف شد');
  assert.equal(Number(q1('SELECT COUNT(*) AS n FROM channels').n), 0);
});

test('admin: user lookup, adjust balance, ban/unban, message user', async () => {
  await tap(OWNER, 'a:u');
  let out = await say(OWNER, '@ali_test');
  has(out, 'اطلاعات کاربر');
  has(out, String(A.id));
  has(out, '@ali_test');

  await tap(OWNER, `a:uj:${C.id}`);
  has(await say(OWNER, 'abc'), 'معتبر نیست');
  await say(OWNER, '-100');
  await say(OWNER, 'تست کاهش');
  out = await tap(OWNER, 'a:ujok');
  has(out, 'کافی نیست');
  assert.equal(bal(acct.main(C.id)), 0);

  await tap(OWNER, `a:uj:${C.id}`);
  await say(OWNER, '7');
  has(await say(OWNER, 'no'), 'کامل‌تر');
  await say(OWNER, 'جبران خطای واریز');
  out = await tap(OWNER, 'a:ujok');
  has(out, 'موجودی اصلاح شد');
  assert.equal(bal(acct.main(C.id)), 7_000_000);
  has(await tap(OWNER, 'a:ujok'), 'منقضی');

  await tap(OWNER, `a:ub:${C.id}`);
  has(await say(C, '/start'), 'مسدود');
  has(await tap(C, 'w:menu'), 'مسدود');
  await tap(OWNER, `a:ub:${C.id}`);
  has(await say(C, '/start'), 'خوش اومدی');
  has(await tap(OWNER, `a:ub:${OWNER.id}`), 'نمی‌توانید');

  await tap(OWNER, `a:um:${A.id}`);
  out = await say(OWNER, 'سلام، سفارشتان در صف است');
  assert.ok(out.some((o) => o.method === 'copyMessage' && o.chat_id === A.id));
  invariants();
});

test('admin management: list shows name, id, username; owner adds and removes', async () => {
  let out = await tap(OWNER, 'a:adm');
  has(out, 'AMISEF');
  has(out, '@Alferd_NobeL');
  has(out, String(OWNER.id));
  has(out, 'مالک');

  // Add by user picker (with name/username from Telegram).
  await tap(OWNER, 'a:ada');
  out = await say(OWNER, '', { text: undefined, users_shared: { request_id: 2, users: [{ user_id: A.id, first_name: 'Ali', username: 'ali_new' }] } });
  has(out, 'به مدیران اضافه شد');
  assert.ok(out.some((o) => o.chat_id === A.id && /مدیر ربات اضافه شدید/.test(o.text)));
  out = await tap(OWNER, 'a:adm');
  has(out, 'Ali');
  has(out, '@ali_new');
  has(out, String(A.id));

  // Add by numeric id of someone who never started the bot (stored with id).
  await tap(OWNER, 'a:ada');
  out = await say(OWNER, '900000000077');
  has(out, 'به مدیران اضافه شد');
  assert.ok(q1('SELECT is_admin FROM users WHERE tg_id = 900000000077').is_admin === 1);

  // A (admin, not owner) can open the panel but not manage admins.
  out = await say(A, '🛠 پنل مدیریت');
  has(out, 'پنل مدیریت');
  has(await tap(A, 'a:ada'), 'فقط مالک');
  has(await tap(A, `a:adr:${OWNER.id}`), 'فقط مالک');
  has(await tap(OWNER, `a:adr:${OWNER.id}`), 'قابل حذف نیست');

  out = await tap(OWNER, `a:adr:${A.id}`);
  has(out, 'حذف شد');
  has(await say(A, '/admin'), 'فقط برای مدیران');
  await tap(OWNER, 'a:adr:900000000077');
});

test('admin: broadcast, stats, campaign settings, blocked users', async () => {
  await onChatMember({ chat: { id: C.id, type: 'private' }, from: C, new_chat_member: { status: 'kicked', user: { id: 1 } } }, CTX);
  assert.equal(q1('SELECT blocked FROM users WHERE tg_id = :id', { ':id': C.id }).blocked, 1);
  await tap(OWNER, 'a:bc');
  let out = await say(OWNER, 'اطلاعیه تست');
  has(out, 'ارسال شود');
  out = await tap(OWNER, 'a:bcok');
  const copies = out.filter((o) => o.method === 'copyMessage').map((o) => o.chat_id);
  assert.ok(copies.includes(A.id) && copies.includes(B.id) && !copies.includes(C.id), 'blocked users are skipped');
  has(out, 'ارسال تمام شد');
  has(await tap(OWNER, 'a:bcok'), 'منقضی');

  out = await tap(OWNER, 'a:st');
  has(out, 'آمار ربات');
  has(out, formatUsdt(bal(acct.REVENUE))); // revenue

  await tap(OWNER, 'a:cmp');
  has(await say(OWNER, '999'), 'پیدا نشد');
  out = await say(OWNER, '1');
  has(out, 'سفارش #۱');
  out = await tap(OWNER, 'a:sc:c:1');
  has(out, 'کمپین #۱');
  await tap(OWNER, `a:ed:c:1:${R.indexOfKey('guarantee.days')}`);
  has(await say(OWNER, '30'), 'ذخیره شد');
  out = await tap(OWNER, 'a:pd:0');
  has(out, 'موردی نیست');
  out = await tap(OWNER, 'a:ao:0');
  has(out, 'موردی نیست');
  out = await say(A, '📊 گزارش‌ها');
  has(out, 'گزارش حساب');
});

test('robustness: odd updates, stale buttons, groups', async () => {
  assert.equal(await onMessage({ message_id: 1, from: A, chat: { id: -100, type: 'group' }, text: '/start' }, CTX), undefined);
  assert.equal(await onMessage({ message_id: 1, from: { id: 5, is_bot: true }, chat: { id: 5, type: 'private' }, text: 'x' }, CTX), undefined);
  let out = await say(A, '', { text: undefined, photo: [{ file_id: 'x' }] });
  has(out, 'متوجه نشدم');
  has(await tap(A, 'o:skip'), 'منقضی');
  has(await tap(A, 'o:q:100'), 'منقضی');
  out = await tap(A, 'zz:unknown');
  assert.ok(out.some((o) => o.method === 'answerCallbackQuery'), 'every callback is answered');
  out = await tap(A, 'w:h:999');
  has(out, 'هنوز تراکنشی');
  // Pressing a menu button mid-form cancels the form.
  await tap(A, 'w:tr');
  out = await say(A, '💲 تعرفه‌ها');
  has(out, 'تعرفه');
  has(await say(A, '12345'), 'متوجه نشدم');
  invariants();
});

test('phase 1: source tracking, pause/resume, partial cancel, sales report', async () => {
  const D = { id: 900_000_000_005, first_name: 'Dara', username: 'dara_u' };
  await say(D, '/start src_camp42');
  assert.equal(q1('SELECT source FROM users WHERE tg_id = ?', D.id).source, 'camp42');

  // Enable guarantee on member and create an order for A (1000 * 0.01 = 10 USDT).
  await tap(OWNER, `a:ed:t:member:${R.indexOfKey('guarantee.enabled')}`);
  await say(OWNER, 'روشن');
  await tap(OWNER, `a:ed:t:member:${R.indexOfKey('guarantee.days')}`);
  await say(OWNER, '7');

  const beforeMain = bal(acct.main(A.id));
  await tap(A, 'o:t:member');
  await say(A, '@phase1test');
  await say(A, '1000');
  await tap(A, 'o:bp');
  let out = await tap(A, 'o:skip');
  has(out, 'ضمانت ریزش: ۷ روز');
  out = await tap(A, 'o:ok');
  const orderId = Number(q1('SELECT MAX(id) AS id FROM campaigns WHERE user_id = ?', A.id).id);
  await tap(OWNER, `a:oa:${orderId}`);

  // Pause and resume by user.
  out = await tap(A, `o:ps:${orderId}`);
  has(out, 'متوقف شد');
  assert.equal(q1('SELECT status FROM campaigns WHERE id = ?', orderId).status, 'paused');
  out = await tap(A, `o:rs:${orderId}`);
  has(out, 'ادامه پیدا کرد');
  assert.equal(q1('SELECT status FROM campaigns WHERE id = ?', orderId).status, 'active');

  // Partial delivery (400 of 1000 = 4 USDT), then user cancels -> 6 USDT refunded.
  await tap(OWNER, `a:op:${orderId}`);
  await say(OWNER, '400');
  out = await tap(A, `o:x:${orderId}`);
  has(out, '6.00 USDT');
  out = await tap(A, `o:xy:${orderId}`);
  has(out, '6.00 USDT');
  assert.equal(q1('SELECT status FROM campaigns WHERE id = ?', orderId).status, 'canceled');
  assert.equal(bal(acct.main(A.id)), beforeMain - 4_000_000);

  // Admin sales report.
  out = await tap(OWNER, 'a:sr');
  has(out, 'گزارش فروش');
  invariants();
});

test('test-data purge removes only test users', async () => {
  const before = Number(q1('SELECT COUNT(*) AS n FROM users WHERE tg_id < 900000000000').n);
  await onMessage({ message_id: 1, from: A, chat: { id: A.id, type: 'private' }, text: '/__purge_test' }, CTX);
  assert.equal(Number(q1('SELECT COUNT(*) AS n FROM users WHERE tg_id >= 900000000000').n), 0);
  assert.equal(Number(q1('SELECT COUNT(*) AS n FROM users').n), before);
  invariants();
  // A real update (ctx.update present) never purges.
  await onMessage({ message_id: 1, from: OWNER, chat: { id: OWNER.id, type: 'private' }, text: '/__purge_test' }, { update: {} , test: true });
  assert.equal(Number(q1('SELECT COUNT(*) AS n FROM users').n), before);
});

export { fixtures };

// ---------------------------------------------------------------- bridge to the publisher bot

import { encode, decode, campaignPayload } from '../tgcloud/lib/bridge.js';
import { createOrder, approveOrder, getOrder } from '../tgcloud/lib/orders.js';

test('bridge: sign/verify, peer check, join events charge once and complete the order', async () => {
  const secret = 'x'.repeat(40);
  const text = await encode('/bridge/events', { events: [] }, secret, 1000);
  assert.deepEqual(await decode(text, secret, 1001), { path: '/bridge/events', body: { events: [] } });
  assert.equal(await decode(text, 'y'.repeat(40), 1001), null, 'wrong secret');
  assert.equal(await decode(text, secret, 5000), null, 'too old');
  assert.ok(await decode(await encode('/p', {}, ''), ''), 'unsigned works when no secret is set');

  const U = { id: 900000000077, first_name: 'Bridge' };
  await say(U, '/start');
  await post({ key: 'test:bridge:fund', kind: 'test', legs: transferLegs(acct.ADJUST, acct.main(U.id), 10_000_000), memo: 't', actor: null });
  const o = await createOrder({ userId: U.id, adType: 'member', target: '@bridge_chan', quantity: 2, unitPrice: 1_000_000 });
  assert.ok(await approveOrder(o.id));
  const p = campaignPayload(await getOrder(o.id));
  assert.equal(p.status, 'running');
  assert.equal(p.username, 'bridge_chan');
  assert.equal(p.quota, 2);

  const peer = { id: 777, is_bot: true, first_name: 'Ads', username: 'AdsRoshabot' };
  const ev = (id) => encode('/bridge/events', { events: [{ event_id: id, type: 'join', campaign_id: o.id }] }, '');
  const fake = { id: 778, is_bot: true, first_name: 'Evil', username: 'EvilBot' };
  await onMessage({ message_id: mid++, from: fake, chat: { id: 778, type: 'private' }, date: 0, text: await ev('join:x:1') }, CTX);
  assert.equal(Number((await getOrder(o.id)).delivered), 0, 'other bots are ignored');

  await onMessage({ message_id: mid++, from: peer, chat: { id: 777, type: 'private' }, date: 0, text: await ev('join:x:1') }, CTX);
  await onMessage({ message_id: mid++, from: peer, chat: { id: 777, type: 'private' }, date: 0, text: await ev('join:x:1') }, CTX);
  let now = await getOrder(o.id);
  assert.equal(Number(now.delivered), 1, 'duplicate event applied once');
  assert.equal(Number(now.charged), 1_000_000);
  await onMessage({ message_id: mid++, from: peer, chat: { id: 777, type: 'private' }, date: 0, text: await ev('join:x:2') }, CTX);
  now = await getOrder(o.id);
  assert.equal(now.status, 'done');
  assert.equal(Number(now.charged), 2_000_000);
  const msgs = apiCalls.filter((x) => x.method === 'sendMessage');
  assert.ok(msgs.some((x) => x.chat_id === U.id && x.text.includes('تکمیل شد')), 'the advertiser is told the order is done');
  const done = msgs.filter((x) => x.chat_id === '@AdsRoshabot').at(-1);
  assert.equal((await decode(done.text, '')).body.status, 'done', 'the network hears the order ended');
});
