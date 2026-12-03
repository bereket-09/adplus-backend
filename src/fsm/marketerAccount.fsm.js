const StateMachine = require('./fsm.engine');
const logger = require('../utils/logger');

/**
 * Marketer Account State Machine
 * Manages the marketer tenant account lifecycle.
 *
 * State Flow:
 *   pending ──> pendingPassChange ──> active ──> deactivated
 *      │                                  │
 *      └──> rejected                      └──> inactive
 */
const marketerAccountFSM = new StateMachine({
  name: 'MarketerAccountFSM',
  initialState: 'pending',
  states: [
    'pending',
    'pendingPassChange',
    'active',
    'deactivated',
    'inactive',
    'rejected',
  ],
  transitions: {
    pending: ['pendingPassChange', 'active', 'rejected'],
    pendingPassChange: ['active', 'deactivated'],
    active: ['deactivated', 'inactive', 'pendingPassChange'],
    deactivated: ['active'],
    inactive: ['active', 'deactivated'],
    rejected: ['pending'],
  },
  onTransition: async (from, to, entity) => {
    logger.info(`[FSM:MarketerAccount] Marketer ${entity._id} account status transitioned: ${from} -> ${to}`);
  },
});

module.exports = marketerAccountFSM;
