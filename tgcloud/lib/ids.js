// Random identifiers: idempotency keys and check codes.

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I to avoid misreading

function randomBytes(n) {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function randomCode(length = 10) {
  let out = '';
  for (const b of randomBytes(length)) out += ALPHABET[b % ALPHABET.length];
  return out;
}

/** Unique key for one confirm screen, so a double tap posts only once. */
export function newKey(prefix) {
  const hex = Array.from(randomBytes(12), (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}:${hex}`;
}
