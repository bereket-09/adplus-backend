const express = require('express');
const router = express.Router();
const warRoomController = require('../../controllers/warRoom.controller');
const webhookBus = require('../../utils/webhookBus');
const { isAdmin } = require('../../middleware/auth.middleware');

// 1. Live Telemetry
router.get('/telemetry/live', warRoomController.getLiveTelemetry);

// 2. Fraud Radar
router.get('/fraud/radar', warRoomController.getFraudRadar);

// 3. Emergency Killswitch (Toggle / Set Freeze)
router.post('/killswitch', warRoomController.emergencyKillswitch);
router.get('/killswitch', warRoomController.getKillswitchStatus);

// 4. Webhook Event Bus Management (DLQ & Metrics)
router.get('/webhooks/stats', (req, res) => {
  res.json({
    status: true,
    stats: webhookBus.getStats(),
  });
});

router.get('/webhooks/dlq', (req, res) => {
  res.json({
    status: true,
    dlq: webhookBus.getDLQ(),
  });
});

router.post('/webhooks/replay', async (req, res, next) => {
  try {
    const { event, endpoint, id, maxItems } = req.body || {};
    const result = await webhookBus.replayDeadLetters({ event, endpoint, id, maxItems });
    res.json({
      status: true,
      result,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/webhooks/subscribe', (req, res) => {
  try {
    const { event, endpoint, secret, metadata } = req.body;
    if (!event || !endpoint) {
      return res.status(400).json({ status: false, error: 'event and endpoint are required' });
    }
    const sub = webhookBus.subscribe(event, endpoint, secret, { metadata });
    res.json({
      status: true,
      subscription: sub,
    });
  } catch (err) {
    res.status(400).json({ status: false, error: err.message });
  }
});

router.get('/webhooks/subscribers', (req, res) => {
  const { event } = req.query;
  res.json({
    status: true,
    subscribers: webhookBus.getSubscribers(event),
  });
});

module.exports = router;
