import 'dotenv/config';
import { upsertRecipeEmbedding } from '../src/lib/vector-store';
import { supabaseAdmin } from '../src/lib/supabase-admin';

type RecipeRow = {
    id: string;
    name: string;
    description?: string | null;
    ingredients: unknown;
    instructions: string;
};

const BATCH_SIZE = Number.parseInt(process.argv[2] ?? '750', 10);

async function main() {
    let offset = 0;
    let totalProcessed = 0;
    let totalSucceeded = 0;

    console.time('backfill-embeddings');

    while (true) {
        const { data, error } = await supabaseAdmin
            .from('user_recipes')
            .select('id, name, description, ingredients, instructions')
            .order('id', { ascending: true })
            .range(offset, offset + BATCH_SIZE - 1);

        if (error) {
            throw new Error(`Failed to fetch user recipes from Supabase: ${error.message}`);
        }

        if (!data || data.length === 0) {
            break;
        }

        console.log(`Processing records ${offset + 1} to ${offset + data.length}...`);

        for (const record of data as RecipeRow[]) {
            const payload = JSON.stringify({
                name: record.name,
                description: record.description ?? '',
                ingredients: record.ingredients,
                instructions: record.instructions,
            });

            try {
                await upsertRecipeEmbedding(record.id, payload);
                totalSucceeded += 1;
            } catch (error) {
                console.error(`Failed to upsert embedding for recipe ${record.id}`, error);
            }

            totalProcessed += 1;

            // Brief delay helps avoid hammering the embedding API
            await new Promise((resolve) => setTimeout(resolve, 50));
        }

        offset += data.length;
    }

    console.timeEnd('backfill-embeddings');
    console.info(`Backfill complete. Successfully processed ${totalSucceeded} recipes out of ${totalProcessed}.`);
}

main().catch((error) => {
    console.error('Backfill failed', error);
    process.exit(1);
});
