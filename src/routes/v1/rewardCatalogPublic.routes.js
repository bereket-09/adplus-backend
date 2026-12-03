const express = require('express');
const router = express.Router();
const RewardCatalogController = require('../../controllers/rewardCatalog.controller');

// GET /api/v1/reward-catalog  — public list of active rewards (no auth required)
router.get('/', RewardCatalogController.listPublic);

module.exports = router;
