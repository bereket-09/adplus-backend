require('dotenv').config();
const assert = require('assert');
const express = require('express');
const bodyParser = require('body-parser');
const interactiveRoutes = require('../src/routes/v1/interactive.routes');
const ProofOfAttentionEngine = require('../src/utils/attention.engine');

console.log('====================================================');
console.log('  TESTING INTERACTIVE CONTROLLER LOGIC & ROUTING    ');
console.log('====================================================');

const app = express();
app.use(bodyParser.json());
app.use('/interactive', interactiveRoutes);

// Test routes mapping verification
const routes = [];
interactiveRoutes.stack.forEach(middleware => {
  if (middleware.route) {
    routes.push({
      path: middleware.route.path,
      methods: Object.keys(middleware.route.methods)
    });
  }
});

console.log('Registered Interactive Routes:');
routes.forEach(r => console.log(`  [${r.methods.join(', ').toUpperCase()}] /interactive${r.path}`));

assert.ok(routes.some(r => r.path === '/survey/submit' && r.methods.includes('post')), 'Must have POST /survey/submit');
assert.ok(routes.some(r => r.path === '/playable/result' && r.methods.includes('post')), 'Must have POST /playable/result');
assert.ok(routes.some(r => r.path === '/lead/capture' && r.methods.includes('post')), 'Must have POST /lead/capture');
assert.ok(routes.some(r => r.path === '/config/:adId' && r.methods.includes('get')), 'Must have GET /config/:adId');
assert.ok(routes.some(r => r.path === '/stats/:adId' && r.methods.includes('get')), 'Must have GET /stats/:adId');

console.log('✓ All required interactive route endpoints are properly mapped!');
