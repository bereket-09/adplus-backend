'use strict';

const express = require('express');
const router = express.Router();
const ScheduleController = require('../../controllers/schedule.controller');

// GET  /api/v1/schedule/:adId  — retrieve current schedule for an ad
router.get('/:adId', ScheduleController.getSchedule);

// PUT  /api/v1/schedule/:adId  — set / update schedule (and optionally status)
router.put('/:adId', ScheduleController.setSchedule);

module.exports = router;
