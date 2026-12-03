const express = require('express');
const router = express.Router();
const openrtbController = require('../../controllers/openrtb.controller');

// OpenRTB 2.5 & 3.0 Real-Time Bidding endpoint
router.post('/bid', openrtbController.handleBid);
router.post('/2.5/bid', openrtbController.handleBid);
router.post('/3.0/bid', openrtbController.handleBid);

// OpenRTB Win notification endpoint (nurl)
router.get('/win', openrtbController.handleWin);
router.post('/win', openrtbController.handleWin);

// OpenRTB Loss notification endpoint (lurl)
router.get('/loss', openrtbController.handleLoss);
router.post('/loss', openrtbController.handleLoss);

// DSP Status and Telemetry
router.get('/status', openrtbController.getStatus);

module.exports = router;
