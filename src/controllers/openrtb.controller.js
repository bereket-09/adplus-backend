const crypto = require('crypto');
const Ad = require('../models/ad.model');
const AuditLog = require('../models/audit.model');
const RewardEngine = require('../utils/rewardEngine');
const logger = require('../utils/logger');
const vastController = require('./vast.controller');

// In-memory telemetry cache for OpenRTB QPS, bid, win, loss metrics
const rtbStats = {
  requests_received: 0,
  bids_submitted: 0,
  no_bids: 0,
  wins: 0,
  losses: 0,
  total_bid_cpm: 0,
  total_win_cpm: 0,
  loss_reasons: {},
  start_time: Date.now(),
};

/**
 * Helper to build absolute base URL
 */
function getBaseUrl(req) {
  if (process.env.PUBLIC_URL) {
    return process.env.PUBLIC_URL.replace(/\/+$/, '');
  }
  const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.get('host') || 'localhost:3000';
  return `${protocol}://${host}`;
}

/**
 * Normalizes device type code to string
 * OpenRTB Device Types:
 * 1 = Mobile/Tablet, 2 = Personal Computer, 3 = Connected TV, 4 = Phone, 5 = Tablet, 6 = Connected Device, 7 = Set Top Box
 */
function mapDeviceType(deviceTypeNum) {
  switch (Number(deviceTypeNum)) {
    case 1:
    case 4:
      return 'mobile';
    case 5:
      return 'tablet';
    case 2:
      return 'desktop';
    case 3:
    case 6:
    case 7:
      return 'connected_tv';
    default:
      return 'mobile';
  }
}

/**
 * Normalize OpenRTB 2.5 and OpenRTB 3.0 Bid Request payloads into a standard format.
 */
function normalizeBidRequest(body) {
  // Check if OpenRTB 3.0 format
  if (body.openrtb && body.openrtb.req) {
    const req = body.openrtb.req;
    const context = req.context || {};
    const restrictions = context.restrictions || {};

    const impressions = (req.item || []).map((item) => {
      const spec = item.spec || {};
      const video = spec.video || null;
      const display = spec.display || spec.banner || null;

      return {
        id: item.id || '1',
        bidfloor: item.flr || item.bidfloor || 0,
        bidfloorcur: item.flrcur || 'USD',
        secure: item.secure !== undefined ? item.secure : 1,
        video: video
          ? {
              mimes: video.mime || ['video/mp4'],
              minduration: video.mindur || 5,
              maxduration: video.maxdur || 60,
              w: video.w || 1920,
              h: video.h || 1080,
              protocols: video.proto || [2, 3, 5, 6, 7, 8],
              linearity: video.lin || 1,
              skip: video.skip || 1,
            }
          : null,
        banner: display
          ? {
              w: display.w || 300,
              h: display.h || 250,
            }
          : null,
      };
    });

    return {
      spec_version: '3.0',
      id: req.id || crypto.randomUUID(),
      imp: impressions,
      site: context.site || null,
      app: context.app || null,
      device: context.device || {},
      user: context.user || {},
      bcat: restrictions.bcat || [],
      badv: restrictions.badv || [],
      bapp: restrictions.bapp || [],
      tmax: req.tmax || 150,
      cur: req.cur || ['USD'],
    };
  }

  // Standard OpenRTB 2.5 format
  return {
    spec_version: '2.5',
    id: body.id || crypto.randomUUID(),
    imp: Array.isArray(body.imp) ? body.imp : [],
    site: body.site || null,
    app: body.app || null,
    device: body.device || {},
    user: body.user || {},
    bcat: Array.isArray(body.bcat) ? body.bcat : [],
    badv: Array.isArray(body.badv) ? body.badv : [],
    bapp: Array.isArray(body.bapp) ? body.bapp : [],
    tmax: body.tmax || 150,
    cur: Array.isArray(body.cur) ? body.cur : [body.cur || 'USD'],
  };
}

/**
 * Check if candidate ad passes OpenRTB targeting and restriction filters
 */
function evaluateAdCandidate(ad, context, imp) {
  const { device, bcat, badv, curHour, country } = context;

  // 1. Blocked Categories filter (bcat)
  if (bcat && bcat.length) {
    const adCats = [...(ad.iab_categories || []), ...(ad.tags || [])];
    const hasBlockedCategory = adCats.some((cat) => bcat.includes(cat));
    if (hasBlockedCategory) return { eligible: false, reason: 'bcat_blocked' };
  }

  // 2. Blocked Advertiser Domains filter (badv)
  if (badv && badv.length) {
    const domain = ad.advertiser_domain || (ad.cta_link ? new URL(ad.cta_link).hostname : null);
    if (domain && badv.some((blocked) => domain.includes(blocked) || blocked.includes(domain))) {
      return { eligible: false, reason: 'badv_blocked' };
    }
  }

  // 3. Geographic / Country Targeting
  if (ad.targeting && ad.targeting.countries && ad.targeting.countries.length && country) {
    const matchesCountry = ad.targeting.countries.some(
      (c) => c.toUpperCase() === country.toUpperCase()
    );
    if (!matchesCountry) return { eligible: false, reason: 'country_mismatch' };
  }

  // 4. Device Type & Platform Targeting
  if (ad.targeting && ad.targeting.device_types && ad.targeting.device_types.length && device.devicetype) {
    const devStr = mapDeviceType(device.devicetype);
    if (!ad.targeting.device_types.includes(devStr) && !ad.targeting.device_types.includes(String(device.devicetype))) {
      return { eligible: false, reason: 'device_type_mismatch' };
    }
  }

  if (ad.targeting && ad.targeting.platforms && ad.targeting.platforms.length && device.os) {
    const matchesOs = ad.targeting.platforms.some((p) => p.toLowerCase() === device.os.toLowerCase());
    if (!matchesOs) return { eligible: false, reason: 'os_mismatch' };
  }

  // 5. Dayparting / Hour Targeting
  if (ad.targeting && ad.targeting.hours && ad.targeting.hours.length && curHour !== undefined) {
    if (!ad.targeting.hours.includes(curHour)) {
      return { eligible: false, reason: 'dayparting_hour_inactive' };
    }
  }

  // 6. Impression format match (video vs banner)
  if (imp.video && ad.campaign_type === 'banner_ads' && !ad.video_file_path) {
    return { eligible: false, reason: 'video_required' };
  }

  // 7. Video duration checks
  if (imp.video) {
    const adDuration = ad.duration || 30;
    if (imp.video.minduration && adDuration < imp.video.minduration) {
      return { eligible: false, reason: 'duration_too_short' };
    }
    if (imp.video.maxduration && adDuration > imp.video.maxduration) {
      return { eligible: false, reason: 'duration_too_long' };
    }
  }

  // 8. Calculate Bid Price (eCPM in USD)
  // Base CPM = cost_per_view * 1000 (e.g. $0.005 CPV => $5.00 CPM)
  let cpmBid = (ad.cost_per_view || 0.005) * 1000;
  if (ad.bid_floor && ad.bid_floor > cpmBid) {
    cpmBid = ad.bid_floor;
  }
  if (ad.rate_tier === 'premium') {
    cpmBid *= 1.25; // 25% premium bid boost
  }

  const floorPrice = Number(imp.bidfloor) || 0;
  if (cpmBid < floorPrice) {
    return { eligible: false, reason: 'below_floor', bidPrice: cpmBid, floorPrice };
  }

  return { eligible: true, bidPrice: cpmBid };
}

/**
 * Generate HTML Banner Ad Markup for OpenRTB adm
 */
function generateHtmlBannerMarkup(ad, baseUrl, trackingUrls) {
  const clickUrl = trackingUrls.click;
  const impUrl = trackingUrls.impression;
  const bannerImg = ad.banner_url || `${baseUrl}/public/sample-banner.png`;
  const title = ad.title || ad.campaign_name || 'Special Offer';
  const cta = ad.cta_text || 'Learn More';

  return `<div style="position:relative;width:100%;height:100%;overflow:hidden;font-family:sans-serif;box-sizing:border-box;">
  <a href="${clickUrl}" target="_blank" rel="noopener noreferrer" style="text-decoration:none;display:block;width:100%;height:100%;">
    <img src="${bannerImg}" alt="${title}" style="width:100%;height:100%;object-fit:cover;display:block;border:0;" />
    <div style="position:absolute;bottom:0;left:0;right:0;background:linear-gradient(transparent,rgba(0,0,0,0.8));color:#fff;padding:8px 12px;display:flex;justify-content:space-between;align-items:center;">
      <span style="font-size:13px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${title}</span>
      <span style="background:#00d26a;color:#000;font-size:11px;font-weight:700;padding:4px 8px;border-radius:4px;">${cta}</span>
    </div>
  </a>
  <img src="${impUrl}" width="1" height="1" style="display:none;" alt="" />
</div>`;
}

/**
 * POST /api/v1/openrtb/bid
 * Handles OpenRTB 2.5 & 3.0 DSP Auction Bidding
 */
exports.handleBid = async (req, res, next) => {
  const startTime = Date.now();
  rtbStats.requests_received += 1;

  try {
    const bidReq = normalizeBidRequest(req.body);
    const baseUrl = getBaseUrl(req);

    if (!bidReq.imp || !bidReq.imp.length) {
      rtbStats.no_bids += 1;
      return res.status(204).send(); // Standard OpenRTB No Bid: HTTP 204 No Content
    }

    // Context for targeting
    const curHour = new Date().getUTCHours();
    const country = bidReq.device.geo?.country || req.headers['cf-ipcountry'] || 'US';
    const evalContext = {
      device: bidReq.device,
      bcat: bidReq.bcat,
      badv: bidReq.badv,
      curHour,
      country,
    };

    // Load active funded ads
    const activeAds = await Ad.find({
      status: 'active',
      is_house: { $ne: true },
      $or: [
        { remaining_budget: { $gt: 0 } },
        { remaining_budget: null },
        { budget_allocation: null },
      ],
    }).lean();

    const seatBids = [];

    for (const imp of bidReq.imp) {
      const candidates = [];

      for (const ad of activeAds) {
        const evalResult = evaluateAdCandidate(ad, evalContext, imp);
        if (evalResult.eligible) {
          // Weight calculation: bid price * priority
          const score = evalResult.bidPrice * (ad.priority || 5);
          candidates.push({
            ad,
            bidPrice: evalResult.bidPrice,
            score,
          });
        }
      }

      // If no candidate matched, check house ads for fallback bid
      if (!candidates.length) {
        const houseAds = await Ad.find({ is_house: true, status: 'active' }).lean();
        for (const ad of houseAds) {
          const evalResult = evaluateAdCandidate(ad, evalContext, imp);
          if (evalResult.eligible) {
            candidates.push({
              ad,
              bidPrice: Math.max(Number(imp.bidfloor) || 0.10, 0.50),
              score: 1,
            });
          }
        }
      }

      if (!candidates.length) {
        continue;
      }

      // Sort candidates by score descending
      candidates.sort((a, b) => b.score - a.score);
      const winner = candidates[0];
      const winningAd = winner.ad;
      const winningPrice = parseFloat(winner.bidPrice.toFixed(4));
      const bidId = `bid_${crypto.randomBytes(8).toString('hex')}`;
      const adId = String(winningAd._id);

      // Win notice URL with OpenRTB macros: ${AUCTION_PRICE}, ${AUCTION_BID_ID}, ${AUCTION_IMP_ID}
      const nurl = `${baseUrl}/api/v1/openrtb/win?ad_id=${adId}&bid_id=${bidId}&impid=${imp.id}&price=\${AUCTION_PRICE}&cur=\${AUCTION_CURRENCY}`;

      // Loss notice URL with OpenRTB macros: ${AUCTION_LOSS}, ${AUCTION_PRICE}
      const lurl = `${baseUrl}/api/v1/openrtb/loss?ad_id=${adId}&bid_id=${bidId}&impid=${imp.id}&loss=\${AUCTION_LOSS}&price=\${AUCTION_PRICE}`;

      let admContent = '';
      const trackingUrls = {
        impression: `${baseUrl}/api/v1/vast/track/impression?ad_id=${adId}&bid_id=${bidId}`,
        click: `${baseUrl}/api/v1/vast/track/click?ad_id=${adId}&bid_id=${bidId}&redirect=1`,
      };

      if (imp.video) {
        // Generate IAB VAST 4.2 linear XML for video impressions
        admContent = vastController.generateVastXml(winningAd, {
          version: '4.2',
          baseUrl,
          token: bidId,
          cpmPrice: winningPrice,
          skipOffset: imp.video.skip ? '00:00:05' : undefined,
        });
      } else {
        // Generate HTML Display Banner
        admContent = generateHtmlBannerMarkup(winningAd, baseUrl, trackingUrls);
      }

      const bidObject = {
        id: bidId,
        impid: imp.id,
        price: winningPrice,
        adid: adId,
        nurl,
        lurl,
        adm: admContent,
        adomain: [winningAd.advertiser_domain || 'adplus.io'],
        iurl: winningAd.banner_url || winningAd.video_file_path || `${baseUrl}/public/ad-preview.png`,
        cid: String(winningAd.marketer_id || 'marketer_global'),
        crid: `cr_${adId}`,
        cat: winningAd.iab_categories && winningAd.iab_categories.length ? winningAd.iab_categories : ['IAB1'],
        w: imp.video ? (imp.video.w || 1920) : (imp.banner ? imp.banner.w || 300 : 300),
        h: imp.video ? (imp.video.h || 1080) : (imp.banner ? imp.banner.h || 250 : 250),
        ext: {
          dsp: 'AdPlus-Programmatic-RTB',
          spec_version: bidReq.spec_version,
          rate_tier: winningAd.rate_tier || 'normal',
          latency_ms: Date.now() - startTime,
        },
      };

      seatBids.push({
        bid: [bidObject],
        seat: 'adplus-dsp',
        group: 0,
      });

      rtbStats.total_bid_cpm += winningPrice;
      rtbStats.bids_submitted += 1;
    }

    if (!seatBids.length) {
      rtbStats.no_bids += 1;
      return res.status(204).send();
    }

    const bidResponse = {
      id: bidReq.id,
      seatbid: seatBids,
      bidid: `resp_${crypto.randomBytes(8).toString('hex')}`,
      cur: 'USD',
      nbr: undefined, // No-bid reason undefined when bidding
      ext: {
        processing_time_ms: Date.now() - startTime,
        protocol: bidReq.spec_version === '3.0' ? 'OpenRTB 3.0' : 'OpenRTB 2.5',
      },
    };

    res.set({
      'Content-Type': 'application/json; charset=utf-8',
      'X-OpenRTB-Version': bidReq.spec_version,
      'X-Response-Time-Ms': (Date.now() - startTime).toString(),
    });

    return res.status(200).json(bidResponse);
  } catch (err) {
    logger.error(`OpenRTBController.handleBid - ${err.message}`, { stack: err.stack });
    rtbStats.no_bids += 1;
    return res.status(204).send();
  }
};

/**
 * GET/POST /api/v1/openrtb/win
 * OpenRTB Win Notification (nurl)
 * Supports macro replacement: ${AUCTION_PRICE}, ${AUCTION_CURRENCY}, ${AUCTION_BID_ID}
 */
exports.handleWin = async (req, res, next) => {
  try {
    const params = { ...req.query, ...req.body };
    const { ad_id, bid_id, price, impid, cur } = params;
    const clearingPrice = parseFloat(price) || 0;

    rtbStats.wins += 1;
    rtbStats.total_win_cpm += clearingPrice;

    logger.info(`OpenRTBController.handleWin - ad_id: ${ad_id}, bid_id: ${bid_id}, price: $${clearingPrice} CPM`);

    if (ad_id && ad_id.match(/^[0-9a-fA-F]{24}$/)) {
      const ad = await Ad.findById(ad_id);
      if (ad) {
        // Record audit
        await AuditLog.create({
          type: 'openrtb_auction_win',
          msisdn: 'openrtb_exchange',
          ad_id: ad._id,
          marketer_id: ad.marketer_id,
          timestamp: new Date(),
          request_payload: {
            bid_id,
            impid,
            clearing_price_cpm: clearingPrice,
            currency: cur || 'USD',
          },
        }).catch((e) => logger.warn(`AuditLog create failed: ${e.message}`));

        // Deduct cost based on CPM clearing price ($ / 1000 impressions)
        if (clearingPrice > 0 && !ad.is_house) {
          const impressionCost = clearingPrice / 1000;
          if (ad.remaining_budget != null) {
            ad.remaining_budget = Math.max(0, ad.remaining_budget - impressionCost);
            await ad.save().catch((e) => logger.warn(`Ad budget update failed: ${e.message}`));
          }
        }
      }
    }

    // Return 200 OK or 1x1 GIF if requested by pixel
    if (req.headers.accept && req.headers.accept.includes('image/')) {
      const TRANSPARENT_GIF = Buffer.from(
        'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
        'base64'
      );
      res.set({ 'Content-Type': 'image/gif' });
      return res.status(200).send(TRANSPARENT_GIF);
    }

    return res.status(200).json({ status: true, message: 'Win notification logged', clearing_price: clearingPrice });
  } catch (err) {
    logger.error(`OpenRTBController.handleWin - ${err.message}`);
    return res.status(200).json({ status: false, error: err.message });
  }
};

/**
 * GET/POST /api/v1/openrtb/loss
 * OpenRTB Loss Notification (lurl)
 * Records loss reason codes (IAB OpenRTB Loss Codes: 100 Below Floor, 102 Lost to Higher Bid, etc.)
 */
exports.handleLoss = async (req, res, next) => {
  try {
    const params = { ...req.query, ...req.body };
    const { ad_id, bid_id, loss, price } = params;
    const lossCode = loss || '102'; // Default: Lost to higher bid

    rtbStats.losses += 1;
    rtbStats.loss_reasons[lossCode] = (rtbStats.loss_reasons[lossCode] || 0) + 1;

    logger.info(`OpenRTBController.handleLoss - ad_id: ${ad_id}, bid_id: ${bid_id}, loss_code: ${lossCode}`);

    if (ad_id && ad_id.match(/^[0-9a-fA-F]{24}$/)) {
      await AuditLog.create({
        type: 'openrtb_auction_loss',
        msisdn: 'openrtb_exchange',
        ad_id,
        timestamp: new Date(),
        request_payload: {
          bid_id,
          loss_code: lossCode,
          clearing_price: price,
        },
      }).catch((e) => logger.warn(`AuditLog create failed: ${e.message}`));
    }

    return res.status(200).json({ status: true, message: 'Loss notification recorded', loss_code: lossCode });
  } catch (err) {
    logger.error(`OpenRTBController.handleLoss - ${err.message}`);
    return res.status(200).json({ status: false, error: err.message });
  }
};

/**
 * GET /api/v1/openrtb/status
 * RTB Telemetry, Health, and QPS Metrics Endpoint
 */
exports.getStatus = async (req, res, next) => {
  const uptimeSeconds = (Date.now() - rtbStats.start_time) / 1000;
  const qps = uptimeSeconds > 0 ? (rtbStats.requests_received / uptimeSeconds).toFixed(2) : 0;
  const winRate = rtbStats.bids_submitted > 0 ? ((rtbStats.wins / rtbStats.bids_submitted) * 100).toFixed(2) : '0.00';
  const avgBidCpm = rtbStats.bids_submitted > 0 ? (rtbStats.total_bid_cpm / rtbStats.bids_submitted).toFixed(4) : '0.0000';
  const avgWinCpm = rtbStats.wins > 0 ? (rtbStats.total_win_cpm / rtbStats.wins).toFixed(4) : '0.0000';

  return res.json({
    status: true,
    dsp_engine: 'AdPlus Programmatic OpenRTB 2.5 / 3.0 Bidder',
    version: '3.0.0',
    protocols_supported: ['OpenRTB 2.5', 'OpenRTB 3.0', 'AdCOM 1.0', 'VAST 4.2', 'VAST 3.0'],
    uptime_seconds: Math.floor(uptimeSeconds),
    telemetry: {
      qps: parseFloat(qps),
      requests_received: rtbStats.requests_received,
      bids_submitted: rtbStats.bids_submitted,
      no_bids: rtbStats.no_bids,
      wins: rtbStats.wins,
      losses: rtbStats.losses,
      win_rate_percentage: `${winRate}%`,
      avg_bid_cpm_usd: parseFloat(avgBidCpm),
      avg_win_cpm_usd: parseFloat(avgWinCpm),
      loss_reasons_breakdown: rtbStats.loss_reasons,
    },
  });
};
