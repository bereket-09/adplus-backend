const express = require('express');
const router = express.Router();
const ReportController = require('../../controllers/report.controller');
const { isMarketer } = require('../../middleware/auth.middleware');

// Static sub-paths before any param paths
router.get('/campaign-performance', ReportController.getCampaignPerformance);
router.get('/summary', ReportController.getSummary);

module.exports = router;
