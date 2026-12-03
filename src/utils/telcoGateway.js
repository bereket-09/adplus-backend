'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');
const logger = require('./logger');
let TelcoTransaction = null;
try {
  TelcoTransaction = require('../models/telcoTransaction.model');
} catch (e) {
  logger.warn('TelcoTransaction model not loaded or DB inactive; running in hybrid/in-memory mode');
}

/**
 * Supported Carrier Codes
 */
const CARRIERS = {
  ETHIO_TELECOM: 'ethio_telecom',
  SAFARICOM: 'safaricom',
  MTN: 'mtn',
  AIRTEL: 'airtel',
  UNKNOWN: 'unknown',
};

/**
 * Supported Mobile Money Providers
 */
const MM_PROVIDERS = {
  TELEBIRR: 'telebirr',
  MPESA: 'mpesa',
  CBE_BIRR: 'cbe_birr',
  MTN_MOMO: 'mtn_momo',
  AIRTEL_MONEY: 'airtel_money',
};

/**
 * Data Bundle Catalog per Carrier
 */
const BUNDLE_CATALOG = {
  [CARRIERS.ETHIO_TELECOM]: {
    'ethio_500mb_daily': { name: '500MB Daily Internet', volume: '500MB', validityHours: 24, price: 15, currency: 'ETB', category: 'daily' },
    'ethio_1gb_daily': { name: '1GB Daily Super Pack', volume: '1GB', validityHours: 24, price: 25, currency: 'ETB', category: 'daily' },
    'ethio_2gb_weekly': { name: '2GB Weekly Pack', volume: '2GB', validityHours: 168, price: 60, currency: 'ETB', category: 'weekly' },
    'ethio_5gb_monthly': { name: '5GB Monthly Freedom', volume: '5GB', validityHours: 720, price: 180, currency: 'ETB', category: 'monthly' },
    'ethio_10gb_monthly': { name: '10GB Monthly Max', volume: '10GB', validityHours: 720, price: 320, currency: 'ETB', category: 'monthly' },
    'ethio_youtube_1gb': { name: 'YouTube Pack 1GB (3-Day)', volume: '1GB', validityHours: 72, price: 20, currency: 'ETB', category: 'streaming' },
    'ethio_social_1gb': { name: 'Social Pack (Telegram/TikTok/WhatsApp) 1GB', volume: '1GB', validityHours: 24, price: 18, currency: 'ETB', category: 'social' },
    'ethio_night_5gb': { name: 'Night Owl 5GB (00:00-06:00)', volume: '5GB', validityHours: 6, price: 30, currency: 'ETB', category: 'night' },
  },
  [CARRIERS.SAFARICOM]: {
    'saf_500mb_daily': { name: 'Safaricom 500MB Daily', volume: '500MB', validityHours: 24, price: 15, currency: 'ETB', category: 'daily' },
    'saf_1gb_daily': { name: 'Safaricom 1GB Tunukiwa', volume: '1GB', validityHours: 24, price: 25, currency: 'ETB', category: 'daily' },
    'saf_2gb_3day': { name: 'Safaricom 2GB Giga', volume: '2GB', validityHours: 72, price: 50, currency: 'ETB', category: 'multiday' },
    'saf_5gb_monthly': { name: 'Safaricom 5GB Monthly', volume: '5GB', validityHours: 720, price: 175, currency: 'ETB', category: 'monthly' },
    'saf_youtube_unlimited': { name: 'YouTube Non-Stop 3-Hour', volume: 'Unlimited (3h)', validityHours: 3, price: 15, currency: 'ETB', category: 'streaming' },
    'saf_night_2gb': { name: 'Safaricom Night Bundle 2GB', volume: '2GB', validityHours: 6, price: 20, currency: 'ETB', category: 'night' },
  },
  [CARRIERS.MTN]: {
    'mtn_500mb_daily': { name: 'MTN 500MB Daily Rush', volume: '500MB', validityHours: 24, price: 2000, currency: 'UGX', category: 'daily' },
    'mtn_1gb_daily': { name: 'MTN 1GB Daily Binge', volume: '1GB', validityHours: 24, price: 3500, currency: 'UGX', category: 'daily' },
    'mtn_2.5gb_weekly': { name: 'MTN 2.5GB Weekly Freedom', volume: '2.5GB', validityHours: 168, price: 10000, currency: 'UGX', category: 'weekly' },
    'mtn_youtube_night': { name: 'MTN YouTube & Night Pulse 2GB', volume: '2GB', validityHours: 8, price: 2500, currency: 'UGX', category: 'night' },
    'mtn_social_pass': { name: 'MTN Social Media Pass (WhatsApp/X/IG)', volume: '1GB', validityHours: 24, price: 1500, currency: 'UGX', category: 'social' },
  },
  [CARRIERS.AIRTEL]: {
    'airtel_500mb_daily': { name: 'Airtel 500MB Binge', volume: '500MB', validityHours: 24, price: 50, currency: 'KES', category: 'daily' },
    'airtel_1gb_daily': { name: 'Airtel 1GB Amazing Daily', volume: '1GB', validityHours: 24, price: 99, currency: 'KES', category: 'daily' },
    'airtel_2gb_weekly': { name: 'Airtel 2GB Weekly Blast', volume: '2GB', validityHours: 168, price: 250, currency: 'KES', category: 'weekly' },
    'airtel_youtube_1.5gb': { name: 'Airtel YouTube Plus 1.5GB', volume: '1.5GB', validityHours: 48, price: 70, currency: 'KES', category: 'streaming' },
    'airtel_night_unlimited': { name: 'Airtel Unlimited Night Owl', volume: 'Unlimited', validityHours: 6, price: 60, currency: 'KES', category: 'night' },
  },
};

/**
 * In-Memory Ledger Cache (allows fast in-memory reconciliation and fallback when DB is offline)
 */
class TelcoLedger {
  constructor() {
    this.transactions = new Map(); // transaction_id -> record
    this.referenceMap = new Map(); // reference_id -> transaction_id
    this.reversals = new Map();    // reversal_id -> record
  }

  record(txn) {
    this.transactions.set(txn.transaction_id, txn);
    if (txn.reference_id) {
      this.referenceMap.set(txn.reference_id, txn.transaction_id);
    }
    return txn;
  }

  get(transactionId) {
    return this.transactions.get(transactionId) || null;
  }

  getByReference(refId) {
    const txnId = this.referenceMap.get(refId);
    if (txnId) return this.transactions.get(txnId);
    return null;
  }

  update(transactionId, updates) {
    const existing = this.transactions.get(transactionId);
    if (!existing) return null;
    const updated = { ...existing, ...updates, updated_at: new Date() };
    this.transactions.set(transactionId, updated);
    return updated;
  }

  recordReversal(originalTxnId, reversalRecord) {
    this.reversals.set(reversalRecord.reversal_id, reversalRecord);
    this.update(originalTxnId, {
      status: 'refunded',
      reversal_id: reversalRecord.reversal_id,
      reversal_reason: reversalRecord.reason,
    });
    return reversalRecord;
  }

  getAll() {
    return Array.from(this.transactions.values());
  }

  getReconciliation() {
    const all = this.getAll();
    const summary = {
      total_count: all.length,
      by_carrier: {},
      by_status: {
        successful: 0,
        pending: 0,
        processing: 0,
        failed: 0,
        refunded: 0,
        reversed: 0,
      },
      by_type: {
        airtime_topup: { count: 0, total_amount: 0 },
        data_bundle: { count: 0, total_amount: 0 },
        mobile_money_transfer: { count: 0, total_amount: 0 },
        reversal_refund: { count: 0, total_amount: 0 },
      },
      reversals_count: this.reversals.size,
      success_rate_pct: 0,
    };

    let successfulCount = 0;
    for (const t of all) {
      // By carrier
      const c = t.carrier || 'unknown';
      if (!summary.by_carrier[c]) summary.by_carrier[c] = { total: 0, successful: 0, failed: 0, amount: 0 };
      summary.by_carrier[c].total += 1;
      summary.by_carrier[c].amount += (t.amount || 0);

      // By status
      if (summary.by_status[t.status] !== undefined) {
        summary.by_status[t.status] += 1;
      }
      if (t.status === 'successful') {
        successfulCount += 1;
        summary.by_carrier[c].successful += 1;
      } else if (t.status === 'failed' || t.status === 'refunded') {
        summary.by_carrier[c].failed += 1;
      }

      // By type
      if (summary.by_type[t.type]) {
        summary.by_type[t.type].count += 1;
        summary.by_type[t.type].total_amount += (t.amount || 0);
      }
    }

    summary.success_rate_pct = all.length > 0 ? Math.round((successfulCount / all.length) * 10000) / 100 : 100;
    return summary;
  }
}

const ledgerInstance = new TelcoLedger();

/**
 * Helper to normalize and detect carrier from MSISDN
 */
function detectCarrier(msisdn, explicitCarrier = null) {
  if (explicitCarrier && Object.values(CARRIERS).includes(explicitCarrier)) {
    return {
      carrier: explicitCarrier,
      country: explicitCarrier === CARRIERS.ETHIO_TELECOM ? 'ET' :
               explicitCarrier === CARRIERS.SAFARICOM ? 'ET' :
               explicitCarrier === CARRIERS.MTN ? 'UG' :
               explicitCarrier === CARRIERS.AIRTEL ? 'KE' : 'ET',
      currency: explicitCarrier === CARRIERS.ETHIO_TELECOM || explicitCarrier === CARRIERS.SAFARICOM ? 'ETB' :
                explicitCarrier === CARRIERS.MTN ? 'UGX' :
                explicitCarrier === CARRIERS.AIRTEL ? 'KES' : 'ETB',
    };
  }

  const cleaned = String(msisdn).replace(/[\s+-]/g, '');

  // Ethiopia: +251 9... (Ethio Telecom), +251 7... (Ethio Telecom or Safaricom ET)
  if (cleaned.startsWith('2519') || cleaned.startsWith('09')) {
    return { carrier: CARRIERS.ETHIO_TELECOM, country: 'ET', currency: 'ETB' };
  }
  if (cleaned.startsWith('2517') || cleaned.startsWith('07')) {
    // 07 in Ethiopia can be Safaricom ET or Ethio Telecom 07 series
    return { carrier: CARRIERS.SAFARICOM, country: 'ET', currency: 'ETB' };
  }

  // Kenya: +254 7... or +254 1...
  if (cleaned.startsWith('254')) {
    if (cleaned.startsWith('25473') || cleaned.startsWith('25475') || cleaned.startsWith('25478') || cleaned.startsWith('25410')) {
      return { carrier: CARRIERS.AIRTEL, country: 'KE', currency: 'KES' };
    }
    return { carrier: CARRIERS.SAFARICOM, country: 'KE', currency: 'KES' };
  }

  // Uganda: +256 ...
  if (cleaned.startsWith('256')) {
    if (cleaned.startsWith('25670') || cleaned.startsWith('25675')) {
      return { carrier: CARRIERS.AIRTEL, country: 'UG', currency: 'UGX' };
    }
    return { carrier: CARRIERS.MTN, country: 'UG', currency: 'UGX' };
  }

  // Ghana: +233 ...
  if (cleaned.startsWith('233')) {
    return { carrier: CARRIERS.MTN, country: 'GH', currency: 'GHS' };
  }

  // Nigeria: +234 ...
  if (cleaned.startsWith('234')) {
    if (cleaned.startsWith('234802') || cleaned.startsWith('234808') || cleaned.startsWith('234812')) {
      return { carrier: CARRIERS.AIRTEL, country: 'NG', currency: 'NGN' };
    }
    return { carrier: CARRIERS.MTN, country: 'NG', currency: 'NGN' };
  }

  return { carrier: CARRIERS.UNKNOWN, country: 'ET', currency: 'ETB' };
}

/**
 * SMPP Protocol Simulator
 */
class SmppSimulator {
  constructor() {
    this.sequenceCounter = 10000;
  }

  getNextSequence() {
    this.sequenceCounter += 1;
    return this.sequenceCounter;
  }

  async submitSm({ msisdn, message, sourceAddr = 'ADPLUS_REWARD', carrier }) {
    const seq = this.getNextSequence();
    const messageId = `SMPP-MSG-${Date.now()}-${seq}`;
    
    // Simulate short network latency
    await new Promise((r) => setTimeout(r, 30));

    const isSuccess = !msisdn.endsWith('0000'); // convention: ending with 0000 simulates carrier network rejection

    if (!isSuccess) {
      return {
        success: false,
        command_status: 0x00000045, // ESME_RSUBMITFAIL
        status_message: 'ESME_RSUBMITFAIL - Subscriber rejected or destination unreachable',
        sequence_number: seq,
        message_id: null,
        dlr_status: 'UNDELIV',
      };
    }

    return {
      success: true,
      command_status: 0x00000000, // ESME_ROK
      status_message: 'ESME_ROK',
      sequence_number: seq,
      message_id: messageId,
      source_addr: sourceAddr,
      dest_addr: msisdn,
      carrier: carrier,
      dlr_status: 'DELIVRD',
      submitted_at: new Date().toISOString(),
    };
  }
}

const smppEngine = new SmppSimulator();

/**
 * USSD Simulation Dispatcher
 */
class UssdSimulator {
  async executeUssdTopup({ msisdn, amount, carrier, referenceId }) {
    await new Promise((r) => setTimeout(r, 25));

    const isSuccess = !msisdn.endsWith('9999'); // convention: ending with 9999 simulates USSD session timeout

    if (!isSuccess) {
      return {
        success: false,
        session_id: `USSD-SESS-${Date.now()}`,
        ussd_code: carrier === CARRIERS.ETHIO_TELECOM ? '*804#' : '*544#',
        response_code: 'USSD_TIMEOUT',
        message: 'Carrier USSD Network timed out. Transaction cancelled.',
      };
    }

    return {
      success: true,
      session_id: `USSD-SESS-${Date.now()}`,
      ussd_code: carrier === CARRIERS.ETHIO_TELECOM ? `*804*${referenceId}*${amount}#` : `*544*${amount}#`,
      response_code: 'USSD_COMPLETE',
      message: `Your account has been recharged with ${amount}. Trans ID: ${referenceId}`,
    };
  }
}

const ussdEngine = new UssdSimulator();

/**
 * Persist or update transaction in MongoDB if connected
 */
async function persistTransaction(txnData) {
  if (!TelcoTransaction || !mongoose.connection || mongoose.connection.readyState !== 1) {
    return txnData;
  }
  try {
    const existing = await TelcoTransaction.findOne({ transaction_id: txnData.transaction_id });
    if (existing) {
      Object.assign(existing, txnData);
      existing.updated_at = new Date();
      await existing.save();
      return existing.toObject();
    } else {
      const created = await TelcoTransaction.create(txnData);
      return created.toObject();
    }
  } catch (err) {
    logger.warn(`TelcoGateway - DB persist skipped or error: ${err.message}`);
    return txnData;
  }
}

/**
 * Telco Gateway Service
 */
class TelcoGatewayService {
  constructor() {
    this.ledger = ledgerInstance;
    this.smpp = smppEngine;
    this.ussd = ussdEngine;
    this.carriers = CARRIERS;
    this.providers = MM_PROVIDERS;
    this.bundleCatalog = BUNDLE_CATALOG;
  }

  /**
   * 1. Airtime Instant Dispatch via SMPP / USSD Simulation
   *
   * @param {Object} params
   * @param {string} params.msisdn - Destination phone number
   * @param {number} params.amount - Airtime amount
   * @param {string} [params.carrier] - Optional explicit carrier
   * @param {string} [params.protocol] - 'SMPP' or 'USSD' (default 'SMPP')
   * @param {string} [params.referenceId] - Unique reference ID
   * @param {string} [params.currency] - Currency (ETB, KES, UGX, etc.)
   * @param {Object} [params.metadata] - Extra metadata (ad_id, user_id, reward_id)
   */
  async dispatchAirtime({
    msisdn,
    amount,
    carrier = null,
    protocol = 'SMPP',
    referenceId = null,
    currency = null,
    metadata = {},
  }) {
    if (!msisdn || !amount || amount <= 0) {
      throw new Error('Invalid topup parameters: msisdn and positive amount are required.');
    }

    const carrierInfo = detectCarrier(msisdn, carrier);
    const resolvedCarrier = carrierInfo.carrier;
    const resolvedCurrency = currency || carrierInfo.currency;
    const resolvedRefId = referenceId || `AIRTIME-REF-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const txnId = `TXN-AIRTIME-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

    logger.info(`TelcoGateway.dispatchAirtime - Initiating ${amount} ${resolvedCurrency} to ${msisdn} via ${resolvedCarrier} [${protocol}]`);

    // Initial pending ledger entry
    const initialTxn = {
      transaction_id: txnId,
      reference_id: resolvedRefId,
      msisdn,
      carrier: resolvedCarrier,
      country: carrierInfo.country,
      type: 'airtime_topup',
      amount: Number(amount),
      currency: resolvedCurrency,
      provider: protocol === 'SMPP' ? `smpp_${resolvedCarrier}` : `ussd_${resolvedCarrier}`,
      protocol: protocol.toUpperCase(),
      status: 'processing',
      metadata,
      created_at: new Date(),
      updated_at: new Date(),
    };

    this.ledger.record(initialTxn);
    await persistTransaction(initialTxn);

    let carrierResult;
    try {
      if (protocol.toUpperCase() === 'SMPP') {
        const smppRes = await this.smpp.submitSm({
          msisdn,
          message: `AdPlus Reward: ${amount} ${resolvedCurrency} airtime topup credited successfully.`,
          carrier: resolvedCarrier,
        });

        if (smppRes.success) {
          carrierResult = {
            status: 'successful',
            carrier_tx_id: smppRes.message_id,
            pdu_sequence_number: smppRes.sequence_number,
            dlr_status: smppRes.dlr_status,
            completed_at: new Date(),
          };
        } else {
          carrierResult = {
            status: 'failed',
            error_code: 'SMPP_REJECTED',
            error_message: smppRes.status_message,
            dlr_status: smppRes.dlr_status,
          };
        }
      } else {
        // USSD Protocol
        const ussdRes = await this.ussd.executeUssdTopup({
          msisdn,
          amount,
          carrier: resolvedCarrier,
          referenceId: resolvedRefId,
        });

        if (ussdRes.success) {
          carrierResult = {
            status: 'successful',
            carrier_tx_id: ussdRes.session_id,
            dlr_status: 'DELIVRD',
            completed_at: new Date(),
          };
        } else {
          carrierResult = {
            status: 'failed',
            error_code: ussdRes.response_code,
            error_message: ussdRes.message,
            dlr_status: 'UNDELIV',
          };
        }
      }

      // Update Ledger
      const updatedTxn = this.ledger.update(txnId, carrierResult);
      await persistTransaction(updatedTxn);

      // Automated reversal trigger if failed
      if (updatedTxn.status === 'failed') {
        await this.autoRefundIfFailed(txnId, `Carrier Airtime dispatch failed: ${carrierResult.error_message}`);
      }

      return this.ledger.get(txnId);
    } catch (err) {
      logger.error(`TelcoGateway.dispatchAirtime - Error: ${err.message}`);
      const failedTxn = this.ledger.update(txnId, {
        status: 'failed',
        error_code: 'GATEWAY_ERROR',
        error_message: err.message,
      });
      await persistTransaction(failedTxn);
      await this.autoRefundIfFailed(txnId, `Gateway dispatch error: ${err.message}`);
      return this.ledger.get(txnId);
    }
  }

  /**
   * 2. Data Package Bundle Provisioning (500MB, 1GB, YouTube packs, Social packs, Night packs)
   *
   * @param {Object} params
   * @param {string} params.msisdn - Subscriber phone number
   * @param {string} params.bundleCode - Bundle catalog key (e.g. 'ethio_1gb_daily', 'saf_youtube_unlimited')
   * @param {string} [params.carrier] - Carrier override
   * @param {string} [params.referenceId] - Unique reference ID
   * @param {Object} [params.metadata] - Extra metadata
   */
  async provisionDataBundle({
    msisdn,
    bundleCode,
    carrier = null,
    referenceId = null,
    metadata = {},
  }) {
    if (!msisdn || !bundleCode) {
      throw new Error('Invalid data bundle parameters: msisdn and bundleCode are required.');
    }

    const carrierInfo = detectCarrier(msisdn, carrier);
    const resolvedCarrier = carrierInfo.carrier;
    const carrierCatalog = BUNDLE_CATALOG[resolvedCarrier] || {};
    const bundleSpec = carrierCatalog[bundleCode];

    if (!bundleSpec) {
      const available = Object.keys(carrierCatalog).join(', ');
      throw new Error(`Bundle '${bundleCode}' is not supported for carrier '${resolvedCarrier}'. Available bundles: ${available}`);
    }

    const resolvedRefId = referenceId || `BUNDLE-REF-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const txnId = `TXN-BUNDLE-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

    logger.info(`TelcoGateway.provisionDataBundle - Provisioning ${bundleSpec.name} (${bundleSpec.volume}) to ${msisdn} on ${resolvedCarrier}`);

    const initialTxn = {
      transaction_id: txnId,
      reference_id: resolvedRefId,
      msisdn,
      carrier: resolvedCarrier,
      country: carrierInfo.country,
      type: 'data_bundle',
      amount: bundleSpec.price,
      currency: bundleSpec.currency,
      bundle_code: bundleCode,
      bundle_name: bundleSpec.name,
      provider: `provisioning_${resolvedCarrier}`,
      protocol: 'REST_API',
      status: 'processing',
      metadata: {
        ...metadata,
        volume: bundleSpec.volume,
        validity_hours: bundleSpec.validityHours,
        category: bundleSpec.category,
        expires_at: new Date(Date.now() + bundleSpec.validityHours * 3600 * 1000).toISOString(),
      },
      created_at: new Date(),
      updated_at: new Date(),
    };

    this.ledger.record(initialTxn);
    await persistTransaction(initialTxn);

    // Simulate carrier provisioning call
    await new Promise((r) => setTimeout(r, 40));

    const isSuccess = !msisdn.endsWith('1111'); // convention: 1111 triggers provisioning failure simulation

    let result;
    if (isSuccess) {
      const carrierTxId = `PROV-${resolvedCarrier.toUpperCase()}-${Date.now()}`;
      result = this.ledger.update(txnId, {
        status: 'successful',
        carrier_tx_id: carrierTxId,
        dlr_status: 'PROVISIONED',
        completed_at: new Date(),
      });
    } else {
      result = this.ledger.update(txnId, {
        status: 'failed',
        error_code: 'PROVISIONING_FAILED',
        error_message: `Carrier ${resolvedCarrier} bundle provisioning failed: subscriber ineligible or inactive line`,
        dlr_status: 'REJECTD',
      });
      await this.autoRefundIfFailed(txnId, `Data bundle provisioning rejected by ${resolvedCarrier}`);
    }

    await persistTransaction(this.ledger.get(txnId));
    return this.ledger.get(txnId);
  }

  /**
   * 3. Mobile Money Transfer Hooks (Telebirr, M-Pesa, CBE Birr, MTN MoMo, Airtel Money)
   *
   * @param {Object} params
   * @param {string} params.msisdn - Recipient phone number
   * @param {number} params.amount - Transfer amount
   * @param {string} [params.provider] - 'telebirr', 'mpesa', 'cbe_birr', etc. (auto-resolved if omitted)
   * @param {string} [params.referenceId] - Client reference ID
   * @param {string} [params.narration] - Purpose of payment / memo
   * @param {string} [params.currency] - Currency (ETB, KES, etc.)
   * @param {Object} [params.metadata] - Extra metadata
   */
  async initiateMobileMoneyTransfer({
    msisdn,
    amount,
    provider = null,
    referenceId = null,
    narration = 'AdPlus Reward Payout',
    currency = null,
    metadata = {},
  }) {
    if (!msisdn || !amount || amount <= 0) {
      throw new Error('Invalid mobile money parameters: msisdn and positive amount are required.');
    }

    const carrierInfo = detectCarrier(msisdn);
    let resolvedProvider = provider;
    if (!resolvedProvider) {
      if (carrierInfo.carrier === CARRIERS.ETHIO_TELECOM) resolvedProvider = MM_PROVIDERS.TELEBIRR;
      else if (carrierInfo.carrier === CARRIERS.SAFARICOM) resolvedProvider = MM_PROVIDERS.MPESA;
      else if (carrierInfo.carrier === CARRIERS.MTN) resolvedProvider = MM_PROVIDERS.MTN_MOMO;
      else if (carrierInfo.carrier === CARRIERS.AIRTEL) resolvedProvider = MM_PROVIDERS.AIRTEL_MONEY;
      else resolvedProvider = MM_PROVIDERS.TELEBIRR;
    }

    const resolvedCurrency = currency || carrierInfo.currency;
    const resolvedRefId = referenceId || `MM-REF-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const txnId = `TXN-MM-${Date.now()}-${Math.floor(Math.random() * 100000)}`;

    logger.info(`TelcoGateway.initiateMobileMoneyTransfer - Sending ${amount} ${resolvedCurrency} to ${msisdn} via ${resolvedProvider}`);

    const initialTxn = {
      transaction_id: txnId,
      reference_id: resolvedRefId,
      msisdn,
      carrier: carrierInfo.carrier,
      country: carrierInfo.country,
      type: 'mobile_money_transfer',
      amount: Number(amount),
      currency: resolvedCurrency,
      provider: resolvedProvider,
      protocol: resolvedProvider === MM_PROVIDERS.CBE_BIRR ? 'ISO8583' : 'REST_API',
      status: 'processing',
      metadata: { ...metadata, narration },
      created_at: new Date(),
      updated_at: new Date(),
    };

    this.ledger.record(initialTxn);
    await persistTransaction(initialTxn);

    // Provider Specific Execution Simulation
    let transferResult;
    if (resolvedProvider === MM_PROVIDERS.TELEBIRR) {
      // Telebirr B2C H5/API simulation
      transferResult = await this._simulateTelebirrB2C({ msisdn, amount, referenceId: resolvedRefId, narration });
    } else if (resolvedProvider === MM_PROVIDERS.MPESA) {
      // Safaricom Daraja B2C API simulation
      transferResult = await this._simulateMpesaB2C({ msisdn, amount, referenceId: resolvedRefId, narration });
    } else if (resolvedProvider === MM_PROVIDERS.CBE_BIRR) {
      // CBE Birr ISO8583 / REST B2C simulation
      transferResult = await this._simulateCbeBirrB2C({ msisdn, amount, referenceId: resolvedRefId, narration });
    } else {
      // Generic Mobile Money hook
      transferResult = {
        success: true,
        provider_tx_id: `MM-${resolvedProvider.toUpperCase()}-${Date.now()}`,
        status: 'successful',
        message: 'Disbursement accepted by provider network',
      };
    }

    let finalTxn;
    if (transferResult.success) {
      finalTxn = this.ledger.update(txnId, {
        status: 'successful',
        carrier_tx_id: transferResult.provider_tx_id,
        dlr_status: 'PAID',
        completed_at: new Date(),
        metadata: { ...initialTxn.metadata, provider_response: transferResult },
      });
    } else {
      finalTxn = this.ledger.update(txnId, {
        status: 'failed',
        error_code: transferResult.error_code || 'TRANSFER_FAILED',
        error_message: transferResult.message || 'Mobile money transfer failed',
        dlr_status: 'REJECTD',
        metadata: { ...initialTxn.metadata, provider_response: transferResult },
      });
      await this.autoRefundIfFailed(txnId, `Mobile money transfer rejected: ${transferResult.message}`);
    }

    await persistTransaction(this.ledger.get(txnId));
    return this.ledger.get(txnId);
  }

  /**
   * Telebirr B2C API Simulation with Signature Verification Hook
   */
  async _simulateTelebirrB2C({ msisdn, amount, referenceId, narration }) {
    await new Promise((r) => setTimeout(r, 35));
    if (msisdn.endsWith('2222')) {
      return {
        success: false,
        error_code: 'TELEBIRR_ACCOUNT_INACTIVE',
        message: 'Receiver Telebirr account is inactive or not registered.',
      };
    }

    const telebirrTxId = `TB-${Date.now()}-${Math.floor(Math.random() * 1000000)}`;
    const signature = crypto.createHash('sha256').update(`${referenceId}:${amount}:${telebirrTxId}`).digest('hex');

    return {
      success: true,
      provider_tx_id: telebirrTxId,
      code: '0',
      message: 'Telebirr transfer completed successfully',
      signature,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Safaricom M-Pesa Daraja B2C API Simulation
   */
  async _simulateMpesaB2C({ msisdn, amount, referenceId, narration }) {
    await new Promise((r) => setTimeout(r, 35));
    if (msisdn.endsWith('3333')) {
      return {
        success: false,
        error_code: '2001',
        message: 'The initiator information is invalid or subscriber KYC failed.',
      };
    }

    const conversationId = `AG_CONV_${Date.now()}_${Math.random().toString(36).substring(7)}`;
    const originatorId = `ORIG_${Date.now()}`;
    const receiptNo = `RMP${Date.now().toString().slice(-7)}`;

    return {
      success: true,
      provider_tx_id: receiptNo,
      conversation_id: conversationId,
      originator_conversation_id: originatorId,
      response_code: '0',
      response_description: 'Accept the service request successfully.',
      transaction_receipt: receiptNo,
    };
  }

  /**
   * Commercial Bank of Ethiopia (CBE Birr) Simulation
   */
  async _simulateCbeBirrB2C({ msisdn, amount, referenceId, narration }) {
    await new Promise((r) => setTimeout(r, 30));
    if (msisdn.endsWith('4444')) {
      return {
        success: false,
        error_code: 'CBE_ERR_114',
        message: 'CBE Birr Wallet limit exceeded for recipient.',
      };
    }

    const cbeTxId = `CBEB-${Date.now()}`;
    return {
      success: true,
      provider_tx_id: cbeTxId,
      processing_code: '400000',
      terminal_id: 'ADPLUS_TER01',
      response_code: '00',
      message: 'CBE Birr transaction approved.',
    };
  }

  /**
   * 4. Carrier Callback / Webhook Ingestion Hook
   */
  async processMobileMoneyWebhook({ provider, payload, headers = {} }) {
    logger.info(`TelcoGateway.processMobileMoneyWebhook - Ingesting callback from ${provider}`);

    let referenceId = null;
    let providerTxId = null;
    let isSuccess = false;
    let failureReason = null;

    if (provider === MM_PROVIDERS.TELEBIRR || provider === 'telebirr') {
      referenceId = payload.outTradeNo || payload.reference_id || payload.referenceId;
      providerTxId = payload.transactionNo || payload.provider_tx_id;
      isSuccess = String(payload.tradeStatus || payload.status) === 'SUCCESS' || payload.code === '0';
      failureReason = payload.msg || payload.message || 'Telebirr payment rejected';
    } else if (provider === MM_PROVIDERS.MPESA || provider === 'mpesa') {
      const b2cResult = payload.Result || payload;
      referenceId = b2cResult.OriginatorConversationID || b2cResult.reference_id;
      providerTxId = b2cResult.TransactionID || b2cResult.provider_tx_id;
      isSuccess = b2cResult.ResultCode === 0 || b2cResult.ResultCode === '0' || b2cResult.status === 'successful';
      failureReason = b2cResult.ResultDesc || 'M-Pesa transaction failed';
    } else if (provider === MM_PROVIDERS.CBE_BIRR || provider === 'cbe_birr') {
      referenceId = payload.referenceId || payload.order_id;
      providerTxId = payload.cbeTxId || payload.provider_tx_id;
      isSuccess = payload.response_code === '00' || payload.status === 'successful';
      failureReason = payload.message || 'CBE Birr transaction declined';
    } else {
      referenceId = payload.reference_id || payload.referenceId || payload.txnId;
      providerTxId = payload.provider_tx_id || payload.carrier_tx_id;
      isSuccess = payload.status === 'successful' || payload.status === 'SUCCESS';
      failureReason = payload.error_message || payload.message || 'Carrier webhook failed';
    }

    if (!referenceId) {
      return {
        acknowledged: false,
        error: 'Missing reference_id in webhook payload',
      };
    }

    const existingTxn = this.ledger.getByReference(referenceId);
    if (!existingTxn) {
      logger.warn(`TelcoGateway.processMobileMoneyWebhook - Reference ${referenceId} not found in local ledger.`);
      return {
        acknowledged: true,
        matched: false,
        reference_id: referenceId,
      };
    }

    let updatedTxn;
    if (isSuccess) {
      updatedTxn = this.ledger.update(existingTxn.transaction_id, {
        status: 'successful',
        carrier_tx_id: providerTxId || existingTxn.carrier_tx_id,
        dlr_status: 'DELIVRD',
        completed_at: new Date(),
        metadata: { ...existingTxn.metadata, webhook_payload: payload },
      });
    } else {
      updatedTxn = this.ledger.update(existingTxn.transaction_id, {
        status: 'failed',
        error_code: 'WEBHOOK_FAILURE',
        error_message: failureReason,
        dlr_status: 'REJECTD',
        metadata: { ...existingTxn.metadata, webhook_payload: payload },
      });
      // Automated reversal/refund trigger
      await this.autoRefundIfFailed(existingTxn.transaction_id, failureReason);
    }

    await persistTransaction(updatedTxn);

    return {
      acknowledged: true,
      matched: true,
      transaction_id: existingTxn.transaction_id,
      status: updatedTxn.status,
    };
  }

  /**
   * 5. Automated Reversal / Refund Ledger Engine
   *
   * @param {string} transactionId - Original failed transaction ID
   * @param {string} reason - Cause of reversal
   */
  async autoRefundIfFailed(transactionId, reason = 'Automated carrier error reversal') {
    const txn = this.ledger.get(transactionId);
    if (!txn) {
      logger.warn(`TelcoGateway.autoRefundIfFailed - Transaction ${transactionId} not found`);
      return null;
    }

    if (txn.status === 'refunded' || txn.status === 'reversed') {
      logger.info(`TelcoGateway.autoRefundIfFailed - Transaction ${transactionId} already refunded`);
      return txn;
    }

    const reversalId = `REV-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
    const reversalRecord = {
      reversal_id: reversalId,
      original_transaction_id: txn.transaction_id,
      msisdn: txn.msisdn,
      carrier: txn.carrier,
      amount: txn.amount,
      currency: txn.currency,
      type: 'reversal_refund',
      reason,
      refunded_at: new Date(),
      status: 'refunded',
    };

    logger.info(`TelcoGateway.autoRefundIfFailed - Executing reversal [${reversalId}] for ${transactionId} | Reason: ${reason}`);

    this.ledger.recordReversal(transactionId, reversalRecord);

    const refundTxnData = {
      transaction_id: reversalId,
      reference_id: `REFUND-FOR-${txn.reference_id || txn.transaction_id}`,
      msisdn: txn.msisdn,
      carrier: txn.carrier,
      country: txn.country,
      type: 'reversal_refund',
      amount: txn.amount,
      currency: txn.currency,
      provider: txn.provider,
      status: 'refunded',
      reversal_id: reversalId,
      reversal_reason: reason,
      metadata: { original_txn: txn },
      completed_at: new Date(),
      created_at: new Date(),
    };

    this.ledger.record(refundTxnData);
    await persistTransaction(refundTxnData);

    return reversalRecord;
  }

  /**
   * Get Full Reconciliation Report
   */
  async getReconciliationReport() {
    let report = this.ledger.getReconciliation();
    if (TelcoTransaction) {
      try {
        const dbCount = await TelcoTransaction.countDocuments();
        report.db_persisted_count = dbCount;
      } catch (e) {
        report.db_persisted_count = 0;
      }
    }
    return report;
  }

  /**
   * Retrieve single transaction
   */
  getTransaction(transactionId) {
    return this.ledger.get(transactionId) || this.ledger.getByReference(transactionId);
  }

  /**
   * Get Supported Carriers & Metadata
   */
  getSupportedCarriers() {
    return {
      carriers: Object.values(CARRIERS),
      providers: Object.values(MM_PROVIDERS),
      bundles: BUNDLE_CATALOG,
      protocols: ['SMPP v3.4', 'USSD Direct', 'REST API', 'ISO 8583'],
    };
  }
}

const telcoGateway = new TelcoGatewayService();

module.exports = {
  telcoGateway,
  TelcoGatewayService,
  CARRIERS,
  MM_PROVIDERS,
  BUNDLE_CATALOG,
  detectCarrier,
  smppEngine,
  ussdEngine,
};
