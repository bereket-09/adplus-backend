require('dotenv').config();
const assert = require('assert');
const ProofOfAttentionEngine = require('../src/utils/attention.engine');
const InteractiveAd = require('../src/models/interactiveAd.model');

console.log('====================================================');
console.log('  TESTING INTERACTIVE RICH MEDIA & ATTENTION ENGINE ');
console.log('====================================================');

// 1. Test ProofOfAttentionEngine with Authentic Human Telemetry
console.log('\n--- 1. Testing Human Telemetry ---');
const humanTelemetry = {
  motion: {
    gyroscope: [
      { x: 0.12, y: -0.05, z: 0.02 },
      { x: 0.15, y: -0.04, z: 0.03 },
      { x: 0.09, y: -0.06, z: 0.01 },
      { x: 0.13, y: -0.03, z: 0.04 }
    ]
  },
  visibility: {
    visibility_ratio: 0.98,
    focus_loss_count: 0,
    hidden_duration_ms: 0,
    total_duration_ms: 15000
  },
  interaction: {
    tap_intervals: [420, 1150, 780, 2300, 940],
    touch_events: [
      { x: 124, y: 350 },
      { x: 130, y: 355 },
      { x: 210, y: 480 }
    ]
  },
  audio: {
    volume: 0.8,
    muted: false
  },
  environment: {
    canvas_hash: 'a9f2c8d41e7b6c33',
    webgl_vendor: 'Apple',
    webgl_renderer: 'Apple M3 Pro',
    is_headless: false
  }
};

const humanResult = ProofOfAttentionEngine.analyzeTelemetry(humanTelemetry);
console.log('Human Result:', JSON.stringify(humanResult, null, 2));
assert.strictEqual(humanResult.verified, true, 'Human telemetry should be verified');
assert.ok(humanResult.attention_score >= 80, 'Human attention score should be >= 80');
assert.strictEqual(humanResult.anomalies.length, 0, 'Human telemetry should have 0 anomalies');
console.log('✓ Human Telemetry Passed (Score: ' + humanResult.attention_score + ')');

// 2. Test Emulator Zero-Jitter Bot
console.log('\n--- 2. Testing Emulator Zero-Jitter Bot ---');
const emulatorTelemetry = {
  motion: {
    gyroscope: [
      { x: 0.0, y: 0.0, z: 0.0 },
      { x: 0.0, y: 0.0, z: 0.0 },
      { x: 0.0, y: 0.0, z: 0.0 }
    ]
  },
  visibility: { visibility_ratio: 1.0 },
  interaction: { tap_intervals: [500, 500, 500, 500] },
  audio: { volume: 0.0, muted: true },
  environment: { is_headless: false }
};

const emulatorResult = ProofOfAttentionEngine.analyzeTelemetry(emulatorTelemetry);
console.log('Emulator Result:', JSON.stringify(emulatorResult, null, 2));
assert.strictEqual(emulatorResult.verified, false, 'Emulator should NOT be verified');
assert.ok(
  emulatorResult.anomalies.some(a => a.type === 'EMULATOR_ZERO_JITTER'),
  'Should flag EMULATOR_ZERO_JITTER'
);
assert.ok(
  emulatorResult.anomalies.some(a => a.type === 'BOT_SYNTHETIC_TAP_INTERVAL'),
  'Should flag BOT_SYNTHETIC_TAP_INTERVAL'
);
console.log('✓ Emulator Zero-Jitter Detection Passed');

// 3. Test Background Tab Farming
console.log('\n--- 3. Testing Background Tab Farming ---');
const tabFarmTelemetry = {
  visibility: {
    visibility_ratio: 0.05,
    hidden_duration_ms: 14500,
    total_duration_ms: 15000,
    focus_loss_count: 8
  },
  interaction: { interaction_count: 0 }
};

const tabFarmResult = ProofOfAttentionEngine.analyzeTelemetry(tabFarmTelemetry);
console.log('Tab Farm Result:', JSON.stringify(tabFarmResult, null, 2));
assert.strictEqual(tabFarmResult.verified, false, 'Tab farming should NOT be verified');
assert.ok(
  tabFarmResult.anomalies.some(a => a.type === 'BACKGROUND_TAB_FARMING'),
  'Should flag BACKGROUND_TAB_FARMING'
);
console.log('✓ Background Tab Farming Detection Passed');

// 4. Test Headless Browser Detection
console.log('\n--- 4. Testing Headless Browser Detection ---');
const headlessTelemetry = {
  environment: {
    is_headless: true,
    user_agent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/120.0.0.0 Safari/537.36',
    webgl_renderer: 'Google SwiftShader'
  }
};

const headlessResult = ProofOfAttentionEngine.analyzeTelemetry(headlessTelemetry);
console.log('Headless Result:', JSON.stringify(headlessResult, null, 2));
assert.strictEqual(headlessResult.verified, false, 'Headless browser should NOT be verified');
assert.ok(
  headlessResult.anomalies.some(a => a.type === 'HEADLESS_BROWSER_SIGNATURE'),
  'Should flag HEADLESS_BROWSER_SIGNATURE'
);
console.log('✓ Headless Browser Detection Passed');

// 5. Test InteractiveAd Model Instantiation & Schema Validation
console.log('\n--- 5. Testing InteractiveAd Model Configuration Schema ---');
const testInteractiveConfig = new InteractiveAd({
  ad_id: '65f1a2b3c4d5e6f7a8b9c0d1',
  marketer_id: '65f1a2b3c4d5e6f7a8b9c0d2',
  is_active: true,
  survey: {
    enabled: true,
    title: 'Customer Preference Survey',
    questions: [{
      question_id: 'q1',
      question_text: 'Which beverage do you prefer?',
      question_type: 'single_choice',
      options: [
        { option_id: 'opt_1', option_text: 'Coffee', value: 'coffee' },
        { option_id: 'opt_2', option_text: 'Tea', value: 'tea' }
      ],
      is_required: true
    }],
    reward_bonus: { bonus_points: 30, multiplier: 1.5, description: '+30 Bonus Points' }
  },
  playable: {
    enabled: true,
    game_type: 'spin_wheel',
    title: 'Spin the Lucky Wheel',
    wheel_segments: [
      { segment_id: 'seg_1', label: '2x Multiplier', reward_multiplier: 2.0, bonus_points: 50 },
      { segment_id: 'seg_2', label: '1.5x Multiplier', reward_multiplier: 1.5, bonus_points: 25 }
    ],
    max_multiplier: 3.0,
    score_threshold: 100
  },
  shoppable: {
    enabled: true,
    headline: 'Spring Collection',
    products: [{
      product_id: 'prod_101',
      title: 'Wireless Earbuds Pro',
      description: 'Noise cancelling earbuds',
      price: 99.99,
      original_price: 149.99,
      currency: 'USD',
      buy_url: 'https://brand.com/buy/earbuds',
      in_stock: true
    }]
  },
  lead_capture: {
    enabled: true,
    title: 'Sign Up for 20% Off',
    fields: [
      { field_name: 'full_name', label: 'Full Name', field_type: 'text', required: true },
      { field_name: 'email', label: 'Email Address', field_type: 'email', required: true }
    ],
    consent_text: 'I agree to receive promo newsletters.',
    reward_bonus: { bonus_points: 50 }
  },
  dynamic_end_card: {
    enabled: true,
    layout_type: 'card',
    headline: 'Download Our App',
    subheadline: 'Get 100 bonus points on your first login',
    countdown_seconds: 5,
    cta_buttons: [{
      text: 'Install Now',
      url: 'https://apps.apple.com/app/id123456',
      action: 'download',
      is_primary: true
    }]
  }
});

const validationError = testInteractiveConfig.validateSync();
assert.strictEqual(validationError, undefined, 'Model should pass mongoose validation');
console.log('✓ InteractiveAd Mongoose Schema Validation Passed');

console.log('\n====================================================');
console.log('  ALL TESTS PASSED SUCCESSFULLY!                    ');
console.log('====================================================');
