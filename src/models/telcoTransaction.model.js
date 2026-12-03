'use strict';

const mongoose = require('mongoose');

const telcoTransactionSchema = new mongoose.Schema(
  {
    transaction_id: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    reference_id: {
      type: String,
      index: true,
    },
    idempotency_key: {
      type: String,
      index: true,
      sparse: true,
    },
    msisdn: {
      type: String,
      required: true,
      index: true,
    },
    carrier: {
      type: String,
      enum: ['ethio_telecom', 'safaricom', 'mtn', 'airtel', 'unknown'],
      default: 'unknown',
      index: true,
    },
    country: {
      type: String,
      default: 'ET',
    },
    type: {
      type: String,
      enum: ['airtime_topup', 'data_bundle', 'mobile_money_transfer', 'reversal_refund'],
      required: true,
      index: true,
    },
    amount: {
      type: Number,
      default: 0,
    },
    currency: {
      type: String,
      default: 'ETB',
    },
    bundle_code: {
      type: String,
      default: null,
    },
    bundle_name: {
      type: String,
      default: null,
    },
    provider: {
      type: String,
      default: null,
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'successful', 'failed', 'refunded', 'reversed'],
      default: 'pending',
      index: true,
    },
    protocol: {
      type: String,
      enum: ['SMPP', 'USSD', 'REST_API', 'SOAP_XML', 'ISO8583'],
      default: 'REST_API',
    },
    pdu_sequence_number: {
      type: Number,
      default: null,
    },
    dlr_status: {
      type: String,
      default: null,
    },
    carrier_tx_id: {
      type: String,
      default: null,
    },
    error_code: {
      type: String,
      default: null,
    },
    error_message: {
      type: String,
      default: null,
    },
    reversal_id: {
      type: String,
      default: null,
    },
    reversal_reason: {
      type: String,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    completed_at: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' },
  }
);

telcoTransactionSchema.index({ carrier: 1, status: 1, created_at: -1 });
telcoTransactionSchema.index({ provider: 1, status: 1 });

module.exports = mongoose.model('TelcoTransaction', telcoTransactionSchema);
