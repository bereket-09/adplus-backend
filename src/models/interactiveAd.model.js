const mongoose = require('mongoose');

/**
 * Survey Question Sub-Schema
 */
const surveyQuestionSchema = new mongoose.Schema({
  question_id: { type: String, required: true },
  question_text: { type: String, required: true },
  question_type: {
    type: String,
    enum: ['single_choice', 'multiple_choice', 'rating', 'text'],
    default: 'single_choice'
  },
  options: [{
    option_id: { type: String, required: true },
    option_text: { type: String, required: true },
    is_correct: { type: Boolean, default: false },
    value: mongoose.Schema.Types.Mixed
  }],
  is_required: { type: Boolean, default: true }
}, { _id: false });

/**
 * Survey Configuration Sub-Schema
 */
const surveyConfigSchema = new mongoose.Schema({
  enabled: { type: Boolean, default: false },
  title: { type: String, default: 'Quick Survey' },
  description: { type: String },
  questions: [surveyQuestionSchema],
  reward_bonus: {
    bonus_points: { type: Number, default: 25 },
    multiplier: { type: Number, default: 1.2 },
    description: { type: String, default: '+25 Bonus Points' }
  }
}, { _id: false });

/**
 * Playable Mini-Game Configuration Sub-Schema
 */
const playableConfigSchema = new mongoose.Schema({
  enabled: { type: Boolean, default: false },
  game_type: {
    type: String,
    enum: ['spin_wheel', 'scratch_card', 'quiz', 'tap_challenge', 'arcade', 'custom'],
    default: 'spin_wheel'
  },
  title: { type: String, default: 'Play & Win Bonus' },
  instructions: { type: String },
  // Spin Wheel Segments
  wheel_segments: [{
    segment_id: String,
    label: String,
    reward_multiplier: { type: Number, default: 1.0 },
    bonus_points: { type: Number, default: 0 },
    probability_weight: { type: Number, default: 1 },
    color: String
  }],
  // Scratch Card Config
  scratch_card: {
    scratch_percentage_required: { type: Number, default: 60 },
    winning_zones: [{
      zone_id: String,
      multiplier: { type: Number, default: 1.5 },
      bonus_points: { type: Number, default: 50 },
      probability_weight: { type: Number, default: 1 }
    }]
  },
  max_multiplier: { type: Number, default: 3.0 },
  score_threshold: { type: Number, default: 100 },
  reward_bonus: {
    base_bonus: { type: Number, default: 10 },
    max_bonus: { type: Number, default: 100 },
    description: { type: String, default: 'Multiplier up to 3x' }
  }
}, { _id: false });

/**
 * Shoppable Product Carousel Item Sub-Schema
 */
const shoppableProductSchema = new mongoose.Schema({
  product_id: { type: String, required: true },
  title: { type: String, required: true },
  description: String,
  price: { type: Number, required: true },
  original_price: Number,
  currency: { type: String, default: 'USD' },
  image_url: String,
  buy_url: { type: String, required: true },
  cta_text: { type: String, default: 'Shop Now' },
  in_stock: { type: Boolean, default: true },
  sku: String,
  tags: [String]
}, { _id: false });

/**
 * Shoppable Carousel Configuration Sub-Schema
 */
const shoppableConfigSchema = new mongoose.Schema({
  enabled: { type: Boolean, default: false },
  headline: { type: String, default: 'Featured Products' },
  products: [shoppableProductSchema],
  carousel_autoplay: { type: Boolean, default: true },
  discount_code: String
}, { _id: false });

/**
 * Lead Capture Form Field Sub-Schema
 */
const leadFormFieldSchema = new mongoose.Schema({
  field_name: { type: String, required: true },
  label: { type: String, required: true },
  field_type: {
    type: String,
    enum: ['text', 'email', 'phone', 'number', 'select', 'checkbox'],
    default: 'text'
  },
  required: { type: Boolean, default: true },
  placeholder: String,
  options: [String]
}, { _id: false });

/**
 * Lead Capture Form Configuration Sub-Schema
 */
const leadCaptureConfigSchema = new mongoose.Schema({
  enabled: { type: Boolean, default: false },
  title: { type: String, default: 'Get Exclusive Access' },
  description: String,
  fields: [leadFormFieldSchema],
  consent_text: { type: String, default: 'I agree to receive special offers and updates.' },
  privacy_policy_url: String,
  submit_button_text: { type: String, default: 'Claim Special Offer' },
  reward_bonus: {
    bonus_points: { type: Number, default: 50 },
    description: { type: String, default: '+50 Bonus Points for submission' }
  }
}, { _id: false });

/**
 * Dynamic End-Card Configuration Sub-Schema
 */
const dynamicEndCardConfigSchema = new mongoose.Schema({
  enabled: { type: Boolean, default: false },
  layout_type: {
    type: String,
    enum: ['grid', 'card', 'fullscreen', 'split', 'interactive_showcase'],
    default: 'card'
  },
  template_id: { type: String, default: 'endcard_default_v1' },
  headline: String,
  subheadline: String,
  background_media_url: String,
  countdown_seconds: { type: Number, default: 5 },
  auto_redirect: { type: Boolean, default: false },
  cta_buttons: [{
    text: String,
    url: String,
    action: {
      type: String,
      enum: ['navigate', 'download', 'replay', 'share', 'claim'],
      default: 'navigate'
    },
    color: String,
    is_primary: { type: Boolean, default: true }
  }]
}, { _id: false });

/**
 * Interactive Submission Record Sub-Schemas for Analytics & Auditing
 */
const surveyResponseRecordSchema = new mongoose.Schema({
  msisdn: String,
  token: String,
  answers: [{
    question_id: String,
    selected_option_ids: [String],
    text_answer: String
  }],
  bonus_awarded: { type: Number, default: 0 },
  attention_score: { type: Number, default: 0 },
  submitted_at: { type: Date, default: Date.now }
}, { _id: true });

const playableResultRecordSchema = new mongoose.Schema({
  msisdn: String,
  token: String,
  game_type: String,
  score: { type: Number, default: 0 },
  multiplier_earned: { type: Number, default: 1.0 },
  bonus_points_awarded: { type: Number, default: 0 },
  outcome_data: Object,
  attention_score: { type: Number, default: 0 },
  submitted_at: { type: Date, default: Date.now }
}, { _id: true });

const leadSubmissionRecordSchema = new mongoose.Schema({
  msisdn: String,
  token: String,
  lead_data: Object,
  consent_granted: { type: Boolean, default: true },
  bonus_awarded: { type: Number, default: 0 },
  attention_score: { type: Number, default: 0 },
  ip: String,
  user_agent: String,
  submitted_at: { type: Date, default: Date.now }
}, { _id: true });

/**
 * Main InteractiveAd Schema
 */
const interactiveAdSchema = new mongoose.Schema({
  ad_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Ad',
    required: true,
    unique: true,
    index: true
  },
  marketer_id: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Marketer',
    required: true,
    index: true
  },
  is_active: { type: Boolean, default: true },

  // Extension Module Configurations
  survey: { type: surveyConfigSchema, default: () => ({}) },
  playable: { type: playableConfigSchema, default: () => ({}) },
  shoppable: { type: shoppableConfigSchema, default: () => ({}) },
  lead_capture: { type: leadCaptureConfigSchema, default: () => ({}) },
  dynamic_end_card: { type: dynamicEndCardConfigSchema, default: () => ({}) },

  // Submissions and Activity logs
  survey_submissions: [surveyResponseRecordSchema],
  playable_results: [playableResultRecordSchema],
  lead_submissions: [leadSubmissionRecordSchema],

  // Summary Metrics Counters
  stats: {
    total_interactions: { type: Number, default: 0 },
    survey_completions: { type: Number, default: 0 },
    playable_completions: { type: Number, default: 0 },
    leads_collected: { type: Number, default: 0 },
    carousel_clicks: { type: Number, default: 0 },
    end_card_cta_clicks: { type: Number, default: 0 },
    average_attention_score: { type: Number, default: 0 }
  }
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

// Static helper to find by ad ID with fallback create
interactiveAdSchema.statics.findOrCreateForAd = async function (adId, marketerId) {
  let doc = await this.findOne({ ad_id: adId });
  if (!doc && marketerId) {
    doc = await this.create({ ad_id: adId, marketer_id: marketerId });
  }
  return doc;
};

module.exports = mongoose.model('InteractiveAd', interactiveAdSchema);
