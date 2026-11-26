// Runs on each `callback_query` update (inline button taps).

import { handleCallback } from '../lib/router.js';
import { makeIo } from '../lib/io.js';

export default async function (callbackQuery, ctx) {
  try {
    return await handleCallback(callbackQuery, ctx);
  } catch (e) {
    console.error('callback handler failed', e);
    try {
      const io = makeIo(ctx, { chatId: callbackQuery.from.id, callback: { id: callbackQuery.id } });
      await io.toast('⚠️ خطایی رخ داد. دوباره تلاش کنید.', true);
    } catch (e2) {
      console.error('error toast failed', e2);
    }
    if (ctx && ctx.test === true) throw e;
  }
}
