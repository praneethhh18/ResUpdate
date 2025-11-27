'use server';

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { findSimilarRecipes, type RecipeEmbeddingMatch } from '@/lib/vector-store';
import type { RagRecipe } from '@/lib/types';

const IngredientSchema = z.object({
    name: z.string(),
    measure: z.string().optional().default(''),
});

const RAGRecipeSchema = z.object({
    id: z.string(),
    name: z.string(),
    description: z.string().optional(),
    instructions: z.string(),
    ingredients: z.array(IngredientSchema),
    imageUrl: z.string().optional(),
    category: z.string().optional(),
    area: z.string().optional(),
    tags: z.array(z.string()).optional(),
    source: z.string().optional(),
});

const RAGInputSchema = z.object({
    question: z.string(),
});

export const askRecipeExpertWithRAG = ai.defineFlow(
    {
        name: 'askRecipeExpertWithRAG',
        inputSchema: RAGInputSchema,
        outputSchema: z.object({
            answer: z.string(),
            recipes: z.array(RAGRecipeSchema),
        }),
    },
    async ({ question }) => {
        const matches = await findSimilarRecipes(question, {
            matchCount: 3,
            matchThreshold: 0.65,
        });

        let recipes = matches
            .map((match: RecipeEmbeddingMatch) => {
                try {
                    return JSON.parse(match.content) as {
                        id?: string;
                        name: string;
                        description?: string;
                        ingredients: Array<{ name: string; measure: string }>;
                        instructions: string;
                        imageUrl?: string;
                        category?: string;
                        area?: string;
                        tags?: string[];
                        source?: string;
                    };
                } catch (error) {
                    console.warn('Failed to parse recipe embedding content', error);
                    return null;
                }
            })
            .filter((value): value is {
                id?: string;
                name: string;
                description?: string;
                ingredients: Array<{ name: string; measure: string }>;
                instructions: string;
                imageUrl?: string;
                category?: string;
                area?: string;
                tags?: string[];
                source?: string;
            } => Boolean(value))
            .map((recipe, index) => ({
                id: matches[index]?.recipe_id ?? recipe.id ?? `rag-${index}`,
                name: recipe.name,
                description: recipe.description,
                instructions: recipe.instructions,
                ingredients: recipe.ingredients?.map((ingredient) => ({
                    name: ingredient.name,
                    measure: ingredient.measure ?? '',
                })) ?? [],
                imageUrl: recipe.imageUrl,
                category: recipe.category,
                area: recipe.area,
                tags: recipe.tags,
                source: recipe.source,
            }));

        const meta: Record<string, unknown> = {
            initialMatchCount: matches.length,
        };

        if (recipes.length === 0) {
            const fallbackRecipes = await fetchMealDbFallback(question);
            if (fallbackRecipes.length > 0) {
                recipes = fallbackRecipes;
                meta.fallbackSource = 'mealdb';
                meta.fallbackCount = fallbackRecipes.length;
            }
        }

        if (recipes.length === 0) {
            return {
                answer: "I couldn't find a relevant recipe in our database to answer that.",
                recipes: [],
                meta,
            };
        }

        const prompt = `
      You are a helpful culinary expert. Answer the user's question based ONLY on the following recipes from our database.
      If the provided recipes don't contain the answer, say "I couldn't find a relevant recipe in our database to answer that."

      **User Question:** "${question}"

      **Relevant Recipes:**
      ${recipes.map((r, i) => `
        Recipe ${i + 1}: ${r.name}
        Description: ${r.description}
        Ingredients: ${JSON.stringify(r.ingredients)}
        Instructions: ${r.instructions}
      `).join('\n\n')}
    `;

        const { text } = await ai.generate({
            model: 'googleai/gemini-pro-latest',
            prompt: prompt,
        });

        return {
            answer: text ?? '',
            recipes,
            meta,
        };
    }
);

async function fetchMealDbFallback(question: string): Promise<RagRecipe[]> {
    const candidates = buildMealDbQueries(question);
    for (const candidate of candidates) {
        const recipes = await fetchMealDbBySearch(candidate);
        if (recipes.length > 0) {
            return recipes;
        }
    }

    const ingredientCandidates = buildIngredientQueries(question);
    for (const ingredient of ingredientCandidates) {
        const recipes = await fetchMealDbByIngredient(ingredient);
        if (recipes.length > 0) {
            return recipes;
        }
    }

    return [];
}

function buildMealDbQueries(question: string): string[] {
    const normalized = question.trim();
    if (!normalized) {
        return [];
    }

    const variants = new Set<string>();
    const addVariant = (value?: string | null) => {
        const candidate = value?.trim();
        if (!candidate || candidate.length < 3) {
            return;
        }
        variants.add(candidate);
    };

    addVariant(normalized);
    addVariant(normalized.replace(/[?!.,]+$/g, ''));

    if (normalized.includes('?')) {
        addVariant(normalized.split('?')[0]);
    }

    normalized
        .split(',')
        .map((segment) => segment.trim())
        .forEach(addVariant);

    const firstThreeWords = normalized.split(/\s+/).slice(0, 3).join(' ');
    addVariant(firstThreeWords);

    return Array.from(variants);
}

function buildIngredientQueries(question: string): string[] {
    return question
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter((token) => token.length >= 4)
        .slice(0, 3);
}

async function fetchMealDbBySearch(query: string): Promise<RagRecipe[]> {
    try {
        const response = await fetch(`https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(query)}`);
        if (!response.ok) {
            return [];
        }
        const payload = (await response.json()) as { meals?: Array<Record<string, unknown>> | null };
        const meals = payload.meals ?? [];
        if (meals.length === 0) {
            return [];
        }
        return meals.slice(0, 3).map((meal, index) => normalizeMealDbRecord(meal, `mealdb-search-${index}`));
    } catch (error) {
        console.warn('MealDB search fallback failed', error);
        return [];
    }
}

async function fetchMealDbByIngredient(ingredient: string): Promise<RagRecipe[]> {
    try {
        const filterResponse = await fetch(
            `https://www.themealdb.com/api/json/v1/1/filter.php?i=${encodeURIComponent(ingredient)}`
        );
        if (!filterResponse.ok) {
            return [];
        }
        const filterPayload = (await filterResponse.json()) as { meals?: Array<Record<string, unknown>> | null };
        const filteredMeals = filterPayload.meals ?? [];
        if (filteredMeals.length === 0) {
            return [];
        }

        const detailIds = filteredMeals.slice(0, 3).map((meal, index) => {
            const id = typeof meal.idMeal === 'string' ? meal.idMeal : `mealdb-filter-${index}`;
            return id;
        });

        const detailedRecipes: RagRecipe[] = [];
        for (const mealId of detailIds) {
            const detail = await fetch(
                `https://www.themealdb.com/api/json/v1/1/lookup.php?i=${encodeURIComponent(mealId)}`
            );
            if (!detail.ok) {
                continue;
            }
            const detailPayload = (await detail.json()) as { meals?: Array<Record<string, unknown>> | null };
            const mealRecord = detailPayload.meals?.[0];
            if (mealRecord) {
                detailedRecipes.push(normalizeMealDbRecord(mealRecord, `mealdb-filter-${mealId}`));
            }
        }

        return detailedRecipes;
    } catch (error) {
        console.warn('MealDB ingredient fallback failed', error);
        return [];
    }
}

function normalizeMealDbRecord(record: Record<string, unknown>, fallbackId: string): RagRecipe {
    const id = typeof record.idMeal === 'string' ? record.idMeal : fallbackId;
    const name = typeof record.strMeal === 'string' ? record.strMeal : 'MealDB Recipe';
    const instructions = typeof record.strInstructions === 'string'
        ? record.strInstructions
        : 'Refer to the source recipe instructions.';
    const imageUrl = typeof record.strMealThumb === 'string' ? record.strMealThumb : undefined;
    const category = typeof record.strCategory === 'string' ? record.strCategory : undefined;
    const area = typeof record.strArea === 'string' ? record.strArea : undefined;
    const tags = typeof record.strTags === 'string'
        ? record.strTags.split(',').map((tag) => tag.trim()).filter(Boolean)
        : undefined;

    const ingredients: Array<{ name: string; measure: string }> = [];
    for (let i = 1; i <= 20; i++) {
        const nameKey = `strIngredient${i}`;
        const measureKey = `strMeasure${i}`;
        const rawName = typeof record[nameKey] === 'string' ? (record[nameKey] as string).trim() : '';
        const rawMeasure = typeof record[measureKey] === 'string' ? (record[measureKey] as string).trim() : '';
        if (!rawName) {
            continue;
        }
        ingredients.push({
            name: rawName,
            measure: rawMeasure,
        });
    }

    return {
        id,
        name,
        instructions,
        ingredients,
        imageUrl,
        category,
        area,
        tags,
        source: 'TheMealDB',
    };
}
