require('dotenv').config();
const http = require('http');
const axios = require('axios');
const jwt = require('jsonwebtoken');
const app = require('./src/app');

const JWT_SECRET = process.env.JWT_SECRET || 'adreward_secret_2026';
process.env.JWT_SECRET = JWT_SECRET;

const adminToken = jwt.sign({ user_id: 'admin_test_001', role: 'admin', email: 'admin@adreward.com' }, JWT_SECRET);

async function testHttpEndpoints() {
  console.log('🌐 Testing War-Room HTTP Endpoints via Express...');
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const headers = {
    Authorization: `Bearer ${adminToken}`,
    'Content-Type': 'application/json',
  };

  const axiosClient = axios.create({
    baseURL: baseUrl,
    headers,
    proxy: false,
  });

  // 1. GET /war-room/telemetry/live
  const res1 = await axiosClient.get('/war-room/telemetry/live');
  console.log('✅ GET /api/v1/war-room/telemetry/live -> Status:', res1.status, '| Active Viewers:', res1.data.telemetry.active_viewers);

  // 2. GET /telemetry/live (direct alias)
  const res2 = await axiosClient.get('/telemetry/live');
  console.log('✅ GET /api/v1/telemetry/live -> Status:', res2.status, '| Platform State:', res2.data.platform_state);

  // 3. GET /war-room/fraud/radar
  const res3 = await axiosClient.get('/war-room/fraud/radar');
  console.log('✅ GET /api/v1/war-room/fraud/radar -> Status:', res3.status, '| Threat Level:', res3.data.radar.threat_level);

  // 4. GET /fraud/radar (direct alias)
  const res4 = await axiosClient.get('/fraud/radar');
  console.log('✅ GET /api/v1/fraud/radar -> Status:', res4.status, '| Vectors Count:', res4.data.radar.vectors_breakdown.length);

  // 5. POST /war-room/killswitch
  const res5 = await axiosClient.post('/war-room/killswitch', {
    scope: 'platform',
    action: 'freeze',
    reason: 'Volumetric anomaly detected on telemetry bus'
  });
  console.log('✅ POST /api/v1/war-room/killswitch -> Status:', res5.status, '| Is Frozen:', res5.data.is_frozen);

  // 6. GET /war-room/killswitch
  const res6 = await axiosClient.get('/war-room/killswitch');
  console.log('✅ GET /api/v1/war-room/killswitch -> Status:', res6.status, '| State Frozen:', res6.data.platform.is_frozen);

  // 7. GET /war-room/webhooks/stats
  const res7 = await axiosClient.get('/war-room/webhooks/stats');
  console.log('✅ GET /api/v1/war-room/webhooks/stats -> Status:', res7.status, '| Subscribers:', res7.data.stats.subscribers_count);

  server.close();
  console.log('🎉 All HTTP endpoints verified successfully!');
  process.exit(0);
}

testHttpEndpoints().catch(err => {
  console.error('HTTP verification failed:', err.response?.data || err.message);
  process.exit(1);
});
