'use strict';

require('dotenv').config();
const assert = require('assert');
const app = require('./src/app');
const httpMocks = require('node:http');
const { EventEmitter } = require('events');

/**
 * Lightweight mock request/response helper to test Express routes without network sockets
 */
function mockRequest(app, { method, url, body = {}, headers = {}, query = {} }) {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter();
    req.method = method;
    req.url = url;
    req.originalUrl = url;
    req.headers = {
      'host': 'localhost:3000',
      'content-type': 'application/json',
      ...headers,
    };
    req.body = body;
    req.query = query;
    req.params = {};
    req.socket = { remoteAddress: '127.0.0.1' };
    req.connection = req.socket;

    const res = new EventEmitter();
    res.statusCode = 200;
    res._headers = {};
    res.setHeader = (k, v) => { res._headers[k.toLowerCase()] = v; };
    res.getHeader = (k) => res._headers[k.toLowerCase()];
    res.removeHeader = (k) => { delete res._headers[k.toLowerCase()]; };
    
    let resBody = '';
    res.status = (code) => {
      res.statusCode = code;
      return res;
    };
    res.json = (data) => {
      res.jsonData = data;
      res.setHeader('content-type', 'application/json');
      resolve({ status: res.statusCode, data, headers: res._headers });
      return res;
    };
    res.send = (data) => {
      resBody = data;
      resolve({ status: res.statusCode, body: data, headers: res._headers });
      return res;
    };
    res.end = (chunk) => {
      if (chunk) resBody += chunk;
      resolve({ status: res.statusCode, body: resBody, headers: res._headers });
    };

    app.handle(req, res, (err) => {
      if (err) reject(err);
      else resolve({ status: res.statusCode, body: resBody, headers: res._headers });
    });
  });
}

async function testExpressRoutes() {
  console.log('\n======================================================');
  console.log('🌐 TESTING TELCO & PACING ROUTES VIA EXPRESS PIPELINE');
  console.log('======================================================\n');

  // 1. GET /api/v1/telco/carriers
  console.log('1. Testing GET /api/v1/telco/carriers');
  const carriersRes = await mockRequest(app, {
    method: 'GET',
    url: '/api/v1/telco/carriers',
  });
  assert.strictEqual(carriersRes.status, 200);
  assert.strictEqual(carriersRes.data.status, true);
  assert(carriersRes.data.carriers.includes('ethio_telecom'));
  assert(carriersRes.data.providers.includes('telebirr'));
  console.log('✅ GET /api/v1/telco/carriers -> 200 OK');

  // 2. POST /api/v1/telco/topup
  console.log('2. Testing POST /api/v1/telco/topup (SMPP)');
  const topupRes = await mockRequest(app, {
    method: 'POST',
    url: '/api/v1/telco/topup',
    body: {
      msisdn: '+251911223344',
      amount: 50,
      protocol: 'SMPP',
    },
  });
  assert.strictEqual(topupRes.status, 200);
  assert.strictEqual(topupRes.data.status, true);
  assert.strictEqual(topupRes.data.transaction.carrier, 'ethio_telecom');
  console.log(`✅ POST /api/v1/telco/topup -> 200 OK (${topupRes.data.transaction.transaction_id})`);

  // 3. POST /api/v1/telco/bundle
  console.log('3. Testing POST /api/v1/telco/bundle (Data Package)');
  const bundleRes = await mockRequest(app, {
    method: 'POST',
    url: '/api/v1/telco/bundle',
    body: {
      msisdn: '+251911223344',
      bundleCode: 'ethio_1gb_daily',
    },
  });
  assert.strictEqual(bundleRes.status, 200);
  assert.strictEqual(bundleRes.data.status, true);
  assert.strictEqual(bundleRes.data.transaction.bundle_code, 'ethio_1gb_daily');
  console.log(`✅ POST /api/v1/telco/bundle -> 200 OK (${bundleRes.data.transaction.bundle_name})`);

  // 4. POST /api/v1/telco/mobile-money/transfer
  console.log('4. Testing POST /api/v1/telco/mobile-money/transfer (Telebirr)');
  const mmRes = await mockRequest(app, {
    method: 'POST',
    url: '/api/v1/telco/mobile-money/transfer',
    body: {
      msisdn: '+251911223344',
      amount: 100,
      provider: 'telebirr',
    },
  });
  assert.strictEqual(mmRes.status, 200);
  assert.strictEqual(mmRes.data.status, true);
  console.log(`✅ POST /api/v1/telco/mobile-money/transfer -> 200 OK`);

  // 5. POST /api/v1/telco/mobile-money/webhook
  console.log('5. Testing POST /api/v1/telco/mobile-money/webhook (Carrier callback)');
  const webhookRes = await mockRequest(app, {
    method: 'POST',
    url: '/api/v1/telco/mobile-money/webhook',
    body: {
      provider: 'telebirr',
      outTradeNo: mmRes.data.transaction.reference_id,
      tradeStatus: 'SUCCESS',
    },
  });
  assert.strictEqual(webhookRes.status, 200);
  assert.strictEqual(webhookRes.data.status, true);
  console.log(`✅ POST /api/v1/telco/mobile-money/webhook -> 200 OK`);

  // 6. GET /api/v1/telco/reconciliation
  console.log('6. Testing GET /api/v1/telco/reconciliation');
  const reconRes = await mockRequest(app, {
    method: 'GET',
    url: '/api/v1/telco/reconciliation',
  });
  assert.strictEqual(reconRes.status, 200);
  assert.strictEqual(reconRes.data.status, true);
  assert(reconRes.data.reconciliation.total_count >= 3);
  console.log(`✅ GET /api/v1/telco/reconciliation -> 200 OK (Total transactions: ${reconRes.data.reconciliation.total_count})`);

  // 7. POST /api/v1/telco/refund
  console.log('7. Testing POST /api/v1/telco/refund');
  const refundRes = await mockRequest(app, {
    method: 'POST',
    url: '/api/v1/telco/refund',
    body: {
      transactionId: topupRes.data.transaction.transaction_id,
      reason: 'User test manual reversal',
    },
  });
  assert.strictEqual(refundRes.status, 200);
  assert.strictEqual(refundRes.data.status, true);
  assert(refundRes.data.reversal.reversal_id !== null);
  console.log(`✅ POST /api/v1/telco/refund -> 200 OK (Reversal: ${refundRes.data.reversal.reversal_id})`);

  console.log('\n======================================================');
  console.log('🎉 ALL EXPRESS ROUTES TESTED & PASSED PERFECTLY! 🎉');
  console.log('======================================================\n');
}

testExpressRoutes().catch((err) => {
  console.error('❌ Express Route Test Failed:', err);
  process.exit(1);
});
