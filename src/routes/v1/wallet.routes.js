const express = require('express');
const router = express.Router();
const WalletController = require('../../controllers/wallet.controller');

// Static / specific paths first to avoid :param shadowing
router.get('/balance', WalletController.getBalance);
router.get('/transactions', WalletController.getTransactions);
router.post('/topup', WalletController.topup);

module.exports = router;
