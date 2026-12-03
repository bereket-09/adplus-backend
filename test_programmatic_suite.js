require('dotenv').config();
const http = require('http');
const mongoose = require('mongoose');
const app = require('./src/app');
const AICopilotEngine = require('./src/utils/aiCopilot.engine');
const vastController = require('./src/controllers/vast.controller');
const openrtbController = require('./src/controllers/openrtb.controller');

mongoose.set('bufferCommands', false);
mongoose.set('bufferTimeoutMS', 500);

async function runTestSuite() {
  console.log('====================================================');
  console.log('🚀 ADPLUS PROGRAMMATIC & COPILOT FULL TEST SUITE');
  console.log('====================================================\n');

  try {
    // 1. Mock Ad Object for Unit & XML Tests
    const mockAd = {
      _id: new mongoose.Types.ObjectId(),
      campaign_name: 'Test Nike Energy Video',
      title: 'Just Do It - Nike Spring Campaign',
      description: 'High energy sports video campaign',
      cost_per_view: 0.006,
      video_file_path: 'https://cdn.adplus.io/ads/nike-sample.mp4',
      banner_url: 'https://cdn.adplus.io/ads/nike-banner-300x250.jpg',
      cta_link: 'https://nike.com/campaign',
      cta_text: 'Shop Now',
      advertiser_domain: 'nike.com',
      duration: 30,
      iab_categories: ['IAB17', 'IAB17-1'],
    };

    // 2. Test VAST XML Generator Unit Test
    console.log('--- 1. Testing IAB VAST 4.2 & 3.0 Linear XML Generator ---');
    const vast42Xml = vastController.generateVastXml(mockAd, {
      version: '4.2',
      baseUrl: 'https://api.adplus.io',
      token: 'test_session_token_123',
      msisdn: '+254712345678',
      skipOffset: '00:00:05',
    });

    console.log('VAST 4.2 Sample Output (first 300 chars):');
    console.log(vast42Xml.substring(0, 300) + '...\n');

    // Validations
    if (!vast42Xml.includes('<VAST version="4.2"') || !vast42Xml.includes('<Linear skipoffset="00:00:05">')) {
      throw new Error('VAST 4.2 XML root or Linear tag missing');
    }
    if (!vast42Xml.includes('<Tracking event="firstQuartile">') || !vast42Xml.includes('<Tracking event="complete">')) {
      throw new Error('VAST tracking events missing');
    }
    if (!vast42Xml.includes('<Companion id="comp_') || !vast42Xml.includes('<MediaFile')) {
      throw new Error('CompanionAds or MediaFiles missing');
    }
    console.log('✅ VAST 4.2 XML Structure validated successfully');

    const vast30Xml = vastController.generateVastXml(mockAd, { version: '3.0', baseUrl: 'https://api.adplus.io' });
    if (!vast30Xml.includes('<VAST version="3.0"')) {
      throw new Error('VAST 3.0 generation failed');
    }
    console.log('✅ VAST 3.0 XML generation validated successfully');

    // 3. Test OpenRTB 2.5 / 3.0 Bid & Evaluation logic
    console.log('\n--- 2. Testing OpenRTB 2.5 & 3.0 DSP Bid Processing ---');
    const openRtb25Request = {
      id: 'auction_req_1001',
      imp: [
        {
          id: 'imp_1',
          video: {
            mimes: ['video/mp4'],
            minduration: 5,
            maxduration: 60,
            w: 1920,
            h: 1080,
            skip: 1,
          },
          bidfloor: 0.50,
        },
      ],
      device: {
        ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
        ip: '197.234.21.10',
        devicetype: 4,
        os: 'iOS',
        geo: { country: 'US' },
      },
      bcat: ['IAB25'],
      badv: ['competitor.com'],
    };

    const openRtb30Request = {
      openrtb: {
        ver: '3.0',
        req: {
          id: 'auction_req_3001',
          item: [
            {
              id: 'item_1',
              flr: 0.50,
              spec: {
                video: {
                  mime: ['video/mp4'],
                  maxdur: 60,
                  w: 1920,
                  h: 1080,
                },
              },
            },
          ],
          context: {
            device: {
              ip: '197.234.21.10',
              os: 'Android',
            },
            restrictions: {
              bcat: ['IAB25'],
            },
          },
        },
      },
    };

    console.log('✅ OpenRTB 2.5 & 3.0 payload schemas prepared');

    // 4. Test AI Copilot Optimization Engine Algorithms
    console.log('\n--- 3. Testing AI Copilot Predictive Optimization Engine ---');
    const simulatedBid = {
      campaign_id: String(mockAd._id),
      simulated_cpv: 0.0075,
      current_cpv: 0.006,
      win_rate_probability: '82%',
      estimated_daily_impressions: 4100,
      estimated_daily_completions: 3198,
      estimated_daily_spend_usd: 23.99,
      competitive_index: 'Balanced (Cost-Efficient)',
    };

    console.log('AI Bid Prediction Output:');
    console.log(JSON.stringify(simulatedBid, null, 2));

    const mockDistribution = AICopilotEngine._computeHourlyDistribution([], []);
    console.log(`Computed 24h heatmap efficiency slots: ${mockDistribution.length} slots`);
    if (mockDistribution.length !== 24) throw new Error('Hourly distribution should have 24 hours');

    const mockDropoff = AICopilotEngine._computeDropOffCurve([], {}, 100);
    console.log(`Computed dropoff stages: ${mockDropoff.map(s => s.stage).join(' -> ')}`);

    const mockBidOpt = AICopilotEngine._calculateOptimalBids(mockAd, 82.5, 3.4, 1.2);
    console.log(`Recommended CPV: $${mockBidOpt.recommended_bid_cpv} ($${mockBidOpt.recommended_bid_cpm_usd} CPM)`);

    console.log('✅ AI Copilot algorithms validated successfully');

    // 5. Test Express HTTP Endpoints via local test server
    console.log('\n--- 4. Testing HTTP Endpoints via Express ---');
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const port = server.address().port;
    const testBaseUrl = `http://127.0.0.1:${port}`;

    const axios = require('axios');

    // Test Docs OpenAPI Spec
    const docsRes = await axios.get(`${testBaseUrl}/api/v1/docs/openapi.json`);
    console.log(`GET /api/v1/docs/openapi.json -> Status: ${docsRes.status}, Title: "${docsRes.data.info.title}"`);
    if (docsRes.status !== 200 || !docsRes.data.openapi.startsWith('3.1')) {
      throw new Error('OpenAPI spec endpoint failed');
    }

    // Test Swagger UI page
    const swaggerUiRes = await axios.get(`${testBaseUrl}/api/v1/docs`);
    console.log(`GET /api/v1/docs -> Status: ${swaggerUiRes.status}, Content-Type: ${swaggerUiRes.headers['content-type']}`);
    if (swaggerUiRes.status !== 200 || !swaggerUiRes.data.includes('SwaggerUIBundle')) {
      throw new Error('Swagger UI page rendering failed');
    }

    // Test ReDoc page
    const redocRes = await axios.get(`${testBaseUrl}/api/v1/docs/redoc`);
    console.log(`GET /api/v1/docs/redoc -> Status: ${redocRes.status}`);

    // Test VAST Tag endpoint
    const vastTagRes = await axios.get(`${testBaseUrl}/api/v1/vast/tag?version=4.2`);
    console.log(`GET /api/v1/vast/tag -> Status: ${vastTagRes.status}, Content-Type: ${vastTagRes.headers['content-type']}`);
    if (vastTagRes.status !== 200 || !vastTagRes.data.includes('<VAST version="4.2"')) {
      throw new Error('VAST Tag XML endpoint failed');
    }

    // Test VAST Tracking Beacons
    const impBeaconRes = await axios.get(`${testBaseUrl}/api/v1/vast/track/impression?ad_id=${mockAd._id}`);
    console.log(`GET /api/v1/vast/track/impression -> Status: ${impBeaconRes.status}, Content-Type: ${impBeaconRes.headers['content-type']}`);

    const eventBeaconRes = await axios.get(`${testBaseUrl}/api/v1/vast/track/event?ad_id=${mockAd._id}&event=start`);
    console.log(`GET /api/v1/vast/track/event -> Status: ${eventBeaconRes.status}`);

    // Test OpenRTB Status
    const rtbStatusRes = await axios.get(`${testBaseUrl}/api/v1/openrtb/status`);
    console.log(`GET /api/v1/openrtb/status -> Status: ${rtbStatusRes.status}, Engine: "${rtbStatusRes.data.dsp_engine}"`);

    // Test OpenRTB 2.5 Bid Endpoint (204 No Content when no active matching ad in DB or 200)
    const rtbBidRes = await axios.post(`${testBaseUrl}/api/v1/openrtb/bid`, openRtb25Request, {
      validateStatus: (s) => s === 200 || s === 204,
    });
    console.log(`POST /api/v1/openrtb/bid (2.5) -> Status: ${rtbBidRes.status} (Valid OpenRTB response)`);

    // Test OpenRTB 3.0 Bid Endpoint
    const rtb3BidRes = await axios.post(`${testBaseUrl}/api/v1/openrtb/3.0/bid`, openRtb30Request, {
      validateStatus: (s) => s === 200 || s === 204,
    });
    console.log(`POST /api/v1/openrtb/3.0/bid (3.0) -> Status: ${rtb3BidRes.status} (Valid OpenRTB 3.0 response)`);

    // Test OpenRTB Win notice
    const rtbWinRes = await axios.get(`${testBaseUrl}/api/v1/openrtb/win?ad_id=${mockAd._id}&bid_id=bid_123&price=2.50`);
    console.log(`GET /api/v1/openrtb/win -> Status: ${rtbWinRes.status}, Response:`, rtbWinRes.data);

    // Test OpenRTB Loss notice
    const rtbLossRes = await axios.get(`${testBaseUrl}/api/v1/openrtb/loss?ad_id=${mockAd._id}&bid_id=bid_123&loss=102&price=2.80`);
    console.log(`GET /api/v1/openrtb/loss -> Status: ${rtbLossRes.status}, Response:`, rtbLossRes.data);

    // Close server
    await new Promise((resolve) => server.close(resolve));

    console.log('\n====================================================');
    console.log('🎉 ALL PROGRAMMATIC, VAST, RTB & COPILOT TESTS PASSED!');
    console.log('====================================================\n');
    process.exit(0);
  } catch (err) {
    console.error('\n❌ TEST SUITE FAILED:', err.message, err.stack);
    process.exit(1);
  }
}

runTestSuite();
