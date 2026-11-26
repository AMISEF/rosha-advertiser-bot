// Runs when a user blocks or unblocks the bot, so broadcasts skip blocked users.

import { handleMyChatMember } from '../lib/router.js';

export default async function (update) {
  try {
    await handleMyChatMember(update);
  } catch (e) {
    console.error('my_chat_member handler failed', e);
  }
}
