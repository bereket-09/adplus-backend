'use strict';

const { telcoGateway, detectCarrier, BUNDLE_CATALOG } = require('../utils/telcoGateway');
const logger = require('../utils/logger');

/**
 * POST /telco/topup
 * Airtime Instant Dispatch via SMPP / USSD
 */
exports.topup = async (req, res, next) => {
  try {
    const {
      msisdn,
      amount,
      carrier,
      protocol = 'SMPP',
      referenceId,
      currency,
      metadata = {},
    } = req.body;

    if (!msisdn || !amount) {
      return res.status(400).json({
        status: false,
        error: 'Missing required parameters: msisdn and amount are required.',
      });
    }

    if (Number(amount) <= 0) {
      return res.status(400).json({
        status: false,
        error: 'Topup amount must be greater than 0.',
      });
    }

    logger.info(`TelcoController.topup - Request received | MSISDN: ${msisdn}, Amount: ${amount}, Protocol: ${protocol}`);

    const result = await telcoGateway.dispatchAirtime({
      msisdn,
      amount: Number(amount),
      carrier,
      protocol,
      referenceId,
      currency,
      metadata: {
        ...metadata,
        requested_by: req.user ? req.user.user_id : 'system',
      },
    });

    const isSuccess = result.status === 'successful';
    return res.status(isSuccess ? 200 : 422).json({
      status: isSuccess,
      message: isSuccess ? 'Airtime dispatched successfully' : 'Airtime dispatch failed and reversal triggered',
      transaction: result,
    });
  } catch (err) {
    logger.error(`TelcoController.topup - Error: ${err.message}`);
    next(err);
  }
};

/**
 * POST /telco/bundle
 * Data Package Bundle Provisioning (500MB, 1GB, YouTube packs, etc.)
 */
exports.provisionBundle = async (req, res, next) => {
  try {
    const {
      msisdn,
      bundleCode,
      carrier,
      referenceId,
      metadata = {},
    } = req.body;

    if (!msisdn || !bundleCode) {
      return res.status(400).json({
        status: false,
        error: 'Missing required parameters: msisdn and bundleCode are required.',
      });
    }

    logger.info(`TelcoController.provisionBundle - MSISDN: ${msisdn}, Bundle: ${bundleCode}`);

    const result = await telcoGateway.provisionDataBundle({
      msisdn,
      bundleCode,
      carrier,
      referenceId,
      metadata: {
        ...metadata,
        requested_by: req.user ? req.user.user_id : 'system',
      },
    });

    const isSuccess = result.status === 'successful';
    return res.status(isSuccess ? 200 : 422).json({
      status: isSuccess,
      message: isSuccess ? 'Data bundle provisioned successfully' : 'Data bundle provisioning failed',
      transaction: result,
    });
  } catch (err) {
    logger.error(`TelcoController.provisionBundle - Error: ${err.message}`);
    next(err);
  }
};

/**
 * POST /telco/mobile-money/transfer
 * Initiate Mobile Money Payout / Transfer (Telebirr, M-Pesa, CBE Birr)
 */
exports.transferMobileMoney = async (req, res, next) => {
  try {
    const {
      msisdn,
      amount,
      provider,
      referenceId,
      narration,
      currency,
      metadata = {},
    } = req.body;

    if (!msisdn || !amount) {
      return res.status(400).json({
        status: false,
        error: 'Missing required parameters: msisdn and amount are required.',
      });
    }

    logger.info(`TelcoController.transferMobileMoney - MSISDN: ${msisdn}, Amount: ${amount}, Provider: ${provider || 'auto'}`);

    const result = await telcoGateway.initiateMobileMoneyTransfer({
      msisdn,
      amount: Number(amount),
      provider,
      referenceId,
      narration,
      currency,
      metadata: {
        ...metadata,
        requested_by: req.user ? req.user.user_id : 'system',
      },
    });

    const isSuccess = result.status === 'successful';
    return res.status(isSuccess ? 200 : 422).json({
      status: isSuccess,
      message: isSuccess ? 'Mobile money transfer completed' : 'Mobile money transfer failed',
      transaction: result,
    });
  } catch (err) {
    logger.error(`TelcoController.transferMobileMoney - Error: ${err.message}`);
    next(err);
  }
};

/**
 * POST /telco/mobile-money/webhook
 * Carrier Callback / Webhook Notification Ingestion
 */
exports.handleMobileMoneyWebhook = async (req, res, next) => {
  try {
    const provider = req.query.provider || req.body.provider || req.headers['x-provider'] || 'telebirr';
    const payload = req.body;

    logger.info(`TelcoController.handleMobileMoneyWebhook - Webhook received from ${provider}`);

    const result = await telcoGateway.processMobileMoneyWebhook({
      provider,
      payload,
      headers: req.headers,
    });

    // Send telco ACK format
    return res.status(200).json({
      code: '0',
      status: true,
      message: 'Callback received and processed',
      result,
    });
  } catch (err) {
    logger.error(`TelcoController.handleMobileMoneyWebhook - Error: ${err.message}`);
    return res.status(200).json({
      code: '0',
      status: false,
      error: err.message,
    });
  }
};

/**
 * GET /telco/reconciliation
 * Transaction Status & Ledger Reconciliation Report
 */
exports.getReconciliation = async (req, res, next) => {
  try {
    logger.info(`TelcoController.getReconciliation - Generating report`);
    const report = await telcoGateway.getReconciliationReport();
    return res.json({
      status: true,
      reconciliation: report,
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    logger.error(`TelcoController.getReconciliation - Error: ${err.message}`);
    next(err);
  }
};

/**
 * POST /telco/refund
 * Automated or Manual Reversal / Refund Trigger
 */
exports.triggerRefund = async (req, res, next) => {
  try {
    const { transactionId, reason = 'Manual refund requested by admin' } = req.body;

    if (!transactionId) {
      return res.status(400).json({
        status: false,
        error: 'Missing required parameter: transactionId is required.',
      });
    }

    const reversal = await telcoGateway.autoRefundIfFailed(transactionId, reason);

    if (!reversal) {
      return res.status(404).json({
        status: false,
        error: `Transaction ${transactionId} not found.`,
      });
    }

    return res.json({
      status: true,
      message: 'Transaction refunded and reversal ledger updated',
      reversal,
    });
  } catch (err) {
    logger.error(`TelcoController.triggerRefund - Error: ${err.message}`);
    next(err);
  }
};

/**
 * GET /telco/carriers
 * Informational: Supported Carriers, Bundles, and Providers
 */
exports.getCarriers = async (req, res) => {
  const info = telcoGateway.getSupportedCarriers();
  return res.json({
    status: true,
    ...info,
  });
};

/**
 * GET /telco/transaction/:transactionId
 * Retrieve Single Transaction Detail
 */
exports.getTransaction = async (req, res) => {
  const { transactionId } = req.params;
  const txn = telcoGateway.getTransaction(transactionId);

  if (!txn) {
    return res.status(404).json({
      status: false,
      error: `Transaction ${transactionId} not found`,
    });
  }

  return res.json({
    status: true,
    transaction: txn,
  });
};
