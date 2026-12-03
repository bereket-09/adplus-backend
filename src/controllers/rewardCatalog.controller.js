const RewardCatalog = require('../models/rewardCatalog.model');
const logger = require('../utils/logger');

// ---- Seed defaults if the catalog is empty ----
const DEFAULT_REWARDS = [
  {
    name: 'Gold Coins – Small',
    description: 'A small batch of in-app gold coins',
    type: 'gold',
    value: 50,
    unit: 'GOLD',
    display_label: '+50 GOLD',
    icon: 'coins',
    active: true
  },
  {
    name: 'Gold Coins – Large',
    description: 'A generous batch of in-app gold coins',
    type: 'gold',
    value: 200,
    unit: 'GOLD',
    display_label: '+200 GOLD',
    icon: 'coins',
    active: true
  },
  {
    name: 'Mobile Data – 100MB',
    description: '100 MB of mobile data',
    type: 'data',
    value: 100,
    unit: 'MB',
    display_label: '+100MB Data',
    icon: 'wifi',
    active: true
  },
  {
    name: 'Airtime – 5 ETB',
    description: '5 ETB airtime credit',
    type: 'airtime',
    value: 5,
    unit: 'ETB',
    display_label: '+5 ETB Airtime',
    icon: 'phone',
    active: true
  }
];

async function seedIfEmpty() {
  try {
    const count = await RewardCatalog.countDocuments();
    if (count === 0) {
      await RewardCatalog.insertMany(DEFAULT_REWARDS);
      logger.info('RewardCatalog seeded with default entries');
    }
  } catch (err) {
    logger.warn(`RewardCatalog seed failed: ${err.message}`);
  }
}

/**
 * PUBLIC: List active catalog entries
 * GET /api/v1/reward-catalog
 */
exports.listPublic = async (req, res, next) => {
  try {
    await seedIfEmpty();
    const entries = await RewardCatalog.find({ active: true })
      .sort({ type: 1, value: 1 })
      .lean();
    res.json({ status: true, entries });
  } catch (err) {
    logger.error(`RewardCatalogController.listPublic - ${err.message}`);
    next(err);
  }
};

/**
 * ADMIN: List all catalog entries (active + inactive) with pagination
 * GET /api/v1/reward-catalog/admin
 */
exports.listAdmin = async (req, res, next) => {
  try {
    const { page = 1, limit = 50, type, active, search } = req.query;
    const filter = {};

    if (type) filter.type = type;
    if (active !== undefined) filter.active = active === 'true';
    if (search) filter.name = { $regex: search, $options: 'i' };

    const skip = (parseInt(page) - 1) * parseInt(limit);

    const [entries, total] = await Promise.all([
      RewardCatalog.find(filter)
        .sort({ created_at: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      RewardCatalog.countDocuments(filter)
    ]);

    res.json({
      status: true,
      entries,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total,
        pages: Math.ceil(total / parseInt(limit))
      }
    });
  } catch (err) {
    logger.error(`RewardCatalogController.listAdmin - ${err.message}`);
    next(err);
  }
};

/**
 * ADMIN: Create a catalog entry
 * POST /api/v1/reward-catalog
 */
exports.create = async (req, res, next) => {
  try {
    const { name, description, type, value, unit, display_label, icon, active } = req.body;

    if (!name) return res.status(400).json({ status: false, error: 'name is required' });
    if (!type) return res.status(400).json({ status: false, error: 'type is required' });
    if (value === undefined || value === null) {
      return res.status(400).json({ status: false, error: 'value is required' });
    }

    const entry = await RewardCatalog.create({
      name,
      description: description || '',
      type,
      value: Number(value),
      unit: unit || '',
      display_label: display_label || '',
      icon: icon || '',
      active: active !== undefined ? Boolean(active) : true
    });

    logger.info(`RewardCatalog created: ${name} (${type})`);
    res.json({ status: true, entry });
  } catch (err) {
    logger.error(`RewardCatalogController.create - ${err.message}`);
    next(err);
  }
};

/**
 * ADMIN: Get a single catalog entry
 * GET /api/v1/reward-catalog/:id
 */
exports.get = async (req, res, next) => {
  try {
    const entry = await RewardCatalog.findById(req.params.id).lean();
    if (!entry) return res.status(404).json({ status: false, error: 'Reward catalog entry not found' });
    res.json({ status: true, entry });
  } catch (err) {
    logger.error(`RewardCatalogController.get - ${err.message}`);
    next(err);
  }
};

/**
 * ADMIN: Update a catalog entry
 * PUT /api/v1/reward-catalog/:id
 */
exports.update = async (req, res, next) => {
  try {
    const { name, description, type, value, unit, display_label, icon, active } = req.body;

    const entry = await RewardCatalog.findById(req.params.id);
    if (!entry) return res.status(404).json({ status: false, error: 'Reward catalog entry not found' });

    if (name !== undefined) entry.name = name;
    if (description !== undefined) entry.description = description;
    if (type !== undefined) entry.type = type;
    if (value !== undefined) entry.value = Number(value);
    if (unit !== undefined) entry.unit = unit;
    if (display_label !== undefined) entry.display_label = display_label;
    if (icon !== undefined) entry.icon = icon;
    if (active !== undefined) entry.active = Boolean(active);
    entry.updated_at = new Date();

    await entry.save();

    logger.info(`RewardCatalog updated: ${entry._id} (${entry.name})`);
    res.json({ status: true, entry });
  } catch (err) {
    logger.error(`RewardCatalogController.update - ${err.message}`);
    next(err);
  }
};

/**
 * ADMIN: Toggle active status
 * PATCH /api/v1/reward-catalog/:id/toggle
 */
exports.toggleActive = async (req, res, next) => {
  try {
    const entry = await RewardCatalog.findById(req.params.id);
    if (!entry) return res.status(404).json({ status: false, error: 'Reward catalog entry not found' });

    entry.active = !entry.active;
    entry.updated_at = new Date();
    await entry.save();

    logger.info(`RewardCatalog toggled: ${entry._id} active=${entry.active}`);
    res.json({ status: true, entry });
  } catch (err) {
    logger.error(`RewardCatalogController.toggleActive - ${err.message}`);
    next(err);
  }
};

/**
 * ADMIN: Delete a catalog entry (hard delete)
 * DELETE /api/v1/reward-catalog/:id
 */
exports.remove = async (req, res, next) => {
  try {
    const entry = await RewardCatalog.findByIdAndDelete(req.params.id);
    if (!entry) return res.status(404).json({ status: false, error: 'Reward catalog entry not found' });

    logger.info(`RewardCatalog deleted: ${entry._id} (${entry.name})`);
    res.json({ status: true, deleted: true });
  } catch (err) {
    logger.error(`RewardCatalogController.remove - ${err.message}`);
    next(err);
  }
};
