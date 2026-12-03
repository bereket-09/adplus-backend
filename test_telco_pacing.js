'use strict';

require('dotenv').config();
const assert = require('assert');

const {
  telcoGateway,
  detectCarrier,
  CARRIERS,
  MM_PROVIDERS,
  BUNDLE_CATALOG,
} = require('./src/utils/telcoGateway');

const {
  calculateEvenPacing,
  calculateAsapPacing,
  MultiArmBanditOptimizer,
  banditOptimizer,
  DynamicFrequencyCapper,
  frequencyCapper,
} = require('./src/utils/pacing.engine');

async function runTests() {
  console.log('\n======================================================');
  console.log('🚀 TESTING TELCO SMPP, MOBILE MONEY & PACING ENGINE');
  console.log('======================================================\n');

  // =========================================================
  // 1. CARRIER DETECTION TESTS
  // =========================================================
  console.log('--- 1. Carrier Detection & MSISDN Resolution ---');
  const c1 = detectCarrier('+251911223344');
  assert.strictEqual(c1.carrier, CARRIERS.ETHIO_TELECOM, 'Detects Ethio Telecom +2519');
  assert.strictEqual(c1.currency, 'ETB');

  const c2 = detectCarrier('+251712345678');
  assert.strictEqual(c2.carrier, CARRIERS.SAFARICOM, 'Detects Safaricom Ethiopia +2517');

  const c3 = detectCarrier('+254712345678');
  assert.strictEqual(c3.carrier, CARRIERS.SAFARICOM, 'Detects Safaricom Kenya +2547');
  assert.strictEqual(c3.currency, 'KES');

  const c4 = detectCarrier('+256772123456');
  assert.strictEqual(c4.carrier, CARRIERS.MTN, 'Detects MTN Uganda +25677');
  assert.strictEqual(c4.currency, 'UGX');

  const c5 = detectCarrier('+254733123456');
  assert.strictEqual(c5.carrier, CARRIERS.AIRTEL, 'Detects Airtel Kenya +254733');
  assert.strictEqual(c5.currency, 'KES');

  console.log('✅ Carrier detection passed for Ethio Telecom, Safaricom, MTN, Airtel');

  // =========================================================
  // 2. AIRTIME TOPUP (SMPP & USSD)
  // =========================================================
  console.log('\n--- 2. Airtime Topup (SMPP & USSD Simulation) ---');
  
  // SMPP Success
  const smppTxn = await telcoGateway.dispatchAirtime({
    msisdn: '+251911234567',
    amount: 50,
    protocol: 'SMPP',
  });
  assert.strictEqual(smppTxn.status, 'successful');
  assert.strictEqual(smppTxn.carrier, CARRIERS.ETHIO_TELECOM);
  assert.strictEqual(smppTxn.dlr_status, 'DELIVRD');
  assert(smppTxn.pdu_sequence_number > 0);
  console.log(`✅ SMPP Topup Success: ${smppTxn.transaction_id} (DLR: ${smppTxn.dlr_status}, PDU Seq: ${smppTxn.pdu_sequence_number})`);

  // USSD Success
  const ussdTxn = await telcoGateway.dispatchAirtime({
    msisdn: '+254712345678',
    amount: 100,
    protocol: 'USSD',
  });
  assert.strictEqual(ussdTxn.status, 'successful');
  assert.strictEqual(ussdTxn.carrier, CARRIERS.SAFARICOM);
  console.log(`✅ USSD Topup Success: ${ussdTxn.transaction_id} (Session: ${ussdTxn.carrier_tx_id})`);

  // Simulated Carrier Failure & Automated Reversal
  const failTxn = await telcoGateway.dispatchAirtime({
    msisdn: '+251911220000', // 0000 triggers simulated SMPP rejection
    amount: 25,
    protocol: 'SMPP',
  });
  assert.strictEqual(failTxn.status, 'refunded');
  assert(failTxn.reversal_id !== null);
  console.log(`✅ SMPP Failure & Auto-Reversal: ${failTxn.transaction_id} -> Reversal ID: ${failTxn.reversal_id}`);

  // =========================================================
  // 3. DATA PACKAGE BUNDLE PROVISIONING
  // =========================================================
  console.log('\n--- 3. Data Package Bundle Provisioning ---');

  // Ethio Telecom 1GB Daily
  const ethioBundle = await telcoGateway.provisionDataBundle({
    msisdn: '+251911234567',
    bundleCode: 'ethio_1gb_daily',
  });
  assert.strictEqual(ethioBundle.status, 'successful');
  assert.strictEqual(ethioBundle.bundle_name, '1GB Daily Super Pack');
  console.log(`✅ Ethio Telecom Bundle: ${ethioBundle.bundle_name} (${ethioBundle.metadata.volume})`);

  // Safaricom YouTube Pack
  const safYoutube = await telcoGateway.provisionDataBundle({
    msisdn: '+254712345678',
    bundleCode: 'saf_youtube_unlimited',
  });
  assert.strictEqual(safYoutube.status, 'successful');
  console.log(`✅ Safaricom YouTube Bundle: ${safYoutube.bundle_name} (${safYoutube.metadata.volume})`);

  // MTN Social Pass
  const mtnSocial = await telcoGateway.provisionDataBundle({
    msisdn: '+256772123456',
    bundleCode: 'mtn_social_pass',
  });
  assert.strictEqual(mtnSocial.status, 'successful');
  console.log(`✅ MTN Social Bundle: ${mtnSocial.bundle_name}`);

  // Night Owl Bundle
  const ethioNight = await telcoGateway.provisionDataBundle({
    msisdn: '+251911234567',
    bundleCode: 'ethio_night_5gb',
  });
  assert.strictEqual(ethioNight.status, 'successful');
  console.log(`✅ Night Pack: ${ethioNight.bundle_name}`);

  // =========================================================
  // 4. MOBILE MONEY DISBURSEMENT (Telebirr, M-Pesa, CBE Birr)
  // =========================================================
  console.log('\n--- 4. Mobile Money Transfers ---');

  // Telebirr
  const telebirrTxn = await telcoGateway.initiateMobileMoneyTransfer({
    msisdn: '+251911234567',
    amount: 150,
    provider: MM_PROVIDERS.TELEBIRR,
    narration: 'Ad Reward Payout',
  });
  assert.strictEqual(telebirrTxn.status, 'successful');
  assert(telebirrTxn.carrier_tx_id.startsWith('TB-'));
  console.log(`✅ Telebirr Transfer: ${telebirrTxn.transaction_id} (Telebirr Tx: ${telebirrTxn.carrier_tx_id})`);

  // M-Pesa
  const mpesaTxn = await telcoGateway.initiateMobileMoneyTransfer({
    msisdn: '+254712345678',
    amount: 200,
    provider: MM_PROVIDERS.MPESA,
    narration: 'Ad Reward Payout',
  });
  assert.strictEqual(mpesaTxn.status, 'successful');
  assert(mpesaTxn.carrier_tx_id.startsWith('RMP'));
  console.log(`✅ M-Pesa Transfer: ${mpesaTxn.transaction_id} (Receipt: ${mpesaTxn.carrier_tx_id})`);

  // CBE Birr
  const cbeTxn = await telcoGateway.initiateMobileMoneyTransfer({
    msisdn: '+251911234567',
    amount: 300,
    provider: MM_PROVIDERS.CBE_BIRR,
  });
  assert.strictEqual(cbeTxn.status, 'successful');
  assert(cbeTxn.carrier_tx_id.startsWith('CBEB-'));
  console.log(`✅ CBE Birr Transfer: ${cbeTxn.transaction_id} (Processing Code: 400000)`);

  // Mobile Money Callback / Webhook test
  const webhookResult = await telcoGateway.processMobileMoneyWebhook({
    provider: 'telebirr',
    payload: {
      outTradeNo: telebirrTxn.reference_id,
      transactionNo: 'TB-CONFIRMED-998877',
      tradeStatus: 'SUCCESS',
    },
  });
  assert.strictEqual(webhookResult.acknowledged, true);
  assert.strictEqual(webhookResult.matched, true);
  console.log(`✅ Mobile Money Webhook Ack: reference ${telebirrTxn.reference_id} matched`);

  // =========================================================
  // 5. RECONCILIATION & REVERSALS
  // =========================================================
  console.log('\n--- 5. Reconciliation Report & Ledger ---');
  const reconciliation = await telcoGateway.getReconciliationReport();
  assert(reconciliation.total_count >= 8);
  assert(reconciliation.by_status.successful >= 6);
  assert(reconciliation.reversals_count >= 1);
  console.log('✅ Reconciliation Summary:', JSON.stringify(reconciliation, null, 2));

  // =========================================================
  // 6. PACING ENGINE: EVEN SMOOTH PACING
  // =========================================================
  console.log('\n--- 6. Pacing Engine: Even Smooth Pacing ---');
  // Daylight hour 14 (2:00 PM), start 6, end 22 -> 9 remaining hours
  const evenPacing = calculateEvenPacing({
    totalDailyBudget: 1800,
    spentToday: 600,
    currentHour: 14,
    startHour: 6,
    endHour: 22,
  });
  assert.strictEqual(evenPacing.remainingHours, 9);
  assert.strictEqual(evenPacing.remainingBudget, 1200);
  assert.strictEqual(evenPacing.targetHourlyBudget, 133.33);
  console.log(`✅ Even Smooth Pacing: Target ${evenPacing.targetHourlyBudget} ETB/hr, Status: ${evenPacing.paceStatus}, Throttle: ${evenPacing.throttleFactor}`);

  // Ahead of pace scenario
  const aheadPacing = calculateEvenPacing({
    totalDailyBudget: 1000,
    spentToday: 800, // spent 80% by 10 AM (start 6 -> 5 hours in)
    currentHour: 10,
    startHour: 6,
    endHour: 22,
  });
  assert.strictEqual(aheadPacing.paceStatus, 'ahead_of_pace');
  assert(aheadPacing.throttleFactor < 1.0);
  console.log(`✅ Ahead of pace throttled: factor = ${aheadPacing.throttleFactor}`);

  // =========================================================
  // 7. PACING ENGINE: ASAP BURST PACING
  // =========================================================
  console.log('\n--- 7. Pacing Engine: ASAP Burst Pacing ---');
  const asapBurst = calculateAsapPacing({
    remainingBudget: 5000,
    currentMinuteSpend: 50,
    maxSpendPerMinute: 200,
    burstMultiplier: 5.0,
  });
  assert.strictEqual(asapBurst.burstStatus, 'BURSTING');
  assert.strictEqual(asapBurst.allowBid, true);
  assert.strictEqual(asapBurst.maxSpendPerMinute, 1000);
  console.log(`✅ ASAP Burst Pacing: Capacity = ${asapBurst.availableCapacity} / min, Status = ${asapBurst.burstStatus}`);

  // =========================================================
  // 8. PACING ENGINE: MULTI-ARM BANDIT CREATIVE OPTIMIZER
  // =========================================================
  console.log('\n--- 8. Multi-Arm Bandit Creative Optimizer ---');
  const bandit = new MultiArmBanditOptimizer();
  const creatives = [
    { id: 'video_creative_A', title: 'Action Promo 15s' },
    { id: 'video_creative_B', title: 'Emotional Story 30s' },
    { id: 'video_creative_C', title: 'Celebrity Endorsement 15s' },
  ];

  // First round: UCB1 explores untested creatives
  const pick1 = bandit.selectCreative(creatives, { algorithm: 'ucb1' });
  assert.strictEqual(pick1.is_exploration, true);
  console.log(`✅ Bandit initial exploration picked: ${pick1.creative_id}`);

  // Simulate historical traffic & reward feedback
  // Creative A: 100 impressions, 80 completions (VTR = 80%)
  // Creative B: 100 impressions, 40 completions (VTR = 40%)
  // Creative C: 100 impressions, 95 completions (VTR = 95%)
  bandit.recordReward('video_creative_A', { impression: 100, completed: 80, click: 15 });
  bandit.recordReward('video_creative_B', { impression: 100, completed: 40, click: 5 });
  bandit.recordReward('video_creative_C', { impression: 100, completed: 95, click: 25 });

  const ucbPick = bandit.selectCreative(creatives, { algorithm: 'ucb1', metric: 'vtr' });
  assert.strictEqual(ucbPick.creative_id, 'video_creative_C', 'UCB1 selects highest performing creative C');
  console.log(`✅ UCB1 selected top performer: ${ucbPick.creative_id} (UCB Score: ${ucbPick.ucb1_score}, VTR: ${ucbPick.empirical_reward})`);

  const epsPick = bandit.selectCreative(creatives, { algorithm: 'epsilon_greedy', epsilon: 0.0, metric: 'vtr' });
  assert.strictEqual(epsPick.creative_id, 'video_creative_C');
  console.log(`✅ Epsilon-Greedy exploitation selected: ${epsPick.creative_id} (VTR: ${epsPick.empirical_reward})`);

  // =========================================================
  // 9. DYNAMIC FREQUENCY CAPPER (Sliding Window)
  // =========================================================
  console.log('\n--- 9. Dynamic Frequency Capper (Sliding-Window) ---');
  const capper = new DynamicFrequencyCapper();
  const testUser = '+251911223344';
  const testAd = 'ad_campaign_101';

  // Initially allowed
  let capCheck = capper.checkFrequencyCap({ identifier: testUser, adId: testAd, maxImpressions: 3, windowSeconds: 3600 });
  assert.strictEqual(capCheck.allowed, true);
  assert.strictEqual(capCheck.currentCount, 0);

  // Record 3 impressions
  capper.recordImpression({ identifier: testUser, adId: testAd });
  capper.recordImpression({ identifier: testUser, adId: testAd });
  capper.recordImpression({ identifier: testUser, adId: testAd });

  // 4th check should be capped
  capCheck = capper.checkFrequencyCap({ identifier: testUser, adId: testAd, maxImpressions: 3, windowSeconds: 3600 });
  assert.strictEqual(capCheck.allowed, false);
  assert.strictEqual(capCheck.reason, 'cap_exceeded');
  assert(capCheck.retryAfterSeconds > 0);
  console.log(`✅ Dynamic Frequency Cap triggered: allowed = false, retryAfterSeconds = ${capCheck.retryAfterSeconds}`);

  // Test cooldown
  const cooldownCapper = new DynamicFrequencyCapper();
  cooldownCapper.recordImpression({ identifier: 'user2', adId: 'ad1' });
  const cooldownCheck = cooldownCapper.checkFrequencyCap({
    identifier: 'user2',
    adId: 'ad1',
    maxImpressions: 10,
    windowSeconds: 3600,
    cooldownSeconds: 60,
  });
  assert.strictEqual(cooldownCheck.allowed, false);
  assert.strictEqual(cooldownCheck.reason, 'in_cooldown');
  console.log(`✅ Cooldown check: in_cooldown = true, retryAfter = ${cooldownCheck.retryAfterSeconds}s`);

  console.log('\n======================================================');
  console.log('🎉 ALL TELCO GATEWAY & PACING ENGINE TESTS PASSED! 🎉');
  console.log('======================================================\n');
}

runTests().catch((err) => {
  console.error('❌ Test Failed:', err);
  process.exit(1);
});
