const AICopilotEngine = require('../utils/aiCopilot.engine');
const logger = require('../utils/logger');

/**
 * GET /api/v1/copilot/campaign/:campaignId
 * Get AI Copilot Predictive Analysis and Optimization Recommendations for a campaign
 */
exports.getCampaignAnalysis = async (req, res, next) => {
  try {
    const { campaignId } = req.params;
    if (!campaignId) {
      return res.status(400).json({ status: false, error: 'campaignId parameter required' });
    }

    const analysis = await AICopilotEngine.analyzeCampaign(campaignId);
    return res.json({ status: true, data: analysis });
  } catch (err) {
    logger.error(`AICopilotController.getCampaignAnalysis - ${err.message}`);
    return res.status(err.message.includes('not found') ? 404 : 500).json({
      status: false,
      error: err.message,
    });
  }
};

/**
 * GET /api/v1/copilot/portfolio
 * Get AI Copilot Portfolio-level analysis for the authenticated marketer
 */
exports.getPortfolioAnalysis = async (req, res, next) => {
  try {
    const marketerId = req.user?.marketer_id || req.user?.id || req.query.marketer_id;
    if (!marketerId) {
      return res.status(400).json({ status: false, error: 'Marketer authentication required' });
    }

    const portfolio = await AICopilotEngine.analyzeMarketerPortfolio(marketerId);
    return res.json({ status: true, data: portfolio });
  } catch (err) {
    logger.error(`AICopilotController.getPortfolioAnalysis - ${err.message}`);
    return res.status(500).json({ status: false, error: err.message });
  }
};

/**
 * POST /api/v1/copilot/predict-bid
 * Simulate and predict auction win rate and impressions for a hypothetical CPV bid
 */
exports.predictBid = async (req, res, next) => {
  try {
    const { campaign_id, simulated_cpv } = req.body;
    if (!campaign_id || simulated_cpv === undefined) {
      return res.status(400).json({ status: false, error: 'campaign_id and simulated_cpv required' });
    }

    const prediction = await AICopilotEngine.predictBidPerformance(campaign_id, simulated_cpv);
    return res.json({ status: true, data: prediction });
  } catch (err) {
    logger.error(`AICopilotController.predictBid - ${err.message}`);
    return res.status(500).json({ status: false, error: err.message });
  }
};

/**
 * POST /api/v1/copilot/campaign/:campaignId/apply
 * Apply one-click recommendations directly to campaign
 */
exports.applyRecommendations = async (req, res, next) => {
  try {
    const { campaignId } = req.params;
    const actions = req.body;

    const result = await AICopilotEngine.applyRecommendations(campaignId, actions);
    return res.json({ status: true, data: result });
  } catch (err) {
    logger.error(`AICopilotController.applyRecommendations - ${err.message}`);
    return res.status(500).json({ status: false, error: err.message });
  }
};
