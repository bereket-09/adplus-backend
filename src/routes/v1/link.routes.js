const express = require('express');
const router = express.Router();
const LinkController = require('../../controllers/link.controller');

// POST /api/v1/link/create
router.post('/create', LinkController.createLink);

// GET & POST /api/v1/video/:token or /api/v1/link/:token
router.get('/:token', LinkController.getVideoByToken);
router.post('/:token', LinkController.getVideoByToken);
router.get('/video-details/:token', LinkController.getVideoByToken);
router.post('/video-details/:token', LinkController.getVideoByToken);

module.exports = router;
