const express = require('express');
const router = express.Router();
const aiCopilotController = require('../../controllers/aiCopilot.controller');

// AI Copilot Campaign Analysis & Recommendations
router.get('/campaign/:campaignId', aiCopilotController.getCampaignAnalysis);

// AI Copilot Marketer Portfolio Analysis
router.get('/portfolio', aiCopilotController.getPortfolioAnalysis);

// AI Copilot Predictive Bid Simulator
router.post('/predict-bid', aiCopilotController.predictBid);

// Apply AI Copilot Recommendations
router.post('/campaign/:campaignId/apply', aiCopilotController.applyRecommendations);

module.exports = router;
