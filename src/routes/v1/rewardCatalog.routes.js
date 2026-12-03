const express = require('express');
const router = express.Router();
const RewardCatalogController = require('../../controllers/rewardCatalog.controller');
const { isAdmin } = require('../../middleware/auth.middleware');

// Static sub-paths before param routes
// GET /api/v1/reward-catalog/admin  — admin full list (protected, isAdmin enforced in PROTECTED block)
router.get('/admin', isAdmin, RewardCatalogController.listAdmin);

// POST /api/v1/reward-catalog/  — admin create
router.post('/', isAdmin, RewardCatalogController.create);

// GET /api/v1/reward-catalog/:id  — admin get single
router.get('/:id', isAdmin, RewardCatalogController.get);

// PUT /api/v1/reward-catalog/:id  — admin update
router.put('/:id', isAdmin, RewardCatalogController.update);

// PATCH /api/v1/reward-catalog/:id/toggle  — admin toggle active
router.patch('/:id/toggle', isAdmin, RewardCatalogController.toggleActive);

// DELETE /api/v1/reward-catalog/:id  — admin hard delete
router.delete('/:id', isAdmin, RewardCatalogController.remove);

module.exports = router;
