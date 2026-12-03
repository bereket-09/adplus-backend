const express = require('express');
const router = express.Router();
const CampaignStatsController = require('../../controllers/campaignStats.controller');
const { isAdmin, isMarketer } = require('../../middleware/auth.middleware');

// Static/specific sub-paths BEFORE param routes

// GET /stats/marketer/:marketerId/overview  — accessible to admin or the marketer themselves
router.get('/marketer/:marketerId/overview', CampaignStatsController.getMarketerOverview);

// GET /stats/campaign/:adId/timeseries?days=7
router.get('/campaign/:adId/timeseries', CampaignStatsController.getCampaignTimeseries);

// GET /stats/campaign/:adId
router.get('/campaign/:adId', CampaignStatsController.getCampaignStats);

module.exports = router;
