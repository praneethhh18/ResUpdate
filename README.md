# ResAI – Smart Recipe Assistant Prototype Powered by LangChain, RAG, and Gemini

ResAI demonstrates how modern GenAI tooling can deliver reliable cooking guidance. The project combines LangChain prompt orchestration, a Supabase-backed Retrieval Augmented Generation (RAG) layer, and Google Gemini to transform free-form questions into actionable recipes.

## Highlights
- **LangChain query rewriting** with diagnostic output so it is clear how user context influences prompts.
- **Supabase RAG retriever** storing embeddings and metadata, with a MealDB fallback to guarantee suggestions.
- **Gemini synthesis** that blends retrieved facts with natural, chef-style instructions.
- **Firebase authentication removed** to simplify the stack; Supabase now hosts recipe data, embeddings, and storage needs.
- **Two focused UIs**: Explore AI for quick answers and LangChain Lab for inspecting how the orchestration behaves.

![ResAI architecture overview](public/readme/info.png)

## LangChain pipeline
LangChain lives in `src/lib/langchain.ts`. Its responsibility is to normalise the incoming question before any retrieval occurs.

```
User Prompt
	|
	v
LangChain Manager
	|
	|-- merge custom context (dietary rules, preferences)
	|-- rewrite question with Gemini (rewriteLangChainQuestion)
	|-- emit diagnostics for the UI
	v
Structured prompt + metadata
```

This stage removes conversational noise, applies optional context supplied from the LangChain Lab UI, and prepares a clean query plus metadata for downstream components.

## RAG pipeline
Retrieval happens inside `src/ai/flows/rag-flow.ts`. It searches the Supabase vector store and gracefully falls back to public data when necessary.

```
Structured prompt
	|
	v
Supabase `match_recipes`
	|
	|-- matches -> format recipe documents
	|-- no matches -> MealDB name/ingredient lookup
	v
Grounded recipe snippets
```

Supabase stores embeddings and related metadata, replacing the previous Firebase-centric approach. When embeddings miss, the code queries TheMealDB by search term, then refines by ingredient to recover detailed recipes. Each result carries metadata (e.g., `source: mealdb`) so the UI can explain where the answer originated.

## Combined “Smart AI” flow
Once the prompt is rewritten and the context is gathered, Gemini produces the final response presented in the app.

```
				 ┌──────────────┐
				 │ LangChain UI │
				 └──────┬───────┘
						  │ cleaned prompt
						  v
			  ┌─────────────────────┐
			  │ RAG Retriever        │
			  │ (Supabase + MealDB) │
			  └────────────┬────────┘
								│ grounded snippets
								v
				 ┌────────────────────┐
				 │ Gemini smart-chef  │
				 └──────────┬─────────┘
								│ narrative answer
								v
				 React UI (Explore AI)
```

This flow delivers answers that balance creativity and accuracy: LangChain shapes intent, RAG supplies facts, and Gemini produces a clear, friendly recipe recommendation.

## Application overview
- `src/app/page.tsx` (Explore AI) requests the combined pipeline and displays provenance details for each answer.
- `src/app/langchain/page.tsx` (LangChain Lab) exposes controls for adding custom context and shows the diagnostics emitted by the rewrite + retrieval stages.
- `src/ai/flows/rag-flow.ts` contains the fallback logic and metadata annotations used across the UI.

## Supabase Database
- Converted recipe csv file to `supabase-ready-recipes.json` which holds the recipe entries in the structure expected for loading into Supabase.
- **RAG with Supabase:** It send the cleaned question to Supabase’s match_recipes function. Supabase looks up the closest recipe embeddings and returns the most relevant snippets. If it can’t find anything, we fall back to TheMealDB so the user still gets results.
- **LangChain with Supabase:** LangChain rewrites the user’s question (and merges any custom context), then hands that structured query to the Supabase retriever. So LangChain shapes the search terms; Supabase actually performs the vector lookup that powers the RAG step.
- **NOTE**: Supabase currently holds only a small recipe set, so the vector search may not always find strong matches. As a result, RAG sometimes falls back to MealDB or produces limited answers.

**To improve this:**
- Ingest more proprietary or curated recipe data into Supabase so embeddings cover popular and diverse dishes.
- Refresh and re-generate embeddings whenever new content is added to maintain strong recall and retrieval accuracy.
- When users submit recipes through the “Share recipe” flow, those entries get stored in Supabase. Once you run the embedding job on the new records, the vector store grows and future RAG searches have more material to match against—so recommendations improve over time.


## Technology stack
- **Frontend:** Next.js 14, React Server Components, Tailwind CSS, shadcn/ui.
- **AI:** Google Gemini via Genkit, LangChain custom orchestration.
- **Data:** Supabase Postgres + vector store for embeddings; TheMealDB API as secondary source; Firebase kept only for supportive utilities (authentication removed).

## Getting started
```bash
pnpm install
pnpm dev
```

Create a `.env` based on `.env.example` and provide values for:
- `GOOGLE_GENAI_API_KEY`
- `NEXT_PUBLIC_FIREBASE_*`
- `FIREBASE_SERVICE_ACCOUNT_JSON`
- `SUPABASE_URL` and `SUPABASE_SERVICE_KEY`

## How the updates changed the project
- **LangChain enhancements:** prompt rewriting, context injection, and diagnostics tightened the feedback loop between the UI and the orchestration layer.
- **RAG reliability:** Supabase now stores embeddings; the MealDB fallback ensures common dishes like “chicken tikka masala” always return a result.
- **Stack simplification:** removing Firebase Auth reduced duplication—Supabase handles storage, vector search, and server-side access.
- **Observability:** both Explore AI and LangChain Lab surface metadata (similarity scores, source flags, fallback usage) so behaviour is explainable.
 

## Next improvements
- Ingest more proprietary recipes into Supabase to reduce reliance on MealDB. (as per now Supabase has very less recipe data so it may fail with some names; to make it more smart, we have to keep on updating more data to the DB)
- Add chat-style memory so LangChain can respect previous turns.
- Track Gemini token spend for ops visibility.
- To improve the RAG and LangChain, we will enhance document chunking, optimize prompt templates, and refine the retrieval flow to deliver more accurate, context-aware, and structured responses.


