const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
const supabaseKey = process.env.SUPABASE_KEY || 'placeholder-key';

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_KEY) {
  console.warn("Supabase environment variables are missing! Using mock/placeholder values for local dev.");
}

const supabase = createClient(supabaseUrl, supabaseKey);

module.exports = supabase;
