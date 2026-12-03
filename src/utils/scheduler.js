'use strict';

/**
 * Campaign Lifecycle Scheduler
 *
 * Runs every 60 seconds and:
 *   (a) Activates ads with status 'scheduled' whose start_date <= now
 *   (b) Expires ads with status 'active' whose end_date < now
 *
 * After any state change it invalidates the AdEngine cache so new
 * ad selection picks up the updated inventory immediately.
 *
 * Designed to be crash-safe: all DB work runs inside a try/catch so a
 * transient failure never brings down the server.
 */

const Ad = require('../models/ad.model');
const adEngine = require('./adEngine');
const logger = require('./logger');

const INTERVAL_MS = 60_000; // 60 seconds

async function runLifecyclePass() {
  const now = new Date();
  let changed = false;

  // ── (a) Activate scheduled ads whose start_date has arrived ──────────────
  let activated = 0;
  try {
    const result = await Ad.updateMany(
      {
        status: 'scheduled',
        start_date: { $lte: now },
        $or: [{ end_date: null }, { end_date: { $gt: now } }],
      },
      { $set: { status: 'active' } }
    );
    activated = result.modifiedCount || 0;
    if (activated > 0) {
      logger.info(`Scheduler - activated ${activated} scheduled campaign(s)`);
      changed = true;
    }
  } catch (err) {
    logger.error(`Scheduler.activate - ${err.message}`);
  }

  // ── (b) Expire active ads whose end_date has passed ──────────────────────
  let expired = 0;
  try {
    const result = await Ad.updateMany(
      {
        status: 'active',
        end_date: { $ne: null, $lt: now },
      },
      { $set: { status: 'expired' } }
    );
    expired = result.modifiedCount || 0;
    if (expired > 0) {
      logger.info(`Scheduler - expired ${expired} campaign(s) past their end_date`);
      changed = true;
    }
  } catch (err) {
    logger.error(`Scheduler.expire - ${err.message}`);
  }

  // ── Invalidate AdEngine cache if anything changed ─────────────────────────
  if (changed) {
    try {
      adEngine.invalidateCache();
    } catch (err) {
      logger.error(`Scheduler.invalidateCache - ${err.message}`);
    }
  }

  logger.info(`Scheduler pass complete - activated: ${activated}, expired: ${expired}`);
}

/**
 * Start the scheduler. Call once after Mongoose connects.
 */
function startScheduler() {
  // Run immediately on boot so stale states are corrected without waiting
  runLifecyclePass().catch(err =>
    logger.error(`Scheduler.boot - ${err.message}`)
  );

  setInterval(() => {
    runLifecyclePass().catch(err =>
      logger.error(`Scheduler.interval - ${err.message}`)
    );
  }, INTERVAL_MS);

  logger.info(`Scheduler started — lifecycle check every ${INTERVAL_MS / 1000}s`);
}

module.exports = { startScheduler };
