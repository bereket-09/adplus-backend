const StateMachine = require('./fsm.engine');
const logger = require('../utils/logger');

/**
 * Campaign (Ad) State Machine
 * Manages the lifecycle of an advertising campaign.
 *
 * State Flow:
 *   draft ──> pending_approval ──> scheduled ──> active ──> paused ──> completed ──> archived
 *                    │                              │           │
 *                    └──> rejected                  └──> expired└──> active (resume)
 */
const campaignFSM = new StateMachine({
  name: 'CampaignFSM',
  initialState: 'pending_approval',
  states: [
    'draft',
    'pending_approval',
    'scheduled',
    'active',
    'paused',
    'expired',
    'completed',
    'rejected',
    'archived',
  ],
  transitions: {
    draft: ['pending_approval', 'archived'],
    pending_approval: ['active', 'scheduled', 'rejected', 'archived'],
    scheduled: ['active', 'paused', 'archived'],
    active: ['paused', 'expired', 'completed', 'archived'],
    paused: ['active', 'archived', 'completed'],
    expired: ['active', 'archived'], // Can reactivate if budget is refilled & dates extended
    completed: ['archived'],
    rejected: ['draft', 'pending_approval', 'archived'],
    archived: [], // terminal state
  },
  guards: {
    'pending_approval->active': (ctx) => {
      if (!ctx.ad) return { allowed: false, reason: 'Ad instance missing' };
      if (!ctx.ad.is_house && (ctx.ad.remaining_budget || 0) <= 0) {
        return { allowed: false, reason: 'Cannot activate campaign without allocated remaining budget' };
      }
      if (!ctx.ad.video_file_path && !ctx.ad.banner_url) {
        return { allowed: false, reason: 'Campaign creative media asset is required' };
      }
      return { allowed: true };
    },
    'paused->active': (ctx) => {
      if (!ctx.ad) return { allowed: false, reason: 'Ad instance missing' };
      if (!ctx.ad.is_house && (ctx.ad.remaining_budget || 0) <= 0) {
        return { allowed: false, reason: 'Cannot resume campaign: budget exhausted' };
      }
      return { allowed: true };
    },
  },
  onTransition: async (from, to, entity, context) => {
    logger.info(`[FSM:Campaign] Campaign ${entity._id} (${entity.campaign_name || 'Unnamed'}) transitioned: ${from} -> ${to}`);
  },
});

module.exports = campaignFSM;
