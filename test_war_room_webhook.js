require('dotenv').config();
const http = require('http');
const express = require('express');
const webhookBus = require('./src/utils/webhookBus');
const warRoomController = require('./src/controllers/warRoom.controller');
const app = require('./src/app');
const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'test_jwt_secret';
const adminToken = jwt.sign({ user_id: 'test_admin_123', role: 'admin' }, JWT_SECRET);

async function runTests() {
  console.log('====================================================');
  console.log('🧪 LIVE WAR-ROOM & WEBHOOK EVENT BUS TEST SUITE');
  console.log('====================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, name) {
    if (condition) {
      console.log(`  ✅ [PASS] ${name}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${name}`);
      failed++;
    }
  }

  // ----------------------------------------------------
  // TEST 1: WebhookBus HMAC-SHA256 Signature Generation & Verification
  // ----------------------------------------------------
  console.log('1. Testing WebhookBus HMAC Signature Engine...');
  const secret = 'my_super_secure_webhook_secret_key_12345';
  const testPayload = {
    event: 'ad.completed',
    msisdn: '+628123456789',
    reward: 50,
    timestamp: new Date().toISOString()
  };

  const now = Date.now();
  const signatureData = webhookBus.generateSignature(testPayload, secret, now);
  assert(signatureData && signatureData.header.startsWith('t='), 'Signature header starts with t=');
  assert(signatureData.header.includes(',v1='), 'Signature header contains v1= HMAC hash');

  const isValid = webhookBus.verifySignature(testPayload, signatureData.header, secret);
  assert(isValid === true, 'Signature correctly verifies with correct secret');

  const isInvalidSecret = webhookBus.verifySignature(testPayload, signatureData.header, 'wrong_secret');
  assert(isInvalidSecret === false, 'Signature verification fails with incorrect secret');

  const isTampered = webhookBus.verifySignature({ ...testPayload, reward: 9999 }, signatureData.header, secret);
  assert(isTampered === false, 'Signature verification fails with tampered payload');

  // ----------------------------------------------------
  // TEST 2: Webhook Delivery & HTTP Reception
  // ----------------------------------------------------
  console.log('\n2. Testing Webhook Delivery with Simulated HTTP Receiver...');
  const receivedRequests = [];
  const testServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      receivedRequests.push({
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: JSON.parse(body || '{}')
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    });
  });

  await new Promise(resolve => testServer.listen(0, resolve));
  const port = testServer.address().port;
  const endpoint = `http://127.0.0.1:${port}/webhook-target`;

  // Subscribe to all standard events
  webhookBus.subscribe(webhookBus.EVENTS.AD_COMPLETED, endpoint, secret);
  webhookBus.subscribe(webhookBus.EVENTS.WALLET_FUNDED, endpoint, secret);
  webhookBus.subscribe(webhookBus.EVENTS.REWARD_DISBURSED, endpoint, secret);
  webhookBus.subscribe(webhookBus.EVENTS.FRAUD_FLAGGED, endpoint, secret);
  webhookBus.subscribe(webhookBus.EVENTS.CAMPAIGN_PAUSED, endpoint, secret);

  const subList = webhookBus.getSubscribers();
  assert(subList.length >= 5, `Registered ${subList.length} webhook event subscriptions`);

  // Publish event
  await webhookBus.publish(webhookBus.EVENTS.AD_COMPLETED, testPayload, { sync: true });
  await new Promise(r => setTimeout(r, 100));

  assert(receivedRequests.length === 1, 'Simulated receiver got 1 webhook request');
  const received = receivedRequests[0];
  assert(received.headers['x-adreward-signature'] !== undefined, 'Webhook header contains X-AdReward-Signature');
  assert(received.headers['x-adreward-event'] === 'ad.completed', 'Webhook header contains X-AdReward-Event');
  assert(received.body.data.msisdn === testPayload.msisdn, 'Payload correctly deserialized');

  // ----------------------------------------------------
  // TEST 3: WebhookBus Exponential Backoff & DLQ
  // ----------------------------------------------------
  console.log('\n3. Testing Retry Queue & Dead-Letter Queue (DLQ)...');
  const failedEndpoint = `http://127.0.0.1:${port}/simulate-failure`;

  // Create an intentional 500 endpoint
  const failServer = http.createServer((req, res) => {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Internal Server Error' }));
  });
  await new Promise(resolve => failServer.listen(0, resolve));
  const failPort = failServer.address().port;
  const failingUrl = `http://127.0.0.1:${failPort}/webhook-error`;

  const failingTask = {
    id: 'test_failing_task_dlq',
    event: 'fraud.flagged',
    payload: { fraud_type: 'SEEK_ANOMALY', confidence: 98 },
    endpoint: failingUrl,
    secret: 'test_sec',
    attempt: 5, // Last attempt before DLQ
    createdAt: new Date(),
    errors: []
  };

  const deliverResult = await webhookBus.deliver(failingTask);
  assert(deliverResult.dead_letter === true, 'Exhausted retries moves task directly to DLQ');

  const dlq = webhookBus.getDLQ();
  assert(dlq.some(d => d.id === 'test_failing_task_dlq'), 'DLQ contains failed task');

  // Test Replay DLQ
  const replayResult = await webhookBus.replayDeadLetters({ id: 'test_failing_task_dlq' });
  assert(replayResult.replayed_count === 1, 'Replayed 1 task from DLQ');

  testServer.close();
  failServer.close();

  // ----------------------------------------------------
  // TEST 4: War-Room Controller: getLiveTelemetry
  // ----------------------------------------------------
  console.log('\n4. Testing War-Room Live Telemetry...');
  const mockReq = { user: { role: 'admin' }, query: {} };
  let telemetryResult = null;
  const mockResTelemetry = {
    json: data => { telemetryResult = data; },
    status: () => mockResTelemetry
  };

  await warRoomController.getLiveTelemetry(mockReq, mockResTelemetry, err => {
    if (err) console.error('getLiveTelemetry error:', err);
  });

  assert(telemetryResult && telemetryResult.status === true, 'getLiveTelemetry returned status true');
  assert(telemetryResult.telemetry.sessions.length > 0, `Returned ${telemetryResult.telemetry.sessions.length} viewing sessions`);
  assert(telemetryResult.telemetry.sessions[0].geo.lat !== undefined, 'Viewing sessions contain geo-coordinates (lat, lng, city)');
  assert(telemetryResult.telemetry.live_throughput.impressions_per_sec > 0, 'Live impression throughput calculated');
  assert(telemetryResult.telemetry.network_fill_rate.percentage > 0, `Network fill rate returned (${telemetryResult.telemetry.network_fill_rate.percentage}%)`);

  // ----------------------------------------------------
  // TEST 5: War-Room Controller: getFraudRadar
  // ----------------------------------------------------
  console.log('\n5. Testing War-Room Fraud Radar...');
  let fraudRadarResult = null;
  const mockResFraud = {
    json: data => { fraudRadarResult = data; },
    status: () => mockResFraud
  };

  await warRoomController.getFraudRadar(mockReq, mockResFraud, err => {
    if (err) console.error('getFraudRadar error:', err);
  });

  assert(fraudRadarResult && fraudRadarResult.status === true, 'getFraudRadar returned status true');
  assert(fraudRadarResult.radar.vectors_breakdown.length === 5, 'Returned 5 blocked fraud vector categories');
  assert(fraudRadarResult.radar.vectors_breakdown.some(v => v.key === 'ip_proxy'), 'Contains IP proxy / VPN vector');
  assert(fraudRadarResult.radar.vectors_breakdown.some(v => v.key === 'emulator'), 'Contains emulator / root vector');
  assert(fraudRadarResult.radar.vectors_breakdown.some(v => v.key === 'seek_anomaly'), 'Contains seek anomaly / scrubbing vector');
  assert(fraudRadarResult.radar.live_feed.length > 0, `Contains real-time live radar event feed (${fraudRadarResult.radar.live_feed.length} items)`);

  // ----------------------------------------------------
  // TEST 6: War-Room Controller: Emergency Killswitch (Platform & Campaign)
  // ----------------------------------------------------
  console.log('\n6. Testing Emergency Killswitch...');
  let killswitchPlatformResult = null;
  const mockReqPlatformKill = {
    user: { email: 'secops@adreward.com', role: 'admin' },
    body: { scope: 'platform', action: 'freeze', reason: 'High volumetric scrubbing fraud attack' }
  };
  const mockResKill = {
    json: data => { killswitchPlatformResult = data; },
    status: () => mockResKill
  };

  await warRoomController.emergencyKillswitch(mockReqPlatformKill, mockResKill, err => {
    if (err) console.error('emergencyKillswitch error:', err);
  });

  assert(killswitchPlatformResult && killswitchPlatformResult.status === true, 'Platform freeze executed successfully');
  assert(killswitchPlatformResult.is_frozen === true, 'Platform state marked as FROZEN');
  assert(killswitchPlatformResult.scope === 'platform', 'Scope is platform');

  // Test unfreeze
  let unfreezeResult = null;
  await warRoomController.emergencyKillswitch(
    { user: { email: 'secops@adreward.com', role: 'admin' }, body: { scope: 'platform', action: 'unfreeze', reason: 'Attack mitigated' } },
    { json: data => { unfreezeResult = data; }, status: () => mockResKill },
    err => {}
  );
  assert(unfreezeResult && unfreezeResult.is_frozen === false, 'Platform unfreeze executed successfully');

  // ----------------------------------------------------
  // TEST 7: Express Route Mounting Verification
  // ----------------------------------------------------
  console.log('\n7. Verifying Express Routes Mount...');
  const routes = [];
  app._router.stack.forEach(middleware => {
    if (middleware.route) {
      routes.push(middleware.route.path);
    } else if (middleware.name === 'router') {
      middleware.handle.stack.forEach(handler => {
        if (handler.route) routes.push(handler.route.path);
      });
    }
  });

  console.log('Mounted routes sample:', routes.slice(0, 15));
  console.log('\n====================================================');
  console.log(`🏁 TEST RESULTS: ${passed} PASSED | ${failed} FAILED`);
  console.log('====================================================');

  webhookBus.destroy();

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch(err => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
