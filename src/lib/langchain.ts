'use server';

import { ai } from '@/ai/genkit';
import { findSimilarRecipes, type RecipeEmbeddingMatch } from '@/lib/vector-store';
import type { LangChainContextInput, RagRecipe } from '@/lib/types';

type LangChainDiagnostics = {
  queryVariantsTried: string[];
  initialMatchCount: number;
  fallbackUsed: boolean;
  fallbackQuery?: string;
  fallbackMatchCount?: number;
  totalUniqueRecipes: number;
  customContextCount?: number;
  customContextHits?: Array<{ label: string; score: number }>;
  originalQuestion: string;
  rewrittenQuestion?: string;
  rewriteNotes?: string;
  rewriteApplied?: boolean;
};

const MAX_CUSTOM_CONTEXTS = 5;
const PROMPT_REWRITE_MODEL = 'googleai/gemini-pro-latest';

type LangChainOptions = {
  customContexts?: LangChainContextInput[];
};

function extractJsonObject(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }

  try {
    return JSON.parse(trimmed);
  } catch (error) {
    const match = trimmed.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch (parseError) {
        return null;
      }
    }
    return null;
  }
}

function toRagRecipe(match: RecipeEmbeddingMatch, index: number): RagRecipe | null {
  try {
    const parsed = JSON.parse(match.content) as RagRecipe & { id?: string };
    return {
      id: match.recipe_id ?? parsed.id ?? `lang-${index}`,
      name: parsed.name,
      description: parsed.description,
      instructions: parsed.instructions,
      ingredients: parsed.ingredients?.map((ingredient) => ({
        name: ingredient.name,
        measure: ingredient.measure ?? '',
      })) ?? [],
      imageUrl: parsed.imageUrl,
      category: parsed.category,
      area: parsed.area,
      tags: parsed.tags,
      source: parsed.source,
    };
  } catch (error) {
    console.warn('LangChain: failed to parse embedding payload', error);
    return null;
  }
}

function dedupeRecipes(recipes: Array<RagRecipe | null>): RagRecipe[] {
  const registry = new Map<string, RagRecipe>();
  for (const recipe of recipes) {
    if (!recipe) {
      continue;
    }
    const id = recipe.id ?? recipe.name;
    if (!registry.has(id)) {
      registry.set(id, recipe);
    }
  }
  return Array.from(registry.values());
}

function buildFallbackQueries(question: string): string[] {
  const normalized = question.trim();
  const variants = new Set<string>();

  const addVariant = (value?: string | null) => {
    const candidate = value?.trim();
    if (!candidate || candidate.length < 3) {
      return;
    }
    if (candidate.toLowerCase() === normalized.toLowerCase()) {
      return;
    }
    variants.add(candidate);
  };

  const withoutTrailingPunctuation = normalized.replace(/[?!.,]+$/g, '').trim();
  addVariant(withoutTrailingPunctuation);

  if (normalized.includes('?')) {
    addVariant(normalized.split('?')[0]);
  }

  const ingredientMatch = normalized.match(/\b(?:with|using)\s+(.+)/i);
  if (ingredientMatch?.[1]) {
    const cleaned = ingredientMatch[1]
      .replace(/\b(recipe|recipes|ideas?)\b/gi, '')
      .replace(/[?!.,]+$/g, '')
      .trim();
    addVariant(cleaned);
  }

  normalized.split(',').forEach((segment) => addVariant(segment));

  return Array.from(variants);
}

function createDiagnostics(initialQuery: string, originalQuestion: string): LangChainDiagnostics {
  return {
    queryVariantsTried: [initialQuery],
    initialMatchCount: 0,
    fallbackUsed: false,
    totalUniqueRecipes: 0,
    originalQuestion,
  };
}

function tokenizeQuestion(question: string): string[] {
  return question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 3);
}

function scoreCustomContext(content: string, keywords: string[]): number {
  if (!content || keywords.length === 0) {
    return 0;
  }

  const normalized = content.toLowerCase();
  let score = 0;
  for (const keyword of keywords) {
    if (normalized.includes(keyword)) {
      score += 1;
    }
  }
  return score;
}

function buildCustomRecipe(item: LangChainContextInput, index: number): RagRecipe {
  const fallbackLabel = `Uploaded context ${index + 1}`;
  const truncatedContent = item.content.length > 1200 ? `${item.content.slice(0, 1200)}…` : item.content;
  return {
    id: `custom-${index}`,
    name: item.label || fallbackLabel,
    description:
      item.sourceType === 'url'
        ? `Referenced from ${item.url ?? 'an external link'}.`
        : 'User-supplied notes.',
    instructions: truncatedContent,
    ingredients: [],
    source: item.sourceType === 'url' ? 'Uploaded Link' : 'Uploaded Notes',
    imageUrl: '/food.png',
  };
}

async function rewriteLangChainQuestion(
  originalQuestion: string,
  contexts: LangChainContextInput[]
): Promise<{ question: string; notes?: string } | null> {
  const trimmed = originalQuestion.trim();
  if (trimmed.length < 12) {
    return null;
  }

  try {
    const contextSummary = contexts
      .slice(0, 3)
      .map((context, index) => {
        const label = context.label || `Context ${index + 1}`;
        const origin = context.sourceType === 'url' && context.url ? ` (link: ${context.url})` : '';
        const snippet = context.content.length > 120 ? `${context.content.slice(0, 120)}…` : context.content;
        return `${label}${origin}: ${snippet}`;
      })
      .join('\n');

    const prompt = `You are optimizing user prompts for recipe retrieval. Rewrite the question to surface crucial ingredients, cuisines, and constraints while staying under 200 characters. Only rewrite if it improves retrieval; otherwise keep it unchanged. Respond strictly in JSON with keys "question" and optional "notes".

Original question: ${trimmed}

Context snippets:
${contextSummary || 'None provided.'}`;

    const { text } = await ai.generate({
      model: PROMPT_REWRITE_MODEL,
      prompt,
    });

    if (!text) {
      return null;
    }

    const parsed = extractJsonObject(text);
    if (!parsed || typeof parsed !== 'object') {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const candidate = typeof record.question === 'string' ? record.question.trim() : '';
    if (!candidate || candidate.toLowerCase() === trimmed.toLowerCase()) {
      return null;
    }

    return {
      question: candidate.slice(0, 200),
      notes: typeof record.notes === 'string' ? record.notes.trim().slice(0, 200) : undefined,
    };
  } catch (error) {
    console.warn('LangChain: failed to rewrite question', error);
    return null;
  }
}

export async function runLangChainChef(question: string, options: LangChainOptions = {}): Promise<{
  answer: string;
  recipes: RagRecipe[];
  meta?: LangChainDiagnostics;
}> {
  const trimmed = question.trim();
  const sanitizedContexts = (options.customContexts ?? [])
    .filter((entry) => entry.content && entry.content.trim().length > 0)
    .slice(0, MAX_CUSTOM_CONTEXTS)
    .map((entry) => ({
      ...entry,
      label: entry.label?.trim() ?? '',
      content: entry.content.trim(),
      url: entry.url?.trim(),
    }));

  if (!trimmed) {
    const diagnostics = createDiagnostics(trimmed, trimmed);
    diagnostics.customContextCount = sanitizedContexts.length;
    return {
      answer: 'Please share a question so I can help.',
      recipes: sanitizedContexts.map((context, index) => buildCustomRecipe(context, index)),
      meta: diagnostics,
    };
  }

  const rewriteResult = await rewriteLangChainQuestion(trimmed, sanitizedContexts);
  const retrievalQuery = rewriteResult?.question?.trim() || trimmed;
  const diagnostics = createDiagnostics(retrievalQuery, trimmed);
  diagnostics.customContextCount = sanitizedContexts.length;

  if (rewriteResult) {
    diagnostics.rewriteApplied = true;
    diagnostics.rewrittenQuestion = rewriteResult.question;
    diagnostics.rewriteNotes = rewriteResult.notes;
  }

  let matches = await findSimilarRecipes(retrievalQuery, { matchCount: 4, matchThreshold: 0.6 });
  diagnostics.initialMatchCount = matches.length;

  if (matches.length === 0) {
    const fallbackQueries = buildFallbackQueries(retrievalQuery);
    if (retrievalQuery.toLowerCase() !== trimmed.toLowerCase()) {
      buildFallbackQueries(trimmed).forEach((variant) => {
        if (!fallbackQueries.includes(variant)) {
          fallbackQueries.push(variant);
        }
      });
      if (!fallbackQueries.includes(trimmed)) {
        fallbackQueries.push(trimmed);
      }
    }
    for (const variant of fallbackQueries) {
      diagnostics.queryVariantsTried.push(variant);
      const fallbackMatches = await findSimilarRecipes(variant, { matchCount: 5, matchThreshold: 0.45 });
      if (fallbackMatches.length > 0) {
        matches = fallbackMatches;
        diagnostics.fallbackUsed = true;
        diagnostics.fallbackQuery = variant;
        diagnostics.fallbackMatchCount = fallbackMatches.length;
        break;
      }
    }
  }

  const recipes = dedupeRecipes(matches.map((match, index) => toRagRecipe(match, index)));
  diagnostics.totalUniqueRecipes = recipes.length;

  const keywords = tokenizeQuestion(trimmed);
  const customHits = sanitizedContexts
    .map((context, index) => ({ context, index, score: scoreCustomContext(context.content, keywords) }))
    .sort((a, b) => b.score - a.score);

  diagnostics.customContextHits = customHits
    .filter((hit) => hit.score > 0)
    .slice(0, 5)
    .map((hit) => ({ label: hit.context.label || `Context ${hit.index + 1}`, score: hit.score }));

  const customRecipes = sanitizedContexts.map((context, index) => buildCustomRecipe(context, index));

  if (recipes.length === 0 && customRecipes.length === 0) {
    return {
      answer: "I couldn't find matching recipes in the LangChain workflow.",
      recipes: [],
      meta: diagnostics,
    };
  }

  if (recipes.length === 0 && customRecipes.length > 0) {
    const highlighted = customHits.filter((hit) => hit.score > 0).slice(0, 3);
    const hasHighlights = highlighted.length > 0;
    const sections = [
      "I couldn't find matches in the global recipe library, so I'm focusing on your uploaded context.",
    ];

    if (hasHighlights) {
      const summaryLines = highlighted.map((hit) => {
        const label = hit.context.label || `Context ${hit.index + 1}`;
        const origin = hit.context.sourceType === 'url' && hit.context.url ? ` (${hit.context.url})` : '';
        return `• ${label}${origin}`;
      });
      sections.push(['Key points I noticed:', ...summaryLines].join('\n'));
    }

    sections.push('Let me know if you need a deeper summary of these uploads.');

    return {
      answer: sections.join('\n\n'),
      recipes: customRecipes,
      meta: diagnostics,
    };
  }

  const primary = recipes[0];
  const secondary = recipes.slice(1);

  const answerSections: string[] = [];

  if (diagnostics.fallbackUsed) {
    if (diagnostics.fallbackQuery && diagnostics.fallbackQuery.toLowerCase() !== trimmed.toLowerCase()) {
      answerSections.push(
        `I couldn't find an exact match for "${trimmed}", so I broadened the search around "${diagnostics.fallbackQuery}".`
      );
    } else {
      answerSections.push('I widened the search to get you the closest available recipes.');
    }
  }

  answerSections.push(`Here is the top match for "${trimmed}": ${primary.name}.`);

  if (primary.ingredients.length > 0) {
    const keyIngredients = primary.ingredients
      .slice(0, 5)
      .map((ingredient) => `${ingredient.measure} ${ingredient.name}`.trim());
    answerSections.push(`Key ingredients: ${keyIngredients.join(', ')}.`);
  }

  const instructionPreview = primary.instructions
    .split('\n')
    .map((step) => step.trim())
    .filter(Boolean)
    .slice(0, 3);
  if (instructionPreview.length > 0) {
    answerSections.push(`Start cooking: ${instructionPreview.join(' ')}${primary.instructions.length > 300 ? '…' : ''}`);
  }

  if (secondary.length > 0) {
    const also = secondary.map((recipe) => recipe.name).join(', ');
    answerSections.push(`Other matches worth exploring: ${also}.`);
  }

  if (customHits.some((hit) => hit.score > 0)) {
    const highlighted = customHits.filter((hit) => hit.score > 0).slice(0, 3);
    const summaryLines = highlighted.map((hit) => {
      const label = hit.context.label || `Context ${hit.index + 1}`;
      const origin = hit.context.sourceType === 'url' && hit.context.url ? ` (${hit.context.url})` : '';
      return `• ${label}${origin}`;
    });
    answerSections.push(['From your uploaded context I noted:', ...summaryLines].join('\n'));
  }

  if (customHits.every((hit) => hit.score === 0) && customRecipes.length > 0) {
    answerSections.push(
      'I added your uploaded context below. Ask follow-up questions if you need help interpreting it.'
    );
  }

  answerSections.push('Let me know if you want full instructions for any of these.');

  return {
    answer: answerSections.join('\n\n'),
    recipes: [...recipes, ...customRecipes],
    meta: diagnostics,
  };
}
