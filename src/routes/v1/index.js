const express = require('express');
const router = express.Router();

const linkRoutes = require('./link.routes');
const trackRoutes = require('./track.routes');
const marketerRoutes = require('./marketer.routes');
const adRoutes = require('./ad.routes');
const analyticsRoutes = require('./analytics.routes');
const budgetRoutes = require('./budget.routes');
const marketerAuthRoutes = require('./auth.marketer.routes');
const adminAuthRoutes = require('./auth.admin.routes');
const systemConfigRoutes = require('./systemConfig.routes');
const blacklistRoutes = require('./blacklist.routes');
const billingModelRoutes = require('./billingModel.routes');

// New feature route modules
const campaignStatsRoutes = require('./campaignStats.routes');
const reportRoutes = require('./report.routes');
const scheduleRoutes = require('./schedule.routes');
const pacingRoutes = require('./pacing.routes');
const walletRoutes = require('./wallet.routes');
const notificationRoutes = require('./notification.routes');
const rewardCatalogRoutes = require('./rewardCatalog.routes');
const rewardCatalogPublicRoutes = require('./rewardCatalogPublic.routes');
const conversionRoutes = require('./conversion.routes');
const workflowRoutes = require('./workflow.routes');
const interactiveRoutes = require('./interactive.routes');
const warRoomRoutes = require('./warRoom.routes');
const telcoRoutes = require('./telco.routes');

// OpenRTB, VAST, Docs, and AI Copilot routes
const openrtbRoutes = require('./openrtb.routes');
const vastRoutes = require('./vast.routes');
const docsRoutes = require('./docs.routes');
const copilotRoutes = require('./copilot.routes');

const rateLimiter = require('../../utils/rateLimiter');
const { checkMaintenanceMode } = require('../../middleware/maintenance.middleware');

// Public routes (not affected by maintenance mode check internally)
router.use('/auth/admin', adminAuthRoutes);
router.use("/auth/marketer", rateLimiter.middleware(20, 60_000, 'auth'), marketerAuthRoutes);
router.get('/maintenance-status', require('../../controllers/systemConfig.controller').getMaintenanceStatus);
router.use('/docs', docsRoutes); // Interactive Swagger / ReDoc & OpenAPI 3.1 JSON

// Public feature routes (external postbacks / public catalog / OpenRTB / VAST) — before auth
router.use('/conversion', rateLimiter.middleware(300, 60_000, 'conversion'), conversionRoutes);
router.use('/reward-catalog', rewardCatalogPublicRoutes); // GET '/' active list (admin CRUD mounted below, post-auth)
router.use('/openrtb', rateLimiter.middleware(5000, 60_000, 'openrtb'), openrtbRoutes); // Programmatic DSP bidder & win/loss
router.use('/vast', rateLimiter.middleware(2000, 60_000, 'vast'), vastRoutes); // IAB VAST 4.2 / 3.0 Linear XML & beacons
router.use('/telco', rateLimiter.middleware(300, 60_000, 'telco'), telcoRoutes);

// Apply maintenance mode to ALL other routes
router.use(checkMaintenanceMode);

// Apply rate limiting to high-traffic endpoints
router.use('/link', rateLimiter.middleware(200, 60_000, 'link'), linkRoutes);
router.use('/video', rateLimiter.middleware(200, 60_000, 'video'), linkRoutes); // token route uses link controller
router.use('/track', rateLimiter.middleware(300, 60_000, 'track'), trackRoutes);
router.use('/ad', adRoutes);
router.use('/interactive', rateLimiter.middleware(300, 60_000, 'interactive'), interactiveRoutes);

// Health check endpoint (Public)
router.get('/health', (req, res) => {
    const AdEngine = require('../../utils/adEngine');
    res.json({
        status: true,
        uptime: process.uptime(),
        timestamp: new Date().toISOString(),
        engine: AdEngine.getStats()
    });
});

// ==========================================
// PROTECTED ROUTES (Requires JWT Token)
// ==========================================
const { verifyToken } = require('../../middleware/auth.middleware');
router.use(verifyToken);

// Apply maintenance mode (now req.user is populated!)
router.use(checkMaintenanceMode);

// Protected module routes
router.use('/marketer', rateLimiter.middleware(500, 60_000, 'marketer'), marketerRoutes);
router.use('/analytics', rateLimiter.middleware(1000, 60_000, 'analytics'), analyticsRoutes);
router.use('/budget', rateLimiter.middleware(500, 60_000, 'budget'), budgetRoutes);
router.use('/system-config', rateLimiter.middleware(100, 60_000, 'system'), systemConfigRoutes);
router.use('/blacklist', rateLimiter.middleware(200, 60_000, 'blacklist'), blacklistRoutes);
router.use('/billing-models', rateLimiter.middleware(200, 60_000, 'billing'), billingModelRoutes);

// New protected feature routes
router.use('/stats', rateLimiter.middleware(1000, 60_000, 'stats'), campaignStatsRoutes);
router.use('/reports', rateLimiter.middleware(200, 60_000, 'reports'), reportRoutes);
router.use('/schedule', rateLimiter.middleware(200, 60_000, 'schedule'), scheduleRoutes);
router.use('/pacing', rateLimiter.middleware(500, 60_000, 'pacing'), pacingRoutes);
router.use('/wallet', rateLimiter.middleware(200, 60_000, 'wallet'), walletRoutes);
router.use('/notifications', rateLimiter.middleware(1000, 60_000, 'notifications'), notificationRoutes);
router.use('/reward-catalog', rateLimiter.middleware(200, 60_000, 'rewardcat'), rewardCatalogRoutes); // admin CRUD (isAdmin inside)
router.use('/workflow', rateLimiter.middleware(500, 60_000, 'workflow'), workflowRoutes);
router.use('/copilot', rateLimiter.middleware(500, 60_000, 'copilot'), copilotRoutes);
router.use('/war-room', rateLimiter.middleware(1000, 60_000, 'war-room'), warRoomRoutes);
router.use('/', rateLimiter.middleware(1000, 60_000, 'war-room-root'), warRoomRoutes);

module.exports = router;
