const Conversion = require('../models/conversion.model');
const WatchLink = require('../models/watchLink.model');
const AuditLog = require('../models/audit.model');
const logger = require('../utils/logger');

// 1x1 transparent GIF (base64 decoded binary)
const TRANSPARENT_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

/**
 * Internal helper — resolve watch context from a token.
 * WatchLink may have expired (3h TTL). If it's gone, we accept ad_id from body.
 * Returns { ad_id, marketer_id, msisdn } or null.
 */
async function resolveContext(token, bodyAdId) {
  const watch = await WatchLink.findOne({ token }).lean();
  if (watch) {
    return {
      ad_id: watch.ad_id,
      marketer_id: watch.marketer_id,
      msisdn: watch.msisdn || null
    };
  }

  // WatchLink has expired — fall back to AuditLog for ad/marketer context
  const audit = await AuditLog.findOne({ token }).sort({ timestamp: -1 }).lean();
  if (audit) {
    return {
      ad_id: audit.ad_id,
      marketer_id: audit.marketer_id,
      msisdn: audit.msisdn || null
    };
  }

  // Last resort: caller may have supplied ad_id directly in body
  if (bodyAdId) {
    const Ad = require('../models/ad.model');
    const ad = await Ad.findById(bodyAdId).select('marketer_id').lean();
    if (ad) {
      return {
        ad_id: ad._id,
        marketer_id: ad.marketer_id,
        msisdn: null
      };
    }
  }

  return null;
}

/**
 * POST /conversion/:token
 * Records a post-click/post-view conversion for a watch session.
 * Body (optional): { ad_id, type, value, meta }
 * Public — called server-to-server from the advertiser's platform.
 */
exports.recordPostback = async (req, res, next) => {
  try {
    const { token } = req.params;
    if (!token) return res.status(400).json({ status: false, error: 'token is required' });

    const { ad_id: bodyAdId, type = 'conversion', value = 0, meta = {} } = req.body;

    const ctx = await resolveContext(token, bodyAdId);
    if (!ctx) {
      return res.status(404).json({ status: false, error: 'Token not found and no fallback ad_id provided' });
    }

    const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().split(',')[0].trim();
    const user_agent = req.headers['user-agent'] || '';

    const conversion = await Conversion.create({
      token,
      ad_id: ctx.ad_id,
      marketer_id: ctx.marketer_id,
      msisdn: ctx.msisdn,
      type,
      value: Number(value) || 0,
      meta,
      source: 'postback',
      ip,
      user_agent
    });

    logger.info(`ConversionController.recordPostback - conversion recorded token=${token} ad=${ctx.ad_id}`);

    res.json({ status: true, conversion_id: conversion._id, message: 'Conversion recorded' });
  } catch (err) {
    logger.error(`ConversionController.recordPostback - ${err.message}`);
    next(err);
  }
};

/**
 * GET /conversion/:token/pixel.gif
 * Records a conversion via pixel fire and returns a 1x1 transparent GIF.
 * Public — embedded as <img> tag on post-conversion pages.
 * Query params (optional): type, value
 */
exports.recordPixel = async (req, res, next) => {
  try {
    const { token } = req.params;
    const { ad_id: bodyAdId, type = 'pixel_fire', value = 0 } = req.query;

    if (token) {
      const ctx = await resolveContext(token, bodyAdId);

      if (ctx) {
        const ip = (req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').toString().split(',')[0].trim();
        const user_agent = req.headers['user-agent'] || '';

        await Conversion.create({
          token,
          ad_id: ctx.ad_id,
          marketer_id: ctx.marketer_id,
          msisdn: ctx.msisdn,
          type: String(type),
          value: Number(value) || 0,
          meta: {},
          source: 'pixel',
          ip,
          user_agent
        });

        logger.info(`ConversionController.recordPixel - pixel fired token=${token} ad=${ctx.ad_id}`);
      } else {
        logger.warn(`ConversionController.recordPixel - context not resolved for token=${token}`);
      }
    }

    // Always return the transparent GIF regardless of lookup outcome
    res.set('Content-Type', 'image/gif');
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    res.end(TRANSPARENT_GIF);
  } catch (err) {
    logger.error(`ConversionController.recordPixel - ${err.message}`);
    // Return the gif even on error so the advertiser page is not broken
    res.set('Content-Type', 'image/gif');
    res.end(TRANSPARENT_GIF);
  }
};

/**
 * GET /conversion/stats/:adId
 * Returns conversion stats for a given ad.
 * Protected — marketers and admins can query their own ads.
 */
exports.getStats = async (req, res, next) => {
  try {
    const { adId } = req.params;
    if (!adId) return res.status(400).json({ status: false, error: 'adId is required' });

    // Authorisation: admins can view any ad; marketers only their own.
    if (req.user && req.user.role === 'marketer') {
      const Ad = require('../models/ad.model');
      const ad = await Ad.findById(adId).select('marketer_id').lean();
      if (!ad) return res.status(404).json({ status: false, error: 'Ad not found' });
      if (String(ad.marketer_id) !== String(req.user.user_id)) {
        return res.status(403).json({ status: false, error: 'Not authorised to view this ad' });
      }
    }

    const [conversions, viewCount, clickCount] = await Promise.all([
      Conversion.countDocuments({ ad_id: adId }),
      AuditLog.countDocuments({ ad_id: adId, type: 'completed' }),
      AuditLog.countDocuments({ ad_id: adId, type: 'click' })
    ]);

    const conversionRate = viewCount > 0
      ? parseFloat(((conversions / viewCount) * 100).toFixed(2))
      : 0;

    const clickConversionRate = clickCount > 0
      ? parseFloat(((conversions / clickCount) * 100).toFixed(2))
      : 0;

    // Breakdown by type
    const typeBreakdown = await Conversion.aggregate([
      { $match: { ad_id: new (require('mongoose').Types.ObjectId)(adId) } },
      { $group: { _id: '$type', count: { $sum: 1 }, total_value: { $sum: '$value' } } },
      { $sort: { count: -1 } }
    ]);

    logger.info(`ConversionController.getStats - ad=${adId} conversions=${conversions}`);

    res.json({
      status: true,
      stats: {
        ad_id: adId,
        conversions,
        views_completed: viewCount,
        clicks: clickCount,
        conversion_rate: conversionRate,
        click_conversion_rate: clickConversionRate,
        by_type: typeBreakdown
      }
    });
  } catch (err) {
    logger.error(`ConversionController.getStats - ${err.message}`);
    next(err);
  }
};
