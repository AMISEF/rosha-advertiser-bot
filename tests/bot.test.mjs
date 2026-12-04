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
const has = (out, s) => assert.ok(texts(out).includes(s) || toasts(out).includes(s) || JSON.stringify(out).includes(s), `expected "${s}" in:\n${texts(out)}\n[toasts] ${toasts(out)}`);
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
  // The paid flow is retired: its settings keep their positions but are hidden from the panel.
  const globalKeys = R.keysForScope(R.GLOBAL).map((x) => x.key);
  assert.deepEqual(globalKeys, ['referral.percent', 'support.username', 'bridge.peer_bot', 'bridge.secret', 'request.contact']);
  assert.deepEqual(R.keysForScope(R.ADTYPE, 'member'), []);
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
  has(out, 'خوش آمدید');
  const labels = (o) => o.reply_markup.keyboard.flat().map((b) => b.text);
  assert.deepEqual(labels(out[0]), ['🚀 ثبت درخواست تبلیغ', '📋 درخواست‌های من', '🤝 دعوت دوستان', '📖 راهنما', '🎧 پشتیبانی']);
  assert.equal(out[0].reply_markup.is_persistent, false);
  const row = q1('SELECT * FROM users WHERE tg_id = :id', { ':id': A.id });
  assert.equal(row.first_name, 'Ali');
  assert.equal(row.username, 'ali_test');

  await say(B, `/start ref_${A.id}`);
  assert.equal(Number(q1('SELECT referrer_id AS r FROM users WHERE tg_id = :id', { ':id': B.id }).r), A.id);
  await say(B, `/start ref_${C.id}`);
  assert.equal(Number(q1('SELECT referrer_id AS r FROM users WHERE tg_id = :id', { ':id': B.id }).r), A.id);
  await say(C, `/start ref_${C.id}`);
  assert.equal(q1('SELECT referrer_id AS r FROM users WHERE tg_id = :id', { ':id': C.id }).r, null);

  await say({ ...A, username: 'ali_new' }, '/id');
  assert.equal(q1('SELECT username FROM users WHERE tg_id = :id', { ':id': A.id }).username, 'ali_new');
  await say(A, '/id');

  out = await say(OWNER, '/start');
  assert.ok(labels(out[0]).includes('⚙️ پنل مدیریت'), 'owner sees admin button');

  out = await say(A, '🤝 دعوت دوستان');
  has(out, `start=ref_${A.id}`);
  has(out, '۱</b> نفر');
  has(await say(A, '🎧 پشتیبانی'), 'به‌زودی');
  has(await say(A, '📖 راهنما'), 'کارشناس');
  has(await say(A, '📋 درخواست‌های من'), 'هنوز درخواستی');
  has(await say(A, 'blah blah'), 'متوجه نشدم');
  has(await say(A, '/whatever'), 'نمی‌شناسم');
  has(await say(A, '/admin'), 'فقط برای مدیران');
  has(await tap(A, 'a:home'), 'دسترسی ندارید');
  // Buttons of the old menu still on a phone open the new places.
  has(await say(A, '🚀 ثبت سفارش جدید'), 'کانالتان');
  has(await say(A, '👛 کیف پول'), 'منوی اصلی');
  has(await say(A, '🧑‍🏫 راهنما'), 'راهنما');
});

test('admin settings: contact, referral percent, retired keys hidden', async () => {
  let out = await say(OWNER, '/admin');
  has(out, 'پنل مدیریت');
  has(out, 'مالک ربات');
  assert.ok(!texts(out).includes('سفارش‌های قدیمی'), 'legacy buttons hidden when nothing is open');
  out = await tap(OWNER, 'a:sc:g:-');
  has(out, 'آیدی هماهنگی');
  has(out, 'درصد پورسانت معرف');
  for (const gone of ['آدرس', 'قیمت', 'دسته‌']) assert.ok(!JSON.stringify(out).includes(gone), `${gone} hidden`);

  const set = async (key, value) => {
    await tap(OWNER, `a:ed:g:-:${R.indexOfKey(key)}`);
    return say(OWNER, value);
  };
  has(await set('support.username', 'a b'), 'معتبر نیست');
  await say(OWNER, '✖️ انصراف');
  has(await set('support.username', '@rosha_support'), 'ذخیره شد');
  has(await say(A, '🤝 دعوت دوستان'), 'دعوت‌شده‌ها');
  assert.ok(!texts(await say(A, '🤝 دعوت دوستان')).includes('پورسانت'), 'no percent while it is zero');
  has(await set('referral.percent', '۱۰'), 'ذخیره شد');
  has(await say(A, '🤝 دعوت دوستان'), '<b>۱۰٪</b> پورسانت');
  assert.ok(Number(q1('SELECT COUNT(*) AS n FROM audit_log WHERE actor = :a', { ':a': OWNER.id }).n) >= 2, 'audited');
  has(await say(A, '🎧 پشتیبانی'), '@rosha_support');
});

test('request: channel, type, note, contact ID, admins notified, referrer shown', async () => {
  let out = await say(A, '🚀 ثبت درخواست تبلیغ');
  has(out, 'یوزرنیم یا لینک <b>کانالتان</b>');
  has(await say(A, 'not a channel!!'), '⚠️');
  out = await say(A, '@GoodChannel');
  has(out, 'Good Channel');
  for (const t of ['👥 ممبری', '👁 ویویی', '📥 آپلودری', '📣 تلگرام ادز', '🛡 اسپانسری پروکسی']) has(out, t);
  has(await say(A, 'متن بی‌ربط'), 'دکمه‌های پیام بالا');
  out = await tap(A, 'r:t:member');
  has(out, '👥 ممبری');
  has(out, 'توضیحات (اختیاری)');
  assert.ok(!JSON.stringify(out).includes('دسته'), 'no category step');
  has(await tap(A, 'r:t:view'), 'منقضی'); // type is chosen once
  out = await say(A, 'حدود ۵۰۰۰ ممبر، بودجه ۲۰۰ دلار');
  has(out, 'درخواست #۱ ثبت شد');
  has(out, '@rosha_support'); // no request.contact yet → support username
  const card = out.find((o) => o.chat_id === OWNER.id);
  assert.ok(card && card.text.includes('درخواست تبلیغ جدید') && card.text.includes('@ali_test') && card.text.includes('۵۰۰۰ ممبر'), 'owner notified');
  assert.ok(JSON.stringify(card.reply_markup).includes('a:rs:1:talking'));
  has(await tap(A, 'r:skip'), 'منقضی'); // nothing left to submit
  has(await tap(A, 'r:ok'), 'منقضی'); // confirm button of an older version
  assert.equal(Number(q1('SELECT COUNT(*) AS n FROM requests').n), 1);
  const r = q1('SELECT * FROM requests WHERE id = 1');
  assert.equal(r.user_id, A.id);
  assert.equal(r.ad_type, 'member');
  assert.equal(r.target, '@GoodChannel');
  assert.equal(r.title, 'Good Channel');
  assert.equal(r.status, 'new');

  // Forwarded post, skip note; then a dedicated contact ID.
  await tap(OWNER, `a:ed:g:-:${R.indexOfKey('request.contact')}`);
  has(await say(OWNER, '@rosha_sales'), 'ذخیره شد');
  await say(B, '🚀 ثبت درخواست تبلیغ');
  out = await say(B, '', { text: undefined, forward_origin: { type: 'channel', chat: { id: -1001234567890, type: 'channel', title: 'Good Channel', username: 'GoodChannel' } } });
  has(out, 'r:t:view');
  await tap(B, 'r:t:view');
  out = await tap(B, 'r:skip');
  has(out, 'ثبت شد');
  const bCard = out.find((o) => o.chat_id === OWNER.id);
  assert.ok(bCard.text.includes('🤝 معرف: @ali_test'), 'team sees who invited B, for the commission');
  has(out, '@rosha_sales');
  assert.ok(JSON.stringify(out).includes('https://t.me/rosha_sales'), 'contact button');
  // Private channel by forward is refused; a link is accepted.
  await say(C, '🚀 ثبت درخواست تبلیغ');
  has(await say(C, '', { text: undefined, forward_origin: { type: 'channel', chat: { id: -1009, type: 'channel', title: 'Private' } } }), 'خصوصی');
  has(await say(C, 'https://t.me/+AbCdEf123456'), 'چه نوع تبلیغی');
  await tap(C, 'r:t:proxy');
  await say(C, 'اسپانسری یک هفته');
  assert.equal(q1('SELECT target FROM requests WHERE user_id = :u', { ':u': C.id }).target, 'https://t.me/+AbCdEf123456');

  out = await say(A, '📋 درخواست‌های من');
  has(out, '#۱');
  has(out, '👥 ممبری');
  has(out, 'در انتظار هماهنگی');
  assert.equal(Number(q1('SELECT COUNT(*) AS n FROM requests').n), 3);
});

test('admin: request lists, statuses, user notified, stats', async () => {
  let out = await say(OWNER, '/admin');
  has(out, 'درخواست‌های جدید: <b>۳</b>');
  out = await tap(OWNER, 'a:rl:n:0');
  has(out, '#۱');
  has(out, '#۳');
  out = await tap(OWNER, 'a:rv:1');
  has(out, 'درخواست #۱');
  has(out, '@ali_test');
  assert.ok(JSON.stringify(out).includes('https://t.me/ali_test'), 'chat link');
  out = await tap(OWNER, 'a:rs:1:talking');
  const note = out.find((o) => o.chat_id === A.id);
  assert.ok(note && note.text.includes('در حال هماهنگی'), 'user told');
  assert.equal(q1('SELECT status, handled_by FROM requests WHERE id = 1').status, 'talking');
  has(await tap(OWNER, 'a:rs:1:talking'), 'همین وضعیت');
  has(await tap(OWNER, 'a:rs:1:bogus'), '');
  has(await tap(OWNER, 'a:rl:t:0'), '#۱');
  await tap(OWNER, 'a:rs:1:done');
  await tap(OWNER, 'a:rs:2:closed');
  out = await tap(OWNER, 'a:rl:x:0');
  has(out, '✅ انجام شد');
  has(out, '✖️ بسته شد');
  has(await tap(OWNER, 'a:rv:999'), 'پیدا نشد');
  has(await tap(A, 'a:rs:3:done'), 'دسترسی ندارید');
  assert.equal(q1('SELECT status FROM requests WHERE id = 3').status, 'new');
  assert.ok(Number(q1("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'request_status'").n) >= 3);

  out = await tap(OWNER, 'a:st');
  has(out, 'آمار ربات');
  has(out, '👥 ممبری: ۱');
  has(out, '✅ انجام شد: ۱');
});

test('admin: user lookup, ban/unban, message user', async () => {
  await tap(OWNER, 'a:u');
  let out = await say(OWNER, '@ali_test');
  has(out, 'اطلاعات کاربر');
  has(out, String(A.id));
  has(out, 'درخواست‌ها: ۱');
  assert.ok(!JSON.stringify(out).includes('a:uj:'), 'no balance tools for users without balance');

  await tap(OWNER, `a:ub:${C.id}`);
  has(await say(C, '/start'), 'مسدود');
  has(await tap(C, 'r:new'), 'مسدود');
  await tap(OWNER, `a:ub:${C.id}`);
  has(await say(C, '/start'), 'خوش آمدید');
  has(await tap(OWNER, `a:ub:${OWNER.id}`), 'نمی‌توانید');

  await tap(OWNER, `a:um:${A.id}`);
  out = await say(OWNER, 'سلام، درخواستتان را بررسی کردیم');
  assert.ok(out.some((o) => o.method === 'copyMessage' && o.chat_id === A.id));
  invariants();
});

test('admin: broadcast and blocked users', async () => {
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
});

test('robustness: odd updates, retired and stale buttons, groups', async () => {
  assert.equal(await onMessage({ message_id: 1, from: A, chat: { id: -100, type: 'group' }, text: '/start' }, CTX), undefined);
  assert.equal(await onMessage({ message_id: 1, from: { id: 5, is_bot: true }, chat: { id: 5, type: 'private' }, text: 'x' }, CTX), undefined);
  let out = await say(A, '', { text: undefined, photo: [{ file_id: 'x' }] });
  has(out, 'متوجه نشدم');
  for (const data of ['w:menu', 'o:new', 'd:start', 'c:add', 'o:q:100']) has(await tap(A, data), 'دیگر فعال نیست');
  has(await tap(A, 'r:skip'), 'منقضی');
  has(await tap(A, 'r:c:0'), 'منقضی');
  has(await tap(A, 'r:t:nope'), '');
  out = await tap(A, 'zz:unknown');
  assert.ok(out.some((o) => o.method === 'answerCallbackQuery'), 'every callback is answered');
  // A menu button mid-form cancels the form.
  await say(A, '🚀 ثبت درخواست تبلیغ');
  has(await say(A, '📖 راهنما'), 'راهنما');
  has(await say(A, '@GoodChannel'), 'متوجه نشدم');
  // Note length limit.
  await say(A, '/new');
  await say(A, '@GoodChannel');
  await tap(A, 'r:t:uploader');
  has(await say(A, 'x'.repeat(501)), 'حداکثر');
  has(await say(A, '/cancel'), 'منوی اصلی');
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
