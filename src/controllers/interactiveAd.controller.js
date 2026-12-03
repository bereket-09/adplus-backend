const mongoose = require('mongoose');
const InteractiveAd = require('../models/interactiveAd.model');
const WatchLink = require('../models/watchLink.model');
const Ad = require('../models/ad.model');
const AuditLog = require('../models/audit.model');
const Reward = require('../models/reward.model');
const ProofOfAttentionEngine = require('../utils/attention.engine');
const logger = require('../utils/logger');

/**
 * Internal helper — resolves watch context or ad context from token and/or body ad_id
 */
async function resolveContext(token, bodyAdId) {
  if (token) {
    const watch = await WatchLink.findOne({ token }).lean();
    if (watch) {
      return {
        ad_id: watch.ad_id,
        marketer_id: watch.marketer_id,
        msisdn: watch.msisdn || null,
        token: watch.token,
        watch
      };
    }

    const audit = await AuditLog.findOne({ token }).sort({ timestamp: -1 }).lean();
    if (audit) {
      return {
        ad_id: audit.ad_id,
        marketer_id: audit.marketer_id,
        msisdn: audit.msisdn || null,
        token,
        watch: null
      };
    }
  }

  if (bodyAdId) {
    const ad = await Ad.findById(bodyAdId).select('marketer_id').lean();
    if (ad) {
      return {
        ad_id: ad._id,
        marketer_id: ad.marketer_id,
        msisdn: null,
        token: token || null,
        watch: null
      };
    }
  }

  return null;
}

/**
 * Helper to update moving average attention score on interactive ad document
 */
function updateStatsAttention(interactiveDoc, attentionScore) {
  const currentTotal = interactiveDoc.stats.total_interactions || 0;
  const currentAvg = interactiveDoc.stats.average_attention_score || 0;
  const newTotal = currentTotal + 1;
  interactiveDoc.stats.total_interactions = newTotal;
  interactiveDoc.stats.average_attention_score = parseFloat(
    (((currentAvg * currentTotal) + attentionScore) / newTotal).toFixed(2)
  );
}

/**
 * GET /interactive/config/:adId
 * Fetches the interactive configuration for a given ad
 */
exports.getConfig = async (req, res, next) => {
  try {
    const { adId } = req.params;
    if (!adId || !mongoose.isValidObjectId(adId)) {
      return res.status(400).json({ status: false, error: 'Valid adId is required' });
    }

    let config = await InteractiveAd.findOne({ ad_id: adId });
    if (!config) {
      // Check if ad exists
      const ad = await Ad.findById(adId).lean();
      if (!ad) {
        return res.status(404).json({ status: false, error: 'Ad not found' });
      }
      // Return default skeleton
      config = {
        ad_id: ad._id,
        marketer_id: ad.marketer_id,
        is_active: false,
        survey: { enabled: false },
        playable: { enabled: false },
        shoppable: { enabled: false },
        lead_capture: { enabled: false },
        dynamic_end_card: { enabled: false }
      };
    }

    res.json({
      status: true,
      config
    });
  } catch (err) {
    logger.error(`InteractiveAdController.getConfig - ${err.message}`);
    next(err);
  }
};

/**
 * POST /interactive/config/:adId
 * Creates or updates rich media configuration for an ad (Marketer / Admin)
 */
exports.saveConfig = async (req, res, next) => {
  try {
    const { adId } = req.params;
    if (!adId || !mongoose.isValidObjectId(adId)) {
      return res.status(400).json({ status: false, error: 'Valid adId is required' });
    }

    const ad = await Ad.findById(adId);
    if (!ad) {
      return res.status(404).json({ status: false, error: 'Ad not found' });
    }

    // Marketer authorization check
    if (req.user && req.user.role === 'marketer' && String(ad.marketer_id) !== String(req.user.user_id)) {
      return res.status(403).json({ status: false, error: 'Not authorized to modify this ad configuration' });
    }

    const { survey, playable, shoppable, lead_capture, dynamic_end_card, is_active } = req.body;

    let doc = await InteractiveAd.findOne({ ad_id: adId });
    if (!doc) {
      doc = new InteractiveAd({
        ad_id: ad._id,
        marketer_id: ad.marketer_id
      });
    }

    if (survey !== undefined) doc.survey = survey;
    if (playable !== undefined) doc.playable = playable;
    if (shoppable !== undefined) doc.shoppable = shoppable;
    if (lead_capture !== undefined) doc.lead_capture = lead_capture;
    if (dynamic_end_card !== undefined) doc.dynamic_end_card = dynamic_end_card;
    if (is_active !== undefined) doc.is_active = is_active;

    await doc.save();
    logger.info(`InteractiveAdController.saveConfig - Config saved for ad ${adId}`);

    res.json({
      status: true,
      message: 'Interactive configuration saved successfully',
      config: doc
    });
  } catch (err) {
    logger.error(`InteractiveAdController.saveConfig - ${err.message}`);
    next(err);
  }
};

/**
 * POST /interactive/survey/submit
 * Records survey answers, evaluates proof of attention, and awards bonus
 */
exports.submitSurvey = async (req, res, next) => {
  try {
    const { token, ad_id, answers, telemetry = {}, meta } = req.body;

    const ctx = await resolveContext(token, ad_id);
    if (!ctx) {
      return res.status(404).json({ status: false, error: 'Watch session or ad not found' });
    }

    if (!Array.isArray(answers) || answers.length === 0) {
      return res.status(400).json({ status: false, error: 'answers array is required' });
    }

    // 1. Proof of Attention Verification
    const attentionResult = ProofOfAttentionEngine.analyzeTelemetry(telemetry);

    // 2. Fetch Interactive Configuration
    let interactiveDoc = await InteractiveAd.findOne({ ad_id: ctx.ad_id });
    if (!interactiveDoc) {
      interactiveDoc = await InteractiveAd.create({
        ad_id: ctx.ad_id,
        marketer_id: ctx.marketer_id
      });
    }

    // 3. Compute Bonus Reward
    let bonusAwarded = 0;
    const bonusConfig = interactiveDoc.survey?.reward_bonus || {};
    if (attentionResult.verified) {
      bonusAwarded = bonusConfig.bonus_points || 25;
    } else {
      bonusAwarded = Math.round((bonusConfig.bonus_points || 25) * (attentionResult.attention_score / 100));
    }

    // 4. Record Survey Response
    interactiveDoc.survey_submissions.push({
      msisdn: ctx.msisdn,
      token: ctx.token,
      answers,
      bonus_awarded: bonusAwarded,
      attention_score: attentionResult.attention_score,
      submitted_at: new Date()
    });

    interactiveDoc.stats.survey_completions = (interactiveDoc.stats.survey_completions || 0) + 1;
    updateStatsAttention(interactiveDoc, attentionResult.attention_score);
    await interactiveDoc.save();

    // 5. Audit Log
    await AuditLog.create({
      type: 'survey_submission',
      msisdn: ctx.msisdn,
      token: ctx.token,
      ad_id: ctx.ad_id,
      marketer_id: ctx.marketer_id,
      timestamp: new Date(),
      fraud_detected: !attentionResult.verified,
      request_payload: {
        answers_count: answers.length,
        bonus_awarded: bonusAwarded,
        attention_score: attentionResult.attention_score,
        anomalies: attentionResult.anomalies
      }
    });

    logger.info(`InteractiveAdController.submitSurvey - Survey recorded ad=${ctx.ad_id} bonus=${bonusAwarded} score=${attentionResult.attention_score}`);

    res.json({
      status: true,
      message: 'Survey response recorded successfully',
      bonus_awarded: bonusAwarded,
      attention: attentionResult
    });
  } catch (err) {
    logger.error(`InteractiveAdController.submitSurvey - ${err.message}`);
    next(err);
  }
};

/**
 * POST /interactive/playable/result
 * Verifies mini-game performance, evaluates attention telemetry, and awards multipliers
 */
exports.submitPlayableResult = async (req, res, next) => {
  try {
    const { token, ad_id, game_type, score = 0, outcome_data = {}, telemetry = {} } = req.body;

    const ctx = await resolveContext(token, ad_id);
    if (!ctx) {
      return res.status(404).json({ status: false, error: 'Watch session or ad not found' });
    }

    // 1. Evaluate Proof of Attention
    const attentionResult = ProofOfAttentionEngine.analyzeTelemetry(telemetry);

    // 2. Fetch Interactive Configuration
    let interactiveDoc = await InteractiveAd.findOne({ ad_id: ctx.ad_id });
    if (!interactiveDoc) {
      interactiveDoc = await InteractiveAd.create({
        ad_id: ctx.ad_id,
        marketer_id: ctx.marketer_id
      });
    }

    const playableConfig = interactiveDoc.playable || {};
    const maxMultiplier = playableConfig.max_multiplier || 3.0;
    const baseBonus = playableConfig.reward_bonus?.base_bonus || 10;

    let multiplierEarned = 1.0;
    let bonusPointsAwarded = baseBonus;

    // Verify game score & calculate multiplier
    if (attentionResult.verified) {
      if (game_type === 'spin_wheel' && outcome_data.segment_multiplier) {
        multiplierEarned = Math.min(maxMultiplier, Math.max(1.0, Number(outcome_data.segment_multiplier)));
      } else if (game_type === 'scratch_card' && outcome_data.multiplier) {
        multiplierEarned = Math.min(maxMultiplier, Math.max(1.0, Number(outcome_data.multiplier)));
      } else if (typeof score === 'number' && score > 0) {
        const threshold = playableConfig.score_threshold || 100;
        const ratio = Math.min(1.0, score / threshold);
        multiplierEarned = parseFloat((1.0 + (ratio * (maxMultiplier - 1.0))).toFixed(2));
      }

      bonusPointsAwarded = Math.round(baseBonus * multiplierEarned);
    } else {
      multiplierEarned = 1.0;
      bonusPointsAwarded = Math.round(baseBonus * (attentionResult.attention_score / 100));
    }

    // 3. Save playable submission
    interactiveDoc.playable_results.push({
      msisdn: ctx.msisdn,
      token: ctx.token,
      game_type: game_type || playableConfig.game_type || 'spin_wheel',
      score: Number(score) || 0,
      multiplier_earned: multiplierEarned,
      bonus_points_awarded: bonusPointsAwarded,
      outcome_data,
      attention_score: attentionResult.attention_score,
      submitted_at: new Date()
    });

    interactiveDoc.stats.playable_completions = (interactiveDoc.stats.playable_completions || 0) + 1;
    updateStatsAttention(interactiveDoc, attentionResult.attention_score);
    await interactiveDoc.save();

    // 4. Audit Log
    await AuditLog.create({
      type: 'playable_result',
      msisdn: ctx.msisdn,
      token: ctx.token,
      ad_id: ctx.ad_id,
      marketer_id: ctx.marketer_id,
      timestamp: new Date(),
      fraud_detected: !attentionResult.verified,
      request_payload: {
        game_type,
        score,
        multiplier_earned: multiplierEarned,
        bonus_points_awarded: bonusPointsAwarded,
        attention_score: attentionResult.attention_score,
        anomalies: attentionResult.anomalies
      }
    });

    logger.info(`InteractiveAdController.submitPlayableResult - Playable recorded ad=${ctx.ad_id} mult=${multiplierEarned} bonus=${bonusPointsAwarded}`);

    res.json({
      status: true,
      message: 'Playable result verified and bonus awarded',
      multiplier_earned: multiplierEarned,
      bonus_points_awarded: bonusPointsAwarded,
      attention: attentionResult
    });
  } catch (err) {
    logger.error(`InteractiveAdController.submitPlayableResult - ${err.message}`);
    next(err);
  }
};

/**
 * POST /interactive/lead/capture
 * Captures advertiser lead with consent and allocates reward bonus
 */
exports.submitLead = async (req, res, next) => {
  try {
    const { token, ad_id, lead_data = {}, consent = true, telemetry = {} } = req.body;

    const ctx = await resolveContext(token, ad_id);
    if (!ctx) {
      return res.status(404).json({ status: false, error: 'Watch session or ad not found' });
    }

    if (!consent) {
      return res.status(400).json({ status: false, error: 'User consent is required for lead capture' });
    }

    if (!lead_data || Object.keys(lead_data).length === 0) {
      return res.status(400).json({ status: false, error: 'lead_data cannot be empty' });
    }

    // 1. Proof of Attention Verification
    const attentionResult = ProofOfAttentionEngine.analyzeTelemetry(telemetry);

    // 2. Fetch Interactive Configuration
    let interactiveDoc = await InteractiveAd.findOne({ ad_id: ctx.ad_id });
    if (!interactiveDoc) {
      interactiveDoc = await InteractiveAd.create({
        ad_id: ctx.ad_id,
        marketer_id: ctx.marketer_id
      });
    }

    // 3. Validate Required Form Fields if configured
    const configuredFields = interactiveDoc.lead_capture?.fields || [];
    for (const field of configuredFields) {
      if (field.required && !lead_data[field.field_name]) {
        return res.status(400).json({
          status: false,
          error: `Required field '${field.label || field.field_name}' is missing`
        });
      }
    }

    // 4. Calculate Lead Reward Bonus
    const bonusConfig = interactiveDoc.lead_capture?.reward_bonus || {};
    let bonusAwarded = 0;
    if (attentionResult.verified) {
      bonusAwarded = bonusConfig.bonus_points || 50;
    } else {
      bonusAwarded = Math.round((bonusConfig.bonus_points || 50) * (attentionResult.attention_score / 100));
    }

    const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().split(',')[0].trim();
    const user_agent = req.headers['user-agent'] || '';

    // 5. Store Lead Submission
    interactiveDoc.lead_submissions.push({
      msisdn: ctx.msisdn,
      token: ctx.token,
      lead_data,
      consent_granted: Boolean(consent),
      bonus_awarded: bonusAwarded,
      attention_score: attentionResult.attention_score,
      ip,
      user_agent,
      submitted_at: new Date()
    });

    interactiveDoc.stats.leads_collected = (interactiveDoc.stats.leads_collected || 0) + 1;
    updateStatsAttention(interactiveDoc, attentionResult.attention_score);
    await interactiveDoc.save();

    // 6. Audit Log
    await AuditLog.create({
      type: 'lead_capture',
      msisdn: ctx.msisdn,
      token: ctx.token,
      ad_id: ctx.ad_id,
      marketer_id: ctx.marketer_id,
      timestamp: new Date(),
      fraud_detected: !attentionResult.verified,
      request_payload: {
        lead_fields: Object.keys(lead_data),
        bonus_awarded: bonusAwarded,
        attention_score: attentionResult.attention_score,
        anomalies: attentionResult.anomalies
      }
    });

    logger.info(`InteractiveAdController.submitLead - Lead captured ad=${ctx.ad_id} bonus=${bonusAwarded}`);

    res.json({
      status: true,
      message: 'Lead captured successfully',
      bonus_awarded: bonusAwarded,
      attention: attentionResult
    });
  } catch (err) {
    logger.error(`InteractiveAdController.submitLead - ${err.message}`);
    next(err);
  }
};

/**
 * GET /interactive/stats/:adId
 * Returns rich media analytics and metrics for an ad
 */
exports.getStats = async (req, res, next) => {
  try {
    const { adId } = req.params;
    if (!adId || !mongoose.isValidObjectId(adId)) {
      return res.status(400).json({ status: false, error: 'Valid adId is required' });
    }

    const doc = await InteractiveAd.findOne({ ad_id: adId }).lean();
    if (!doc) {
      return res.json({
        status: true,
        stats: {
          ad_id: adId,
          total_interactions: 0,
          survey_completions: 0,
          playable_completions: 0,
          leads_collected: 0,
          average_attention_score: 0
        }
      });
    }

    res.json({
      status: true,
      stats: {
        ad_id: doc.ad_id,
        ...doc.stats,
        survey_submissions_count: doc.survey_submissions?.length || 0,
        playable_results_count: doc.playable_results?.length || 0,
        lead_submissions_count: doc.lead_submissions?.length || 0
      }
    });
  } catch (err) {
    logger.error(`InteractiveAdController.getStats - ${err.message}`);
    next(err);
  }
};
