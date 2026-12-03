const mongoose = require('mongoose');

const rewardCatalogSchema = new mongoose.Schema({
  name: { type: String, required: true },
  description: { type: String, default: '' },
  type: {
    type: String,
    enum: ['gold', 'data', 'airtime', 'voucher'],
    required: true
  },
  value: { type: Number, required: true, default: 0 },
  unit: { type: String, default: '' }, // e.g. 'GOLD', 'MB', 'ETB'
  display_label: { type: String, default: '' }, // e.g. '+50 GOLD', '+100MB'
  icon: { type: String, default: '' }, // icon name or URL
  active: { type: Boolean, default: true },
  created_at: { type: Date, default: Date.now },
  updated_at: { type: Date }
});

rewardCatalogSchema.index({ active: 1, type: 1 });

module.exports = mongoose.model('RewardCatalog', rewardCatalogSchema);
