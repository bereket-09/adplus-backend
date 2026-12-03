const express = require('express');
const router = express.Router();
const WorkflowEngine = require('../../workflow/workflow.engine');
const { enforceTenantIsolation } = require('../../middleware/security.middleware');
const logger = require('../../utils/logger');

// GET /api/v1/workflow/current (uses authenticated token's user_id)
router.get('/current', async (req, res, next) => {
  try {
    const marketerId = req.user?.user_id || req.user?.id;
    if (!marketerId) {
      return res.status(401).json({ status: false, error: 'Marketer authentication required' });
    }

    const workflow = await WorkflowEngine.computeMarketerWorkflow(marketerId);
    res.json({
      status: true,
      workflow,
    });
  } catch (err) {
    logger.error(`WorkflowRoutes.current - ${err.message}`);
    next(err);
  }
});

// GET /api/v1/workflow/:marketerId
router.get('/:marketerId', enforceTenantIsolation('marketerId'), async (req, res, next) => {
  try {
    const { marketerId } = req.params;
    const workflow = await WorkflowEngine.computeMarketerWorkflow(marketerId);
    res.json({
      status: true,
      workflow,
    });
  } catch (err) {
    logger.error(`WorkflowRoutes.get - ${err.message}`);
    next(err);
  }
});

module.exports = router;
