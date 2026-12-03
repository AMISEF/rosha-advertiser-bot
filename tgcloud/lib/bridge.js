// Link to the publisher bot (@AdsRoshabot) over Telegram's bot-to-bot messages (Bot API 10.0).
//
// Serverless endpoints accept only Mini App calls, so the two bots cannot call each other over
// HTTP. Instead each side sends the other a private text message:
//
//   ROSHA1 <ts> <sig|-> <json>      json = { path, body }
//
// Telegram itself proves which bot sent it (from.is_bot + from.username), and when both bots have
// `bridge.secret` set the message is also signed: sig = HMAC-SHA256(secret, "<ts>.<json>").
// The receiver never answers a bridge message, so two bots can never loop.
//
// Out: /bridge/campaign/upsert on every status change of a network order (member, uploader, view, daily).
// In : /bridge/events  { events: [{ event_id, type: join|leave|progress|close, campaign_id, ... }] }

import { api } from 'sdk';
import { run, isUniqueError } from './db.js';
import { getSetting } from './settings.js';
import { getOrder, metaOf, setDelivered, completeOrder, closeOrder } from './orders.js';
import { formatUsdt } from './money.js';
import { faNum } from './digits.js';
import { kb, btn } from './ui.js';

export const PREFIX = 'ROSHA1';
const TOLERANCE = 600; // seconds a signed message stays valid (Telegram can delay delivery)
const NETWORK_TYPES = ['member', 'uploader', 'view', 'daily'];
const NET_STATUS = { active: 'running', paused: 'paused', done: 'done', canceled: 'cancelled', rejected: 'cancelled' };

const nowUnix = () => Math.floor(Date.now() / 1000);

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sign(secret, ts, body) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(`${ts}.${body}`)));
}

function sameText(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function encode(path, body, secret, ts = nowUnix()) {
  const json = JSON.stringify({ path, body });
  const sig = secret ? await sign(secret, ts, json) : '-';
  return `${PREFIX} ${ts} ${sig} ${json}`;
}

/** Parse and check a bridge message. Returns { path, body } or null. */
export async function decode(text, secret, now = nowUnix()) {
  const m = /^ROSHA1 (\d{1,12}) ([0-9a-f]{64}|-) (\{[\s\S]*\})$/.exec(String(text || ''));
  if (!m) return null;
  const [, ts, sig, json] = m;
  if (Math.abs(now - Number(ts)) > TOLERANCE) return null;
  if (secret && !sameText(await sign(secret, ts, json), sig)) return null;
  try {
    const msg = JSON.parse(json);
    return typeof msg?.path === 'string' ? msg : null;
  } catch {
    return null;
  }
}

async function config() {
  const [peer, secret] = await Promise.all([getSetting('bridge.peer_bot'), getSetting('bridge.secret')]);
  return { peer: String(peer || '').replace(/^@/, ''), secret: secret || '' };
}

/** True when the message comes from the configured peer bot (checked before anything else). */
export async function isFromPeer(msg) {
  if (!msg?.from?.is_bot || msg.chat?.type !== 'private') return false;
  const { peer } = await config();
  return !!peer && String(msg.from.username || '').toLowerCase() === peer.toLowerCase();
}

/** Keep a short trail of bridge traffic (last 500 rows) to check the link. Never throws. */
export async function logBridge(dir, path, result) {
  try {
    await run('INSERT INTO bridge_log (dir, path, result, created_at) VALUES (:d, :p, :r, unixepoch())', {
      d: dir, p: String(path || '').slice(0, 64), r: String(result || '').slice(0, 300),
    });
    await run('DELETE FROM bridge_log WHERE id <= (SELECT MAX(id) FROM bridge_log) - 500');
  } catch (e) {
    console.warn('bridge log failed', e?.message || e);
  }
}

export async function send(path, body) {
  const { peer, secret } = await config();
  if (!peer) return false;
  try {
    await api.sendMessage({ chat_id: `@${peer}`, text: await encode(path, body, secret) });
  } catch (e) {
    await logBridge('out', path, `error: ${e?.description || e?.message || e}`);
    throw e;
  }
  await logBridge('out', path, 'sent');
  return true;
}

// ---------------------------------------------------------------- out: campaigns

function usernameOf(o) {
  const meta = metaOf(o);
  if (meta.username) return String(meta.username).replace(/^@/, '');
  const m = /^(?:@|https?:\/\/t\.me\/)([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i.exec(String(o.target || '').trim());
  return m ? m[1] : null;
}

export function campaignPayload(o) {
  const meta = metaOf(o);
  const quota = Number(o.quantity) + (['member', 'uploader'].includes(o.ad_type) ? Number(o.refills || 0) : 0);
  const iso = (t) => (Number(t) ? new Date(Number(t) * 1000).toISOString() : null);
  return {
    id: Number(o.id),
    ad_type: o.ad_type,
    title: String(o.note || o.target || `#${o.id}`).slice(0, 256),
    unit_price: Number(o.unit_price),
    quota,
    status: NET_STATUS[o.status] || 'paused',
    grade: o.grade || null,
    meta,
    chat_id: Number(meta.chat_id || 0),
    username: usernameOf(o),
    starts_at: iso(o.starts_at),
    ends_at: iso(o.ends_at),
  };
}

/** Tell the publisher bot about an order's current state. Never throws: the order flow must not fail on it. */
export async function syncOrder(id) {
  try {
    const o = await getOrder(id);
    if (!o || !NETWORK_TYPES.includes(o.ad_type) || !(o.status in NET_STATUS)) return false;
    // A network that never saw the order does not need to hear that it ended.
    if (['rejected', 'canceled'].includes(o.status) && !metaOf(o).synced) return false;
    const sent = await send('/bridge/campaign/upsert', campaignPayload(o));
    if (sent && !metaOf(o).synced) {
      await run('UPDATE campaigns SET meta = json_set(meta, \'$.synced\', 1) WHERE id = :id', { id: o.id });
    }
    return sent;
  } catch (e) {
    console.warn(`bridge sync of order ${id} failed: ${e?.description || e?.message || e}`);
    return false;
  }
}

// ---------------------------------------------------------------- in: events

/** Claim an event id once; false if it was already applied. */
async function claim(eventId) {
  try {
    await run('INSERT INTO bridge_events (event_id, created_at) VALUES (:e, unixepoch())', { e: String(eventId).slice(0, 128) });
    return true;
  } catch (e) {
    if (isUniqueError(e)) return false;
    throw e;
  }
}

/** The order ended on the network: tell the advertiser (as the admin buttons do). Never throws. */
async function notifyDone(res) {
  if (!res?.order) return;
  const o = res.order;
  try {
    await api.sendMessage({
      chat_id: Number(o.user_id),
      parse_mode: 'HTML',
      text:
        `✅ <b>سفارش #${faNum(o.id)} تکمیل شد!</b> 🎉

` +
        `💸 هزینه نهایی: <b>${formatUsdt(Number(o.charged))}</b>
` +
        (res.refunded > 0 ? `↩️ برگشت به کیف پول: <b>${formatUsdt(res.refunded)}</b>
` : '') +
        `
ممنون که روشا را انتخاب کردید. 🙏`,
      reply_markup: kb([[btn('📋 جزئیات', `o:v:${o.id}`), btn('🚀 سفارش جدید', 'o:new')]]),
    });
    if (res.commission > 0 && res.referrerId) {
      await api.sendMessage({
        chat_id: res.referrerId,
        parse_mode: 'HTML',
        text: `🎁 <b>پورسانت جدید!</b>

<b>${formatUsdt(res.commission)}</b> از سفارش زیرمجموعه شما به کیف پولتان اضافه شد.`,
      });
    }
  } catch (e) {
    console.warn(`bridge: notify for order ${o.id} failed: ${e?.description || e?.message || e}`);
  }
}

async function deliver(o, delivered) {
  const next = Math.min(Number(o.quantity), Math.max(Number(o.delivered), delivered));
  if (next > Number(o.delivered)) await setDelivered(o.id, next);
  if (next >= Number(o.quantity)) {
    const res = await completeOrder(o.id, null);
    await syncOrder(o.id);
    await notifyDone(res);
  }
}

/** Apply one event. Returns a short word for logs. */
export async function applyEvent(ev) {
  if (!ev?.event_id || !ev.campaign_id) return 'bad';
  const o = await getOrder(ev.campaign_id);
  if (!o || !['active', 'paused'].includes(o.status)) return 'inactive';
  if (!(await claim(ev.event_id))) return 'duplicate';
  switch (ev.type) {
    case 'join':
      await deliver(o, Number(o.delivered) + 1);
      return 'join';
    case 'progress':
      await deliver(o, Number(ev.delivered) || 0);
      return 'progress';
    case 'close': {
      const res = await closeOrder(o.id, null);
      await syncOrder(o.id);
      await notifyDone(res);
      return 'close';
    }
    case 'leave':
      // The member was already paid for; refills under a guarantee stay an admin decision.
      return 'leave';
    default:
      return 'unknown';
  }
}

/** Handle a message from the peer bot. Never replies. */
export async function receive(msg) {
  const { secret } = await config();
  const m = await decode(msg.text, secret);
  if (!m) {
    console.warn('bridge: rejected message from peer (format, time or signature)');
    await logBridge('in', '', 'rejected');
    return { bridge: 'rejected' };
  }
  if (m.path === '/bridge/ping') {
    await logBridge('in', m.path, 'ping');
    return { bridge: 'ping' };
  }
  if (m.path !== '/bridge/events') {
    await logBridge('in', m.path, 'unknown_path');
    return { bridge: 'unknown_path' };
  }
  const out = [];
  for (const ev of Array.isArray(m.body?.events) ? m.body.events.slice(0, 50) : []) {
    try {
      out.push(await applyEvent(ev));
    } catch (e) {
      console.error('bridge event failed', ev?.event_id, e);
      out.push('error');
    }
  }
  await logBridge('in', m.path, out.join(','));
  return { bridge: out };
}
