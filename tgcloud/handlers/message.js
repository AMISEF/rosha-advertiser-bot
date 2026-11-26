// Runs on each `message` update (payload: Message). Errors are logged and the
// user gets a friendly message instead of silence.

import { handleMessage } from '../lib/router.js';
import { makeIo } from '../lib/io.js';

export default async function (message, ctx) {
  try {
    return await handleMessage(message, ctx);
  } catch (e) {
    console.error('message handler failed', e);
    if (message && message.chat && message.chat.type === 'private') {
      try {
        await makeIo(ctx, { chatId: message.chat.id }).send('⚠️ خطایی رخ داد. لطفاً دوباره تلاش کنید.\nاگر تکرار شد با پشتیبانی تماس بگیرید. 🙏');
      } catch (e2) {
        console.error('error reply failed', e2);
      }
    }
    if (ctx && ctx.test === true) throw e;
  }
}
