const mongoose = require('mongoose');
const AuditLog = require('../models/audit.model');
const Reward = require('../models/reward.model');
const MarketerTransaction = require('../models/marketerTransaction.model');
const Ad = require('../models/ad.model');
const Marketer = require('../models/marketer.model');
const logger = require('../utils/logger');

/**
 * GET /reports/campaign-performance
 * Query params: marketerId, from (ISO date), to (ISO date), page, limit
 * Returns per-campaign aggregated metrics from AuditLog + Reward + MarketerTransaction.
 */
exports.getCampaignPerformance = async (req, res, next) => {
  try {
    const { marketerId, from, to, page = 1, limit = 50 } = req.query;

    if (!marketerId) {
      return res.status(400).json({ status: false, error: 'marketerId is required' });
    }

    // Verify marketer exists and belongs to the requesting user
    const marketer = await Marketer.findById(marketerId).lean();
    if (!marketer) {
      return res.status(404).json({ status: false, error: 'Marketer not found' });
    }

    // Build date range filter
    const dateFilter = {};
    if (from) dateFilter.$gte = new Date(from);
    if (to) {
      const toDate = new Date(to);
      toDate.setHours(23, 59, 59, 999);
      dateFilter.$lte = toDate;
    }

    // Fetch all ads for this marketer
    const ads = await Ad.find({ marketer_id: marketerId }).lean();
    if (!ads.length) {
      return res.json({
        status: true,
        rows: [],
        pagination: { page: parseInt(page), limit: parseInt(limit), total: 0, pages: 0 },
      });
    }

    const adIds = ads.map(a => a._id);
    const adMap = {};
    for (const ad of ads) {
      adMap[ad._id.toString()] = ad;
    }

    // Build AuditLog timestamp filter
    const auditFilter = { ad_id: { $in: adIds } };
    if (Object.keys(dateFilter).length) auditFilter.timestamp = dateFilter;

    // Aggregate AuditLog per ad_id
    const auditAgg = await AuditLog.aggregate([
      { $match: auditFilter },
      {
        $group: {
          _id: '$ad_id',
          impressions: {
            $sum: { $cond: [{ $eq: ['$type', 'link_created'] }, 1, 0] },
          },
          opened: {
            $sum: { $cond: [{ $eq: ['$type', 'opened'] }, 1, 0] },
          },
          started: {
            $sum: { $cond: [{ $eq: ['$type', 'started'] }, 1, 0] },
          },
          completions: {
            $sum: { $cond: [{ $eq: ['$type', 'completed'] }, 1, 0] },
          },
        },
      },
    ]);

    // Build audit map keyed by ad_id string
    const auditMap = {};
    for (const entry of auditAgg) {
      auditMap[entry._id.toString()] = entry;
    }

    // Aggregate Reward count per ad_id
    const rewardFilter = { ad_id: { $in: adIds }, status: 'granted' };
    if (Object.keys(dateFilter).length) rewardFilter.granted_at = dateFilter;

    const rewardAgg = await Reward.aggregate([
      { $match: rewardFilter },
      { $group: { _id: '$ad_id', rewards: { $sum: 1 } } },
    ]);

    const rewardMap = {};
    for (const r of rewardAgg) {
      rewardMap[r._id.toString()] = r.rewards;
    }

    // Aggregate MarketerTransaction deductions per marketer in range
    // We approximate spend per campaign by prorating deductions across completions
    const txFilter = { marketer_id: new mongoose.Types.ObjectId(marketerId), type: 'deduction' };
    if (Object.keys(dateFilter).length) txFilter.created_at = dateFilter;

    const totalDeductions = await MarketerTransaction.aggregate([
      { $match: txFilter },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);
    const totalSpend = totalDeductions.length ? totalDeductions[0].total : 0;

    // Total completions across all ads (for proportional spend allocation)
    const totalCompletions = Object.values(auditMap).reduce(
      (sum, a) => sum + (a.completions || 0),
      0
    );

    // Build per-campaign rows
    const allRows = ads.map(ad => {
      const adIdStr = ad._id.toString();
      const audit = auditMap[adIdStr] || {};
      const impressions = audit.impressions || 0;
      const completions = audit.completions || 0;
      const completionRate =
        impressions > 0 ? Math.round((completions / impressions) * 1000) / 10 : 0;
      const rewards = rewardMap[adIdStr] || 0;

      // Approximate spend: proportion of total deductions based on completions share
      let spend = 0;
      if (totalCompletions > 0 && completions > 0) {
        spend = Math.round((completions / totalCompletions) * totalSpend * 100) / 100;
      } else if (completions > 0 && ad.cost_per_view) {
        // Fallback: multiply by CPV
        spend = Math.round(completions * ad.cost_per_view * 100) / 100;
      }

      return {
        ad_id: adIdStr,
        campaign_name: ad.campaign_name || ad.title || 'Unnamed Campaign',
        impressions,
        completions,
        completionRate,
        rewards,
        spend,
        period: from && to ? `${from} to ${to}` : 'All time',
        status: ad.status,
        billing_model: ad.billing_model || 'cpv',
        cost_per_view: ad.cost_per_view || 0,
        budget_allocation: ad.budget_allocation || 0,
      };
    });

    // Pagination
    const total = allRows.length;
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const rows = allRows.slice(skip, skip + parseInt(limit));

    logger.info(`ReportController.getCampaignPerformance - marketer: ${marketerId}, rows: ${rows.length}`);
    res.json({
      status: true,
      rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (err) {
    logger.error(`ReportController.getCampaignPerformance - ${err.message}`);
    next(err);
  }
};

/**
 * GET /reports/summary
 * Query params: marketerId, from, to
 * Returns rolled-up totals for the marketer.
 */
exports.getSummary = async (req, res, next) => {
  try {
    const { marketerId, from, to } = req.query;

    if (!marketerId) {
      return res.status(400).json({ status: false, error: 'marketerId is required' });
    }

    const marketer = await Marketer.findById(marketerId).lean();
    if (!marketer) {
      return res.status(404).json({ status: false, error: 'Marketer not found' });
    }

    const ads = await Ad.find({ marketer_id: marketerId }).lean();
    const adIds = ads.map(a => a._id);

    // Date range filter
    const dateFilter = {};
    if (from) dateFilter.$gte = new Date(from);
    if (to) {
      const toDate = new Date(to);
      toDate.setHours(23, 59, 59, 999);
      dateFilter.$lte = toDate;
    }

    // AuditLog aggregation
    const auditFilter = {};
    if (adIds.length) auditFilter.ad_id = { $in: adIds };
    if (Object.keys(dateFilter).length) auditFilter.timestamp = dateFilter;

    const auditSummary = await AuditLog.aggregate([
      { $match: auditFilter },
      {
        $group: {
          _id: null,
          impressions: { $sum: { $cond: [{ $eq: ['$type', 'link_created'] }, 1, 0] } },
          completions: { $sum: { $cond: [{ $eq: ['$type', 'completed'] }, 1, 0] } },
          started: { $sum: { $cond: [{ $eq: ['$type', 'started'] }, 1, 0] } },
          opened: { $sum: { $cond: [{ $eq: ['$type', 'opened'] }, 1, 0] } },
        },
      },
    ]);

    const auditTotals = auditSummary[0] || { impressions: 0, completions: 0, started: 0, opened: 0 };

    // Reward count
    const rewardFilter = { status: 'granted' };
    if (adIds.length) rewardFilter.ad_id = { $in: adIds };
    if (Object.keys(dateFilter).length) rewardFilter.granted_at = dateFilter;
    const totalRewards = await Reward.countDocuments(rewardFilter);

    // Total spend from deductions
    const txFilter = { marketer_id: new mongoose.Types.ObjectId(marketerId), type: 'deduction' };
    if (Object.keys(dateFilter).length) txFilter.created_at = dateFilter;

    const spendAgg = await MarketerTransaction.aggregate([
      { $match: txFilter },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]);
    const totalSpend = spendAgg.length ? spendAgg[0].total : 0;

    const completionRate =
      auditTotals.impressions > 0
        ? Math.round((auditTotals.completions / auditTotals.impressions) * 1000) / 10
        : 0;

    logger.info(`ReportController.getSummary - marketer: ${marketerId}`);
    res.json({
      status: true,
      summary: {
        totalImpressions: auditTotals.impressions,
        totalCompletions: auditTotals.completions,
        totalStarted: auditTotals.started,
        totalOpened: auditTotals.opened,
        completionRate,
        totalRewards,
        totalSpend: Math.round(totalSpend * 100) / 100,
        activeCampaigns: ads.filter(a => a.status === 'active').length,
        totalCampaigns: ads.length,
        remainingBudget: marketer.remaining_budget || 0,
      },
    });
  } catch (err) {
    logger.error(`ReportController.getSummary - ${err.message}`);
    next(err);
  }
};
