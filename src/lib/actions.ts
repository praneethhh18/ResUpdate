'use server';

import { generateRecipesWithGemini } from '@/ai/flows/generate-recipes-with-gemini';
import { generateSearchSuggestion } from '@/ai/flows/generate-search-suggestion-flow';
import { askRecipeExpertWithRAG } from '@/ai/flows/rag-flow';
import {
    MealDBRecipe,
    MealDBRecipeResponse,
    Recipe,
    RecipeSummary,
    Ingredient,
    GeminiRecipeOutput,
    GeminiRecipeListOutput,
    UserRecipe,
    RagResponse,
    RagRecipe,
    SmartChefResult,
    SmartChefStrategy,
    LangChainContextInput,
} from '@/lib/types';
import { supabaseAdmin, SUPABASE_RECIPE_BUCKET } from '@/lib/supabase-admin';
import { upsertRecipeEmbedding } from '@/lib/vector-store';
import { runLangChainChef } from '@/lib/langchain';
import { v4 as uuidv4 } from 'uuid';

const MEALDB_API_BASE_URL = 'https://www.themealdb.com/api/json/v1/1';
const GEMINI_TIMEOUT_MS = 4_500;
const GEMINI_FALLBACK_TIMEOUT_MS = 12_000;
const GEMINI_FAILURE_COOLDOWN_MS = 60_000;
const GEMINI_THROTTLE_INTERVAL_MS = 10_000;
const GEMINI_CACHE_TTL_MS = 5 * 60_000;

let geminiRecipeCooldownUntil = 0;
let lastGeminiInvocationAt = 0;
const geminiSearchCache = new Map<string, { timestamp: number; response: GeminiRecipeListOutput }>();

type SmartChefEventOrigin = 'langchain' | 'smart-chef';
type SmartChefEventType = 'no_results' | 'fallback_triggered';

interface SmartChefEventPayload {
    origin: SmartChefEventOrigin;
    eventType: SmartChefEventType;
    question: string;
    strategy?: SmartChefStrategy;
    attempts?: SmartChefStrategy[];
    notes?: string[];
    metadata?: Record<string, unknown>;
}

async function logSmartChefEvent(event: SmartChefEventPayload): Promise<void> {
    const question = event.question.trim();
    if (!question) {
        return;
    }

    try {
        await supabaseAdmin.from('smart_chef_event_log').insert({
            origin: event.origin,
            event_type: event.eventType,
            question,
            strategy: event.strategy ?? null,
            attempts: event.attempts ?? null,
            notes: event.notes ?? null,
            metadata: event.metadata ?? null,
            created_at: new Date().toISOString(),
        });
    } catch (error) {
        console.error('Failed to log Smart Chef event:', error);
    }
}

function normalizeMealDBRecipe(meal: MealDBRecipe): Recipe {
    const ingredients: Ingredient[] = [];
    for (let i = 1; i <= 20; i++) {
        const ingredient = meal[`strIngredient${i}` as keyof MealDBRecipe] as string;
        const measure = meal[`strMeasure${i}` as keyof MealDBRecipe] as string;
        if (ingredient && ingredient.trim() !== '') {
            ingredients.push({ name: ingredient, measure: measure || '' });
        }
    }

    const tags = meal.strTags ? meal.strTags.split(',').map((tag) => tag.trim()) : [];

    return {
        id: meal.idMeal,
        name: meal.strMeal,
        category: meal.strCategory,
        area: meal.strArea,
        instructions: meal.strInstructions,
        imageUrl: meal.strMealThumb,
        tags,
        youtubeUrl: meal.strYoutube,
        ingredients,
        source: 'TheMealDB',
    };
}

function normalizeGeminiRecipe(geminiRecipe: GeminiRecipeOutput): Recipe {
    const slug = geminiRecipe.strMeal.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const id = `gemini-${slug}`;
    const tags = geminiRecipe.strTags
        ? geminiRecipe.strTags.split(',').map((tag) => tag.trim()).filter(Boolean)
        : [];

    return {
        id,
        name: geminiRecipe.strMeal,
        instructions: geminiRecipe.strInstructions,
        ingredients: geminiRecipe.ingredients,
        source: 'Gemini',
        imageUrl: '/food.png',
        category: geminiRecipe.strCategory ?? 'AI Creation',
        area: geminiRecipe.strArea ?? 'Unknown',
        tags,
    };
}

function recipeToRagRecipe(recipe: Recipe): RagRecipe {
    return {
        id: recipe.id,
        name: recipe.name,
        description: recipe.description,
        instructions: recipe.instructions,
        ingredients: recipe.ingredients ?? [],
        imageUrl: recipe.imageUrl,
        category: recipe.category,
        area: recipe.area,
        tags: recipe.tags,
        source: recipe.source,
    };
}

function toStringOrUndefined(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function toStringOrEmpty(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function normalizeIngredients(value: unknown): Ingredient[] {
    if (!Array.isArray(value)) {
        return [];
    }

    return value
        .map((item) => {
            if (!item || typeof item !== 'object') {
                return null;
            }
            const record = item as Record<string, unknown>;
            const name = toStringOrEmpty(record.name);
            if (!name) {
                return null;
            }
            return {
                name,
                measure: toStringOrEmpty(record.measure),
            };
        })
        .filter((ingredient): ingredient is Ingredient => Boolean(ingredient));
}

function normalizeTags(value: unknown): string[] {
    if (Array.isArray(value)) {
        return value.filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0);
    }

    if (typeof value === 'string') {
        return value
            .split(',')
            .map((tag) => tag.trim())
            .filter(Boolean);
    }

    return [];
}

type SupabaseUserRecipeRow = {
    id: string;
    name: unknown;
    description?: unknown;
    image_url?: unknown;
    ingredients?: unknown;
    instructions: unknown;
    category?: unknown;
    area?: unknown;
    tags?: unknown;
    author_name?: unknown;
};

function normalizeUserRecipeRow(row: SupabaseUserRecipeRow): UserRecipe {
    return {
        id: row.id,
        name: toStringOrEmpty(row.name),
        description: toStringOrUndefined(row.description),
        imageUrl: toStringOrEmpty(row.image_url),
        ingredients: normalizeIngredients(row.ingredients),
        instructions: toStringOrEmpty(row.instructions),
        category: toStringOrUndefined(row.category),
        area: toStringOrUndefined(row.area),
        tags: normalizeTags(row.tags),
        authorName: toStringOrEmpty(row.author_name) || 'Guest chef',
        authorId: '',
        source: 'User',
    };
}

async function fetchFromMealDB(endpoint: string): Promise<MealDBRecipe[]> {
    try {
        const response = await fetch(`${MEALDB_API_BASE_URL}/${endpoint}`);
        if (!response.ok) {
            console.error(`MealDB API request failed with status ${response.status}`);
            return [];
        }
        const data: MealDBRecipeResponse = await response.json();
        return data.meals ?? [];
    } catch (error) {
        console.error('Error fetching from MealDB:', error);
        return [];
    }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<null>((resolve) => {
        timeoutHandle = setTimeout(() => resolve(null), timeoutMs);
    });

    try {
        const result = await Promise.race([promise, timeoutPromise]);
        if (result === null) {
            return null;
        }
        return result as T;
    } finally {
        if (timeoutHandle) {
            clearTimeout(timeoutHandle);
        }
    }
}

function extractRetryAfterMs(message: string): number | null {
    const match = message.match(/retry in\s+([\d.]+)s/i);
    if (!match) {
        return null;
    }
    const seconds = Number.parseFloat(match[1]);
    return Number.isFinite(seconds) ? Math.ceil(seconds * 1_000) : null;
}

export async function getTrendingRecipes(): Promise<Recipe[]> {
    try {
        const recipePromises = Array.from({ length: 8 }).map(() => fetchFromMealDB('random.php'));
        const recipeArrays = await Promise.all(recipePromises);
        const uniqueRecipes = new Map<string, Recipe>();

        recipeArrays.flat().forEach((meal) => {
            if (meal && !uniqueRecipes.has(meal.idMeal)) {
                uniqueRecipes.set(meal.idMeal, normalizeMealDBRecipe(meal));
            }
        });

        return Array.from(uniqueRecipes.values());
    } catch (error) {
        console.error('Failed to fetch trending recipes:', error);
        throw new Error('Could not load trending recipes. Please try again later.');
    }
}

export async function searchRecipes({
    query: searchQuery,
    mode,
}: {
    query: string;
    mode: 'dish' | 'ingredient';
}): Promise<{ recipes: (RecipeSummary | Recipe)[]; source: 'MealDB' | 'Gemini' | 'Combined' | 'User' }>
{
    const dedupeByName = (recipes: (RecipeSummary | Recipe)[]) => {
        const map = new Map<string, RecipeSummary | Recipe>();
        for (const recipe of recipes) {
            const key = recipe.name.toLowerCase();
            if (!map.has(key)) {
                map.set(key, recipe);
            }
        }
        return Array.from(map.values());
    };

    const sourcesUsed = new Set<'MealDB' | 'Gemini' | 'User'>();
    let userRecipes: (RecipeSummary | Recipe)[] = [];
    let mealDbRecipes: (RecipeSummary | Recipe)[] = [];
    let geminiRecipes: (RecipeSummary | Recipe)[] = [];

    let now = Date.now();
    const normalizedQuery = searchQuery.trim().toLowerCase();
    const geminiCacheKey = `${mode}:${normalizedQuery}`;
    const cachedGeminiEntry = geminiSearchCache.get(geminiCacheKey);
    const hasFreshCache = Boolean(cachedGeminiEntry && now - cachedGeminiEntry.timestamp <= GEMINI_CACHE_TTL_MS);

    let geminiInvocationStartedAt: number | null = null;
    let geminiPromise: Promise<GeminiRecipeListOutput> | null = null;

    if (!hasFreshCache) {
        if (now < geminiRecipeCooldownUntil) {
            console.warn(`Skipping Gemini call due to cooldown. Ready after ${new Date(geminiRecipeCooldownUntil).toISOString()}`);
        } else {
            const elapsedSinceLastCall = now - lastGeminiInvocationAt;
            if (elapsedSinceLastCall < GEMINI_THROTTLE_INTERVAL_MS) {
                const waitMs = GEMINI_THROTTLE_INTERVAL_MS - elapsedSinceLastCall;
                if (waitMs > 0) {
                    console.info(`Throttling Gemini recipe call by ${waitMs}ms to respect quota.`);
                    await new Promise((resolve) => setTimeout(resolve, waitMs));
                    now = Date.now();
                }
            }

            if (now >= geminiRecipeCooldownUntil) {
                geminiInvocationStartedAt = Date.now();
                lastGeminiInvocationAt = geminiInvocationStartedAt;
                geminiPromise = generateRecipesWithGemini({ query: searchQuery, mode });
            }
        }
    }

    try {
        const userRecipesPromise = (async (): Promise<UserRecipe[]> => {
            try {
                const { data, error } = await supabaseAdmin
                    .from('user_recipes')
                    .select('id, name, description, image_url, ingredients, instructions, category, area, tags, author_name')
                    .ilike('name', `%${searchQuery}%`)
                    .order('created_at', { ascending: false })
                    .limit(25);

                if (error) {
                    console.error('Failed to query user recipes from Supabase:', error);
                    return [];
                }

                if (!data) {
                    return [];
                }

                return data.map((row) => normalizeUserRecipeRow(row as SupabaseUserRecipeRow));
            } catch (error) {
                console.error('Unexpected Supabase error when querying user recipes:', error);
                return [];
            }
        })();

        const mealDbPromise = (async () => {
            if (mode === 'dish') {
                const mealDBResults = await fetchFromMealDB(`search.php?s=${searchQuery}`);
                return mealDBResults.map(normalizeMealDBRecipe);
            }
            const mealDBResults = await fetchFromMealDB(`filter.php?i=${searchQuery}`);
            return mealDBResults.map((result) => ({
                id: result.idMeal,
                name: result.strMeal,
                imageUrl: result.strMealThumb,
                source: 'TheMealDB' as const,
            }));
        })();

        const [userRecipeResults, mealDbResults] = await Promise.all([userRecipesPromise, mealDbPromise]);

        if (userRecipeResults.length > 0) {
            sourcesUsed.add('User');
            userRecipes = userRecipeResults;
        }

        if (mealDbResults.length > 0) {
            sourcesUsed.add('MealDB');
            mealDbRecipes = mealDbResults;
        }
    } catch (error) {
        console.error('Error during initial search (User/MealDB):', error);
    }

    let geminiResponse: GeminiRecipeListOutput | null = hasFreshCache && cachedGeminiEntry ? cachedGeminiEntry.response : null;
    let geminiTimedOut = false;

    if (geminiPromise) {
        try {
            geminiResponse = await withTimeout(geminiPromise, GEMINI_TIMEOUT_MS);
            if (geminiResponse === null) {
                geminiTimedOut = true;
                console.warn(`Gemini recipe generation timed out after ${GEMINI_TIMEOUT_MS}ms.`);
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (message.toLowerCase().includes('quota') || message.includes('429')) {
                const retryMs = extractRetryAfterMs(message) ?? GEMINI_FAILURE_COOLDOWN_MS;
                geminiRecipeCooldownUntil = Date.now() + retryMs;
                console.warn(`Gemini quota exceeded. Cooling down for ${retryMs}ms.`);
            }
            console.error('Failed to generate recipes with Gemini:', error);
            if (userRecipes.length === 0 && mealDbRecipes.length === 0) {
                return { recipes: [], source: 'MealDB' };
            }
        }
    }

    if (geminiTimedOut && geminiPromise && !hasFreshCache && userRecipes.length === 0 && mealDbRecipes.length === 0) {
        try {
            const extendedResponse = await withTimeout(geminiPromise, GEMINI_FALLBACK_TIMEOUT_MS);
            if (extendedResponse === null) {
                console.warn(`Gemini fallback attempt also timed out after additional ${GEMINI_FALLBACK_TIMEOUT_MS}ms.`);
            } else {
                geminiResponse = extendedResponse;
                geminiTimedOut = false;
            }
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            if (message.toLowerCase().includes('quota') || message.includes('429')) {
                const retryMs = extractRetryAfterMs(message) ?? GEMINI_FAILURE_COOLDOWN_MS;
                geminiRecipeCooldownUntil = Date.now() + retryMs;
                console.warn(`Gemini quota exceeded during fallback. Cooling down for ${retryMs}ms.`);
            }
            console.error('Failed to generate recipes with Gemini during fallback:', error);
        }
    }

    if (!hasFreshCache && geminiPromise && geminiResponse) {
        const timestamp = geminiInvocationStartedAt ?? Date.now();
        lastGeminiInvocationAt = timestamp;
        geminiSearchCache.set(geminiCacheKey, { timestamp, response: geminiResponse });
    }

    if (geminiResponse && geminiResponse.recipes && geminiResponse.recipes.length > 0) {
        const mappedGeminiRecipes = geminiResponse.recipes.map(normalizeGeminiRecipe);
        if (mappedGeminiRecipes.length > 0) {
            sourcesUsed.add('Gemini');
            geminiRecipes = mappedGeminiRecipes;
        }
    }

    const aggregated = dedupeByName([...geminiRecipes, ...userRecipes, ...mealDbRecipes]);

    if (aggregated.length === 0) {
        return { recipes: [], source: 'MealDB' };
    }

    let source: 'MealDB' | 'Gemini' | 'Combined' | 'User';
    if (sourcesUsed.size === 0) {
        source = 'MealDB';
    } else if (sourcesUsed.size === 1) {
        source = Array.from(sourcesUsed)[0];
    } else {
        source = 'Combined';
    }

    return { recipes: aggregated, source };
}

export async function getRecipeDetails(id: string, source: 'TheMealDB' | 'Gemini' | 'User'): Promise<Recipe | null> {
    if (source === 'Gemini' || source === 'User') {
        console.warn(`getRecipeDetails called for ${source} recipe. Client should already have data.`);
        return null;
    }

    try {
        const meals = await fetchFromMealDB(`lookup.php?i=${id}`);
        if (meals.length > 0) {
            return normalizeMealDBRecipe(meals[0]);
        }
        return null;
    } catch (error) {
        console.error(`Failed to fetch recipe details for id ${id}:`, error);
        throw new Error('Could not load recipe details.');
    }
}

export async function getSearchSuggestion(query: string): Promise<string> {
    try {
        const suggestion = await generateSearchSuggestion(query);
        return suggestion;
    } catch (error) {
        console.error('Failed to get search suggestion:', error);
        return '';
    }
}

export async function submitUserRecipe(formData: FormData): Promise<{ success: boolean; message: string }> {
    try {
        const recipePayload = {
            name: formData.get('name') as string,
            description: formData.get('description') as string,
            instructions: formData.get('instructions') as string,
            ingredients: JSON.parse(formData.get('ingredients') as string) as Ingredient[],
        };

        if (!recipePayload.name || !recipePayload.instructions) {
            throw new Error('Missing required recipe fields.');
        }

        const imageFile = formData.get('image') as File | null;
        if (!imageFile || imageFile.size === 0) {
            throw new Error('Image is required.');
        }

        const fileExtension = imageFile.name?.split('.').pop()?.toLowerCase() ?? 'jpg';
        const storagePath = `user-recipes/${uuidv4()}.${fileExtension}`;

        const imageBuffer = Buffer.from(await imageFile.arrayBuffer());
        const { error: uploadError } = await supabaseAdmin.storage
            .from(SUPABASE_RECIPE_BUCKET)
            .upload(storagePath, imageBuffer, {
                contentType: imageFile.type || 'image/jpeg',
                upsert: false,
            });

        if (uploadError) {
            throw new Error(`Failed to upload recipe image: ${uploadError.message}`);
        }

        const {
            data: { publicUrl },
        } = supabaseAdmin.storage.from(SUPABASE_RECIPE_BUCKET).getPublicUrl(storagePath);

        const recipeId = uuidv4();
        const authorName = (formData.get('authorName') as string | null) ?? undefined;

        const { error: insertError } = await supabaseAdmin.from('user_recipes').insert({
            id: recipeId,
            name: recipePayload.name,
            description: recipePayload.description,
            instructions: recipePayload.instructions,
            ingredients: recipePayload.ingredients,
            image_url: publicUrl,
            author_name: authorName ?? 'Guest chef',
            source: 'User',
        });

        if (insertError) {
            throw new Error(`Failed to save recipe: ${insertError.message}`);
        }

        const embeddingContent = JSON.stringify({
            name: recipePayload.name,
            description: recipePayload.description,
            ingredients: recipePayload.ingredients,
            instructions: recipePayload.instructions,
        });

        await upsertRecipeEmbedding(recipeId, embeddingContent);

        return { success: true, message: 'Recipe submitted successfully!' };
    } catch (error: unknown) {
        console.error('Error submitting user recipe:', error);
        const message = error instanceof Error ? error.message : 'Failed to submit recipe. Please try again.';
        return { success: false, message };
    }
}

export async function submitContactForm(
    email: string,
    message: string,
): Promise<{ success: boolean; message: string }>
{
    try {
        if (!email || !message) {
            throw new Error('Email and message are required.');
        }

        const { error } = await supabaseAdmin.from('contact_messages').insert({
            id: uuidv4(),
            email,
            message,
        });

        if (error) {
            throw new Error(`Failed to send message: ${error.message}`);
        }

        return { success: true, message: 'Message sent successfully!' };
    } catch (error: unknown) {
        console.error('Error submitting contact form:', error);
        const fallback = error instanceof Error ? error.message : 'Failed to send message. Please try again.';
        return { success: false, message: fallback };
    }
}

export async function askAI(question: string): Promise<string> {
    try {
        const trimmedQuestion = question.trim();
        if (!trimmedQuestion) {
            return 'Please ask a question about a recipe or ingredient.';
        }

        const response = await askRecipeExpertWithRAG({ question: trimmedQuestion });
        return response.answer;
    } catch (error) {
        console.error('Failed to ask AI:', error);
        return "I couldn't retrieve an answer right now. Please try again shortly.";
    }
}

export async function askAiWithRecipes(question: string): Promise<RagResponse> {
    try {
        const trimmedQuestion = question.trim();
        if (!trimmedQuestion) {
            return {
                answer: 'Please provide a question so I can help.',
                recipes: [],
            };
        }

        const response = await askRecipeExpertWithRAG({ question: trimmedQuestion });
        return normalizeRagResponse(response);
    } catch (error) {
        console.error('Failed to run RAG explore query:', error);
        return {
            answer: "I couldn't retrieve an answer right now. Please try again shortly.",
            recipes: [],
        };
    }
}

function normalizeRagResponse(response: { answer: string; recipes: RagRecipe[]; meta?: Record<string, unknown> }): RagResponse {
    const sanitizedRecipes = response.recipes.map((recipe) => ({
        ...recipe,
        ingredients: recipe.ingredients?.map((ingredient) => ({
            name: ingredient.name,
            measure: ingredient.measure ?? '',
        })) ?? [],
        source: recipe.source ?? 'User',
    }));

    return {
        answer: response.answer,
        recipes: sanitizedRecipes,
        meta: response.meta,
    };
}

type LangChainRequestOptions = {
    customContexts?: LangChainContextInput[];
};

export async function askWithLangChain(question: string, options: LangChainRequestOptions = {}): Promise<RagResponse> {
    try {
        const trimmedQuestion = question.trim();
        const sanitizedContexts: LangChainContextInput[] = (options.customContexts ?? [])
            .slice(0, 5)
            .map((context) => ({
                label: context.label?.trim().slice(0, 80) ?? '',
                content: context.content.trim().slice(0, 4000),
                sourceType: context.sourceType === 'url' ? 'url' : 'note',
                url: context.url?.trim().slice(0, 400) ?? undefined,
            }))
            .filter((context) => context.content.length > 0);

        const response = await runLangChainChef(question, { customContexts: sanitizedContexts });
        const normalized = normalizeRagResponse(response);

        const diagnostics = (response.meta ?? {}) as {
            fallbackUsed?: unknown;
            initialMatchCount?: unknown;
            totalUniqueRecipes?: unknown;
            customContextCount?: unknown;
            [key: string]: unknown;
        };
        const fallbackUsed = Boolean(diagnostics.fallbackUsed);
        const initialMatches =
            typeof diagnostics.initialMatchCount === 'number' ? diagnostics.initialMatchCount : undefined;
        const datasetMatches =
            typeof diagnostics.totalUniqueRecipes === 'number' ? diagnostics.totalUniqueRecipes : undefined;
        const customContextCount = sanitizedContexts.length;

        if (normalized.recipes.length === 0) {
            await logSmartChefEvent({
                origin: 'langchain',
                eventType: 'no_results',
                question: trimmedQuestion,
                strategy: 'langchain',
                metadata: diagnostics,
            });
        } else if (
            (datasetMatches === 0 && customContextCount > 0) ||
            fallbackUsed ||
            (initialMatches !== undefined && initialMatches === 0)
        ) {
            await logSmartChefEvent({
                origin: 'langchain',
                eventType: 'fallback_triggered',
                question: trimmedQuestion,
                strategy: 'langchain',
                metadata: {
                    ...diagnostics,
                    customContextCount,
                },
            });
        }

        return normalized;
    } catch (error) {
        console.error('Failed to run LangChain workflow:', error);
        return {
            answer: "I ran into an issue running the LangChain workflow. Please try again shortly.",
            recipes: [],
        };
    }
}

function analyzeSmartQuestion(question: string): {
    suggestedStrategy: SmartChefStrategy;
    rationale: string;
    signals: Record<string, string | number | boolean>;
} {
    const normalized = question.toLowerCase();
    const tokenCount = normalized.split(/\s+/).filter(Boolean).length;
    const containsComma = question.includes(',');
    const containsQuestionMark = question.includes('?');

    const explanationSignals = [
        normalized.includes('why'),
        normalized.includes('explain'),
        normalized.includes('step-by-step'),
        normalized.includes('teach'),
        normalized.includes('walk me through'),
        normalized.includes('break down'),
        normalized.includes('analyze'),
    ].some(Boolean);

    const creativeSignals = [
        normalized.includes('invent'),
        normalized.includes('create'),
        normalized.includes('new recipe'),
        normalized.includes('surprise'),
        normalized.includes('original'),
        normalized.includes('menu'),
        normalized.includes('plan a dinner'),
    ].some(Boolean);

    const ingredientSignals = [
        normalized.includes('with '),
        normalized.includes('using '),
        normalized.includes('ingredients'),
        containsComma,
    ].filter(Boolean).length >= 2;

    const longFormSignal = question.length >= 180 || tokenCount >= 28;

    let strategy: SmartChefStrategy = 'rag';
    const rationaleBits: string[] = [];

    if (explanationSignals || longFormSignal) {
        strategy = 'langchain';
        rationaleBits.push('Chose LangChain for structured reasoning.');
    } else if (creativeSignals) {
        strategy = 'generative';
        rationaleBits.push('Chose Gemini creative generation for novel ideas.');
    } else if (ingredientSignals) {
        strategy = 'rag';
        rationaleBits.push('Leveraging RAG for ingredient-focused retrieval.');
    } else {
        rationaleBits.push('Defaulting to RAG explore for grounded answers.');
    }

    return {
        suggestedStrategy: strategy,
        rationale: rationaleBits.join(' '),
        signals: {
            tokenCount,
            containsComma,
            containsQuestionMark,
            explanationSignals,
            creativeSignals,
            ingredientSignals,
            longFormSignal,
        },
    };
}

function deriveGeminiMode(question: string): 'dish' | 'ingredient' {
    if (question.includes(',') || /\b(with|using)\b/i.test(question)) {
        return 'ingredient';
    }
    return 'dish';
}

function buildGenerativeAnswer(recipes: RagRecipe[], question: string, mode: 'dish' | 'ingredient'): string {
    if (recipes.length === 0) {
        return "Gemini couldn't generate a confident recipe set. Let's try another approach.";
    }

    const descriptor = mode === 'ingredient' ? 'ingredient-driven' : 'dish-focused';
    const list = recipes
        .map((recipe, index) => `${index + 1}. ${recipe.name}${recipe.category ? ` · ${recipe.category}` : ''}`)
        .join('\n');

    return [
        `I asked Gemini to craft ${descriptor} ideas for "${question}".`,
        recipes.length > 1
            ? `Here are ${recipes.length} curated options:`
            : 'Here is a tailored option you can explore:',
        list,
        'Let me know which one you want to dive into next.',
    ]
        .filter(Boolean)
        .join('\n');
}

const STRATEGY_LABEL: Record<SmartChefStrategy, string> = {
    rag: 'RAG Explore',
    langchain: 'LangChain reasoning',
    generative: 'Gemini creative',
};

export async function askSmartChef(question: string): Promise<SmartChefResult> {
    const trimmedQuestion = question.trim();
    if (!trimmedQuestion) {
        return {
            strategy: 'rag',
            rationale: 'Prompt was empty so no strategy could run.',
            answer: 'Please share a question so I can help.',
            recipes: [],
            signals: {},
        };
    }

    const analysis = analyzeSmartQuestion(trimmedQuestion);
    let currentStrategy = analysis.suggestedStrategy;
    const rationale = analysis.rationale;
    const attempts: SmartChefStrategy[] = [];
    const fallbackNotes: string[] = [];
    const strategySummaries: Partial<Record<SmartChefStrategy, { recipes: number; meta?: Record<string, unknown> }>> = {};

    async function execute(strategy: SmartChefStrategy): Promise<RagResponse> {
        attempts.push(strategy);

        let result: RagResponse;

        if (strategy === 'langchain') {
            result = await askWithLangChain(trimmedQuestion);
        } else if (strategy === 'generative') {
            try {
                const mode = deriveGeminiMode(trimmedQuestion);
                const geminiResponse = await generateRecipesWithGemini({ query: trimmedQuestion, mode });
                const recipes = (geminiResponse.recipes ?? [])
                    .map(normalizeGeminiRecipe)
                    .map(recipeToRagRecipe);
                const answer = buildGenerativeAnswer(recipes, trimmedQuestion, mode);
                result = normalizeRagResponse({ answer, recipes });
            } catch (error) {
                console.error('Smart Chef Gemini generation failed:', error);
                result = {
                    answer: "I couldn't generate creative recipes right now. Let's try another approach shortly.",
                    recipes: [],
                };
            }
        } else {
            result = await askAiWithRecipes(trimmedQuestion);
        }

        strategySummaries[strategy] = {
            recipes: result.recipes.length,
            meta: result.meta,
        };

        return result;
    }

    let response = await execute(currentStrategy);

    if (response.recipes.length === 0) {
        const fallbackOrder: SmartChefStrategy[] = ['rag', 'langchain', 'generative'];
        for (const strategy of fallbackOrder) {
            if (strategy === currentStrategy || attempts.includes(strategy)) {
                continue;
            }

            fallbackNotes.push(`No recipes from ${STRATEGY_LABEL[currentStrategy]}. Trying ${STRATEGY_LABEL[strategy]}.`);
            const candidateResponse = await execute(strategy);

            if (candidateResponse.recipes.length > 0) {
                response = candidateResponse;
                currentStrategy = strategy;
                fallbackNotes.push(`${STRATEGY_LABEL[strategy]} surfaced usable recipes.`);
                break;
            }

            fallbackNotes.push(`${STRATEGY_LABEL[strategy]} did not return recipes.`);

            if (strategy === 'generative') {
                response = candidateResponse;
                currentStrategy = strategy;
                break;
            }
        }
    }

    if (response.recipes.length === 0 && currentStrategy !== 'generative' && !attempts.includes('generative')) {
        fallbackNotes.push('Still no grounded recipes. Switching to Gemini creative fallback.');
        currentStrategy = 'generative';
        response = await execute('generative');
    }

    const summaryEntries = Object.entries(strategySummaries) as Array<[
        SmartChefStrategy,
        { recipes: number; meta?: Record<string, unknown> }
    ]>;
    const zeroRecipeStrategies = summaryEntries
        .filter(([, summary]) => summary.recipes === 0)
        .map(([strategy]) => strategy);
    const finalRecipeCount = response.recipes.length;
    const shouldLogNoResults = finalRecipeCount === 0;
    const shouldLogFallback = !shouldLogNoResults && zeroRecipeStrategies.length > 0;

    if (shouldLogNoResults || shouldLogFallback) {
        const strategySummaryForLog: Record<string, unknown> = {};
        (['rag', 'langchain', 'generative'] as SmartChefStrategy[]).forEach((strategy) => {
            if (strategySummaries[strategy]) {
                strategySummaryForLog[strategy] = strategySummaries[strategy];
            }
        });

        await logSmartChefEvent({
            origin: 'smart-chef',
            eventType: shouldLogNoResults ? 'no_results' : 'fallback_triggered',
            question: trimmedQuestion,
            strategy: currentStrategy,
            attempts,
            notes: fallbackNotes,
            metadata: {
                signals: analysis.signals,
                currentStrategy,
                finalRecipeCount,
                zeroRecipeStrategies,
                strategySummaries: strategySummaryForLog,
            },
        });
    }

    return {
        strategy: currentStrategy,
        rationale: [rationale, ...fallbackNotes].join(' ').trim(),
        signals: analysis.signals,
        attempts,
        fallbackNotes,
        ...response,
    };
}
