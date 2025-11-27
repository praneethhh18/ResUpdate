'use server';

import { supabaseAdmin as supabase } from './supabase-admin';

export type RecipeEmbeddingMatch = {
   recipe_id: string;
   similarity: number;
   content: string;
};

type MatchOptions = {
   matchCount?: number;
   matchThreshold?: number;
};

const GOOGLE_EMBED_ENDPOINT =
   process.env.GOOGLE_EMBED_BASE_URL?.trim() ??
   'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent';

const GOOGLE_API_KEY =
   process.env.GOOGLE_API_KEY?.trim() ??
   process.env.GOOGLE_GENAI_API_KEY?.trim() ??
   process.env.GOOGLEAI_API_KEY?.trim() ??
   process.env.GENAI_API_KEY?.trim() ??
   null;

async function fetchEmbeddingVector(text: string): Promise<number[] | null> {
   if (!GOOGLE_API_KEY) {
      console.warn('[embeddings] GOOGLE_API_KEY is not configured; skipping embedding request.');
      return null;
   }

   try {
      const response = await fetch(`${GOOGLE_EMBED_ENDPOINT}?key=${GOOGLE_API_KEY}`, {
         method: 'POST',
         headers: {
            'Content-Type': 'application/json',
         },
         body: JSON.stringify({
            content: {
               parts: [{ text }],
            },
         }),
      });

      if (!response.ok) {
         const errorPayload = await response.text();
         console.error(
            '[embeddings] Request failed',
            response.status,
            response.statusText,
            errorPayload
         );
         return null;
      }

      const payload = (await response.json()) as {
         embedding?: { values?: number[] };
         embeddings?: Array<{ values?: number[] }>;
      };

      const vector = payload.embedding?.values ?? payload.embeddings?.[0]?.values ?? null;

      if (!vector || vector.length === 0) {
         console.warn('[embeddings] Provider returned an empty vector; skipping.');
         return null;
      }

      return vector;
   } catch (error) {
      console.error('[embeddings] Unexpected error requesting embedding', error);
      return null;
   }
}

/**
 * Generate an embedding for the supplied recipe payload and upsert it into Supabase.
 */
export async function upsertRecipeEmbedding(recipeId: string, contentJson: string): Promise<void> {
   if (!recipeId) {
      throw new Error('upsertRecipeEmbedding requires a recipeId.');
   }

   if (!contentJson) {
      throw new Error('upsertRecipeEmbedding requires a non-empty content payload.');
   }

   const vector = await fetchEmbeddingVector(contentJson);

   if (!vector || vector.length === 0) {
      console.warn(
         `[embeddings] Skipping recipe_embeddings upsert for ${recipeId} because no embedding vector was generated.`
      );
      return;
   }

   const { error } = await supabase
      .from('recipe_embeddings')
      .upsert({
         recipe_id: recipeId,
         content: contentJson,
         embedding: vector,
      });

   if (error) {
      throw new Error(`Failed to upsert recipe embedding: ${error.message}`);
   }
}

/**
 * Embed the user query and retrieve matching recipes from Supabase.
 */
export async function findSimilarRecipes(
   query: string,
   { matchCount = 3, matchThreshold = 0.7 }: MatchOptions = {}
): Promise<RecipeEmbeddingMatch[]> {
   if (!query.trim()) {
      return [];
   }

   const vector = await fetchEmbeddingVector(query);

   if (!vector || vector.length === 0) {
      console.warn('[embeddings] Query embedding missing; returning empty similarity matches.');
      return [];
   }

   const { data, error } = await supabase.rpc('match_recipes', {
      query_embedding: vector,
      match_count: matchCount,
      match_threshold: matchThreshold,
   });

   if (error) {
      throw new Error(`Failed to search recipe embeddings: ${error.message}`);
   }

   return (data as RecipeEmbeddingMatch[] | null) ?? [];
}
