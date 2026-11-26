// Static configuration. Business values (prices, minimums, addresses, support
// username...) are NOT here: admins set them from the in-bot panel (/admin).

export const BRAND = 'روشا';
export const BOT_USERNAME_FALLBACK = 'RoshaAgencybot';

// The owner (main admin). Always an admin and cannot be removed from the panel.
export const OWNER_ID = 814256165;

// Numeric IDs that are always admins. Other admins are added from the panel (🛠 → 👮 مدیران).
export const ADMIN_IDS = [OWNER_ID];

// Limits that protect the bot, not business rules.
export const LIMITS = {
  channelsPerUser: 20,
  noteMaxLength: 500,
  reasonMaxLength: 300,
  pageSize: 6,
  historyPageSize: 8,
  broadcastMaxPerRun: 300,
  sessionTtlSeconds: 24 * 3600,
};

// IDs used by automated tests (`tgcloud run ... --ctx '{ test: true }'`). Never real users.
export const TEST_ID_MIN = 900_000_000_000;
