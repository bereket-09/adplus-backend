const StateMachine = require('./fsm.engine');
const logger = require('../utils/logger');

/**
 * KYC Verification State Machine
 * Manages regulatory & identity verification states for business marketers.
 *
 * State Flow:
 *   unverified ──> pending ──> pending_review ──> verified
 *                     │              │
 *                     └──> rejected <┘
 */
const kycFSM = new StateMachine({
  name: 'KYCFSM',
  initialState: 'unverified',
  states: [
    'unverified',
    'pending',
    'pending_review',
    'verified',
    'rejected',
  ],
  transitions: {
    unverified: ['pending', 'pending_review'],
    pending: ['pending_review', 'verified', 'rejected'],
    pending_review: ['verified', 'rejected', 'pending'],
    verified: ['pending_review', 'unverified'], // In case compliance re-audit is triggered
    rejected: ['pending', 'pending_review'], // Allow re-submission
  },
  guards: {
    'pending->verified': (ctx) => {
      const docs = ctx.marketer?.kyc_documents || [];
      if (docs.length === 0) {
        return { allowed: false, reason: 'Cannot verify KYC without submitted verification documents' };
      }
      return { allowed: true };
    },
    'pending_review->verified': (ctx) => {
      const docs = ctx.marketer?.kyc_documents || [];
      if (docs.length === 0) {
        return { allowed: false, reason: 'Cannot verify KYC without submitted verification documents' };
      }
      return { allowed: true };
    },
  },
  onTransition: async (from, to, entity) => {
    logger.info(`[FSM:KYC] Marketer ${entity._id} (${entity.email}) KYC transitioned: ${from} -> ${to}`);
  },
});

module.exports = kycFSM;
