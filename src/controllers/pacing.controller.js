'use strict';

const Ad = require('../models/ad.model');
const Marketer = require('../models/marketer.model');
const { computePacing, computeAlerts } = require('../utils/budgetPacing');
const logger = require('../utils/logger');

/**
 * GET /pacing/campaign/:adId
 *
 * Returns the pacing object for a single campaign (ad).
 * Protected: req.user is populated by verifyToken.
 * A marketer may only query their own campaigns; admin can query any.
 */
exports.getCampaignPacing = async (req, res, next) => {
  try {
    const { adId } = req.params;
    const { user_id, role } = req.user;

    logger.info(`PacingController.getCampaignPacing - adId: ${adId}, requester: ${user_id} (${role})`);

    const ad = await Ad.findById(adId).lean();
    if (!ad) {
      return res.status(404).json({ status: false, error: 'Ad not found' });
    }

    // Marketers can only see their own ads
    if (role === 'marketer' && String(ad.marketer_id) !== String(user_id)) {
      return res.status(403).json({ status: false, error: 'Forbidden: not your campaign' });
    }

    const marketer = await Marketer.findById(ad.marketer_id).lean();
    if (!marketer) {
      return res.status(404).json({ status: false, error: 'Marketer not found for this ad' });
    }

    const pacing = await computePacing(ad, marketer);

    res.json({
      status: true,
      ad_id: adId,
      campaign_name: ad.campaign_name || ad.title,
      ad_status: ad.status,
      pacing,
    });
  } catch (err) {
    logger.error(`PacingController.getCampaignPacing - ${err.message}`);
    next(err);
  }
};

/**
 * GET /pacing/alerts?marketerId=<id>
 *
 * Returns an array of wallet + campaign alerts for a marketer.
 * - Admin: must pass ?marketerId=<id> query param.
 * - Marketer: marketerId is inferred from req.user.user_id (query param ignored if role=marketer).
 */
exports.getAlerts = async (req, res, next) => {
  try {
    const { user_id, role } = req.user;

    let marketerId;
    if (role === 'admin') {
      marketerId = req.query.marketerId;
      if (!marketerId) {
        return res.status(400).json({ status: false, error: 'marketerId query param required for admin' });
      }
    } else {
      // Marketer role: use their own ID
      marketerId = user_id;
    }

    logger.info(`PacingController.getAlerts - marketerId: ${marketerId}, requester: ${user_id} (${role})`);

    const marketer = await Marketer.findById(marketerId).lean();
    if (!marketer) {
      return res.status(404).json({ status: false, error: 'Marketer not found' });
    }

    const ads = await Ad.find({ marketer_id: marketerId }).lean();

    const alerts = await computeAlerts(marketer, ads);

    res.json({
      status: true,
      marketer_id: marketerId,
      alerts,
      total: alerts.length,
      critical: alerts.filter(a => a.level === 'critical').length,
      warning: alerts.filter(a => a.level === 'warning').length,
    });
  } catch (err) {
    logger.error(`PacingController.getAlerts - ${err.message}`);
    next(err);
  }
};

const {
  calculateEvenPacing,
  calculateAsapPacing,
  banditOptimizer,
  frequencyCapper,
} = require('../utils/pacing.engine');

/**
 * POST /pacing/evaluate
 * Evaluate campaign budget pacing with Even Smooth or ASAP Burst strategy
 */
exports.evaluatePacing = async (req, res, next) => {
  try {
    const {
      strategy = 'even_smooth',
      totalDailyBudget = 1000,
      spentToday = 0,
      currentHour = null,
      startHour = 6,
      endHour = 22,
      remainingBudget = null,
      currentMinuteSpend = 0,
      maxSpendPerMinute = 200,
      burstMultiplier = 5.0,
    } = req.body;

    let result;
    if (strategy === 'asap_burst') {
      result = calculateAsapPacing({
        remainingBudget: remainingBudget !== null ? remainingBudget : Math.max(0, totalDailyBudget - spentToday),
        currentMinuteSpend,
        maxSpendPerMinute,
        burstMultiplier,
      });
    } else {
      result = calculateEvenPacing({
        totalDailyBudget,
        spentToday,
        currentHour,
        startHour,
        endHour,
      });
    }

    return res.json({
      status: true,
      result,
    });
  } catch (err) {
    logger.error(`PacingController.evaluatePacing - ${err.message}`);
    next(err);
  }
};

/**
 * POST /pacing/bandit/select
 * Select best performing creative using UCB1 or Epsilon-Greedy
 */
exports.selectBanditCreative = async (req, res, next) => {
  try {
    const {
      creatives = [],
      algorithm = 'ucb1',
      epsilon = 0.15,
      explorationConstant = 1.414,
      metric = 'vtr',
    } = req.body;

    if (!creatives || creatives.length === 0) {
      return res.status(400).json({ status: false, error: 'creatives array is required' });
    }

    const decision = banditOptimizer.selectCreative(creatives, {
      algorithm,
      epsilon,
      explorationConstant,
      metric,
    });

    return res.json({
      status: true,
      decision,
    });
  } catch (err) {
    logger.error(`PacingController.selectBanditCreative - ${err.message}`);
    next(err);
  }
};

/**
 * POST /pacing/bandit/feedback
 * Record performance feedback (impressions, completions, clicks, conversions)
 */
exports.recordBanditFeedback = async (req, res, next) => {
  try {
    const { creativeId, impression = 1, completed = 0, click = 0, conversion = 0 } = req.body;
    if (!creativeId) {
      return res.status(400).json({ status: false, error: 'creativeId is required' });
    }

    const updatedArm = banditOptimizer.recordReward(creativeId, {
      impression,
      completed,
      click,
      conversion,
    });

    return res.json({
      status: true,
      arm: updatedArm,
    });
  } catch (err) {
    logger.error(`PacingController.recordBanditFeedback - ${err.message}`);
    next(err);
  }
};

/**
 * GET /pacing/bandit/stats
 */
exports.getBanditStats = async (req, res) => {
  return res.json({
    status: true,
    stats: banditOptimizer.getStats(),
  });
};

/**
 * POST /pacing/frequency/check
 * Dynamic sliding-window frequency cap evaluation
 */
exports.checkFrequencyCap = async (req, res, next) => {
  try {
    const {
      identifier,
      adId = 'global',
      maxImpressions = 3,
      windowSeconds = 3600,
      cooldownSeconds = 0,
    } = req.body;

    const evaluation = frequencyCapper.checkFrequencyCap({
      identifier,
      adId,
      maxImpressions,
      windowSeconds,
      cooldownSeconds,
    });

    return res.json({
      status: true,
      evaluation,
    });
  } catch (err) {
    logger.error(`PacingController.checkFrequencyCap - ${err.message}`);
    next(err);
  }
};

/**
 * POST /pacing/frequency/record
 */
exports.recordFrequencyImpression = async (req, res, next) => {
  try {
    const { identifier, adId = 'global' } = req.body;
    const count = frequencyCapper.recordImpression({ identifier, adId });
    return res.json({
      status: true,
      recorded: true,
      current_window_count: count,
    });
  } catch (err) {
    logger.error(`PacingController.recordFrequencyImpression - ${err.message}`);
    next(err);
  }
};

