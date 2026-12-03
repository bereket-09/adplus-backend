const Ad = require('../models/ad.model');
const AuditLog = require('../models/audit.model');
const WatchLink = require('../models/watchLink.model');
const AdEngine = require('../utils/adEngine');
const logger = require('../utils/logger');

// 1x1 Transparent GIF buffer for image beacon responses
const TRANSPARENT_GIF = Buffer.from(
  'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
  'base64'
);

/**
 * Format seconds into HH:MM:SS format required by IAB VAST.
 */
function formatDuration(seconds) {
  const secs = Math.max(1, Math.round(Number(seconds) || 30));
  const h = Math.floor(secs / 3600).toString().padStart(2, '0');
  const m = Math.floor((secs % 3600) / 60).toString().padStart(2, '0');
  const s = (secs % 60).toString().padStart(2, '0');
  return `${h}:${m}:${s}`;
}

/**
 * Format skip offset. Supports '00:00:05', '5', or '15%'.
 */
function formatSkipOffset(skip) {
  if (!skip) return '00:00:05';
  if (typeof skip === 'string' && (skip.includes(':') || skip.endsWith('%'))) {
    return skip;
  }
  const secs = parseInt(skip, 10);
  if (!isNaN(secs)) {
    return formatDuration(secs);
  }
  return '00:00:05';
}

/**
 * Helper to build absolute URL from base or request.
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
 * Escape XML special characters inside attributes or text.
 */
function escapeXml(unsafe) {
  if (!unsafe) return '';
  return String(unsafe)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generate IAB VAST 4.2 / 3.0 XML Linear Document for an Ad
 */
function generateVastXml(ad, options = {}) {
  const {
    version = '4.2',
    baseUrl = 'http://localhost:3000',
    token = '',
    msisdn = '',
    skipOffset = '00:00:05',
    cpmPrice = null,
  } = options;

  const isVast4 = version === '4.2' || version.startsWith('4');
  const adId = ad._id ? String(ad._id) : 'house_ad_001';
  const durationSec = ad.duration || 30;
  const durationFormatted = formatDuration(durationSec);
  const skipFormatted = formatSkipOffset(skipOffset);

  // Normalize media URL
  let mediaUrl = ad.video_file_path || '';
  if (mediaUrl && !mediaUrl.startsWith('http://') && !mediaUrl.startsWith('https://')) {
    mediaUrl = `${baseUrl}/${mediaUrl.replace(/^\/+/, '')}`;
  }
  if (!mediaUrl) {
    mediaUrl = `${baseUrl}/public/sample-video.mp4`;
  }

  // Determine media files
  const mediaFiles = (ad.vast_media_files && ad.vast_media_files.length)
    ? ad.vast_media_files
    : [
        {
          url: mediaUrl,
          mime_type: 'video/mp4',
          bitrate: 1500,
          width: 1920,
          height: 1080,
        },
      ];

  const clickThroughUrl = ad.cta_link || 'https://adplus.io';
  const trackingBase = `${baseUrl}/api/v1/vast/track/event?ad_id=${adId}&token=${encodeURIComponent(token)}&msisdn=${encodeURIComponent(msisdn)}`;
  const impressionUrl = `${baseUrl}/api/v1/vast/track/impression?ad_id=${adId}&token=${encodeURIComponent(token)}&msisdn=${encodeURIComponent(msisdn)}`;
  const clickTrackUrl = `${baseUrl}/api/v1/vast/track/click?ad_id=${adId}&token=${encodeURIComponent(token)}&msisdn=${encodeURIComponent(msisdn)}`;
  const errorUrl = `${baseUrl}/api/v1/vast/track/error?ad_id=${adId}&code=[ERRORCODE]`;

  // Standard VAST Tracking events
  const trackingEvents = [
    'start',
    'firstQuartile',
    'midpoint',
    'thirdQuartile',
    'complete',
    'mute',
    'unmute',
    'pause',
    'resume',
    'fullscreen',
    'exitFullscreen',
    'skip',
    'closeLinear',
    'rewind',
  ];

  // Optional Progress tracking at 5s, 10s
  const progressOffsets = ['00:00:05', '00:00:10'];

  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<VAST version="${isVast4 ? '4.2' : '3.0'}" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <Ad id="ad_${adId}" sequence="1">
    <InLine>
      <AdSystem version="2.0">AdPlus SSP/DSP</AdSystem>
      <AdTitle><![CDATA[${ad.title || ad.campaign_name || 'AdPlus Video Advertisement'}]]></AdTitle>
      <Description><![CDATA[${ad.description || 'Programmatic Linear Video Ad'}]]></Description>
      <Advertiser><![CDATA[${ad.advertiser_domain || 'AdPlus Global Network'}]]></Advertiser>`;

  if (cpmPrice != null) {
    xml += `
      <Pricing model="cpm" currency="USD">${Number(cpmPrice).toFixed(4)}</Pricing>`;
  }

  xml += `
      <Error><![CDATA[${errorUrl}]]></Error>
      <Impression id="AdPlus-Imp-${adId}"><![CDATA[${impressionUrl}]]></Impression>`;

  if (isVast4) {
    xml += `
      <UniversalAdId idRegistry="Ad-ID" idValue="${adId}">${adId}</UniversalAdId>
      <ViewableImpression id="viewable_${adId}">
        <Viewable><![CDATA[${trackingBase}&event=viewable_impression]]></Viewable>
      </ViewableImpression>`;
  }

  xml += `
      <Creatives>
        <Creative id="cr_${adId}" sequence="1">
          <Linear skipoffset="${skipFormatted}">
            <Duration>${durationFormatted}</Duration>
            <TrackingEvents>`;

  for (const evt of trackingEvents) {
    xml += `
              <Tracking event="${evt}"><![CDATA[${trackingBase}&event=${evt}]]></Tracking>`;
  }

  for (const prog of progressOffsets) {
    xml += `
              <Tracking event="progress" offset="${prog}"><![CDATA[${trackingBase}&event=progress&offset=${prog}]]></Tracking>`;
  }

  xml += `
            </TrackingEvents>
            <VideoClicks>
              <ClickThrough id="click_${adId}"><![CDATA[${clickThroughUrl}]]></ClickThrough>
              <ClickTracking id="track_click_${adId}"><![CDATA[${clickTrackUrl}]]></ClickTracking>
            </VideoClicks>
            <MediaFiles>`;

  for (let i = 0; i < mediaFiles.length; i++) {
    const mf = mediaFiles[i];
    let fileUrl = mf.url || mediaUrl;
    if (fileUrl && !fileUrl.startsWith('http://') && !fileUrl.startsWith('https://')) {
      fileUrl = `${baseUrl}/${fileUrl.replace(/^\/+/, '')}`;
    }
    xml += `
              <MediaFile id="mf_${adId}_${i + 1}" delivery="progressive" type="${mf.mime_type || 'video/mp4'}" bitrate="${mf.bitrate || 1500}" width="${mf.width || 1920}" height="${mf.height || 1080}" scalable="true" maintainAspectRatio="true">
                <![CDATA[${fileUrl}]]>
              </MediaFile>`;
  }

  xml += `
            </MediaFiles>
          </Linear>
        </Creative>`;

  // Optional Companion Ads (if banner_url is set on ad)
  if (ad.banner_url) {
    let bannerUrl = ad.banner_url;
    if (bannerUrl && !bannerUrl.startsWith('http://') && !bannerUrl.startsWith('https://')) {
      bannerUrl = `${baseUrl}/${bannerUrl.replace(/^\/+/, '')}`;
    }
    xml += `
        <Creative id="companion_${adId}" sequence="1">
          <CompanionAds>
            <Companion id="comp_${adId}_300x250" width="300" height="250">
              <StaticResource creativeType="image/jpeg"><![CDATA[${bannerUrl}]]></StaticResource>
              <CompanionClickThrough><![CDATA[${clickThroughUrl}]]></CompanionClickThrough>
              <CompanionClickTracking><![CDATA[${clickTrackUrl}&companion=true]]></CompanionClickTracking>
            </Companion>
          </CompanionAds>
        </Creative>`;
  }

  xml += `
      </Creatives>
    </InLine>
  </Ad>
</VAST>`;

  return xml;
}

/**
 * Generate VAST No-Ad Error XML (IAB code 303: No VAST response after wrapper / No inventory)
 */
function generateNoAdVastXml(baseUrl, version = '4.2', errorCode = 303) {
  const isVast4 = version === '4.2' || version.startsWith('4');
  return `<?xml version="1.0" encoding="UTF-8"?>
<VAST version="${isVast4 ? '4.2' : '3.0'}" xmlns:xs="http://www.w3.org/2001/XMLSchema">
  <Error><![CDATA[${baseUrl}/api/v1/vast/track/error?code=${errorCode}]]></Error>
</VAST>`;
}

/**
 * GET /api/v1/vast/linear/:adId.xml (or /api/v1/vast/tag)
 * Serves IAB VAST 4.2 / 3.0 XML document.
 */
exports.getVastXml = async (req, res, next) => {
  try {
    const rawAdId = req.params.adId || req.query.ad_id;
    const version = req.query.version || req.query.v || '4.2';
    const skip = req.query.skip || '00:00:05';
    const msisdn = req.query.msisdn || req.query.user_id || 'anonymous';
    const token = req.query.token || '';
    const baseUrl = getBaseUrl(req);

    // Clean up XML extension if passed in param (e.g. "64a0f...xml")
    const cleanAdId = rawAdId ? rawAdId.replace(/\.xml$/i, '') : null;

    let ad = null;
    if (cleanAdId && cleanAdId !== 'tag' && cleanAdId !== 'dynamic') {
      ad = await Ad.findById(cleanAdId).lean();
    }

    // Dynamic selection via AdEngine if specific ad not requested or not found
    if (!ad) {
      ad = await AdEngine.selectAd(msisdn, {
        deviceType: req.query.device_type,
        platform: req.query.platform,
        country: req.query.country,
        tags: req.query.tags ? req.query.tags.split(',') : undefined,
      });
    }

    res.set({
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'X-VAST-Version': version,
    });

    if (!ad) {
      logger.warn(`VastController.getVastXml - No eligible ad found for VAST request (msisdn=${msisdn})`);
      const noAdXml = generateNoAdVastXml(baseUrl, version, 303);
      return res.status(200).send(noAdXml);
    }

    const xml = generateVastXml(ad, {
      version,
      baseUrl,
      token,
      msisdn,
      skipOffset: skip,
      cpmPrice: (ad.cost_per_view || 0.05) * 1000,
    });

    return res.status(200).send(xml);
  } catch (err) {
    logger.error(`VastController.getVastXml - ${err.message}`, { stack: err.stack });
    const baseUrl = getBaseUrl(req);
    res.set({ 'Content-Type': 'application/xml; charset=utf-8' });
    return res.status(200).send(generateNoAdVastXml(baseUrl, '4.2', 900));
  }
};

/**
 * GET /api/v1/vast/track/impression
 * Impression tracking beacon
 */
exports.trackImpression = async (req, res, next) => {
  try {
    const { ad_id, token, msisdn } = req.query;
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const userAgent = req.headers['user-agent'];

    logger.info(`VastController.trackImpression - ad_id: ${ad_id}, token: ${token}`);

    if (ad_id) {
      await AuditLog.create({
        type: 'vast_impression',
        msisdn: msisdn || 'vast_client',
        token: token || null,
        ad_id: ad_id.match(/^[0-9a-fA-F]{24}$/) ? ad_id : null,
        timestamp: new Date(),
        ip,
        user_agent: userAgent,
        request_payload: req.query,
      }).catch(e => logger.warn(`AuditLog create failed: ${e.message}`));
    }

    res.set({
      'Content-Type': 'image/gif',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    });
    return res.status(200).send(TRANSPARENT_GIF);
  } catch (err) {
    logger.error(`VastController.trackImpression - ${err.message}`);
    res.set('Content-Type', 'image/gif');
    return res.status(200).send(TRANSPARENT_GIF);
  }
};

/**
 * GET /api/v1/vast/track/event
 * VAST Playback Event Beacon (start, firstQuartile, midpoint, thirdQuartile, complete, mute, unmute, pause, resume, skip, etc.)
 */
exports.trackEvent = async (req, res, next) => {
  try {
    const { ad_id, event, token, msisdn, offset } = req.query;
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const userAgent = req.headers['user-agent'];

    logger.info(`VastController.trackEvent - event: ${event}, ad_id: ${ad_id}`);

    if (ad_id && event) {
      await AuditLog.create({
        type: `vast_${event}`,
        msisdn: msisdn || 'vast_client',
        token: token || null,
        ad_id: ad_id.match(/^[0-9a-fA-F]{24}$/) ? ad_id : null,
        timestamp: new Date(),
        ip,
        user_agent: userAgent,
        request_payload: { event, offset, query: req.query },
      }).catch(e => logger.warn(`AuditLog create failed: ${e.message}`));

      // If token is associated with a WatchLink session and reaches completion, update watch session
      if (token && event === 'complete') {
        const watch = await WatchLink.findOne({ token });
        if (watch && watch.status !== 'completed') {
          watch.status = 'completed';
          watch.completed_at = new Date();
          await watch.save().catch(e => logger.warn(`Watch save failed: ${e.message}`));
        }
      }
    }

    res.set({
      'Content-Type': 'image/gif',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      'Pragma': 'no-cache',
      'Expires': '0',
    });
    return res.status(200).send(TRANSPARENT_GIF);
  } catch (err) {
    logger.error(`VastController.trackEvent - ${err.message}`);
    res.set('Content-Type', 'image/gif');
    return res.status(200).send(TRANSPARENT_GIF);
  }
};

/**
 * GET /api/v1/vast/track/click
 * VAST Click Tracker & optional Redirector
 */
exports.trackClick = async (req, res, next) => {
  try {
    const { ad_id, token, msisdn, redirect } = req.query;
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const userAgent = req.headers['user-agent'];

    logger.info(`VastController.trackClick - ad_id: ${ad_id}`);

    let destinationUrl = 'https://adplus.io';
    if (ad_id && ad_id.match(/^[0-9a-fA-F]{24}$/)) {
      const ad = await Ad.findById(ad_id).lean();
      if (ad && ad.cta_link) {
        destinationUrl = ad.cta_link;
      }
    }

    await AuditLog.create({
      type: 'vast_click',
      msisdn: msisdn || 'vast_client',
      token: token || null,
      ad_id: (ad_id && ad_id.match(/^[0-9a-fA-F]{24}$/)) ? ad_id : null,
      timestamp: new Date(),
      ip,
      user_agent: userAgent,
      request_payload: req.query,
    }).catch(e => logger.warn(`AuditLog create failed: ${e.message}`));

    if (redirect === 'true' || redirect === '1') {
      return res.redirect(destinationUrl);
    }

    res.set({
      'Content-Type': 'image/gif',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    return res.status(200).send(TRANSPARENT_GIF);
  } catch (err) {
    logger.error(`VastController.trackClick - ${err.message}`);
    res.set('Content-Type', 'image/gif');
    return res.status(200).send(TRANSPARENT_GIF);
  }
};

/**
 * GET /api/v1/vast/track/error
 * VAST Error Tracking Beacon
 */
exports.trackError = async (req, res, next) => {
  try {
    const { ad_id, code } = req.query;
    logger.warn(`VastController.trackError - ad_id: ${ad_id}, error_code: ${code}`);

    await AuditLog.create({
      type: 'vast_error',
      msisdn: 'vast_client',
      ad_id: (ad_id && ad_id.match(/^[0-9a-fA-F]{24}$/)) ? ad_id : null,
      timestamp: new Date(),
      request_payload: req.query,
      fraud_detected: false,
    }).catch(e => logger.warn(`AuditLog create failed: ${e.message}`));

    res.set({
      'Content-Type': 'image/gif',
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    });
    return res.status(200).send(TRANSPARENT_GIF);
  } catch (err) {
    res.set('Content-Type', 'image/gif');
    return res.status(200).send(TRANSPARENT_GIF);
  }
};

// Export helper for use in OpenRTB controller (generates inline VAST XML for adm)
exports.generateVastXml = generateVastXml;
exports.generateNoAdVastXml = generateNoAdVastXml;
