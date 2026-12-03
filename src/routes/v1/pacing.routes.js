'use strict';

const express = require('express');
const router = express.Router();
const PacingController = require('../../controllers/pacing.controller');

// Static paths BEFORE param paths

// GET /pacing/alerts?marketerId=<id>   (admin passes query; marketer uses own id)
router.get('/alerts', PacingController.getAlerts);

// Pacing Strategy Evaluation (Even Smooth & ASAP Burst)
router.post('/evaluate', PacingController.evaluatePacing);

// Multi-Arm Bandit Creative Optimization
router.post('/bandit/select', PacingController.selectBanditCreative);
router.post('/bandit/feedback', PacingController.recordBanditFeedback);
router.get('/bandit/stats', PacingController.getBanditStats);

// Dynamic Frequency Capper
router.post('/frequency/check', PacingController.checkFrequencyCap);
router.post('/frequency/record', PacingController.recordFrequencyImpression);

// GET /pacing/campaign/:adId
router.get('/campaign/:adId', PacingController.getCampaignPacing);

module.exports = router;

