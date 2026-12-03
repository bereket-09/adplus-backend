const SystemConfig = require('../models/systemConfig.model');
const logger = require('../utils/logger');
const adEngine = require('../utils/adEngine');

const ENGINE_KEYS = [
  'engine.premium_share',
  'engine.freq_window_days',
  'engine.max_per_ad',
  'engine.cooldown_hours',
];

exports.getConfig = async (req, res, next) => {
    try {
        const configs = await SystemConfig.find({});
        res.json({ status: true, configs });
    } catch (err) {
        logger.error(`SystemConfigController.getConfig - Error: ${err.message}`);
        next(err);
    }
};

exports.updateConfig = async (req, res, next) => {
    try {
        const { key, value } = req.body;
        logger.info(`SystemConfigController.updateConfig - Updating ${key} to ${value}`);

        const config = await SystemConfig.findOneAndUpdate(
            { key },
            { value, updated_at: new Date() },
            { upsert: true, new: true }
        );

        res.json({ status: true, config });
    } catch (err) {
        logger.error(`SystemConfigController.updateConfig - Error: ${err.message}`);
        next(err);
    }
};

exports.getEngineSettings = async (req, res, next) => {
  try {
    const rows = await SystemConfig.find({ key: { $in: ENGINE_KEYS } }).lean();
    const settings = {};
    for (const row of rows) settings[row.key] = row.value;

    // Merge with live in-memory config for keys not yet persisted.
    const live = adEngine.getConfig();
    const result = {
      'engine.premium_share':    settings['engine.premium_share']    ?? live.PREMIUM_TRAFFIC_SHARE,
      'engine.freq_window_days': settings['engine.freq_window_days'] ?? live.FREQ_WINDOW_DAYS,
      'engine.max_per_ad':       settings['engine.max_per_ad']       ?? live.MAX_PER_AD_PER_WINDOW,
      'engine.cooldown_hours':   settings['engine.cooldown_hours']   ?? live.COOLDOWN_HOURS,
    };

    res.json({ status: true, settings: result, stats: adEngine.getStats() });
  } catch (err) {
    logger.error(`SystemConfigController.getEngineSettings - ${err.message}`);
    next(err);
  }
};

exports.updateEngineSettings = async (req, res, next) => {
  try {
    const { premium_share, freq_window_days, max_per_ad, cooldown_hours } = req.body;

    const updates = [];
    if (premium_share != null)      updates.push({ key: 'engine.premium_share',    value: parseFloat(premium_share) });
    if (freq_window_days != null)   updates.push({ key: 'engine.freq_window_days', value: parseInt(freq_window_days) });
    if (max_per_ad != null)         updates.push({ key: 'engine.max_per_ad',       value: parseInt(max_per_ad) });
    if (cooldown_hours != null)     updates.push({ key: 'engine.cooldown_hours',   value: parseFloat(cooldown_hours) });

    if (!updates.length) {
      return res.status(400).json({ status: false, error: 'No valid engine settings provided' });
    }

    // Validate numeric ranges.
    for (const u of updates) {
      if (isNaN(u.value) || u.value < 0) {
        return res.status(400).json({ status: false, error: `Invalid value for ${u.key}: must be a non-negative number` });
      }
    }
    const premiumUpdate = updates.find(u => u.key === 'engine.premium_share');
    if (premiumUpdate && premiumUpdate.value > 1) {
      return res.status(400).json({ status: false, error: 'engine.premium_share must be between 0 and 1 (e.g. 0.6 for 60%)' });
    }

    // Persist each key via upsert.
    await Promise.all(updates.map(u =>
      SystemConfig.findOneAndUpdate(
        { key: u.key },
        { value: u.value, updated_at: new Date() },
        { upsert: true, new: true }
      )
    ));

    // Apply live without restart.
    const configOverrides = {};
    for (const u of updates) {
      if (u.key === 'engine.premium_share')    configOverrides.PREMIUM_TRAFFIC_SHARE = u.value;
      if (u.key === 'engine.freq_window_days') configOverrides.FREQ_WINDOW_DAYS = u.value;
      if (u.key === 'engine.max_per_ad')       configOverrides.MAX_PER_AD_PER_WINDOW = u.value;
      if (u.key === 'engine.cooldown_hours')   configOverrides.COOLDOWN_HOURS = u.value;
    }
    adEngine.setConfig(configOverrides);

    logger.info(`SystemConfigController.updateEngineSettings - applied: ${JSON.stringify(configOverrides)}`);

    res.json({ status: true, settings: configOverrides, stats: adEngine.getStats() });
  } catch (err) {
    logger.error(`SystemConfigController.updateEngineSettings - ${err.message}`);
    next(err);
  }
};

exports.getMaintenanceStatus = async (req, res) => {
    try {
        const config = await SystemConfig.findOne({ key: 'maintenance_mode' });
        res.json({
            status: true,
            maintenance_mode: config ? config.value : (process.env.MAINTENANCE_MODE === 'true')
        });
    } catch (err) {
        res.status(500).json({ status: false, error: err.message });
    }
}
