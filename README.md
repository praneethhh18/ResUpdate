# ResAI – Smart Recipe Assistant Powered by LangChain, RAG, and Gemini

ResAI demonstrates how modern GenAI tooling can deliver reliable cooking guidance. The project combines LangChain prompt orchestration, a Supabase-backed Retrieval Augmented Generation (RAG) layer, and Google Gemini to transform free-form questions into actionable recipes.

## Highlights
- **LangChain query rewriting** with diagnostic output so it is clear how user context influences prompts.
- **Supabase RAG retriever** storing embeddings and metadata, with a MealDB fallback to guarantee suggestions.
- **Gemini synthesis** that blends retrieved facts with natural, chef-style instructions.
- **Firebase authentication removed** to simplify the stack; Supabase now hosts recipe data, embeddings, and storage needs.
- **Two focused UIs**: Explore AI for quick answers and LangChain Lab for inspecting how the orchestration behaves.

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

## Future enhancements
- Expand the recipe knowledge base with custom ingestion scripts to rely less on public fallbacks.
- Add conversation memory so multi-turn chats can reference earlier answers.
- Track Gemini token usage to monitor costs over time.

ResAI provides a practical example of how GenAI, LangChain, and RAG can be combined to deliver useful, explainable experiences in a consumer-facing setting.

# ResAI – Interview-Ready Smart Recipe Assistant

ResAI is a showcase project built to explain, step by step, how LangChain orchestration, Retrieval Augmented Generation (RAG), and Google Gemini work together to produce trustworthy cooking guidance. Everything in this repo was tuned for a live interview or demo where you need to narrate both the architecture and the trade-offs we solved.

## What we built
- **LangChain question rewriting & diagnostics** – Users can add custom context and see how the prompt is rewritten before it hits the model.
- **Supabase-backed RAG** – Recipe embeddings live in Supabase; we query them via `match_recipes` and fall back to TheMealDB when vectors miss.
- **Smart AI synthesis with Gemini** – Gemini (`gemini-pro-latest`) crafts the final answer, citing whether it relied on embeddings or fallback data.
- **Firebase auth removed, Supabase storage added** – We trimmed Firebase Auth to simplify the stack and now use Supabase for data + vector storage while keeping lightweight Firebase utilities.
- **UI for storytelling** – Explore AI for quick answers, LangChain Lab for observing rewrites, fallback usage, and diagnostics in real time.

## LangChain flow (query rewriting & context orchestration)
Everything LangChain-related lives in `src/lib/langchain.ts`. The goal is to reshape messy, human prompts into structured inputs that the rest of the stack can act on.

```
User Prompt
	|
	v
LangChain Manager
	|
	|-- adds custom context (dietary rules, user notes)
	|-- rewrites query with Gemini (rewriteLangChainQuestion)
	|-- logs diagnostics for UI
	v
Cleaned prompt + metadata
```

**Key talking points**
- Rewriting reduces noise (e.g., “btw I hate garlic” → structured filter).
- Diagnostics show the interviewer how the original, rewritten, and context-enriched prompts differ.
- LangChain doesn’t answer directly; it simply prepares the intent for retrieval.

## RAG flow (grounding with Supabase + fallback)
The retrieval logic is in `src/ai/flows/rag-flow.ts`. It first hits our own embeddings, then gracefully falls back to TheMealDB so the demo never returns a blank card.

```
Cleaned prompt
	|
	v
Supabase `match_recipes`
	|
	|-- if matches found -> format context documents
	|-- if miss -> try MealDB search & ingredient lookup
	v
Grounded recipe snippets (vector or fallback)
```

**Key talking points**
- Supabase stores embeddings + metadata; we removed Firebase Auth to avoid double maintenance and leaned on Supabase service keys server-side.
- Fallback flow: search terms → ingredient filter → fetch detailed recipe cards.
- Metadata flags (e.g., `source: mealdb`) tell the UI and logs where the answer came from.

## Smart AI response (LangChain + RAG + Gemini together)
Once the prompt is rewritten and the recipes are retrieved, Gemini synthesizes an answer that feels like a helpful chef. This is the moment to explain how all three layers combine.

```
				 ┌──────────────┐
				 │ LangChain UI │
				 └──────┬───────┘
						  │ rewritten prompt
						  v
			  ┌─────────────────────┐
			  │ RAG Retriever (Supabase + MealDB) │
			  └────────────┬────────┘
								│ grounded snippets
								v
				 ┌────────────────────┐
				 │ Gemini smart-chef  │
				 └──────────┬─────────┘
								│ final narrative
								v
				 React UI (Explore AI)
```

**How to frame it live**
- “LangChain captures the intent, RAG supplies the facts, Gemini tells the story.”
- Mention that diagnostics in the UI show whether the answer was embedding-based or fallback, which proves reliability.
- Explain the benefit of removing Firebase Auth: fewer moving parts during demos, while Supabase gives us database + vector search + service roles in one place.

## How the pieces work in the app
- **Explore AI page (`src/app/page.tsx`)** – Asks the combined Smart AI pipeline for an answer and surfaces metadata.
- **LangChain Lab (`src/app/langchain/page.tsx`)** – Lets you tweak custom context, observe prompt rewrites, and inspect RAG diagnostics like similarity scores and fallback usage.
- **Fallback fetcher** – MealDB integration lives inside the RAG flow so it triggers only when embeddings fail.

## Tech stack quick reference
- **Frontend:** Next.js 14, React Server Components, Tailwind, shadcn/ui.
- **AI:** Google Gemini via Genkit, LangChain custom orchestration.
- **Data:** Supabase Postgres + vector store, TheMealDB API fallback, Firebase for ancillary utilities (auth removed).

## Running the project
```bash
pnpm install
pnpm dev
```

Environment variables (see `.env.example`):
- `GOOGLE_GENAI_API_KEY` for Gemini.
- `NEXT_PUBLIC_FIREBASE_*` for Firebase client config (still required on the web side).
- `FIREBASE_SERVICE_ACCOUNT_JSON` for server-side utilities.
- `SUPABASE_URL` + `SUPABASE_SERVICE_KEY` for embeddings and storage.

## Demo script for interviews
1. Open **Explore AI**, ask “chicken tikka masala,” and point to the metadata showing whether it came from embeddings or fallback.
2. Switch to **LangChain Lab**, add custom instructions like “Make it nut-free,” then show the before/after rewrite and the updated RAG diagnostics.
3. Highlight Supabase tables to prove we manage our own embeddings and that Firebase Auth is gone.
4. Wrap up by reiterating the Smart AI story: intent handling (LangChain), factual recall (RAG), narrative synthesis (Gemini).

## Next improvements (talking points)
- Ingest more proprietary recipes into Supabase to reduce reliance on MealDB.
- Add chat-style memory so LangChain can respect previous turns.
- Track Gemini token spend for ops visibility.

Use this README as your speaking guide—the flow, diagrams, and notes map directly to the questions interviewers usually ask about GenAI projects.

