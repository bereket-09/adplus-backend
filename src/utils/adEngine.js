const Ad = require('../models/ad.model');
const AuditLog = require('../models/audit.model');
const cache = require('./internalCache');
const logger = require('./logger');
const SystemConfig = require('../models/systemConfig.model');

const ACTIVE_ADS_CACHE_KEY = 'adengine:active_ads';
const ACTIVE_ADS_CACHE_TTL = 15_000; // 15s — fresh enough, avoids hammering DB

/**
 * Engine knobs. Defaults are sensible; override at runtime via setConfig()
 * (e.g. from systemConfig on boot) without touching this file.
 */
const config = {
  // Share of traffic steered to boosted/premium ads (the rest goes to normal).
  // Premium makes us more money, so we favour it — but never starve normal ads.
  PREMIUM_TRAFFIC_SHARE: 0.6,

  // Frequency capping (per subscriber, persisted via WatchLink history).
  FREQ_WINDOW_DAYS: 7,        // window over which exposures are counted
  MAX_PER_AD_PER_WINDOW: 5,   // hard cap: max times a user sees ONE ad in the window
  COOLDOWN_HOURS: 24,         // don't repeat an ad seen within this many hours (soft)

  // Cache per-subscriber exposure maps briefly to keep selection cheap under load.
  EXPOSURE_CACHE_TTL: 60_000,
};

exports.setConfig = (overrides = {}) => Object.assign(config, overrides);
exports.getConfig = () => ({ ...config });

/**
 * Load engine knobs from SystemConfig (DB) so values survive server restarts.
 * Keys: engine.premium_share, engine.freq_window_days, engine.max_per_ad, engine.cooldown_hours.
 * Call once after Mongoose connects; individual missing keys are silently skipped.
 */
exports.loadConfigFromDB = async () => {
  try {
    const rows = await SystemConfig.find({
      key: { $in: ['engine.premium_share', 'engine.freq_window_days', 'engine.max_per_ad', 'engine.cooldown_hours'] }
    }).lean();

    const overrides = {};
    for (const row of rows) {
      const v = parseFloat(row.value);
      if (isNaN(v)) continue;
      if (row.key === 'engine.premium_share')    overrides.PREMIUM_TRAFFIC_SHARE = v;
      if (row.key === 'engine.freq_window_days') overrides.FREQ_WINDOW_DAYS = v;
      if (row.key === 'engine.max_per_ad')       overrides.MAX_PER_AD_PER_WINDOW = v;
      if (row.key === 'engine.cooldown_hours')   overrides.COOLDOWN_HOURS = v;
    }

    if (Object.keys(overrides).length) {
      Object.assign(config, overrides);
      logger.info(`AdEngine.loadConfigFromDB - applied overrides: ${JSON.stringify(overrides)}`);
    }
  } catch (err) {
    logger.warn(`AdEngine.loadConfigFromDB - failed to load config from DB: ${err.message}`);
  }
};

/**
 * Active ads = approved, running, and still funded. House ads are funded by us
 * and bypass the budget filter (see getHouseAds).
 */
async function getActiveAds() {
  const cached = cache.get(ACTIVE_ADS_CACHE_KEY);
  if (cached) return cached;

  const activeAds = await Ad.find({
    status: 'active',
    is_house: { $ne: true },
    $or: [
      { remaining_budget: { $gt: 0 } },
      { remaining_budget: null },        // no per-campaign allocation -> wallet-funded
      { budget_allocation: null },
    ],
  }).sort({ priority: -1, created_at: 1 }).lean();

  cache.set(ACTIVE_ADS_CACHE_KEY, activeAds, ACTIVE_ADS_CACHE_TTL);
  return activeAds;
}

/**
 * House / fallback ads — shown when no paid ad is eligible so we ALWAYS serve
 * something (never an empty experience). Mark an ad with is_house: true to use it.
 */
async function getHouseAds() {
  const KEY = 'adengine:house_ads';
  const cached = cache.get(KEY);
  if (cached) return cached;
  const houseAds = await Ad.find({ is_house: true, status: 'active' })
    .sort({ priority: -1 }).lean();
  cache.set(KEY, houseAds, ACTIVE_ADS_CACHE_TTL);
  return houseAds;
}

/**
 * How many times has this subscriber already been served each ad within the
 * frequency window? Returns { [adId]: { count, lastServed } }. Cached briefly.
 */
async function getExposureMap(msisdn) {
  const KEY = `adengine:exposure:${msisdn}`;
  const cached = cache.get(KEY);
  if (cached) return cached;

  const since = new Date(Date.now() - config.FREQ_WINDOW_DAYS * 24 * 60 * 60 * 1000);
  // Source from AuditLog ('link_created'), which persists — WatchLink has a 3h TTL
  // and would be pruned long before the frequency window closes.
  const history = await AuditLog.find(
    { msisdn, type: 'link_created', timestamp: { $gte: since }, ad_id: { $ne: null } },
    { ad_id: 1, timestamp: 1 }
  ).lean();

  const map = {};
  for (const h of history) {
    const id = String(h.ad_id);
    if (!map[id]) map[id] = { count: 0, lastServed: null };
    map[id].count += 1;
    if (!map[id].lastServed || h.timestamp > map[id].lastServed) {
      map[id].lastServed = h.timestamp;
    }
  }
  cache.set(KEY, map, config.EXPOSURE_CACHE_TTL);
  return map;
}

/**
 * Apply frequency capping. Splits candidates into:
 *   eligible  - under the cap and outside cooldown (preferred)
 *   cooled    - under the cap but seen recently (use only if nothing fresher)
 * Ads that hit MAX_PER_AD_PER_WINDOW are dropped entirely.
 */
function applyFrequencyCap(ads, exposure) {
  const now = Date.now();
  const cooldownMs = config.COOLDOWN_HOURS * 60 * 60 * 1000;
  const eligible = [];
  const cooled = [];

  for (const ad of ads) {
    const seen = exposure[String(ad._id)];
    if (!seen) { eligible.push(ad); continue; }
    if (seen.count >= config.MAX_PER_AD_PER_WINDOW) continue; // capped out
    const recentlySeen = seen.lastServed && (now - new Date(seen.lastServed).getTime()) < cooldownMs;
    (recentlySeen ? cooled : eligible).push(ad);
  }
  return { eligible, cooled };
}

/**
 * Priority-weighted pick that honours the premium traffic share. Ads the user
 * has seen less are weighted higher so exposure spreads out instead of repeating.
 */
function pickWeighted(ads, exposure) {
  if (ads.length === 0) return null;

  const premium = ads.filter(a => a.rate_tier === 'premium');
  const normal = ads.filter(a => a.rate_tier !== 'premium');

  // Decide which pool to draw from based on the configured share.
  let pool;
  if (premium.length && normal.length) {
    pool = Math.random() < config.PREMIUM_TRAFFIC_SHARE ? premium : normal;
  } else {
    pool = premium.length ? premium : normal;
  }

  // Weight = priority, boosted by how "fresh" the ad is for this user.
  const weighted = [];
  for (const ad of pool) {
    const seen = exposure[String(ad._id)];
    const freshnessBoost = seen ? 1 : 2;                 // unseen ads get 2x
    const weight = Math.max(1, (ad.priority || 5)) * freshnessBoost;
    for (let i = 0; i < weight; i++) weighted.push(ad);
  }
  return weighted[Math.floor(Math.random() * weighted.length)];
}

/**
 * Apply audience targeting spec against the viewer context.
 * Returns true if the ad matches (or has no targeting set for a dimension).
 * Empty/absent arrays mean "match all" for that dimension.
 *
 * @param {object} ad       - ad document (lean)
 * @param {object} context  - { deviceType?, platform?, country?, hour? }
 */
function matchesTargeting(ad, context) {
  const t = ad.targeting;
  if (!t) return true; // no spec = match everything

  if (t.device_types && t.device_types.length && context.deviceType) {
    if (!t.device_types.includes(context.deviceType)) return false;
  }
  if (t.platforms && t.platforms.length && context.platform) {
    if (!t.platforms.includes(context.platform)) return false;
  }
  if (t.countries && t.countries.length && context.country) {
    if (!t.countries.includes(context.country)) return false;
  }
  if (t.hours && t.hours.length && context.hour != null) {
    if (!t.hours.includes(context.hour)) return false;
  }
  return true;
}

/**
 * Select the best ad for a subscriber.
 *   1. funded active ads, frequency-capped, premium-weighted   (preferred)
 *   2. capped-but-cooled ads if nothing fresh is left
 *   3. house/fallback ad so we never serve nothing
 * Always returns an ad (or null only if there are literally zero ads anywhere).
 *
 * @param {string} msisdn
 * @param {object} options - { tags?: string[], deviceType?, platform?, country?, hour? }
 */
exports.selectAd = async (msisdn, options = {}) => {
  let activeAds = await getActiveAds();

  // Optional tag targeting (falls back to all if no match).
  if (options.tags && options.tags.length) {
    const tagged = activeAds.filter(ad => ad.tags && ad.tags.some(t => options.tags.includes(t)));
    if (tagged.length) activeAds = tagged;
  }

  // Audience targeting — filter by device_types / platforms / countries / hours.
  // Build context from options; only defined keys participate in matching.
  const viewerContext = {
    deviceType: options.deviceType,
    platform: options.platform,
    country: options.country,
    hour: options.hour != null ? options.hour : undefined,
  };
  const hasContext = Object.values(viewerContext).some(v => v != null);
  if (hasContext) {
    const targeted = activeAds.filter(ad => matchesTargeting(ad, viewerContext));
    // Graceful fallback: if targeting removes every candidate, serve the full pool.
    if (targeted.length) activeAds = targeted;
    else logger.info(`AdEngine.selectAd - targeting filtered all ads for ${msisdn}, serving full pool`);
  }

  if (activeAds.length) {
    const exposure = await getExposureMap(msisdn);
    const { eligible, cooled } = applyFrequencyCap(activeAds, exposure);

    const fromEligible = pickWeighted(eligible, exposure);
    if (fromEligible) return fromEligible;

    // Nothing fresh, but some capped-but-cooled ads remain — better than a repeat
    // of an over-shown ad or an empty screen.
    const fromCooled = pickWeighted(cooled, exposure);
    if (fromCooled) {
      logger.info(`AdEngine.selectAd - serving cooled ad to ${msisdn} (no fresh inventory)`);
      return fromCooled;
    }
    logger.info(`AdEngine.selectAd - all paid ads capped for ${msisdn}, trying house ad`);
  } else {
    logger.warn('AdEngine.selectAd - no funded active ads, falling back to house ad');
  }

  // House / fallback inventory so we always serve something.
  const houseAds = await getHouseAds();
  if (houseAds.length) {
    return houseAds[Math.floor(Math.random() * houseAds.length)];
  }

  // Absolute last resort: any active ad, ignoring caps (keeps the funnel alive).
  if (activeAds.length) return activeAds[0];
  return null;
};

/** Invalidate the active/house ad caches (call after ad create/update/approve/pause). */
exports.invalidateCache = () => {
  cache.del(ACTIVE_ADS_CACHE_KEY);
  cache.del('adengine:house_ads');
};

/** Drop a subscriber's cached exposure map (e.g. after they complete a watch). */
exports.invalidateExposure = (msisdn) => cache.del(`adengine:exposure:${msisdn}`);

/** Stats for the admin dashboard / health check. */
exports.getStats = () => ({
  cached_ads: cache.get(ACTIVE_ADS_CACHE_KEY)?.length || 0,
  premium_share: config.PREMIUM_TRAFFIC_SHARE,
  max_per_ad_per_window: config.MAX_PER_AD_PER_WINDOW,
  freq_window_days: config.FREQ_WINDOW_DAYS,
  cooldown_hours: config.COOLDOWN_HOURS,
  cache_ttl_ms: ACTIVE_ADS_CACHE_TTL,
});
