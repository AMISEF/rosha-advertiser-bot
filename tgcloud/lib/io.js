// Everything a flow sends to Telegram goes through an Io object.
//
// Test mode: `npx tgcloud run handlers/message '<payload>' --ctx '{ test: true }'`
// passes ctx through as-is; real updates always carry ctx.update. In test mode
// write calls are recorded and logged instead of being sent, so the whole bot
// can be exercised on the platform without messaging anyone.

import { api, BotApiError } from 'sdk';

const READ_ONLY = new Set(['getMe', 'getChat', 'getChatMember', 'getChatMemberCount']);

export function isTestCtx(ctx) {
  return !!ctx && ctx.test === true && !ctx.update;
}

let nextFakeId = 10_000;

export function makeIo(ctx, { chatId, callback = null }) {
  const test = isTestCtx(ctx);
  const outbox = [];
  let answered = false;

  async function call(method, params) {
    if (test && !READ_ONLY.has(method)) {
      outbox.push({ method, ...params });
      console.log('[TEST →]', method, JSON.stringify(params));
      if (method === 'sendMessage' || method === 'copyMessage') {
        return { message_id: ++nextFakeId, chat: { id: params.chat_id }, text: params.text };
      }
      return true;
    }
    return api[method](params);
  }

  async function sendTo(chat, text, extra = {}) {
    return call('sendMessage', {
      chat_id: chat,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      ...extra,
    });
  }

  /** Send to another user; never throws (they may have blocked the bot). */
  async function notify(chat, text, extra = {}) {
    try {
      await sendTo(chat, text, extra);
      return true;
    } catch (e) {
      console.warn('notify failed', chat, e && e.description);
      return false;
    }
  }

  async function edit(text, extra = {}) {
    if (!callback || !callback.messageId) return sendTo(chatId, text, extra);
    try {
      return await call('editMessageText', {
        chat_id: chatId,
        message_id: callback.messageId,
        text,
        parse_mode: 'HTML',
        link_preview_options: { is_disabled: true },
        ...extra,
      });
    } catch (e) {
      if (e instanceof BotApiError && /not modified/i.test(e.description || '')) return true;
      // Too old or not editable: send a fresh message instead.
      return sendTo(chatId, text, extra);
    }
  }

  async function toast(text = '', alert = false) {
    if (!callback || answered) return;
    answered = true;
    try {
      await call('answerCallbackQuery', { callback_query_id: callback.id, text, show_alert: alert });
    } catch (e) {
      console.warn('answerCallbackQuery failed', e && e.description);
    }
  }

  return {
    test,
    outbox,
    chatId,
    call,
    send: (text, extra) => sendTo(chatId, text, extra),
    sendTo,
    notify,
    edit,
    toast,
    get answered() {
      return answered;
    },
  };
}

let cachedMe = null;
export async function botUsername(fallback) {
  if (cachedMe) return cachedMe.username;
  try {
    cachedMe = await api.getMe();
    return cachedMe.username;
  } catch {
    return fallback;
  }
}
