const Marketer = require('../models/marketer.model');
const WatchLink = require('../models/watchLink.model');
const Ad = require('../models/ad.model');
const Reward = require('../models/reward.model');
const MarketerTransaction = require('../models/marketerTransaction.model');
const logger = require('./logger');
const webhookBus = require('./webhookBus');

/**
 * Canonical billing models. Old string values are aliased for backward compat.
 *   cpv      (view_only / standard)  -> charge cost_per_view on complete
 *   cpv_cpc  (view_and_click)        -> charge cost_per_view on complete + cost_per_click on click
 *   cpc      (click_only)            -> charge cost_per_click on click only
 */
const BILLING = {
  view_only: 'cpv',
  standard: 'cpv',
  cpv: 'cpv',
  view_and_click: 'cpv_cpc',
  cpv_cpc: 'cpv_cpc',
  click_only: 'cpc',
  cpc: 'cpc',
};

exports.normalizeBilling = (model) => BILLING[model] || 'cpv';
exports.chargesOnView = (model) => exports.normalizeBilling(model) !== 'cpc';
exports.chargesOnClick = (model) => exports.normalizeBilling(model) !== 'cpv';

/**
 * Pause every ad belonging to a marketer (wallet exhausted) and refresh the cache.
 */
async function pauseMarketerAds(marketer_id) {
  await Ad.updateMany({ marketer_id, status: 'active' }, { status: 'paused' });
  require('./adEngine').invalidateCache();
}

/**
 * Shared deduction routine. Decrements BOTH the campaign (ad) budget and the
 * marketer wallet so the active-ads serve filter (ad.remaining_budget > 0) stays
 * truthful. House ads are never charged.
 */
async function deduct(marketer_id, ad_id, cost, reason) {
  const marketer = await Marketer.findById(marketer_id);
  const ad = await Ad.findById(ad_id);
  if (!marketer || !ad) {
    logger.error(`RewardEngine.deduct - marketer/ad missing | marketer_id: ${marketer_id}, ad_id: ${ad_id}`);
    return null;
  }
  if (ad.is_house) {
    logger.info(`RewardEngine.deduct - house ad, no charge | ad_id: ${ad_id}`);
    return marketer;
  }
  if (!cost || cost <= 0) return marketer;

  const previous_budget = marketer.remaining_budget;
  marketer.remaining_budget = Math.max(0, marketer.remaining_budget - cost);

  // Drain the campaign budget too (when the ad has its own allocation).
  if (typeof ad.remaining_budget === 'number') {
    ad.remaining_budget = Math.max(0, ad.remaining_budget - cost);
    if (ad.remaining_budget <= 0 && ad.status === 'active') {
      ad.status = 'paused';
      logger.info(`RewardEngine.deduct - campaign budget exhausted, pausing ad ${ad_id}`);
      webhookBus.publish(webhookBus.EVENTS.CAMPAIGN_PAUSED, {
        scope: 'campaign',
        campaign_id: ad._id,
        campaign_name: ad.campaign_name,
        marketer_id: ad.marketer_id,
        reason: 'Campaign budget allocation exhausted',
        timestamp: new Date().toISOString(),
      });
    }
    await ad.save();
  }

  await marketer.save();

  if (marketer.remaining_budget <= 0) {
    await pauseMarketerAds(marketer_id);
    logger.info(`RewardEngine.deduct - wallet depleted, pausing all ads | marketer_id: ${marketer_id}`);
    webhookBus.publish(webhookBus.EVENTS.CAMPAIGN_PAUSED, {
      scope: 'marketer',
      marketer_id,
      reason: 'Marketer wallet balance depleted',
      timestamp: new Date().toISOString(),
    });
  }
  require('./adEngine').invalidateCache();

  await MarketerTransaction.create({
    marketer_id: marketer._id,
    type: 'deduction',
    amount: cost,
    previous_budget,
    new_budget: marketer.remaining_budget,
    reason,
    description: `${reason} for ad ${ad._id}`,
  });

  logger.info(`RewardEngine.deduct - charged ${cost} (${reason}) | wallet ${previous_budget} -> ${marketer.remaining_budget}`);
  return marketer;
}

/**
 * Charge for a completed view (CPV). Used by cpv and cpv_cpc billing models.
 */
exports.deductBudget = async (marketer_id, ad_id) => {
  const ad = await Ad.findById(ad_id).lean();
  const cost = (ad && ad.cost_per_view) || 1;
  return deduct(marketer_id, ad_id, cost, 'Ad watched deduction');
};

/**
 * Charge for a click (CPC). Used by cpv_cpc and cpc billing models.
 * Uses the ad's cost_per_click, falling back to 50% of CPV for legacy ads.
 */
exports.deductClickBudget = async (marketer_id, ad_id) => {
  const ad = await Ad.findById(ad_id).lean();
  if (!ad) return null;
  const clickCost = ad.cost_per_click > 0 ? ad.cost_per_click : (ad.cost_per_view || 0.1) * 0.5;
  return deduct(marketer_id, ad_id, clickCost, 'Ad click deduction');
};

/**
 * Grant a reward to the viewer for a watch session.
 */
exports.grantReward = async (msisdn, token) => {
  logger.info(`RewardEngine.grantReward - Granting reward | msisdn: ${msisdn}, token: ${token}`);

  const watch = await WatchLink.findOne({ token });
  if (!watch) {
    logger.error(`RewardEngine.grantReward - Watch session not found | token: ${token}`);
    throw { status: 404, message: 'watch session not found for reward' };
  }

  // Idempotency: never grant twice for the same watch session.
  const existing = await Reward.findOne({ token });
  if (existing) {
    logger.info(`RewardEngine.grantReward - Reward already granted | token: ${token}`);
    return { granted: true, offer_id: existing.offer_id, reward_id: existing._id, duplicate: true };
  }

  const offerId = `OFFER-${Date.now()}-${Math.floor(Math.random() * 1000000)}`;

  const reward = await Reward.create({
    msisdn,
    token,
    ad_id: watch.ad_id,
    offer_id: offerId,
    status: 'granted',
  });

  // Emit reward.disbursed outbound webhook event
  webhookBus.publish(webhookBus.EVENTS.REWARD_DISBURSED, {
    msisdn,
    token,
    offer_id: offerId,
    reward_id: reward._id,
    ad_id: watch.ad_id,
    timestamp: new Date().toISOString(),
  });

  logger.info(`RewardEngine.grantReward - Reward stored | MSISDN: ${msisdn}, token: ${token}, offerId: ${offerId}, reward_id: ${reward._id}`);
  return { granted: true, offer_id: offerId, reward_id: reward._id };
};
