const Notification = require('../models/notification.model');
const logger = require('./logger');

/**
 * Create an in-app notification for a marketer or admin.
 *
 * @param {Object} opts
 * @param {string|import('mongoose').Types.ObjectId} opts.recipientId  - ObjectId of the recipient
 * @param {'marketer'|'admin'} opts.recipientType
 * @param {string} opts.type    - free-form event type, e.g. 'budget_low', 'ad_approved'
 * @param {string} opts.title   - short headline
 * @param {string} opts.message - full body
 * @param {string} [opts.link]  - optional deep-link path (e.g. '/marketer/campaigns')
 * @returns {Promise<import('../models/notification.model')>}
 */
async function notify({ recipientId, recipientType, type, title, message, link }) {
  try {
    const notification = await Notification.create({
      recipient_type: recipientType,
      recipient_id: recipientId,
      type,
      title,
      message,
      link: link || null,
    });
    return notification;
  } catch (err) {
    // Non-fatal — log and swallow so callers are not disrupted
    logger.error(`notify() failed - ${err.message}`);
    return null;
  }
}

module.exports = notify;
