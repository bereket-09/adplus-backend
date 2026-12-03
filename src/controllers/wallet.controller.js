const Marketer = require('../models/marketer.model');
const MarketerTransaction = require('../models/marketerTransaction.model');
const Ad = require('../models/ad.model');
const logger = require('../utils/logger');
const AdEngine = require('../utils/adEngine');
const webhookBus = require('../utils/webhookBus');

/**
 * POST /api/v1/wallet/topup
 * Body: { marketer_id, amount, payment_method }
 * Self-service top-up: increments budgets, creates transaction, reactivates
 * ads that were auto-paused due to zero budget.
 */
exports.topup = async (req, res, next) => {
  try {
    const { marketer_id, amount, payment_method } = req.body;

    if (!marketer_id) {
      return res.status(400).json({ status: false, error: 'marketer_id is required' });
    }
    if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) {
      return res.status(400).json({ status: false, error: 'amount must be a positive number' });
    }
    if (!payment_method) {
      return res.status(400).json({ status: false, error: 'payment_method is required' });
    }

    // Verify the requesting marketer can only top up their own wallet
    if (req.user.role === 'marketer' && req.user.user_id !== marketer_id) {
      return res.status(403).json({ status: false, error: 'Forbidden: you may only top up your own wallet' });
    }

    const marketer = await Marketer.findById(marketer_id);
    if (!marketer) {
      return res.status(404).json({ status: false, error: 'Marketer not found' });
    }

    const parsedAmount = Number(amount);
    const previous_budget = marketer.remaining_budget;
    const wasZero = previous_budget === 0;

    marketer.remaining_budget += parsedAmount;
    marketer.total_budget += parsedAmount;
    await marketer.save();

    const transaction = await MarketerTransaction.create({
      marketer_id: marketer._id,
      type: 'topup',
      amount: parsedAmount,
      previous_budget,
      new_budget: marketer.remaining_budget,
      payment_method,
    });

    // Reactivate paused ads if wallet went from 0 to > 0
    let reactivatedCount = 0;
    if (wasZero && marketer.remaining_budget > 0) {
      const result = await Ad.updateMany(
        { marketer_id: marketer._id, status: 'paused' },
        { $set: { status: 'active' } }
      );
      reactivatedCount = result.modifiedCount || 0;
      if (reactivatedCount > 0) {
        AdEngine.invalidateCache();
        logger.info(`WalletController.topup - Reactivated ${reactivatedCount} paused ad(s) for marketer ${marketer_id}`);
      }
    }

    logger.info(`WalletController.topup - Marketer ${marketer_id} topped up ${parsedAmount} via ${payment_method}. New balance: ${marketer.remaining_budget}`);

    // Emit wallet.funded webhook event
    webhookBus.publish(webhookBus.EVENTS.WALLET_FUNDED, {
      marketer_id: marketer._id,
      amount: parsedAmount,
      previous_budget,
      new_budget: marketer.remaining_budget,
      payment_method,
      reactivated_ads: reactivatedCount,
      timestamp: new Date().toISOString(),
    });

    res.json({
      status: true,
      message: 'Top-up successful',
      marketer: {
        _id: marketer._id,
        name: marketer.name,
        total_budget: marketer.total_budget,
        remaining_budget: marketer.remaining_budget,
      },
      transaction,
      reactivated_ads: reactivatedCount,
    });
  } catch (err) {
    logger.error(`WalletController.topup - ${err.message}`);
    next(err);
  }
};

/**
 * GET /api/v1/wallet/transactions?marketer_id=&page=&limit=&type=
 * Returns transaction history for a marketer, sorted newest first.
 */
exports.getTransactions = async (req, res, next) => {
  try {
    const { marketer_id, type, page = 1, limit = 50 } = req.query;

    if (!marketer_id) {
      return res.status(400).json({ status: false, error: 'marketer_id is required' });
    }

    // Marketers may only query their own transactions
    if (req.user.role === 'marketer' && req.user.user_id !== marketer_id) {
      return res.status(403).json({ status: false, error: 'Forbidden: you may only view your own transactions' });
    }

    const filter = { marketer_id };
    if (type && ['topup', 'deduction'].includes(type)) {
      filter.type = type;
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [transactions, total] = await Promise.all([
      MarketerTransaction.find(filter)
        .sort({ created_at: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      MarketerTransaction.countDocuments(filter),
    ]);

    res.json({
      status: true,
      transactions,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit)),
      },
    });
  } catch (err) {
    logger.error(`WalletController.getTransactions - ${err.message}`);
    next(err);
  }
};

/**
 * GET /api/v1/wallet/balance?marketer_id=
 * Returns current budget balances for a marketer.
 */
exports.getBalance = async (req, res, next) => {
  try {
    const { marketer_id } = req.query;

    if (!marketer_id) {
      return res.status(400).json({ status: false, error: 'marketer_id is required' });
    }

    // Marketers may only query their own balance
    if (req.user.role === 'marketer' && req.user.user_id !== marketer_id) {
      return res.status(403).json({ status: false, error: 'Forbidden: you may only view your own balance' });
    }

    const marketer = await Marketer.findById(marketer_id)
      .select('_id name total_budget remaining_budget status')
      .lean();

    if (!marketer) {
      return res.status(404).json({ status: false, error: 'Marketer not found' });
    }

    res.json({
      status: true,
      balance: {
        marketer_id: marketer._id,
        name: marketer.name,
        total_budget: marketer.total_budget,
        remaining_budget: marketer.remaining_budget,
        status: marketer.status,
      },
    });
  } catch (err) {
    logger.error(`WalletController.getBalance - ${err.message}`);
    next(err);
  }
};
