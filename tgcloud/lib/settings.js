// Read and change settings across the three layers. Every change is audited.

import { all, get, run, parseJson } from './db.js';
import * as R from './registry.js';

const sidOf = (scope, sid) => (scope === R.GLOBAL ? '' : String(sid));

async function campaignAdType(campaignId) {
  const row = await get('SELECT ad_type FROM campaigns WHERE id = :id', { id: Number(campaignId) });
  return row ? row.ad_type : null;
}

async function loadLayers(adType, campaignId) {
  const rows = await all(
    `SELECT scope, key, value FROM settings
     WHERE (scope = 'g' AND scope_id = '')
        OR (scope = 't' AND scope_id = :t)
        OR (scope = 'c' AND scope_id = :c)`,
    { t: adType || '\u0000', c: campaignId === null || campaignId === undefined ? '\u0000' : String(campaignId) },
  );
  const layers = {};
  for (const r of rows) layers[`${r.scope}:${r.key}`] = parseJson(r.value, null);
  return layers;
}

const pick = (layers, scope, key) => (`${scope}:${key}` in layers ? layers[`${scope}:${key}`] : R.MISSING);

/** The value that applies for a key: campaign > ad type > global > default. */
export async function getSetting(key, { adType = null, campaignId = null } = {}) {
  const d = R.getDef(key);
  if (campaignId !== null && !adType) adType = await campaignAdType(campaignId);
  const layers = await loadLayers(adType, campaignId);
  return R.resolve(d, { g: pick(layers, 'g', key), t: pick(layers, 't', key), c: pick(layers, 'c', key) })[0];
}

/** Many keys at once, one query. */
export async function getSettings(keys, { adType = null } = {}) {
  const layers = await loadLayers(adType, null);
  const out = {};
  for (const key of keys) {
    const d = R.getDef(key);
    out[key] = R.resolve(d, { g: pick(layers, 'g', key), t: pick(layers, 't', key) })[0];
  }
  return out;
}

/** Every setting visible at a scope with the value that applies and where it comes from. */
export async function effectiveAll(scope, sid) {
  let adType = null;
  let campaignId = null;
  if (scope === R.ADTYPE) adType = sid;
  if (scope === R.CAMPAIGN) {
    campaignId = Number(sid);
    adType = await campaignAdType(campaignId);
  }
  const layers = await loadLayers(adType, campaignId);
  return R.keysForScope(scope, adType).map((d) => {
    const [value, source] = R.resolve(d, {
      g: pick(layers, 'g', d.key),
      t: scope !== R.GLOBAL ? pick(layers, 't', d.key) : R.MISSING,
      c: scope === R.CAMPAIGN ? pick(layers, 'c', d.key) : R.MISSING,
    });
    return {
      def: d,
      value,
      source,
      own: `${scope}:${d.key}` in layers,
      display: R.formatValue(d, value),
      unset: R.isUnset(d, value),
    };
  });
}

async function checkScope(d, scope, sid) {
  if (!d.scopes.includes(scope)) throw new R.SettingError('این تنظیم در این سطح قابل تغییر نیست');
  let adType = null;
  if (scope === R.ADTYPE) {
    if (!(sid in R.AD_TYPES)) throw new R.SettingError('نوع تبلیغ ناشناخته');
    adType = sid;
  } else if (scope === R.CAMPAIGN) {
    adType = await campaignAdType(sid);
    if (!adType) throw new R.SettingError('کمپین پیدا نشد');
  }
  if (scope !== R.GLOBAL && !R.applies(d, adType)) throw new R.SettingError('این تنظیم برای این نوع تبلیغ کاربرد ندارد');
}

async function audit(actor, action, target, before, after, reason = '') {
  await run(
    `INSERT INTO audit_log (actor, action, target, before, after, reason, created_at)
     VALUES (:a, :ac, :t, :b, :af, :r, unixepoch())`,
    { a: actor, ac: action, t: target, b: JSON.stringify(before ?? null), af: JSON.stringify(after ?? null), r: reason },
  );
}
export { audit };

/** Parse admin input, store it at the scope and log the change. Returns the stored value. */
export async function setSetting({ scope, sid, key, raw, actor }) {
  const d = R.getDef(key);
  await checkScope(d, scope, sid);
  const value = R.parseValue(d, raw);
  const scopeId = sidOf(scope, sid);
  const old = await get('SELECT value FROM settings WHERE scope = :s AND scope_id = :i AND key = :k', {
    s: scope, i: scopeId, k: key,
  });
  await run(
    `INSERT INTO settings (scope, scope_id, key, value, updated_by, updated_at)
     VALUES (:s, :i, :k, :v, :a, unixepoch())
     ON CONFLICT(scope, scope_id, key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    { s: scope, i: scopeId, k: key, v: JSON.stringify(value), a: actor },
  );
  const shown = (v) => (d.type === 'secret' && v ? R.formatValue(d, v) : v);
  await audit(actor, 'setting_set', `${scope}:${scopeId}:${key}`, old ? shown(parseJson(old.value, null)) : null, shown(value));
  return value;
}

/** Remove the override at this scope so the value falls back to the layer above. */
export async function clearSetting({ scope, sid, key, actor }) {
  const scopeId = sidOf(scope, sid);
  const old = await get('SELECT value FROM settings WHERE scope = :s AND scope_id = :i AND key = :k', {
    s: scope, i: scopeId, k: key,
  });
  await run('DELETE FROM settings WHERE scope = :s AND scope_id = :i AND key = :k', { s: scope, i: scopeId, k: key });
  const d = R.getDef(key);
  const shown = (v) => (d.type === 'secret' && v ? R.formatValue(d, v) : v);
  await audit(actor, 'setting_clear', `${scope}:${scopeId}:${key}`, old ? shown(parseJson(old.value, null)) : null, null);
}
