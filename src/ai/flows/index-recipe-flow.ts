'use server';

import { ai } from '@/ai/genkit';
import { z } from 'zod';
import { upsertRecipeEmbedding } from '@/lib/vector-store';

const IndexRecipeInputSchema = z.object({
    recipeId: z.string(),
    text: z.string(),
});

export const indexRecipeFlow = ai.defineFlow(
    {
        name: 'indexRecipeFlow',
        inputSchema: IndexRecipeInputSchema,
        outputSchema: z.void(),
    },
    async ({ recipeId, text }) => {
        try {
            await upsertRecipeEmbedding(recipeId, JSON.stringify({ text }));

            console.log(`Successfully indexed recipe ${recipeId}`);
        } catch (error) {
            console.error(`Error indexing recipe ${recipeId}:`, error);
            throw error;
        }
    }
);
