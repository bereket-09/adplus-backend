'use strict';

const logger = require('./logger');

/**
 * 1. EVEN SMOOTH PACING
 *
 * Calculates the hourly budget slice based on remaining active daylight hours.
 * Adjusts pacing smoothly to avoid exhausting budget early in the day or
 * under-spending towards the evening.
 */
function calculateEvenPacing({
  totalDailyBudget = 1000,
  spentToday = 0,
  currentHour = null,
  startHour = 6,   // 06:00 AM (start of active daylight traffic)
  endHour = 22,    // 10:00 PM (end of primary peak traffic)
  timeZone = 'Africa/Addis_Ababa',
  ad = null,
}) {
  const now = new Date();
  const hour = currentHour !== null ? currentHour : now.getHours();

  // If before startHour or after endHour, determine operational mode
  const isActiveHours = hour >= startHour && hour <= endHour;
  
  // Calculate remaining active daylight hours including current hour
  let remainingHours = 0;
  if (hour < startHour) {
    remainingHours = (endHour - startHour) + 1;
  } else if (hour > endHour) {
    remainingHours = 1; // off-peak minimum allocation
  } else {
    remainingHours = (endHour - hour) + 1;
  }

  const remainingBudget = Math.max(0, totalDailyBudget - spentToday);
  const targetHourlyBudget = remainingHours > 0 ? remainingBudget / remainingHours : remainingBudget;

  // Expected spend at current hour if paced perfectly evenly
  const totalDaylightHours = Math.max(1, (endHour - startHour) + 1);
  const elapsedDaylightHours = hour < startHour ? 0 : Math.min(totalDaylightHours, (hour - startHour) + 1);
  const idealCumulativeSpend = (totalDailyBudget / totalDaylightHours) * elapsedDaylightHours;

  const paceDeviation = idealCumulativeSpend > 0 ? (spentToday - idealCumulativeSpend) / idealCumulativeSpend : 0;

  let paceStatus = 'on_pace';
  let throttleFactor = 1.0; // 1.0 = normal, < 1.0 = throttle, > 1.0 = boost
  let allowBid = true;

  if (remainingBudget <= 0) {
    paceStatus = 'budget_exhausted';
    throttleFactor = 0.0;
    allowBid = false;
  } else if (paceDeviation > 0.20) {
    // Spending more than 20% ahead of pace -> throttle bids
    paceStatus = 'ahead_of_pace';
    throttleFactor = Math.max(0.2, 1.0 - (paceDeviation * 0.5));
    // Probabilistic auction participation
    allowBid = Math.random() <= throttleFactor;
  } else if (paceDeviation < -0.20) {
    // Spending 20% behind pace -> boost throughput
    paceStatus = 'behind_pace';
    throttleFactor = Math.min(1.5, 1.0 + Math.abs(paceDeviation) * 0.5);
    allowBid = true;
  }

  return {
    strategy: 'even_smooth',
    currentHour: hour,
    isActiveHours,
    totalDailyBudget: Math.round(totalDailyBudget * 100) / 100,
    spentToday: Math.round(spentToday * 100) / 100,
    remainingBudget: Math.round(remainingBudget * 100) / 100,
    remainingHours,
    targetHourlyBudget: Math.round(targetHourlyBudget * 100) / 100,
    idealCumulativeSpend: Math.round(idealCumulativeSpend * 100) / 100,
    paceDeviationPct: Math.round(paceDeviation * 1000) / 10,
    paceStatus,
    throttleFactor: Math.round(throttleFactor * 100) / 100,
    allowBid,
  };
}

/**
 * 2. ASAP BURST PACING
 *
 * Maximizes immediate throughput for flash sales, breaking campaigns, or
 * high-priority flash discounts without artificial hourly limits.
 */
function calculateAsapPacing({
  remainingBudget = 1000,
  currentMinuteSpend = 0,
  maxSpendPerMinute = 200,
  burstMultiplier = 5.0,
}) {
  const budgetAvailable = Math.max(0, remainingBudget);

  if (budgetAvailable <= 0) {
    return {
      strategy: 'asap_burst',
      allowBid: false,
      burstStatus: 'DEPLETED',
      remainingBudget: 0,
      currentMinuteSpend,
      maxSpendPerMinute,
      availableCapacity: 0,
    };
  }

  // Check per-minute velocity limit to prevent instant runaway
  const minuteCapacity = Math.max(0, (maxSpendPerMinute * burstMultiplier) - currentMinuteSpend);
  const allowBid = minuteCapacity > 0 && budgetAvailable > 0;

  return {
    strategy: 'asap_burst',
    allowBid,
    burstStatus: allowBid ? 'BURSTING' : 'CAPPED',
    remainingBudget: Math.round(budgetAvailable * 100) / 100,
    currentMinuteSpend: Math.round(currentMinuteSpend * 100) / 100,
    maxSpendPerMinute: Math.round(maxSpendPerMinute * burstMultiplier * 100) / 100,
    availableCapacity: Math.round(minuteCapacity * 100) / 100,
  };
}

/**
 * 3. MULTI-ARM BANDIT CREATIVE OPTIMIZER
 *
 * Dynamically tests and routes traffic to top-performing video creatives
 * using Epsilon-Greedy or Upper Confidence Bound (UCB1).
 */
class MultiArmBanditOptimizer {
  constructor() {
    this.armStats = new Map(); // creative_id -> { impressions, views_completed, clicks, conversions }
  }

  getArm(creativeId) {
    if (!this.armStats.has(creativeId)) {
      this.armStats.set(creativeId, {
        creative_id: creativeId,
        impressions: 0,
        views_completed: 0,
        clicks: 0,
        conversions: 0,
      });
    }
    return this.armStats.get(creativeId);
  }

  /**
   * Record outcome/reward feedback
   */
  recordReward(creativeId, { impression = 1, completed = 0, click = 0, conversion = 0 } = {}) {
    const arm = this.getArm(creativeId);
    arm.impressions += impression;
    arm.views_completed += completed;
    arm.clicks += click;
    arm.conversions += conversion;
    return arm;
  }

  /**
   * Calculate empirical reward metric (VTR: Completion Rate, CTR: Click Rate, CVR: Conversion Rate)
   */
  calculateRewardScore(arm, metric = 'vtr') {
    if (!arm || arm.impressions === 0) return 0;
    if (metric === 'ctr') return arm.clicks / arm.impressions;
    if (metric === 'cvr') return arm.conversions / arm.impressions;
    // Default VTR (Video Completion Rate)
    return arm.views_completed / arm.impressions;
  }

  /**
   * Multi-Arm Bandit Selection
   *
   * @param {Array<Object|string>} creatives - Array of creative objects { id, name, ... } or string IDs
   * @param {Object} options
   * @param {'ucb1'|'epsilon_greedy'} [options.algorithm='ucb1']
   * @param {number} [options.epsilon=0.15] - Exploration rate for epsilon-greedy
   * @param {number} [options.explorationConstant=1.414] - c param in UCB1 (sqrt(2))
   * @param {'vtr'|'ctr'|'cvr'} [options.metric='vtr'] - Reward metric to optimize
   */
  selectCreative(creatives = [], {
    algorithm = 'ucb1',
    epsilon = 0.15,
    explorationConstant = 1.414,
    metric = 'vtr',
  } = {}) {
    if (!Array.isArray(creatives) || creatives.length === 0) {
      return null;
    }

    if (creatives.length === 1) {
      const single = creatives[0];
      const id = typeof single === 'object' ? (single.id || single._id) : single;
      return {
        selected_creative: single,
        creative_id: id,
        algorithm,
        is_exploration: false,
        score: 1.0,
      };
    }

    const creativeList = creatives.map((c) => {
      const id = String(typeof c === 'object' ? (c.id || c._id || c.video_file_path || c.title) : c);
      const arm = this.getArm(id);
      return { raw: c, id, arm };
    });

    // -------------------------------------------------------------
    // ALGORITHM 1: UPPER CONFIDENCE BOUND (UCB1)
    // -------------------------------------------------------------
    if (algorithm.toLowerCase() === 'ucb1') {
      const totalImpressionsAll = creativeList.reduce((acc, c) => acc + c.arm.impressions, 0);

      // If any arm has 0 impressions, explore it first with infinite priority
      const unvisited = creativeList.find((c) => c.arm.impressions === 0);
      if (unvisited) {
        return {
          selected_creative: unvisited.raw,
          creative_id: unvisited.id,
          algorithm: 'ucb1',
          is_exploration: true,
          ucb1_score: Infinity,
          metric,
        };
      }

      // Calculate UCB1 score for each arm: mu_i + c * sqrt(2 * ln(N) / n_i)
      let bestCreative = null;
      let highestScore = -Infinity;

      for (const item of creativeList) {
        const mu = this.calculateRewardScore(item.arm, metric);
        const explorationBonus = explorationConstant * Math.sqrt((2 * Math.log(totalImpressionsAll)) / item.arm.impressions);
        const ucbScore = mu + explorationBonus;

        if (ucbScore > highestScore) {
          highestScore = ucbScore;
          bestCreative = {
            selected_creative: item.raw,
            creative_id: item.id,
            algorithm: 'ucb1',
            is_exploration: explorationBonus > mu,
            ucb1_score: Math.round(ucbScore * 10000) / 10000,
            empirical_reward: Math.round(mu * 10000) / 10000,
            impressions: item.arm.impressions,
            metric,
          };
        }
      }

      return bestCreative || creativeList[0];
    }

    // -------------------------------------------------------------
    // ALGORITHM 2: EPSILON-GREEDY (ε-greedy)
    // -------------------------------------------------------------
    const shouldExplore = Math.random() < epsilon;

    if (shouldExplore) {
      // Exploration: Pick uniformly at random
      const randomPick = creativeList[Math.floor(Math.random() * creativeList.length)];
      return {
        selected_creative: randomPick.raw,
        creative_id: randomPick.id,
        algorithm: 'epsilon_greedy',
        is_exploration: true,
        epsilon,
        metric,
      };
    }

    // Exploitation: Pick arm with highest empirical reward score
    let bestArm = creativeList[0];
    let maxReward = -Infinity;

    for (const item of creativeList) {
      const score = this.calculateRewardScore(item.arm, metric);
      if (score > maxReward) {
        maxReward = score;
        bestArm = item;
      }
    }

    return {
      selected_creative: bestArm.raw,
      creative_id: bestArm.id,
      algorithm: 'epsilon_greedy',
      is_exploration: false,
      empirical_reward: Math.round(maxReward * 10000) / 10000,
      epsilon,
      metric,
    };
  }

  getStats() {
    const stats = {};
    for (const [id, arm] of this.armStats.entries()) {
      stats[id] = {
        ...arm,
        vtr: arm.impressions > 0 ? Math.round((arm.views_completed / arm.impressions) * 10000) / 100 : 0,
        ctr: arm.impressions > 0 ? Math.round((arm.clicks / arm.impressions) * 10000) / 100 : 0,
        cvr: arm.impressions > 0 ? Math.round((arm.conversions / arm.impressions) * 10000) / 100 : 0,
      };
    }
    return stats;
  }

  reset() {
    this.armStats.clear();
  }
}

const banditInstance = new MultiArmBanditOptimizer();

/**
 * 4. DYNAMIC FREQUENCY CAPPER (Sliding-Window Exposure Evaluator)
 *
 * Implements sliding-window queue per identifier (MSISDN, deviceId, IP) and adId.
 * Accurately prevents burst clustering across fixed calendar boundaries.
 */
class DynamicFrequencyCapper {
  constructor() {
    // Map of `${identifier}:${adId}` -> Array<number> of epoch timestamps (ms)
    this.exposureLog = new Map();
  }

  _getKey(identifier, adId = 'global') {
    return `${identifier || 'anon'}:${adId || 'global'}`;
  }

  _pruneWindow(timestamps, windowMs, now) {
    const cutoff = now - windowMs;
    // Fast binary search or filter for sliding window
    return timestamps.filter((ts) => ts > cutoff);
  }

  /**
   * Evaluate if exposure is allowed under sliding window limit
   *
   * @param {Object} params
   * @param {string} params.identifier - Subscriber MSISDN, Device ID, or IP
   * @param {string} [params.adId='global'] - Ad or Campaign ID
   * @param {number} [params.maxImpressions=3] - Maximum exposures allowed in window
   * @param {number} [params.windowSeconds=3600] - Sliding window duration in seconds
   * @param {number} [params.cooldownSeconds=0] - Optional cooldown between consecutive views
   */
  checkFrequencyCap({
    identifier,
    adId = 'global',
    maxImpressions = 3,
    windowSeconds = 3600,
    cooldownSeconds = 0,
  }) {
    if (!identifier) {
      return { allowed: true, currentCount: 0, maxImpressions, windowSeconds, reason: 'no_identifier' };
    }

    const key = this._getKey(identifier, adId);
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    const existing = this.exposureLog.get(key) || [];
    const validTimestamps = this._pruneWindow(existing, windowMs, now);

    this.exposureLog.set(key, validTimestamps);

    const currentCount = validTimestamps.length;

    // Check cooldown
    if (cooldownSeconds > 0 && currentCount > 0) {
      const lastExposure = validTimestamps[validTimestamps.length - 1];
      const elapsedSinceLast = (now - lastExposure) / 1000;
      if (elapsedSinceLast < cooldownSeconds) {
        return {
          allowed: false,
          currentCount,
          maxImpressions,
          windowSeconds,
          reason: 'in_cooldown',
          retryAfterSeconds: Math.ceil(cooldownSeconds - elapsedSinceLast),
        };
      }
    }

    // Check sliding window cap
    if (currentCount >= maxImpressions) {
      const oldestInWindow = validTimestamps[0];
      const expiresAt = oldestInWindow + windowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((expiresAt - now) / 1000));

      return {
        allowed: false,
        currentCount,
        maxImpressions,
        windowSeconds,
        reason: 'cap_exceeded',
        retryAfterSeconds,
      };
    }

    return {
      allowed: true,
      currentCount,
      maxImpressions,
      windowSeconds,
      remainingExposures: maxImpressions - currentCount,
    };
  }

  /**
   * Record an impression exposure in sliding window
   */
  recordImpression({ identifier, adId = 'global', timestamp = Date.now() }) {
    if (!identifier) return 1;
    const key = this._getKey(identifier, adId);
    const existing = this.exposureLog.get(key) || [];
    existing.push(timestamp);
    this.exposureLog.set(key, existing);
    return existing.length;
  }

  /**
   * Reset / clear cap for a user
   */
  resetUserExposure({ identifier, adId = null }) {
    if (!identifier) return;
    if (adId) {
      this.exposureLog.delete(this._getKey(identifier, adId));
    } else {
      for (const k of this.exposureLog.keys()) {
        if (k.startsWith(`${identifier}:`)) {
          this.exposureLog.delete(k);
        }
      }
    }
  }

  getStats() {
    return {
      total_tracked_keys: this.exposureLog.size,
    };
  }
}

const frequencyCapperInstance = new DynamicFrequencyCapper();

module.exports = {
  // 1. Even Smooth Pacing
  calculateEvenPacing,

  // 2. ASAP Burst Pacing
  calculateAsapPacing,

  // 3. Multi-Arm Bandit Creative Optimizer
  MultiArmBanditOptimizer,
  banditOptimizer: banditInstance,

  // 4. Dynamic Frequency Capper
  DynamicFrequencyCapper,
  frequencyCapper: frequencyCapperInstance,
};
