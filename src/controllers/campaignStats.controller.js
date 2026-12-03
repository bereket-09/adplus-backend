const mongoose = require('mongoose');
const AuditLog = require('../models/audit.model');
const Reward = require('../models/reward.model');
const Ad = require('../models/ad.model');
const Marketer = require('../models/marketer.model');
const logger = require('../utils/logger');

/**
 * GET /stats/campaign/:adId
 * Returns aggregate totals for a single campaign, sourced entirely
 * from AuditLog (persistent) and Reward (persistent). WatchLink is
 * intentionally NOT used here because it has a 3-hour TTL.
 */
exports.getCampaignStats = async (req, res, next) => {
  try {
    const { adId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(adId)) {
      return res.status(400).json({ status: false, error: 'Invalid ad ID' });
    }

    const adObjectId = new mongoose.Types.ObjectId(adId);

    const ad = await Ad.findById(adObjectId).lean();
    if (!ad) {
      return res.status(404).json({ status: false, error: 'Ad not found' });
    }

    // Aggregate per audit-log type in one pass
    const auditCounts = await AuditLog.aggregate([
      { $match: { ad_id: adObjectId } },
      {
        $group: {
          _id: '$type',
          count: { $sum: 1 },
        },
      },
    ]);

    const countMap = {};
    for (const row of auditCounts) {
      if (row._id) countMap[row._id] = row.count;
    }

    const impressions = countMap['link_created'] || 0;
    const opens = countMap['opened'] || 0;
    const starts = countMap['started'] || 0;
    const completions = countMap['completed'] || 0;
    const clicks = countMap['click'] || countMap['clicked'] || 0;
    const smsSent = countMap['sms_sent'] || 0;

    const rewardsGranted = await Reward.countDocuments({ ad_id: adObjectId });

    const completionRate =
      impressions > 0 ? Math.round((completions / impressions) * 10000) / 100 : 0;
    const ctr =
      impressions > 0 && clicks > 0
        ? Math.round((clicks / impressions) * 10000) / 100
        : null;

    logger.info(`CampaignStatsController.getCampaignStats - adId: ${adId}`);

    res.json({
      status: true,
      ad_id: adId,
      campaign_name: ad.campaign_name,
      title: ad.title,
      stats: {
        impressions,
        opens,
        starts,
        completions,
        clicks,
        sms_sent: smsSent,
        rewards_granted: rewardsGranted,
        completion_rate: completionRate,
        ctr,
      },
    });
  } catch (err) {
    logger.error(`CampaignStatsController.getCampaignStats - ${err.message}`);
    next(err);
  }
};

/**
 * GET /stats/campaign/:adId/timeseries?days=7
 * Daily bucket breakdown for impressions, opens, starts, completions,
 * rewards. Aggregates from AuditLog and Reward over last N days.
 */
exports.getCampaignTimeseries = async (req, res, next) => {
  try {
    const { adId } = req.params;
    const days = Math.min(Math.max(parseInt(req.query.days) || 7, 1), 90);

    if (!mongoose.Types.ObjectId.isValid(adId)) {
      return res.status(400).json({ status: false, error: 'Invalid ad ID' });
    }

    const adObjectId = new mongoose.Types.ObjectId(adId);

    const since = new Date();
    since.setDate(since.getDate() - days);
    since.setHours(0, 0, 0, 0);

    // Daily buckets from AuditLog
    const auditDaily = await AuditLog.aggregate([
      {
        $match: {
          ad_id: adObjectId,
          timestamp: { $gte: since },
          type: { $in: ['link_created', 'opened', 'started', 'completed', 'click', 'clicked'] },
        },
      },
      {
        $group: {
          _id: {
            date: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
            type: '$type',
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { '_id.date': 1, '_id.type': 1 } },
    ]);

    // Daily buckets from Reward
    const rewardDaily = await Reward.aggregate([
      {
        $match: {
          ad_id: adObjectId,
          granted_at: { $gte: since },
        },
      },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$granted_at' } },
          rewards: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]);

    // Build a map keyed by date
    const bucketMap = {};

    for (const row of auditDaily) {
      const date = row._id.date;
      if (!bucketMap[date]) {
        bucketMap[date] = {
          date,
          impressions: 0,
          opens: 0,
          starts: 0,
          completions: 0,
          clicks: 0,
          rewards: 0,
        };
      }
      const t = row._id.type;
      if (t === 'link_created') bucketMap[date].impressions += row.count;
      else if (t === 'opened') bucketMap[date].opens += row.count;
      else if (t === 'started') bucketMap[date].starts += row.count;
      else if (t === 'completed') bucketMap[date].completions += row.count;
      else if (t === 'click' || t === 'clicked') bucketMap[date].clicks += row.count;
    }

    for (const row of rewardDaily) {
      const date = row._id;
      if (!bucketMap[date]) {
        bucketMap[date] = {
          date,
          impressions: 0,
          opens: 0,
          starts: 0,
          completions: 0,
          clicks: 0,
          rewards: 0,
        };
      }
      bucketMap[date].rewards += row.rewards;
    }

    // Fill in missing days so the chart always has a full range
    const timeseries = [];
    const cursor = new Date(since);
    const now = new Date();
    now.setHours(23, 59, 59, 999);

    while (cursor <= now) {
      const key = cursor.toISOString().slice(0, 10);
      timeseries.push(
        bucketMap[key] || {
          date: key,
          impressions: 0,
          opens: 0,
          starts: 0,
          completions: 0,
          clicks: 0,
          rewards: 0,
        }
      );
      cursor.setDate(cursor.getDate() + 1);
    }

    logger.info(`CampaignStatsController.getCampaignTimeseries - adId: ${adId}, days: ${days}`);

    res.json({
      status: true,
      ad_id: adId,
      days,
      timeseries,
    });
  } catch (err) {
    logger.error(`CampaignStatsController.getCampaignTimeseries - ${err.message}`);
    next(err);
  }
};

/**
 * GET /stats/marketer/:marketerId/overview
 * Rollup across ALL ads belonging to a marketer (AuditLog + Reward).
 * Also returns per-campaign breakdown.
 */
exports.getMarketerOverview = async (req, res, next) => {
  try {
    const { marketerId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(marketerId)) {
      return res.status(400).json({ status: false, error: 'Invalid marketer ID' });
    }

    const marketerObjectId = new mongoose.Types.ObjectId(marketerId);

    const marketer = await Marketer.findById(marketerObjectId).lean();
    if (!marketer) {
      return res.status(404).json({ status: false, error: 'Marketer not found' });
    }

    const ads = await Ad.find({ marketer_id: marketerObjectId }).lean();
    const adIds = ads.map((a) => a._id);

    if (adIds.length === 0) {
      return res.json({
        status: true,
        marketer_id: marketerId,
        marketer_name: marketer.name,
        totals: {
          impressions: 0,
          opens: 0,
          starts: 0,
          completions: 0,
          clicks: 0,
          rewards_granted: 0,
          completion_rate: 0,
          ctr: null,
        },
        campaigns: [],
      });
    }

    // Rollup audit counts per ad and type
    const auditRollup = await AuditLog.aggregate([
      { $match: { ad_id: { $in: adIds } } },
      {
        $group: {
          _id: { ad_id: '$ad_id', type: '$type' },
          count: { $sum: 1 },
        },
      },
    ]);

    // Reward rollup per ad
    const rewardRollup = await Reward.aggregate([
      { $match: { ad_id: { $in: adIds } } },
      {
        $group: {
          _id: '$ad_id',
          rewards: { $sum: 1 },
        },
      },
    ]);

    // Build per-campaign map
    const campaignMap = {};
    for (const ad of ads) {
      const idStr = ad._id.toString();
      campaignMap[idStr] = {
        ad_id: ad._id,
        campaign_name: ad.campaign_name,
        title: ad.title,
        status: ad.status,
        impressions: 0,
        opens: 0,
        starts: 0,
        completions: 0,
        clicks: 0,
        rewards_granted: 0,
        completion_rate: 0,
        ctr: null,
      };
    }

    for (const row of auditRollup) {
      const idStr = row._id.ad_id ? row._id.ad_id.toString() : null;
      if (!idStr || !campaignMap[idStr]) continue;
      const t = row._id.type;
      if (t === 'link_created') campaignMap[idStr].impressions += row.count;
      else if (t === 'opened') campaignMap[idStr].opens += row.count;
      else if (t === 'started') campaignMap[idStr].starts += row.count;
      else if (t === 'completed') campaignMap[idStr].completions += row.count;
      else if (t === 'click' || t === 'clicked') campaignMap[idStr].clicks += row.count;
    }

    for (const row of rewardRollup) {
      const idStr = row._id ? row._id.toString() : null;
      if (!idStr || !campaignMap[idStr]) continue;
      campaignMap[idStr].rewards_granted = row.rewards;
    }

    // Compute rates and build campaign array
    const campaigns = Object.values(campaignMap).map((c) => {
      c.completion_rate =
        c.impressions > 0
          ? Math.round((c.completions / c.impressions) * 10000) / 100
          : 0;
      c.ctr =
        c.impressions > 0 && c.clicks > 0
          ? Math.round((c.clicks / c.impressions) * 10000) / 100
          : null;
      return c;
    });

    // Compute totals
    const totals = campaigns.reduce(
      (acc, c) => {
        acc.impressions += c.impressions;
        acc.opens += c.opens;
        acc.starts += c.starts;
        acc.completions += c.completions;
        acc.clicks += c.clicks;
        acc.rewards_granted += c.rewards_granted;
        return acc;
      },
      { impressions: 0, opens: 0, starts: 0, completions: 0, clicks: 0, rewards_granted: 0 }
    );

    totals.completion_rate =
      totals.impressions > 0
        ? Math.round((totals.completions / totals.impressions) * 10000) / 100
        : 0;
    totals.ctr =
      totals.impressions > 0 && totals.clicks > 0
        ? Math.round((totals.clicks / totals.impressions) * 10000) / 100
        : null;

    logger.info(`CampaignStatsController.getMarketerOverview - marketerId: ${marketerId}`);

    res.json({
      status: true,
      marketer_id: marketerId,
      marketer_name: marketer.name,
      totals,
      campaigns,
    });
  } catch (err) {
    logger.error(`CampaignStatsController.getMarketerOverview - ${err.message}`);
    next(err);
  }
};
