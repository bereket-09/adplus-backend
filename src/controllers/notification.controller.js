const mongoose = require('mongoose');
const Notification = require('../models/notification.model');
const logger = require('../utils/logger');

// recipient_id is an ObjectId. Treat missing / "null" / malformed values as
// "no recipient" so polling clients (e.g. an admin with no stored id) get a
// graceful empty result instead of a 500 ObjectId cast error.
const isValidRecipient = (id) => !!id && id !== 'null' && id !== 'undefined' && mongoose.isValidObjectId(id);

/**
 * LIST notifications for a recipient.
 * GET /api/v1/notifications?recipient_id=<id>&recipient_type=marketer|admin&limit=50
 * Sorted newest first, capped at 50.
 */
exports.list = async (req, res, next) => {
  try {
    const { recipient_id, recipient_type, limit = 50 } = req.query;

    if (!isValidRecipient(recipient_id)) {
      return res.json({ status: true, notifications: [] });
    }

    const filter = { recipient_id };
    if (recipient_type) filter.recipient_type = recipient_type;

    const notifications = await Notification.find(filter)
      .sort({ created_at: -1 })
      .limit(Math.min(parseInt(limit), 100))
      .lean();

    res.json({ status: true, notifications });
  } catch (err) {
    logger.error(`NotificationController.list - ${err.message}`);
    next(err);
  }
};

/**
 * UNREAD COUNT for a recipient.
 * GET /api/v1/notifications/unread-count?recipient_id=<id>&recipient_type=marketer|admin
 */
exports.unreadCount = async (req, res, next) => {
  try {
    const { recipient_id, recipient_type } = req.query;

    if (!isValidRecipient(recipient_id)) {
      return res.json({ status: true, count: 0 });
    }

    const filter = { recipient_id, read: false };
    if (recipient_type) filter.recipient_type = recipient_type;

    const count = await Notification.countDocuments(filter);

    res.json({ status: true, count });
  } catch (err) {
    logger.error(`NotificationController.unreadCount - ${err.message}`);
    next(err);
  }
};

/**
 * MARK SINGLE as read.
 * POST /api/v1/notifications/:id/read
 */
exports.markRead = async (req, res, next) => {
  try {
    const { id } = req.params;

    const notification = await Notification.findById(id);
    if (!notification) {
      return res.status(404).json({ status: false, error: 'Notification not found' });
    }

    notification.read = true;
    await notification.save();

    res.json({ status: true, notification });
  } catch (err) {
    logger.error(`NotificationController.markRead - ${err.message}`);
    next(err);
  }
};

/**
 * MARK ALL as read for a recipient.
 * POST /api/v1/notifications/read-all
 * Body: { recipient_id, recipient_type? }
 */
exports.markAllRead = async (req, res, next) => {
  try {
    const { recipient_id, recipient_type } = req.body;

    if (!isValidRecipient(recipient_id)) {
      return res.json({ status: true, updated: 0 });
    }

    const filter = { recipient_id, read: false };
    if (recipient_type) filter.recipient_type = recipient_type;

    const result = await Notification.updateMany(filter, { $set: { read: true } });

    logger.info(`Notifications marked all read for recipient ${recipient_id} - ${result.modifiedCount} updated`);
    res.json({ status: true, updated: result.modifiedCount });
  } catch (err) {
    logger.error(`NotificationController.markAllRead - ${err.message}`);
    next(err);
  }
};
