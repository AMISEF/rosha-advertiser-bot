// Scenario test against the DEPLOYED bot on Telegram serverless.
// Each step runs a handler on the platform with ctx { test: true }: the real
// code and database are used, but no message is sent to anyone (see lib/io.js).
// Test users have ids >= 900000000000 and are purged at the start and the end.
//
// Run: TGCLOUD_TOKEN=... node tests/platform.mjs

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(root, 'node_modules', '@tgcloud', 'cli', 'bin', 'tgcloud.js');

const OWNER = { id: 814256165, first_name: 'AMISEF', username: 'Alferd_NobeL' };
const T = { id: 900000000009, first_name: 'TestAdmin', username: 'rosha_test_admin' };
const U1 = { id: 900000000011, first_name: 'TestUserOne', username: 'rosha_test_u1' };
const U2 = { id: 900000000012, first_name: 'TestUserTwo', username: 'rosha_test_u2' };

const vars = {};
let n = 0;
let failed = 0;
const sub = (s) => s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);

function runOnPlatform(module, payload) {
  return execFileSync(process.execPath, [cli, 'run', module, JSON.stringify(payload), '--ctx', '{ test: true }'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function step(label, who, input, expect = [], capture = null) {
  n++;
  let out;
  const isCb = input.startsWith('cb:');
  try {
    if (isCb) {
      out = runOnPlatform('handlers/callback_query', {
        id: String(n), from: who, data: sub(input.slice(3)),
        message: { message_id: 100 + n, chat: { id: who.id, type: 'private' } },
      });
    } else {
      out = runOnPlatform('handlers/message', {
        message_id: 100 + n, from: who, chat: { id: who.id, type: 'private' }, date: 0, text: sub(input),
      });
    }
  } catch (e) {
    out = String(e.stdout || '') + String(e.stderr || '');
  }
  const missing = expect.map(sub).filter((s) => !out.includes(s));
  const crashed = /handler failed|Error:/.test(out);
  if (missing.length || crashed) {
    failed++;
    console.log(`✖ ${n}. ${label}\n   missing: ${JSON.stringify(missing)}${crashed ? '\n   (handler error)' : ''}\n${out.split('\n').slice(0, 25).join('\n')}`);
  } else {
    console.log(`✔ ${n}. ${label}`);
  }
  if (capture) {
    for (const [name, re] of Object.entries(capture)) {
      const m = re.exec(out);
      if (m) vars[name] = m[1];
      else {
        failed++;
        console.log(`   ✖ could not capture ${name}`);
      }
    }
  }
  return out;
}

const TRON = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE';
const idx = { addr: 2, min: 4, ref: 6, support: 7, price: 11, minq: 12 };

step('purge test data (clean start)', U1, '/__purge_test');
step('owner /start', OWNER, '/start', ['خوش اومدی', 'پنل مدیریت']);
step('owner opens admins', OWNER, 'cb:a:adm', ['مدیران ربات', 'AMISEF', '@Alferd_NobeL', '814256165', 'مالک']);
step('owner: add admin form', OWNER, 'cb:a:ada', ['افزودن مدیر']);
step('owner adds test admin by id', OWNER, String(T.id), ['به مدیران اضافه شد']);
step('test admin /start', T, '/start', ['خوش اومدی']);
step('test admin /admin', T, '/admin', ['پنل مدیریت']);
step('admin: not owner cannot add admins', T, 'cb:a:ada', ['فقط مالک']);
for (const [label, scope, sid, k, value] of [
  ['set TRON address', 'g', '-', idx.addr, TRON],
  ['set min deposit', 'g', '-', idx.min, '1'],
  ['set referral percent', 'g', '-', idx.ref, '10'],
  ['set support username', 'g', '-', idx.support, 'rosha_test_support'],
  ['set member price', 't', 'member', idx.price, '0.01'],
  ['set member min qty', 't', 'member', idx.minq, '100'],
]) {
  step(`admin: edit ${label}`, T, `cb:a:ed:${scope}:${sid}:${k}`, ['مقدار جدید']);
  step(`admin: ${label}`, T, value, ['ذخیره شد']);
}
step('admin: invalid value rejected', T, `cb:a:ed:g:-:${idx.addr}`, ['مقدار جدید']);
step('admin: invalid address', T, 'not-an-address', ['معتبر نیست']);
step('admin: cancel form', T, '/cancel', ['منوی اصلی']);

step('U1 /start', U1, '/start', ['خوش اومدی']);
step('U2 /start with referral', U2, `/start ref_${U1.id}`, ['خوش اومدی']);
step('U1 referral page', U1, '👥 زیرمجموعه‌گیری', [`ref_${U1.id}`, '10٪', 'RoshaAgencybot']);
step('U1 deposit menu', U1, 'cb:d:new', ['d:n:tron']);
step('U1 choose TRON', U1, 'cb:d:n:tron', [TRON]);
step('U1 deposit amount', U1, '20', ['TXID']);
step('U1 deposit txid', U1, 'e'.repeat(63) + '1', ['درخواست واریز ثبت شد', 'a:da:'], { dep1: /a:da:(\d+)/ });
step('admin approves deposit', T, 'cb:a:da:{dep1}', ['کیف پول شما شارژ شد']);
step('admin double-approve refused', T, 'cb:a:da:{dep1}', ['قبلاً بررسی شده']);
step('U1 balance 20', U1, '/balance', ['20.00 USDT']);

step('U2 deposit', U2, 'cb:d:n:tron', [TRON]);
step('U2 amount', U2, '15', ['TXID']);
step('U2 txid', U2, 'e'.repeat(63) + '2', ['ثبت شد'], { dep2: /a:da:(\d+)/ });
step('admin approves U2', T, 'cb:a:da:{dep2}', ['شارژ شد']);

step('U2 new order', U2, '🚀 ثبت سفارش جدید', ['ممبری', 'o:t:views', 'o:t:tg_ads']);
step('U2 picks member', U2, 'cb:o:t:member', ['یوزرنیم کانال']);
step('U2 bad target', U2, 'hello world', ['فاصله']);
step('U2 target', U2, '@telegram', ['چند عضو', 'حداقل: ۱۰۰']);
step('U2 qty too low', U2, '50', ['حداقل تعداد']);
step('U2 qty 1000', U2, 'cb:o:q:1000', ['کف قیمت', '0.01 USDT']);
step('U2 bid below floor', U2, '0.001', ['کمتر از']);
step('U2 bids the floor', U2, 'cb:o:bp', ['توضیحات']);
step('U2 note', U2, 'شروع از امشب', ['پیش‌فاکتور', '10.00 USDT', 'o:ok']);
step('U2 pays', U2, 'cb:o:ok', ['سفارش شما ثبت شد', 'سفارش جدید'], { ord: /o:v:(\d+)/ });
step('U2 double pay refused', U2, 'cb:o:ok', ['منقضی']);
step('U2 balance 5 + 10 locked', U2, '/balance', ['5.00 USDT', '10.00 USDT']);
step('U2 my orders', U2, '📋 سفارش‌های من', ['در انتظار تایید']);
step('admin pending list', T, 'cb:a:po:0', ['در انتظار تایید']);
step('admin approves order', T, 'cb:a:oa:{ord}', ['در حال اجرا', 'تایید شد']);
step('admin progress form', T, 'cb:a:op:{ord}', ['تعداد انجام‌شده']);
step('admin progress 400', T, '400', ['ثبت شد', 'پیشرفت سفارش']);
step('U2 sees progress', U2, 'cb:o:v:{ord}', ['۴۰٪']);
step('admin completes order', T, 'cb:a:od:{ord}', ['تکمیل شد', 'پورسانت']);
step('U1 got 10% commission', U1, '/balance', ['21.00 USDT']);

step('U1 transfer start', U1, 'cb:w:tr', ['گیرنده']);
step('U1 recipient by username', U1, '@rosha_test_u2', ['rosha_test_u2', 'موجودی قابل انتقال']);
step('U1 amount', U1, '2', ['تایید انتقال']);
step('U1 confirms', U1, 'cb:w:trok', ['انتقال انجام شد', 'واریز جدید']);
step('U1 balance 19', U1, '/balance', ['19.00 USDT']);
step('U1 history', U1, 'cb:w:h:0', ['انتقال وجه', 'پورسانت زیرمجموعه']);

// Telegram Ads (no price setting needed): budget 5, team spends 3, 2 comes back.
step('U1 picks telegram ads', U1, 'cb:o:t:tg_ads', ['لینک مقصد']);
step('U1 ads link', U1, 'https://t.me/telegram', ['متن تبلیغ']);
step('U1 ads text', U1, 'بهترین کانال خبری', ['مخاطب هدف']);
step('U1 ads audience', U1, 'علاقه‌مندان به اخبار', ['بودجه']);
step('U1 ads budget', U1, '5', ['پیش‌فاکتور', '5.00 USDT', 'o:ok']);
step('U1 pays ads', U1, 'cb:o:ok', ['سفارش شما ثبت شد'], { ads: /o:v:(\d+)/ });
step('admin approves ads', T, 'cb:a:oa:{ads}', ['a:tga:{ads}']);
step('admin ads cost form', T, 'cb:a:tga:{ads}', ['هزینه واقعی']);
step('admin ads cost', T, '3', ['گزارش']);
step('admin ads report', T, '1000 نمایش', ['تکمیل شد', '2.00 USDT']);
step('U1 balance 16', U1, '/balance', ['16.00 USDT']);
step('U1 sees ads report', U1, 'cb:o:rp:{ads}', ['1000 نمایش', '3.00 USDT']);

step('U1 add channel form', U1, 'cb:c:add', ['افزودن کانال']);
step('U1 adds @telegram (real getChat)', U1, '@telegram', ['ذخیره شد']);
step('U1 unknown channel', U1, 'cb:c:add', ['افزودن کانال']);
step('U1 nonexistent channel', U1, '@rosha_no_such_channel_xyz', ['پیدا نشد']);
step('U1 channels list', U1, '📢 کانال‌های من', ['telegram']);
for (const b of ['📊 گزارش‌ها', '💲 تعرفه‌ها', '🧑‍🏫 راهنما', '👛 کیف پول']) step(`U1 menu ${b}`, U1, b, ['<b>']);
step('U1 support', U1, '💬 پشتیبانی', ['@rosha_test_support']);
step('U1 unknown text', U1, 'سلام', ['متوجه نشدم']);
step('admin stats', T, 'cb:a:st', ['آمار ربات', 'درآمد پلتفرم']);
step('admin user lookup', T, 'cb:a:u', ['جستجوی کاربر']);
step('admin finds U1', T, '@rosha_test_u1', ['اطلاعات کاربر', String(U1.id), '@rosha_test_u1']);
step('admin bans U2', T, `cb:a:ub:${U2.id}`, ['مسدود شد']);
step('banned U2 blocked', U2, '/start', ['مسدود شده']);
step('admin unbans U2', T, `cb:a:ub:${U2.id}`, ['رفع مسدودی']);
step('owner removes test admin', OWNER, `cb:a:adr:${T.id}`, ['حذف شد']);
step('removed admin has no panel', T, '/admin', ['فقط برای مدیران']);
step('purge test data (clean end)', U1, '/__purge_test', ['purged']);
step('owner panel still works', OWNER, '/admin', ['پنل مدیریت']);

console.log(`\n${failed ? '✖' : '✔'} ${n} steps, ${failed} failed`);
process.exit(failed ? 1 : 0);
