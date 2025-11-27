import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { createClient } from '@supabase/supabase-js';

type ImportRecipe = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  ingredients: Array<{ name: string; measure: string }>;
  image_url: string | null;
  author_name: string;
  source: string;
};

const inputPath = path.resolve(process.argv[2] ?? './supabase-ready-recipes.json');

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
  console.error('❌ Missing SUPABASE_URL or SUPABASE_SERVICE_KEY environment variables.');
  process.exit(1);
}

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY, {
  auth: { persistSession: false },
});

function readRecipes(): ImportRecipe[] {
  if (!fs.existsSync(inputPath)) {
    console.error(`❌ Input file not found: ${inputPath}`);
    process.exit(1);
  }

  const rawData = fs.readFileSync(inputPath, 'utf-8');
  try {
    const parsed = JSON.parse(rawData) as ImportRecipe[];
    if (!Array.isArray(parsed)) {
      throw new Error('JSON root must be an array');
    }
    return parsed;
  } catch (error) {
    console.error('❌ Failed to parse JSON:', error);
    process.exit(1);
  }
}

async function importInChunks(recipes: ImportRecipe[]): Promise<void> {
  const chunkSize = Number.parseInt(process.argv[3] ?? '500', 10);
  let successCount = 0;

  for (let i = 0; i < recipes.length; i += chunkSize) {
    const chunk = recipes.slice(i, i + chunkSize);
    const rangeLabel = `${i + 1}-${i + chunk.length}`;
    console.log(`🚀 Uploading recipes ${rangeLabel}...`);

    const { error } = await supabase
      .from('user_recipes')
      .upsert(
        chunk.map((recipe) => ({
          id: recipe.id,
          name: recipe.name,
          description: recipe.description ?? '',
          instructions: recipe.instructions ?? '',
          ingredients: recipe.ingredients ?? [],
          image_url: recipe.image_url ?? null,
          author_name: recipe.author_name ?? 'Imported Dataset',
          source: recipe.source ?? 'Imported',
        })),
        { onConflict: 'id' }
      );

    if (error) {
      console.error(`❌ Error importing chunk ${rangeLabel}:`, error.message);
    } else {
      successCount += chunk.length;
      console.log(`✅ Successfully imported ${chunk.length} recipes`);
    }
  }

  console.log(`🎉 Import complete! Inserted ${successCount} recipes.`);
}

async function main(): Promise<void> {
  const recipes = readRecipes();
  if (recipes.length === 0) {
    console.warn('ℹ️ No recipes found in input file. Nothing to import.');
    return;
  }

  console.time('import-recipes');
  await importInChunks(recipes);
  console.timeEnd('import-recipes');
}

main().catch((error) => {
  console.error('❌ Import failed due to unexpected error:', error);
  process.exit(1);
});
