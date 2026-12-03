const Marketer = require('../models/marketer.model');
const Ad = require('../models/ad.model');

/**
 * Server-Driven Workflow Engine
 * Determines required frontend steps, forms, blocking alerts, and feature permissions dynamically.
 */
class WorkflowEngine {
  /**
   * Compute comprehensive workflow state for a given marketer
   * @param {string} marketerId
   * @returns {Promise<Object>}
   */
  static async computeMarketerWorkflow(marketerId) {
    const marketer = await Marketer.findById(marketerId);
    if (!marketer) {
      throw new Error('Marketer not found');
    }

    const campaignCount = await Ad.countDocuments({ marketer_id: marketerId });
    const activeCampaignCount = await Ad.countDocuments({ marketer_id: marketerId, status: 'active' });

    const isProfileComplete = Boolean(
      marketer.company_name &&
      marketer.business_reg_number &&
      marketer.contact_info
    );

    const isKycSubmitted = Boolean(
      marketer.kyc_documents &&
      marketer.kyc_documents.length > 0
    );

    const isKycVerified = marketer.kyc_status === 'verified';
    const isWalletFunded = (marketer.total_budget || 0) > 0;
    const hasCampaigns = campaignCount > 0;

    // Workflow Steps Definition
    const steps = [
      {
        id: 'profile_setup',
        step_number: 1,
        title: 'Business Profile Configuration',
        description: 'Provide your registered business details and official contact person.',
        completed: isProfileComplete,
        required_for_launch: true,
        action: {
          type: 'navigation',
          route: '/marketer/settings',
          label: 'Complete Profile',
        },
      },
      {
        id: 'kyc_submission',
        step_number: 2,
        title: 'Regulatory KYC Verification',
        description: 'Upload your commercial registration and tax certificate for verification.',
        completed: isKycVerified,
        status: marketer.kyc_status || 'unverified',
        required_for_launch: true,
        action: {
          type: 'modal_or_page',
          route: '/marketer/kyc',
          endpoint: `/api/v1/marketer/${marketerId}/kyc`,
          method: 'POST',
          label: isKycSubmitted ? 'View KYC Status' : 'Upload Documents',
          accepted_files: ['application/pdf', 'image/jpeg', 'image/png'],
        },
      },
      {
        id: 'wallet_funding',
        step_number: 3,
        title: 'Wallet & Budget Allocation',
        description: 'Deposit funds to cover pay-per-view or pay-per-click rewards.',
        completed: isWalletFunded,
        balance: marketer.remaining_budget || 0,
        required_for_launch: true,
        action: {
          type: 'payment',
          route: '/marketer/wallet',
          endpoint: '/api/v1/wallet/fund',
          label: 'Deposit Funds',
        },
      },
      {
        id: 'first_campaign',
        step_number: 4,
        title: 'Publish First Campaign',
        description: 'Upload video creative and set audience demographic targeting.',
        completed: hasCampaigns,
        active_count: activeCampaignCount,
        required_for_launch: false,
        action: {
          type: 'creation',
          route: '/marketer/upload',
          endpoint: '/api/v1/ad',
          label: 'Launch Campaign',
        },
      },
    ];

    const completedStepsCount = steps.filter((s) => s.completed).length;
    const progressPercentage = Math.round((completedStepsCount / steps.length) * 100);

    // Compute UI Policies & Permissions
    const canLaunchCampaign = isProfileComplete && isWalletFunded && (isKycVerified || marketer.kyc_status === 'pending');
    
    let operationalStage = 'onboarding';
    if (canLaunchCampaign && hasCampaigns) operationalStage = 'operational';
    else if (canLaunchCampaign) operationalStage = 'ready';
    else if (marketer.status === 'rejected' || marketer.kyc_status === 'rejected') operationalStage = 'blocked';

    const blockingIssues = [];
    if (!isProfileComplete) {
      blockingIssues.push({
        code: 'PROFILE_INCOMPLETE',
        message: 'Please complete your business profile in Settings before launching campaigns.',
        severity: 'medium',
      });
    }
    if (marketer.kyc_status === 'rejected') {
      blockingIssues.push({
        code: 'KYC_REJECTED',
        message: marketer.admin_comments || 'KYC verification was rejected. Please re-upload valid business documents.',
        severity: 'high',
      });
    }
    if (!isWalletFunded) {
      blockingIssues.push({
        code: 'ZERO_BUDGET',
        message: 'Your account balance is 0.00 Br. Fund your wallet to begin ad distribution.',
        severity: 'high',
      });
    }

    return {
      stage: operationalStage,
      progress: {
        completed_steps: completedStepsCount,
        total_steps: steps.length,
        percentage: progressPercentage,
      },
      steps,
      blocking_issues: blockingIssues,
      ui_policy: {
        can_create_campaign: canLaunchCampaign,
        can_fund_wallet: true,
        can_view_analytics: true,
        show_kyc_alert: !isKycVerified,
        show_low_budget_alert: (marketer.remaining_budget || 0) < 100,
        allowed_navigation: [
          'dashboard',
          'campaigns',
          'reports',
          'settings',
          'kyc',
          'wallet',
        ],
      },
    };
  }
}

module.exports = WorkflowEngine;
