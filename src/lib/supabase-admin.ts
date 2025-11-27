import { createClient } from '@supabase/supabase-js';

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServiceKey = process.env.SUPABASE_SERVICE_KEY;

if (!supabaseUrl || !supabaseUrl.trim()) {
  throw new Error('SUPABASE_URL is not set. Add it to your environment configuration.');
}

if (!supabaseServiceKey || !supabaseServiceKey.trim()) {
  throw new Error('SUPABASE_SERVICE_KEY is not set. Add it to your environment configuration.');
}

export const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
  auth: {
    persistSession: false,
  },
});

export const SUPABASE_RECIPE_BUCKET = process.env.SUPABASE_RECIPE_BUCKET?.trim() || 'recipe-images';
