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

// Nothing here writes settings: the purge would reset real values the team has set.
step('purge test data (clean start)', U1, '/__purge_test');
step('owner /start', OWNER, '/start', ['خوش آمدید', 'پنل مدیریت']);
step('owner opens admins', OWNER, 'cb:a:adm', ['مدیران ربات', 'AMISEF', '@Alferd_NobeL', '814256165', 'مالک']);
step('owner: add admin form', OWNER, 'cb:a:ada', ['افزودن مدیر']);
step('owner adds test admin by id', OWNER, String(T.id), ['به مدیران اضافه شد']);
step('test admin /start', T, '/start', ['خوش آمدید']);
step('test admin /admin', T, '/admin', ['پنل مدیریت', 'درخواست‌های جدید']);
step('admin: not owner cannot add admins', T, 'cb:a:ada', ['فقط مالک']);
step('admin: settings', T, 'cb:a:sc:g:-', ['آیدی هماهنگی', 'درصد پورسانت معرف']);

step('U1 /start', U1, '/start', ['خوش آمدید', 'ثبت درخواست تبلیغ']);
step('U2 /start with referral', U2, `/start ref_${U1.id}`, ['خوش آمدید']);
step('U1 invite page', U1, '🤝 دعوت دوستان', [`ref_${U1.id}`, 'RoshaAgencybot', '۱</b> نفر']);

step('U1 new request', U1, '🚀 ثبت درخواست تبلیغ', ['کانالتان']);
step('U1 bad channel', U1, 'not a channel!!', ['⚠️']);
step('U1 channel @telegram (real getChat)', U1, '@telegram', ['Telegram', 'r:t:member', 'r:t:view', 'r:t:uploader', 'r:t:tg_ads', 'r:t:proxy']);
step('U1 picks member', U1, 'cb:r:t:member', ['توضیحات (اختیاری)']);
step('U1 note', U1, 'حدود ۵۰۰۰ ممبر', ['ثبت شد', 'درخواست تبلیغ جدید', 'a:rs:'], { rq: /a:rs:(\d+):talking/ });
step('U1 stale skip refused', U1, 'cb:r:skip', ['منقضی']);
step('U1 my requests', U1, '📋 درخواست‌های من', ['ممبری', 'در انتظار هماهنگی']);

step('U2 new request', U2, '/new', ['کانالتان']);
step('U2 channel link', U2, 'https://t.me/telegram', ['r:t:tg_ads']);
step('U2 picks tg ads', U2, 'cb:r:t:tg_ads', ['توضیحات (اختیاری)']);
step('U2 skips note', U2, 'cb:r:skip', ['ثبت شد', 'معرف: @rosha_test_u1']);

step('admin: new requests list', T, 'cb:a:rl:n:0', ['درخواست‌های جدید', '@telegram']);
step('admin: request card', T, 'cb:a:rv:{rq}', ['rosha_test_u1', 'a:rs:{rq}:done']);
step('admin: talking', T, 'cb:a:rs:{rq}:talking', ['در حال هماهنگی']);
step('admin: done', T, 'cb:a:rs:{rq}:done', ['انجام شد']);
step('admin: archive', T, 'cb:a:rl:x:0', ['بایگانی']);
step('admin stats', T, 'cb:a:st', ['آمار ربات', 'درخواست‌ها']);

step('retired wallet button', U1, 'cb:w:menu', ['دیگر فعال نیست']);
step('old menu label', U1, '🚀 ثبت سفارش جدید', ['کانالتان']);
for (const b of ['📖 راهنما', '🎧 پشتیبانی']) step(`U1 menu ${b}`, U1, b, ['<b>']);
step('U1 unknown text', U1, 'سلام', ['متوجه نشدم']);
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
