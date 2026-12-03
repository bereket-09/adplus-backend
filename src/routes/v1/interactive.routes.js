const express = require('express');
const router = express.Router();
const interactiveAdController = require('../../controllers/interactiveAd.controller');
const { verifyToken } = require('../../middleware/auth.middleware');

/**
 * Public Rich Media interaction submission routes (called by client rich media extension)
 */
// POST /interactive/survey/submit
router.post('/survey/submit', interactiveAdController.submitSurvey);

// POST /interactive/playable/result
router.post('/playable/result', interactiveAdController.submitPlayableResult);

// POST /interactive/lead/capture
router.post('/lead/capture', interactiveAdController.submitLead);

// GET /interactive/config/:adId — Publicly accessible for frontend ad player / rich media overlay
router.get('/config/:adId', interactiveAdController.getConfig);

/**
 * Protected routes (Marketer / Admin)
 */
// POST /interactive/config/:adId — Save/Update interactive configuration
router.post('/config/:adId', verifyToken, interactiveAdController.saveConfig);
router.put('/config/:adId', verifyToken, interactiveAdController.saveConfig);

// GET /interactive/stats/:adId — Get interaction metrics
router.get('/stats/:adId', verifyToken, interactiveAdController.getStats);

module.exports = router;
