const mongoose = require('mongoose');

const adSchema = new mongoose.Schema({
  marketer_id: { type: mongoose.Schema.Types.ObjectId, ref: 'Marketer', required: true },
  campaign_name: String,
  title: String,
  cost_per_view: Number,
  cost_per_click: { type: Number, default: 0 },
  budget_allocation: Number,
  remaining_budget: Number,
  description: String,
  reward_description: { type: String, default: '+ 50 GOLD' }, // e.g. "+ 50 Gold" or "100MB Data"
  video_file_path: String,
  
  // New Banner & CTA fields
  banner_url: String,
  cta_text: String,
  cta_link: String,
  
  // Flexible Configuration
  payment_type: { type: String, default: 'standard' }, // standard, premium, etc.
  // Billing model: cpv (view_only) | cpv_cpc (view_and_click) | cpc (click_only)
  billing_model: { type: String, default: 'cpv' },

  // House / fallback ad: served when no paid ad is eligible. Never charged,
  // bypasses budget & frequency caps so we never show an empty experience.
  is_house: { type: Boolean, default: false },

  start_date: Date,
  end_date: Date,
  priority: { type: Number, default: 5 }, // 1-10, 10 being highest
  rate_tier: { type: String, enum: ['normal', 'premium'], default: 'normal' },
  campaign_type: { type: String, enum: ['video_ads', 'banner_ads', 'interstitial'], default: 'video_ads' },
  tags: [String], // e.g. ['sports', 'music', 'news']
  status: { type: String, enum: ['pending_approval', 'scheduled', 'active', 'paused', 'expired'], default: 'pending_approval' },

  // Reward catalog linkage (reward-catalog feature)
  reward_catalog_id: { type: mongoose.Schema.Types.ObjectId, ref: 'RewardCatalog', default: null },

  // Targeting rules (engine-settings-targeting feature)
  targeting: {
    device_types: [String],
    platforms: [String],
    countries: [String],
    hours: [Number],
  },

  // IAB, OpenRTB & VAST specification extensions
  duration: { type: Number, default: 30 },
  advertiser_domain: String,
  iab_categories: [String],
  bid_floor: { type: Number, default: 0 },
  vast_media_files: [{
    url: String,
    mime_type: { type: String, default: 'video/mp4' },
    bitrate: { type: Number, default: 1500 },
    width: { type: Number, default: 1920 },
    height: { type: Number, default: 1080 }
  }],

  created_at: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Ad', adSchema);
