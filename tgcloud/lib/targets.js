// Parse what a user types as an ad target: @channel, t.me links, post links, bots.

import { normalize } from './digits.js';

const USERNAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

/** Returns { ok: true, value, username? } or { ok: false, error }. kind: channel | post | bot | any */
export function parseTarget(raw, kind) {
  let s = normalize(raw);
  if (!s) return { ok: false, error: 'لینک یا یوزرنیم را بفرستید.' };
  if (/\s/.test(s)) return { ok: false, error: 'لینک یا یوزرنیم نباید فاصله داشته باشد.' };
  s = s.replace(/^https?:\/\//i, '').replace(/^(www\.)?(telegram\.me|telegram\.dog)\//i, 't.me/');

  // Post link: t.me/name/123 or t.me/c/123456/78
  const post = /^t\.me\/(?:(c)\/(\d+)|([A-Za-z][A-Za-z0-9_]{3,31}))\/(\d+)\/?$/i.exec(s);
  // Invite link: t.me/+abc or t.me/joinchat/abc
  const invite = /^t\.me\/(?:\+|joinchat\/)([A-Za-z0-9_-]{5,})\/?$/i.exec(s);
  // Public username: @name or t.me/name
  const userMatch = /^(?:@|t\.me\/)([A-Za-z][A-Za-z0-9_]{3,31})\/?(?:\?.*)?$/i.exec(s);
  const bare = USERNAME.test(s) ? s : null;
  const username = userMatch ? userMatch[1] : bare;

  if (kind === 'post') {
    if (!post) return { ok: false, error: 'لینک پست را بفرستید. مثال: https://t.me/channel/123' };
    return { ok: true, value: `https://${post[0].replace(/\/$/, '')}` };
  }
  if (kind === 'bot') {
    if (!username || !/bot$/i.test(username)) return { ok: false, error: 'یوزرنیم ربات را بفرستید (باید به bot ختم شود). مثال: @mybot' };
    return { ok: true, value: `@${username}`, username };
  }
  if (kind === 'channel') {
    if (invite) return { ok: true, value: `https://t.me/+${invite[1]}` };
    if (username) return { ok: true, value: `@${username}`, username };
    return { ok: false, error: 'یوزرنیم کانال یا لینک دعوت را بفرستید. مثال: @mychannel' };
  }
  // any
  if (post) return { ok: true, value: `https://${post[0].replace(/\/$/, '')}` };
  if (invite) return { ok: true, value: `https://t.me/+${invite[1]}` };
  if (username) return { ok: true, value: `@${username}`, username };
  if (/^[A-Za-z0-9.-]+\.[A-Za-z]{2,}(\/\S*)?$/.test(s)) return { ok: true, value: `https://${s}` };
  return { ok: false, error: 'لینک یا یوزرنیم معتبر بفرستید.' };
}

export const TARGET_HINTS = {
  channel: '📢 یوزرنیم کانال یا لینک دعوت را بفرستید.\n<i>مثال: @mychannel یا https://t.me/+AbCdEf</i>',
  post: '🔗 لینک پستی که باید بازدید بگیرد را بفرستید.\n<i>مثال: https://t.me/mychannel/125</i>',
  bot: '🤖 یوزرنیم رباتی که باید استارت بگیرد را بفرستید.\n<i>مثال: @my_shop_bot</i>',
  any: '🔗 لینک یا یوزرنیم مقصد تبلیغ را بفرستید.\n<i>مثال: @mychannel یا https://t.me/mychannel/12</i>',
};
