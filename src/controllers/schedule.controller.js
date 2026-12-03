'use strict';

/**
 * Schedule Controller
 *
 * PUT /api/v1/schedule/:adId
 *   Body: { start_date, end_date, status? }
 *   Sets a campaign's schedule. If status is omitted and start_date is in the
 *   future the ad is queued as 'scheduled' automatically; if start_date is now
 *   or in the past the ad transitions directly to 'active'.
 *   Marketers may only schedule their own ads; admins may schedule any ad.
 */

const Ad = require('../models/ad.model');
const adEngine = require('../utils/adEngine');
const logger = require('../utils/logger');

exports.setSchedule = async (req, res, next) => {
  try {
    const { adId } = req.params;
    const { start_date, end_date, status } = req.body;

    // ── Validate inputs ──────────────────────────────────────────────────────
    if (!start_date && !end_date && !status) {
      return res.status(400).json({
        status: false,
        error: 'At least one of start_date, end_date, or status is required',
      });
    }

    const parsedStart = start_date ? new Date(start_date) : null;
    const parsedEnd = end_date ? new Date(end_date) : null;

    if (parsedStart && isNaN(parsedStart.getTime())) {
      return res.status(400).json({ status: false, error: 'Invalid start_date format' });
    }
    if (parsedEnd && isNaN(parsedEnd.getTime())) {
      return res.status(400).json({ status: false, error: 'Invalid end_date format' });
    }
    if (parsedStart && parsedEnd && parsedStart >= parsedEnd) {
      return res.status(400).json({
        status: false,
        error: 'start_date must be before end_date',
      });
    }

    // ── Load ad ──────────────────────────────────────────────────────────────
    const ad = await Ad.findById(adId);
    if (!ad) {
      return res.status(404).json({ status: false, error: 'Ad not found' });
    }

    // ── Authorisation: marketers can only touch their own ads ─────────────────
    const { role, user_id } = req.user;
    if (role === 'marketer' && String(ad.marketer_id) !== String(user_id)) {
      return res.status(403).json({ status: false, error: 'Access denied' });
    }

    // ── Apply schedule dates ──────────────────────────────────────────────────
    if (parsedStart) ad.start_date = parsedStart;
    if (parsedEnd) ad.end_date = parsedEnd;

    // ── Determine target status ───────────────────────────────────────────────
    const ALLOWED_STATUSES = ['scheduled', 'active', 'paused', 'expired'];

    if (status) {
      if (!ALLOWED_STATUSES.includes(status)) {
        return res.status(400).json({
          status: false,
          error: `Invalid status. Allowed: ${ALLOWED_STATUSES.join(', ')}`,
        });
      }
      ad.status = status;
    } else if (parsedStart) {
      // Auto-derive status from start_date when none provided
      const now = new Date();
      if (parsedStart <= now) {
        // Starts now or in the past — activate immediately (if not paused/expired by admin)
        if (['pending_approval', 'scheduled'].includes(ad.status)) {
          ad.status = 'active';
        }
      } else {
        // Starts in the future — queue it
        if (['pending_approval', 'active'].includes(ad.status)) {
          ad.status = 'scheduled';
        }
      }
    }

    ad.updated_at = new Date();
    await ad.save();

    // Invalidate cache so AdEngine picks up the change immediately
    adEngine.invalidateCache();

    logger.info(
      `ScheduleController.setSchedule - ad ${adId} updated: status=${ad.status}, start=${ad.start_date}, end=${ad.end_date}`
    );

    res.json({
      status: true,
      ad: {
        _id: ad._id,
        campaign_name: ad.campaign_name,
        status: ad.status,
        start_date: ad.start_date,
        end_date: ad.end_date,
        updated_at: ad.updated_at,
      },
    });
  } catch (err) {
    logger.error(`ScheduleController.setSchedule - ${err.message}`);
    next(err);
  }
};

/**
 * GET /api/v1/schedule/:adId
 * Returns the current schedule info for an ad.
 */
exports.getSchedule = async (req, res, next) => {
  try {
    const { adId } = req.params;

    const ad = await Ad.findById(adId, 'campaign_name status start_date end_date created_at marketer_id').lean();
    if (!ad) {
      return res.status(404).json({ status: false, error: 'Ad not found' });
    }

    // Authorisation
    const { role, user_id } = req.user;
    if (role === 'marketer' && String(ad.marketer_id) !== String(user_id)) {
      return res.status(403).json({ status: false, error: 'Access denied' });
    }

    res.json({ status: true, ad });
  } catch (err) {
    logger.error(`ScheduleController.getSchedule - ${err.message}`);
    next(err);
  }
};
