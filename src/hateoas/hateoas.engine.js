/**
 * HATEOAS Hypermedia & State Action Engine
 * Enriches resource representations with valid navigational links and state-driven actions.
 */

const campaignFSM = require('../fsm/campaign.fsm');
const watchLinkFSM = require('../fsm/watchLink.fsm');
const kycFSM = require('../fsm/kyc.fsm');

/**
 * Safely extract string ID from an ObjectId, string, or populated subdocument object
 */
function extractId(val) {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (typeof val === 'object') {
    if (typeof val.toHexString === 'function') return val.toHexString();
    if (val._bsontype === 'ObjectID' || val._bsontype === 'ObjectId') return val.toString();
    if (val._id && val._id !== val) return extractId(val._id);
    if (val.id && val.id !== val) return extractId(val.id);
    if (typeof val.toString === 'function' && val.toString !== Object.prototype.toString) {
      const str = val.toString();
      if (str !== '[object Object]') return str;
    }
  }
  return String(val);
}

class HateoasEngine {
  /**
   * Decorate an Ad / Campaign resource
   */
  static decorateAd(ad, userRole = 'marketer') {
    if (!ad) return ad;
    const adObj = typeof ad.toObject === 'function' ? ad.toObject() : { ...ad };
    const id = extractId(adObj._id || adObj.id);
    const marketerId = extractId(adObj.marketer_id);
    const status = adObj.status || 'pending_approval';

    const links = {
      self: { href: `/api/v1/ad/${id}`, method: 'GET' },
      analytics: { href: `/api/v1/analytics/campaign/${id}`, method: 'GET' },
      ...(marketerId ? { marketer: { href: `/api/v1/marketer/${marketerId}`, method: 'GET' } } : {}),
    };

    const actions = {};
    const allowedTransitions = campaignFSM.getAllowedTransitions(status);

    if (allowedTransitions.includes('active')) {
      actions.activate = {
        href: `/api/v1/ad/${id}/status`,
        method: 'PATCH',
        title: 'Activate Campaign',
        body: { status: 'active' },
      };
    }

    if (allowedTransitions.includes('paused')) {
      actions.pause = {
        href: `/api/v1/ad/${id}/status`,
        method: 'PATCH',
        title: 'Pause Campaign',
        body: { status: 'paused' },
      };
    }

    if (allowedTransitions.includes('archived')) {
      actions.archive = {
        href: `/api/v1/ad/${id}/status`,
        method: 'PATCH',
        title: 'Archive Campaign',
        body: { status: 'archived' },
      };
    }

    if (userRole === 'admin') {
      if (status === 'pending_approval') {
        actions.approve = {
          href: `/api/v1/ad/${id}/status`,
          method: 'PATCH',
          title: 'Approve Campaign',
          body: { status: 'active' },
        };
        actions.reject = {
          href: `/api/v1/ad/${id}/status`,
          method: 'PATCH',
          title: 'Reject Campaign',
          body: { status: 'rejected' },
        };
      }
    }

    actions.update_budget = {
      href: `/api/v1/ad/${id}/budget`,
      method: 'POST',
      title: 'Allocate Budget',
      fields: ['budget_allocation'],
    };

    return {
      ...adObj,
      _state: {
        current: status,
        allowed_transitions: allowedTransitions,
      },
      _links: links,
      _actions: actions,
    };
  }

  /**
   * Decorate a WatchLink resource
   */
  static decorateWatchLink(watch) {
    if (!watch) return watch;
    const watchObj = typeof watch.toObject === 'function' ? watch.toObject() : { ...watch };
    const token = extractId(watchObj.token);
    const adId = extractId(watchObj.ad_id);
    const status = watchObj.status || 'pending';

    const links = {
      self: { href: `/api/v1/link/video-details/${token}`, method: 'POST' },
      stream: { href: `/api/v1/ad/video/${adId}`, method: 'GET' },
    };

    const actions = {};
    const allowedTransitions = watchLinkFSM.getAllowedTransitions(status);

    if (allowedTransitions.includes('started')) {
      actions.start_stream = {
        href: `/api/v1/track/start`,
        method: 'POST',
        title: 'Begin Stream Playback',
        fields: ['token', 'meta', 'secure_key'],
      };
    }

    if (status === 'started') {
      actions.ping_telemetry = {
        href: `/api/v1/track/ping`,
        method: 'POST',
        title: 'Send Playback Ping',
        fields: ['token', 'position', 'secure_key'],
      };
    }

    if (allowedTransitions.includes('completed')) {
      actions.complete_stream = {
        href: `/api/v1/track/complete`,
        method: 'POST',
        title: 'Complete & Claim Reward',
        fields: ['token', 'meta', 'secure_key'],
      };
    }

    if (!watchObj.clicked) {
      actions.record_click = {
        href: `/api/v1/track/click/${token}`,
        method: 'POST',
        title: 'Record Click',
      };
    }

    return {
      ...watchObj,
      _state: {
        current: status,
        allowed_transitions: allowedTransitions,
      },
      _links: links,
      _actions: actions,
    };
  }

  /**
   * Decorate a Marketer resource
   */
  static decorateMarketer(marketer, userRole = 'marketer') {
    if (!marketer) return marketer;
    const mObj = typeof marketer.toObject === 'function' ? marketer.toObject() : { ...marketer };
    const id = extractId(mObj._id || mObj.id);

    const links = {
      self: { href: `/api/v1/marketer/${id}`, method: 'GET' },
      analytics: { href: `/api/v1/analytics/marketer/${id}`, method: 'GET' },
      campaigns: { href: `/api/v1/ad/marketer/${id}`, method: 'GET' },
      workflow: { href: `/api/v1/workflow/current`, method: 'GET' },
    };

    const actions = {
      upload_kyc: {
        href: `/api/v1/marketer/${id}/kyc`,
        method: 'POST',
        title: 'Upload KYC Document',
        enctype: 'multipart/form-data',
        fields: ['file', 'doc_type'],
      },
      fund_wallet: {
        href: `/api/v1/wallet/topup`,
        method: 'POST',
        title: 'Fund Wallet',
        fields: ['amount', 'payment_method'],
      },
    };

    return {
      ...mObj,
      _state: {
        account_status: mObj.status,
        kyc_status: mObj.kyc_status,
        allowed_kyc_transitions: kycFSM.getAllowedTransitions(mObj.kyc_status || 'unverified'),
      },
      _links: links,
      _actions: actions,
    };
  }
}

module.exports = HateoasEngine;
