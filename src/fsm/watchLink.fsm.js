const StateMachine = require('./fsm.engine');
const logger = require('../utils/logger');

/**
 * WatchLink State Machine
 * Manages the subscriber video watch & reward stream lifecycle.
 *
 * State Flow:
 *   pending ──> opened ──> started ──> completed ──> rewarded
 *      │          │           │
 *      └──> expired (TTL)     └──> fraud_blocked (anti-cheat detection)
 */
const watchLinkFSM = new StateMachine({
  name: 'WatchLinkFSM',
  initialState: 'pending',
  states: [
    'pending',
    'opened',
    'started',
    'completed',
    'rewarded',
    'expired',
    'fraud_blocked',
  ],
  transitions: {
    pending: ['opened', 'expired', 'fraud_blocked'],
    opened: ['started', 'expired', 'fraud_blocked'],
    started: ['completed', 'expired', 'fraud_blocked'],
    completed: ['rewarded'],
    rewarded: [], // terminal state
    expired: [], // terminal state
    fraud_blocked: [], // terminal state
  },
  guards: {
    'opened->started': (ctx) => {
      if (ctx.watch && ctx.watch.expires_at && ctx.watch.expires_at < new Date()) {
        return { allowed: false, reason: 'Watch session link has expired' };
      }
      return { allowed: true };
    },
    'started->completed': (ctx) => {
      if (ctx.watch && ctx.watch.fraud_flags && ctx.watch.fraud_flags.length > 0) {
        // High severity fraud check
        const criticalFraud = ctx.watch.fraud_flags.some(
          (f) => f === 'IP_MISMATCH' || f === 'EMULATOR_DETECTED' || f?.reason === 'SPOOF'
        );
        if (criticalFraud) {
          return { allowed: false, reason: 'Session flagged for critical telemetry anomaly' };
        }
      }
      return { allowed: true };
    },
  },
  onTransition: async (from, to, entity, context) => {
    logger.info(`[FSM:WatchLink] Token ${entity.token} transitioned: ${from} -> ${to}`);
    if (context.auditLogger && typeof context.auditLogger === 'function') {
      await context.auditLogger(from, to, entity);
    }
  },
});

module.exports = watchLinkFSM;
