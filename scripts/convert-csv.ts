import fs from 'fs';
import path from 'path';
import csv from 'csv-parser';
import { v5 as uuidv5 } from 'uuid';

type IngredientRecord = {
  name: string;
  measure: string;
};

type OutputRecipe = {
  id: string;
  name: string;
  description: string;
  instructions: string;
  ingredients: IngredientRecord[];
  image_url: string | null;
  author_name: string;
  source: string;
  category?: string;
  area?: string;
  tags?: string[];
};

const FRACTION_PATTERN = /^[0-9\s\/.,+\-⅛⅓⅔¼½¾⅕⅙⅛⅜⅝⅞⅒⅓⅔⅕⅙⅛⅜⅝⅞⅟]+$/i;
const UUID_NAMESPACE = 'd44a6563-6e5b-4bbf-82cd-aba5f0d94751';

const inputPath = path.resolve(process.argv[2] ?? './13k-recipes.csv');
const outputPath = path.resolve(process.argv[3] ?? './supabase-ready-recipes.json');

const results: OutputRecipe[] = [];
let processed = 0;
let skipped = 0;
let ingredientParseWarnings = 0;

console.time('convert-csv');

fs.createReadStream(inputPath)
  .pipe(csv())
  .on('data', (row: Record<string, string>) => {
    processed += 1;

    const name = (row.Title ?? '').trim();
    const instructions = normalizeMultiline(row.Instructions ?? '');

    if (!name || !instructions) {
      skipped += 1;
      return;
    }

    const description = (row.Description ?? '').trim();
    const category = (row.Category ?? '').trim();
    const area = (row.Area ?? row.Cuisine ?? '').trim();
    const tags = parseTags(row.Tags ?? row.Keywords ?? '');
    const ingredients = buildIngredients(row.Cleaned_Ingredients ?? row.Ingredients ?? '');

    if (ingredients.length === 0) {
      skipped += 1;
      return;
    }

    const idSeed = `${name}|${row.Image_Name ?? ''}|${instructions.slice(0, 140)}`;
    const id = uuidv5(idSeed, UUID_NAMESPACE);

    results.push({
      id,
      name,
      description,
      instructions,
      ingredients,
      image_url: buildImageUrl(row.Image_Name),
      author_name: 'Imported Dataset',
      source: 'Imported',
      category: category || undefined,
      area: area || undefined,
      tags: tags.length > 0 ? tags : undefined,
    });
  })
  .on('error', (error) => {
    console.error('❌ Failed to process CSV:', error);
    process.exit(1);
  })
  .on('end', () => {
    fs.writeFileSync(outputPath, JSON.stringify(results, null, 2));
    console.timeEnd('convert-csv');
    console.log(`✅ Wrote ${results.length} recipes to ${outputPath}`);
    if (skipped > 0) {
      console.log(`⚠️ Skipped ${skipped} rows due to missing data.`);
    }
  });

function normalizeMultiline(value: string): string {
  return value.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function parseTags(value: string): string[] {
  if (!value) return [];
  return value
    .split(/[;,]/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function buildImageUrl(_imageName: string | undefined): string | null {
  return null;
}

function buildIngredients(rawValue: string): IngredientRecord[] {
  const entries = parseIngredientList(rawValue);
  return entries
    .map((entry) => toIngredientRecord(entry))
    .filter((ingredient): ingredient is IngredientRecord => Boolean(ingredient));
}

function parseIngredientList(rawValue: string): string[] {
  const trimmed = (rawValue ?? '').trim();
  if (!trimmed) {
    return [];
  }

  const candidate = trimmed.startsWith('[') ? trimmed : `[${trimmed}]`;

  try {
    const parsed = Function('"use strict"; return (' + candidate + ');')();
    if (Array.isArray(parsed)) {
      return parsed.map((value) => (typeof value === 'string' ? value : String(value)));
    }
  } catch (error) {
    if (ingredientParseWarnings < 3) {
      console.warn('⚠️ Failed to parse ingredient list via evaluator. Falling back to manual split.', error);
    } else if (ingredientParseWarnings === 3) {
      console.warn('⚠️ Additional ingredient parsing errors suppressed.');
    }
    ingredientParseWarnings += 1;
    return manualSplitIngredients(candidate);
  }

  return manualSplitIngredients(candidate);
}

function manualSplitIngredients(candidate: string): string[] {
  return candidate
    .slice(1, -1)
    .split(/['"]\s*,\s*['"]/)
    .map((value) => value.replace(/^["']|["']$/g, '').trim())
    .filter(Boolean);
}

function toIngredientRecord(raw: string): IngredientRecord | null {
  const cleaned = raw.replace(/^["'`\s]+|["'`\s]+$/g, '');
  if (!cleaned) {
    return null;
  }

  const match = cleaned.match(/^([^a-zA-Z]*)(.*)$/);
  if (match) {
    const possibleMeasure = match[1].trim();
    const remaining = match[2].trim();
    if (possibleMeasure && (FRACTION_PATTERN.test(possibleMeasure) || /^[a-zA-Z]+$/.test(possibleMeasure))) {
      return {
        measure: possibleMeasure,
        name: remaining || cleaned,
      };
    }
  }

  return {
    measure: '',
    name: cleaned,
  };
}
