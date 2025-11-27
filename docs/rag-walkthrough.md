# RAG Walkthrough

> The goal: turn a large recipe catalog into a retrieval-augmented experience that powers both free-form discovery and recipe-specific assistance.

## High-Level Flow

```
User prompt → Next.js server action (`askAiWithRecipes`) →
Supabase `recipe_embeddings` (pgvector) ← embedding query ← Google text-embedding-004
						↓
		  Matched recipes (JSON payloads)
						↓
Gemini `askRecipeExpertWithRAG` prompt → AI summary → UI (Explore page + recipe grid)
```

## Data Preparation Pipeline

1. **Normalize the source CSV**
	- `npm run recipes:convert -- ./path/to/13k-recipes.csv ./supabase-ready-recipes.json` cleans ingredient lists, deduplicates IDs, and emits a Supabase-friendly JSON payload.

2. **Import into Supabase**
	- `npm run recipes:import -- ./supabase-ready-recipes.json 500` uploads records in batches via the service-role client.
	- Stored columns: `id`, `name`, `description`, `instructions`, `ingredients`, optional `image_url`, `author_name`, `source`.

3. **Generate embeddings**
	- `npm run recipes:backfill -- 500` fetches `user_recipes` in pages, serializes each row, and calls `upsertRecipeEmbedding`.
	- `src/lib/vector-store.ts` handles Google `text-embedding-004` calls and writes `{ recipe_id, content, embedding }` to `recipe_embeddings`.
	- If the Google endpoint throws a 500, rerun the script; it will continue from the next batch.

## Runtime Architecture

- **Explore page (`/explore`)**
  1. The user submits a natural-language question.
  2. The page triggers `askAiWithRecipes` → `askRecipeExpertWithRAG`.
  3. `findSimilarRecipes` embeds the question and invokes the `match_recipes` RPC (pgvector) to retrieve the closest recipes.
  4. The flow prompts Gemini with the question plus the matched recipes and returns `{ answer, recipes }`.
  5. UI renders the AI summary and pushes the recipes through the existing `RecipeGrid`, so every result is a clickable card.

- **Recipe-specific chat (modal)**
  - The `Ask AI` button on each card calls `askAI`, which reuses the same RAG flow but only returns the summary string. Context label keeps conversations tied to the recipe the user selected.

## Improving Response Quality

- **Keep embeddings fresh**: any new recipe insert should call `upsertRecipeEmbedding`. For bulk updates rerun the backfill script until the log confirms every row was processed.
- **Enrich metadata**: the converter already includes category, cuisine, and tags when present. The more detailed the `content` JSON, the richer the retrieval context.
- **Monitor similarity threshold**: default is `0.65`. Lowering to `0.5` widens recall; raising it reduces off-topic matches. Adjust in `src/ai/flows/rag-flow.ts`.
- **Balance query phrasing**: encourage users to include ingredients + intent ("vegetarian tandoori dinner under 30 minutes") so embeddings have more signal.
- **Log user feedback**: a simple thumbs-up/down on explore results can feed back into manual curation or threshold tweaks.

## Troubleshooting Checklist

- **No recipes returned**: check `recipe_embeddings` for the relevant `recipe_id`. If missing, rerun the backfill.
- **Embedding errors**: confirm `.env` has `GOOGLE_API_KEY`. Script logs "Skipping recipe_embeddings upsert" if the vector was missing.
- **UI shows empty grid**: verify Supabase RPC `match_recipes` is present and the service-role key has access.
- **Slow responses**: reduce the number of recipes returned (`matchCount`) or add caching at the server-action layer.

With these pieces in place the RAG stack stays grounded in your Supabase dataset while still giving Gemini enough structured context to answer culinary questions naturally.
