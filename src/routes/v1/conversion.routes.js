const express = require('express');
const router = express.Router();
const ConversionController = require('../../controllers/conversion.controller');
const { verifyToken } = require('../../middleware/auth.middleware');

// NOTE: Static/specific paths MUST come before param paths.

// GET /conversion/stats/:adId  — PROTECTED (verifyToken applied inline)
// Admins and marketers can query conversion stats for an ad.
router.get('/stats/:adId', verifyToken, ConversionController.getStats);

// GET /conversion/:token/pixel.gif — PUBLIC
// Returns a 1x1 transparent GIF and records a pixel-fired conversion.
router.get('/:token/pixel.gif', ConversionController.recordPixel);

// POST /conversion/:token — PUBLIC
// Records a server-to-server postback conversion for a watch session.
router.post('/:token', ConversionController.recordPostback);

module.exports = router;
