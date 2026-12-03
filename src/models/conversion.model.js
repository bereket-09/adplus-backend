const mongoose = require('mongoose');

const conversionSchema = new mongoose.Schema({
  token: { type: String, required: true, index: true },
  ad_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Ad', required: true },
  marketer_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Marketer', required: true },
  msisdn: { type: String, default: null },
  type: { type: String, default: 'conversion' },
  value: { type: Number, default: 0 },
  meta: { type: Object, default: {} },
  source: {
    type: String,
    enum: ['postback', 'pixel'],
    default: 'postback'
  },
  ip: { type: String },
  user_agent: { type: String },
  created_at: { type: Date, default: Date.now }
});

// Index for fast stats aggregation by ad
conversionSchema.index({ ad_id: 1, created_at: -1 });
// Index for lookup by marketer
conversionSchema.index({ marketer_id: 1, created_at: -1 });

module.exports = mongoose.model('Conversion', conversionSchema);
