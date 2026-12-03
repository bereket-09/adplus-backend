'use strict';

/**
 * Budget Pacing Utility
 *
 * computePacing(ad, marketer) — returns a pacing object describing how evenly
 * a campaign is spending relative to its schedule.
 *
 * Uses AuditLog for today's completed-view count (type='completed') and
 * MarketerTransaction for exact total spend (type='deduction').
 */

const AuditLog = require('../models/audit.model');
const MarketerTransaction = require('../models/marketerTransaction.model');

/**
 * @typedef {Object} PacingResult
 * @property {number}  dailyTarget      - How much should ideally be spent today (budget / days_remaining)
 * @property {number}  spentToday       - Amount debited today (sum of deductions created today)
 * @property {number}  totalSpent       - Cumulative spend on this marketer account (all deductions ever)
 * @property {'under'|'on'|'over'} pace - Spending pace vs daily target
 * @property {number}  daysLeft         - Calendar days until end_date (0 if expired / no end_date)
 * @property {number}  budgetRemaining  - ad.remaining_budget as-stored
 * @property {number}  budgetAllocation - ad.budget_allocation as-stored
 * @property {number}  usagePct         - 0-100 percentage of budget_allocation consumed
 */

/**
 * Compute budget pacing for a single ad.
 *
 * @param {object} ad      - Mongoose Ad document (lean or full)
 * @param {object} marketer - Mongoose Marketer document (lean or full) — used for wallet balance
 * @returns {Promise<PacingResult>}
 */
async function computePacing(ad, marketer) {
  const now = new Date();
  const todayStart = new Date(now);
  todayStart.setHours(0, 0, 0, 0);

  // ------------------------------------------------------------------
  // 1. Today's completed-view count from AuditLog
  // ------------------------------------------------------------------
  const completedToday = await AuditLog.countDocuments({
    ad_id: ad._id,
    type: 'completed',
    timestamp: { $gte: todayStart },
  });

  const spentToday = completedToday * (ad.cost_per_view || 0);

  // ------------------------------------------------------------------
  // 2. Days remaining in campaign
  // ------------------------------------------------------------------
  let daysLeft = 0;
  if (ad.end_date) {
    const endDate = new Date(ad.end_date);
    endDate.setHours(23, 59, 59, 999);
    const msLeft = endDate - now;
    daysLeft = msLeft > 0 ? Math.ceil(msLeft / (1000 * 60 * 60 * 24)) : 0;
  }

  // ------------------------------------------------------------------
  // 3. Daily target: split remaining budget evenly over days left
  // ------------------------------------------------------------------
  const budgetRemaining = ad.remaining_budget != null ? ad.remaining_budget : 0;
  const budgetAllocation = ad.budget_allocation != null ? ad.budget_allocation : 0;

  let dailyTarget = 0;
  if (daysLeft > 0 && budgetRemaining > 0) {
    dailyTarget = budgetRemaining / daysLeft;
  }

  // ------------------------------------------------------------------
  // 4. Total spend via MarketerTransaction deductions (source of truth)
  // ------------------------------------------------------------------
  const deductionAgg = await MarketerTransaction.aggregate([
    { $match: { marketer_id: marketer._id, type: 'deduction' } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]);
  const totalSpent = deductionAgg.length > 0 ? deductionAgg[0].total : 0;

  // ------------------------------------------------------------------
  // 5. Pace classification
  //    under: spending less than 80% of target
  //    over:  spending more than 120% of target
  //    on:    within ±20% of target
  // ------------------------------------------------------------------
  let pace = 'on';
  if (dailyTarget > 0) {
    const ratio = spentToday / dailyTarget;
    if (ratio < 0.8) pace = 'under';
    else if (ratio > 1.2) pace = 'over';
  } else if (spentToday > 0) {
    // Spending with no daily target (no end_date or 0 remaining)
    pace = 'over';
  }

  // ------------------------------------------------------------------
  // 6. Usage percentage
  // ------------------------------------------------------------------
  const usagePct = budgetAllocation > 0
    ? Math.min(100, ((budgetAllocation - budgetRemaining) / budgetAllocation) * 100)
    : 0;

  return {
    dailyTarget: Math.round(dailyTarget * 100) / 100,
    spentToday: Math.round(spentToday * 100) / 100,
    totalSpent: Math.round(totalSpent * 100) / 100,
    pace,
    daysLeft,
    budgetRemaining: Math.round(budgetRemaining * 100) / 100,
    budgetAllocation: Math.round(budgetAllocation * 100) / 100,
    usagePct: Math.round(usagePct * 10) / 10,
  };
}

/**
 * Build wallet + campaign alert objects for a marketer.
 *
 * @param {object}   marketer  - Mongoose Marketer lean doc
 * @param {object[]} ads       - Array of Mongoose Ad lean docs for this marketer
 * @returns {Promise<Array<{level:'warning'|'critical', type:string, message:string, ad_id?:string}>>}
 */
async function computeAlerts(marketer, ads) {
  const alerts = [];
  const now = new Date();

  // ------------------------------------------------------------------
  // 1. Wallet-level alerts (remaining_budget vs total_budget)
  // ------------------------------------------------------------------
  const walletTotal = marketer.total_budget || 0;
  const walletRemaining = marketer.remaining_budget || 0;

  if (walletTotal > 0) {
    const walletPct = walletRemaining / walletTotal;
    if (walletPct <= 0.15) {
      alerts.push({
        level: 'critical',
        type: 'wallet_low',
        message: `Wallet critically low — only ${walletRemaining.toFixed(2)} Br. remaining (${(walletPct * 100).toFixed(1)}% of total).`,
      });
    } else if (walletPct <= 0.30) {
      alerts.push({
        level: 'warning',
        type: 'wallet_low',
        message: `Wallet balance is running low — ${walletRemaining.toFixed(2)} Br. remaining (${(walletPct * 100).toFixed(1)}% of total).`,
      });
    }
  } else if (walletRemaining <= 0) {
    alerts.push({
      level: 'critical',
      type: 'wallet_low',
      message: 'Wallet balance is empty. Top up to keep campaigns running.',
    });
  }

  // ------------------------------------------------------------------
  // 2. Per-campaign alerts
  // ------------------------------------------------------------------
  for (const ad of ads) {
    if (!['active', 'pending_approval'].includes(ad.status)) continue;

    const budgetAllocation = ad.budget_allocation || 0;
    const budgetRemaining = ad.remaining_budget != null ? ad.remaining_budget : 0;
    const adLabel = ad.campaign_name || ad.title || String(ad._id);

    // Campaign budget low
    if (budgetAllocation > 0) {
      const budgetPct = budgetRemaining / budgetAllocation;
      if (budgetPct <= 0.10) {
        alerts.push({
          level: 'critical',
          type: 'campaign_low',
          message: `Campaign "${adLabel}" budget critically low — only ${budgetRemaining.toFixed(2)} Br. left (${(budgetPct * 100).toFixed(1)}%).`,
          ad_id: String(ad._id),
        });
      } else if (budgetPct <= 0.25) {
        alerts.push({
          level: 'warning',
          type: 'campaign_low',
          message: `Campaign "${adLabel}" is running low on budget — ${budgetRemaining.toFixed(2)} Br. remaining (${(budgetPct * 100).toFixed(1)}%).`,
          ad_id: String(ad._id),
        });
      }
    }

    // Campaign ending soon (end_date within 3 days)
    if (ad.end_date) {
      const endDate = new Date(ad.end_date);
      const msLeft = endDate - now;
      const daysLeft = msLeft / (1000 * 60 * 60 * 24);

      if (daysLeft > 0 && daysLeft <= 1) {
        alerts.push({
          level: 'critical',
          type: 'campaign_ending',
          message: `Campaign "${adLabel}" ends in less than 24 hours.`,
          ad_id: String(ad._id),
        });
      } else if (daysLeft > 0 && daysLeft <= 3) {
        alerts.push({
          level: 'warning',
          type: 'campaign_ending',
          message: `Campaign "${adLabel}" ends in ${Math.ceil(daysLeft)} day(s).`,
          ad_id: String(ad._id),
        });
      }
    }
  }

  return alerts;
}

module.exports = { computePacing, computeAlerts };
