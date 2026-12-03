'use strict';

const express = require('express');
const router = express.Router();
const TelcoController = require('../../controllers/telco.controller');

// -------------------------------------------------------------
// PUBLIC TELCO WEBHOOKS & CARRIER CATALOG
// -------------------------------------------------------------

// Carrier callback / webhook for Mobile Money (Telebirr, M-Pesa, CBE Birr)
router.post('/mobile-money/webhook', TelcoController.handleMobileMoneyWebhook);

// Supported carrier and bundle metadata
router.get('/carriers', TelcoController.getCarriers);

// -------------------------------------------------------------
// DISPATCH & PROVISIONING ENDPOINTS
// -------------------------------------------------------------

// Airtime topup dispatch via SMPP / USSD
router.post('/topup', TelcoController.topup);

// Data package bundle provisioning
router.post('/bundle', TelcoController.provisionBundle);

// Mobile money B2C payout / transfer
router.post('/mobile-money/transfer', TelcoController.transferMobileMoney);

// Reconciliation report across all carriers and ledger entries
router.get('/reconciliation', TelcoController.getReconciliation);

// Automated or manual reversal / refund
router.post('/refund', TelcoController.triggerRefund);

// Single transaction inspection
router.get('/transaction/:transactionId', TelcoController.getTransaction);

module.exports = router;
