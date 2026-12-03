/**
 * Seeds a single "house ad" — the platform's own fallback inventory.
 *
 * The ad engine always tries to serve something (paid -> cooled -> HOUSE -> any).
 * Without a house ad, an empty marketplace makes link generation fail with 503.
 * House ads are never charged (is_house bypasses budget + frequency caps).
 *
 * Run:  node createHouseAd.js
 */
require('dotenv').config();
const mongoose = require('mongoose');
const Ad = require('./src/models/ad.model.js');
const Marketer = require('./src/models/marketer.model.js');

// A stable, public sample MP4 (the watch player uses a native <video> mp4 source).
const HOUSE_VIDEO_URL =
  'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoyrides.mp4';

async function run() {
  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) throw new Error('MONGO_URI is missing in .env file');

  await mongoose.connect(mongoUri);
  console.log('✅ Connected to Database');

  const existing = await Ad.findOne({ is_house: true });
  if (existing) {
    console.log(`⚠️  A house ad already exists (id: ${existing._id}, status: ${existing.status}).`);
    if (existing.status !== 'active') {
      existing.status = 'active';
      await existing.save();
      console.log('   → Reactivated it (status set to active).');
    }
    return;
  }

  // Attribute the house ad to any existing marketer (required field; never charged).
  const marketer = await Marketer.findOne();
  if (!marketer) {
    throw new Error('No marketer found to attribute the house ad to. Create a marketer first.');
  }

  const houseAd = await Ad.create({
    marketer_id: marketer._id,
    campaign_name: 'House Ad — Platform Fallback',
    title: 'Discover AdRewards',
    description: 'Watch and earn — a sample reward experience.',
    reward_description: '+ 50 GOLD',
    cost_per_view: 0,
    cost_per_click: 0,
    budget_allocation: null,
    remaining_budget: null,
    video_file_path: HOUSE_VIDEO_URL,
    cta_text: 'Learn more',
    cta_link: 'https://adrewards.app',
    billing_model: 'cpv',
    is_house: true,
    priority: 1, // low priority: only used when no paid ad is eligible
    rate_tier: 'normal',
    campaign_type: 'video_ads',
    status: 'active',
  });

  console.log(`🏠 House ad created (id: ${houseAd._id}). Link generation will now always succeed.`);
}

run()
  .catch((err) => console.error('❌ Error seeding house ad:', err.message))
  .finally(() => mongoose.disconnect());
