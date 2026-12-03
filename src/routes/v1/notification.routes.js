const express = require('express');
const router = express.Router();
const NotificationController = require('../../controllers/notification.controller');

// Static sub-paths BEFORE param paths
// GET /api/v1/notifications/unread-count?recipient_id=
router.get('/unread-count', NotificationController.unreadCount);

// POST /api/v1/notifications/read-all
router.post('/read-all', NotificationController.markAllRead);

// GET /api/v1/notifications?recipient_id=
router.get('/', NotificationController.list);

// POST /api/v1/notifications/:id/read
router.post('/:id/read', NotificationController.markRead);

module.exports = router;
