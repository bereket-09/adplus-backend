const WatchLink = require('../models/watchLink.model');
const Meta = require('../utils/meta');
const AuditLog = require('../models/audit.model');
const RewardEngine = require('../utils/rewardEngine');
const logger = require('../utils/logger');
const watchLinkFSM = require('../fsm/watchLink.fsm');
const HateoasEngine = require('../hateoas/hateoas.engine');
const ProofOfViewEngine = require('../utils/povEngine');
const Ad = require('../models/ad.model');
const webhookBus = require('../utils/webhookBus');

/**
 * Core function to update a watch session for started/completed
 */
async function updateWatchSession(watch, metaDecoded, nextStatus, timeField) {
  const fraudFlags = [];

  if (metaDecoded.payload.ip !== watch.meta_json?.ip && watch.meta_json) fraudFlags.push('IP_MISMATCH');
  if (metaDecoded.payload.deviceInfo?.model !== watch.meta_json?.deviceInfo?.model && watch.meta_json) fraudFlags.push('DEVICE_CHANGE');
  if (metaDecoded.payload.userAgent !== watch.meta_json?.userAgent && watch.meta_json) fraudFlags.push('USER_AGENT_CHANGE');

  watch.fraud_flags = [...(watch.fraud_flags || []), ...fraudFlags];
  watch.meta_json = metaDecoded.payload;

  // Execute FSM transition
  await watchLinkFSM.transition(watch, nextStatus, { watch, metaDecoded });

  // Update timestamp
  watch[timeField] = new Date();
  await watch.save();

  // Audit Log
  await AuditLog.create({
    type: nextStatus,
    msisdn: watch.msisdn,
    token: watch.token,
    ad_id: watch.ad_id,
    marketer_id: watch.marketer_id,
    timestamp: new Date(),
    ip: metaDecoded.payload.ip,
    user_agent: metaDecoded.payload.userAgent,
    device_info: metaDecoded.payload.deviceInfo,
    location: metaDecoded.payload.location,
    request_payload: metaDecoded.payload,
    fraud_detected: fraudFlags.length > 0
  });

  return watch;
}

/**
 * Video start tracking (Proof-of-View Initiation)
 */
exports.start = async (req, res, next) => {
  try {
    const { token, meta, secure_key, session_ticket } = req.body;
    const ticket = session_ticket || secure_key;

    if (!token || !meta || !ticket) {
      return res.status(400).json({ status: false, error: 'token, meta, and session_ticket required' });
    }

    const watch = await WatchLink.findOne({ token });
    if (!watch) return res.status(404).json({ status: false, error: 'Watch token not found' });

    // Verify HMAC session ticket signature
    const verifiedTicket = ProofOfViewEngine.verifySessionTicket(ticket);
    if (!verifiedTicket.valid) {
      return res.status(403).json({ status: false, error: `Invalid cryptographic session key: ${verifiedTicket.reason}` });
    }

    if (!['pending', 'opened'].includes(watch.status)) {
      return res.status(403).json({
        status: false,
        error: `Cannot start when status is '${watch.status}'`
      });
    }

    if (watch.expires_at < new Date()) {
      return res.status(410).json({ status: false, error: 'Link Expired' });
    }

    const metaDecoded = Meta.decodeAndValidate(meta, req);
    if (!metaDecoded.valid) {
      return res.status(400).json({ status: false, error: 'Invalid security metadata' });
    }

    watch.last_ping_at = new Date();
    watch.heartbeat_count = 0;
    await updateWatchSession(watch, metaDecoded, 'started', 'started_at');

    logger.info(`TrackController.start - User started watching token ${token}`);

    const decorated = HateoasEngine.decorateWatchLink(watch);

    res.json({
      status: true,
      watch_status: 'started',
      fraud_flags: watch.fraud_flags,
      session_ticket: ticket,
      secure_key: ticket,
      _actions: decorated._actions,
      _links: decorated._links,
    });

  } catch (err) {
    logger.error(`WatchLinkController.start - ${err.message}`);
    next(err);
  }
};

/**
 * Video Progress & Telemetry Ping (Proof-of-View Heartbeat & Drop-off Tracker)
 */
exports.ping = async (req, res, next) => {
  try {
    const { token, position, duration, playback_rate, is_visible, session_ticket, secure_key } = req.body;
    const ticket = session_ticket || secure_key;

    if (!token || position === undefined || !ticket) {
      return res.status(400).json({ status: false, error: 'token, position, and session_ticket required' });
    }

    const watch = await WatchLink.findOne({ token });
    if (!watch) return res.status(404).json({ status: false, error: 'Watch token not found' });

    // Verify HMAC session ticket signature
    const verifiedTicket = ProofOfViewEngine.verifySessionTicket(ticket);
    if (!verifiedTicket.valid) {
      return res.status(403).json({ status: false, error: 'Invalid cryptographic session key' });
    }

    if (watch.status === 'completed') {
      return res.json({ status: true, message: 'Playback already completed' });
    }

    // Telemetry validation
    const heartbeatValidation = ProofOfViewEngine.validateHeartbeat(watch, {
      position: Number(position),
      duration: Number(duration || watch.duration || 30),
      playback_rate: Number(playback_rate || 1.0),
      is_visible: Boolean(is_visible !== false),
    });

    if (heartbeatValidation.flags.length > 0) {
      watch.fraud_flags = [...(watch.fraud_flags || []), ...heartbeatValidation.flags];
    }

    // Update positions and heartbeats
    watch.last_position = position;
    if (position > (watch.max_position_reached || 0)) {
      watch.max_position_reached = position;
    }
    watch.drop_off_point = position;
    watch.last_ping_at = new Date();
    watch.heartbeat_count = (watch.heartbeat_count || 0) + 1;

    await watch.save();

    res.json({
      status: true,
      last_position: watch.last_position,
      max_position: watch.max_position_reached,
      heartbeats: watch.heartbeat_count,
      telemetry: {
        verified: heartbeatValidation.valid,
        drop_off_point: watch.drop_off_point,
      }
    });

  } catch (err) {
    logger.error(`WatchLinkController.ping - ${err.message}`);
    next(err);
  }
};

/**
 * Video complete tracking + reward (Proof-of-View Final Verification)
 */
exports.complete = async (req, res, next) => {
  try {
    const { token, meta, session_ticket, secure_key } = req.body;
    const ticket = session_ticket || secure_key;

    if (!token || !meta || !ticket) {
      return res.status(400).json({ status: false, error: 'token, meta, and session_ticket required' });
    }

    const watch = await WatchLink.findOne({ token });
    if (!watch) return res.status(404).json({ status: false, error: 'Watch token not found' });

    // Verify HMAC session ticket signature
    const verifiedTicket = ProofOfViewEngine.verifySessionTicket(ticket);
    if (!verifiedTicket.valid) {
      return res.status(403).json({ status: false, error: 'Invalid cryptographic session key' });
    }

    if (watch.status !== 'started') {
      await AuditLog.create({
        type: 'fraud_attempt_completion_without_start',
        msisdn: watch.msisdn,
        token: watch.token,
        ad_id: watch.ad_id,
        marketer_id: watch.marketer_id,
        timestamp: new Date(),
        fraud_detected: true,
        request_payload: meta
      });

      return res.status(403).json({
        status: false,
        error: `Cannot complete video in '${watch.status}' state`
      });
    }

    const metaDecoded = Meta.decodeAndValidate(meta, req);
    if (!metaDecoded.valid) {
      return res.status(400).json({ status: false, error: 'Invalid security metadata' });
    }

    // Load ad to get duration and billing model
    const ad = await Ad.findById(watch.ad_id).lean();
    const adDuration = ad?.duration || watch.duration || 30;

    // Proof-of-View Cryptographic and Real-Time Wall-Clock Evaluation
    const povResult = ProofOfViewEngine.evaluateCompletion(watch, adDuration);

    if (!povResult.qualified) {
      logger.warn(`WatchLinkController.complete - PoV failed for token ${token}: ${povResult.reasons.join(', ')}`);
      await AuditLog.create({
        type: 'pov_failed_completion',
        msisdn: watch.msisdn,
        token: watch.token,
        ad_id: watch.ad_id,
        marketer_id: watch.marketer_id,
        timestamp: new Date(),
        fraud_detected: true,
        request_payload: { reasons: povResult.reasons, metrics: povResult.metrics }
      });

      webhookBus.publish(webhookBus.EVENTS.FRAUD_FLAGGED, {
        token: watch.token,
        msisdn: watch.msisdn,
        ad_id: watch.ad_id,
        marketer_id: watch.marketer_id,
        reasons: povResult.reasons,
        metrics: povResult.metrics,
        timestamp: new Date().toISOString(),
      });

      return res.status(403).json({
        status: false,
        error: 'Playback verification incomplete. The full video must be watched in real-time to claim rewards.',
        reasons: povResult.reasons,
        metrics: povResult.metrics,
      });
    }

    await updateWatchSession(watch, metaDecoded, 'completed', 'completed_at');

    // Emit ad.completed outbound webhook event
    webhookBus.publish(webhookBus.EVENTS.AD_COMPLETED, {
      token: watch.token,
      msisdn: watch.msisdn,
      ad_id: watch.ad_id,
      marketer_id: watch.marketer_id,
      duration: adDuration,
      metrics: povResult.metrics,
      timestamp: new Date().toISOString(),
    });

    const billing = RewardEngine.normalizeBilling(ad && ad.billing_model);

    // Charge for the view when billing model bills on view
    if (RewardEngine.chargesOnView(billing)) {
      await RewardEngine.deductBudget(watch.marketer_id, watch.ad_id);
    }

    // Grant viewer reward for view-billed models
    let reward = { granted: false };
    if (billing !== 'cpc') {
      reward = await RewardEngine.grantReward(watch.msisdn, watch.token);
      watch.reward_granted = reward.granted;
      watch.reward_offer_id = reward.offer_id;
      watch.reward_record_id = reward.reward_id;
      await watch.save();
    }

    // Refresh exposure window
    require('../utils/adEngine').invalidateExposure(watch.msisdn);

    const decorated = HateoasEngine.decorateWatchLink(watch);

    res.json({
      status: true,
      watch_status: 'completed',
      billing_model: billing,
      fraud_flags: watch.fraud_flags,
      reward: reward.granted ? 'granted' : (billing === 'cpc' ? 'pending_click' : 'not_granted'),
      reward_offer_id: reward.offer_id,
      reward_record_id: reward.reward_id,
      session_ticket: ticket,
      metrics: povResult.metrics,
      _actions: decorated._actions,
      _links: decorated._links,
    });

  } catch (err) {
    logger.error(`WatchLinkController.complete - ${err.message}`);
    next(err);
  }
};

/**
 * Ad Click Tracking
 */
exports.click = async (req, res, next) => {
  try {
    const { token } = req.params;
    if (!token) return res.status(400).json({ status: false, error: 'token required' });

    const watch = await WatchLink.findOne({ token });
    if (!watch) return res.status(404).json({ status: false, error: 'Watch token not found' });

    const ad = await Ad.findById(watch.ad_id);
    if (!ad) return res.status(404).json({ status: false, error: 'Ad not found' });

    const firstClick = !watch.clicked;
    watch.clicked = true;
    watch.clicked_at = watch.clicked_at || new Date();
    await watch.save();

    const billing = RewardEngine.normalizeBilling(ad.billing_model);
    let reward = { granted: false };

    if (firstClick && RewardEngine.chargesOnClick(billing)) {
      await RewardEngine.deductClickBudget(watch.marketer_id, ad._id);

      if (billing === 'cpc') {
        reward = await RewardEngine.grantReward(watch.msisdn, watch.token);
        watch.reward_granted = reward.granted;
        watch.reward_offer_id = reward.offer_id;
        watch.reward_record_id = reward.reward_id;
        await watch.save();
      }
    }

    res.json({
      status: true,
      message: 'Click recorded',
      billing_model: billing,
      reward: reward.granted ? 'granted' : undefined,
      reward_offer_id: reward.offer_id,
    });
  } catch (err) {
    logger.error(`WatchLinkController.click - ${err.message}`);
    next(err);
  }
};
