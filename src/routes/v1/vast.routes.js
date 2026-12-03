const express = require('express');
const router = express.Router();
const vastController = require('../../controllers/vast.controller');

// VAST 4.2 / 3.0 Linear XML endpoints
router.get('/linear/:adId', vastController.getVastXml);
router.get('/tag', vastController.getVastXml);

// VAST Tracking Beacons
router.get('/track/impression', vastController.trackImpression);
router.get('/track/event', vastController.trackEvent);
router.get('/track/click', vastController.trackClick);
router.get('/track/error', vastController.trackError);

module.exports = router;
