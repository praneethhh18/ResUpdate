'use client';

import { useCallback, useMemo, useState, useTransition } from 'react';
import { askWithLangChain, askAI } from '@/lib/actions';
import { Recipe, RecipeSummary } from '@/lib/types';
import { RecipeGrid } from '@/components/app/recipe-grid';
import { RecipeDetailModal } from '@/components/app/recipe-detail-modal';
import { AiChatModal } from '@/components/app/ai-chat-modal';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import FireLoader from '@/components/app/FireLoader';
import { FeatureNav } from '@/components/app/feature-nav';

const MAX_CONTEXTS = 5;

type CustomContext = {
  id: string;
  label: string;
  content: string;
  sourceType: 'note' | 'url';
  url?: string;
};

type LangChainDiagnosticsSummary = {
  originalQuestion?: string;
  rewrittenQuestion?: string;
  rewriteNotes?: string;
  rewriteApplied: boolean;
  initialMatchCount?: number;
  totalUniqueRecipes?: number;
  fallbackUsed: boolean;
  fallbackQuery?: string;
  fallbackMatchCount?: number;
  queryVariantsTried: string[];
  customContextHits: Array<{ label: string; score?: number }>;
  customContextCount?: number;
  hasInsights: boolean;
};

function generateId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2, 10);
}

export default function LangChainLabPage() {
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [currentRecipeForAi, setCurrentRecipeForAi] = useState<Recipe | null>(null);
  const [isAiChatOpen, setIsAiChatOpen] = useState(false);
  const [contextLabel, setContextLabel] = useState<string | undefined>(undefined);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [customContexts, setCustomContexts] = useState<CustomContext[]>([]);
  const [contextLabelDraft, setContextLabelDraft] = useState('');
  const [contextUrlDraft, setContextUrlDraft] = useState('');
  const [contextContentDraft, setContextContentDraft] = useState('');
  const [contextSourceDraft, setContextSourceDraft] = useState<'note' | 'url'>('note');
  const [meta, setMeta] = useState<Record<string, unknown> | undefined>(undefined);
  const [isPending, startTransition] = useTransition();
  const { toast } = useToast();

  const contextLimitReached = customContexts.length >= MAX_CONTEXTS;

  const diagnostics = useMemo<LangChainDiagnosticsSummary | null>(() => {
    if (!meta) {
      return null;
    }

    const record = meta as Record<string, unknown>;
    const originalQuestion = typeof record.originalQuestion === 'string' ? record.originalQuestion : undefined;
    const rewrittenQuestion = typeof record.rewrittenQuestion === 'string' ? record.rewrittenQuestion : undefined;
    const rewriteNotes = typeof record.rewriteNotes === 'string' ? record.rewriteNotes : undefined;

    const queryVariantsRaw = Array.isArray(record.queryVariantsTried)
      ? (record.queryVariantsTried as unknown[]).map((value) => {
          if (typeof value === 'string') {
            return value;
          }
          if (typeof value === 'number') {
            return value.toString();
          }
          return '';
        })
      : [];
    const queryVariants = Array.from(new Set(queryVariantsRaw.filter(Boolean)));

    const customHitsRaw = Array.isArray(record.customContextHits) ? record.customContextHits : [];
    const customContextHits = customHitsRaw
      .map((entry) => {
        if (!entry || typeof entry !== 'object') {
          return null;
        }
        const payload = entry as Record<string, unknown>;
        const label = typeof payload.label === 'string' ? payload.label : undefined;
        if (!label) {
          return null;
        }
        let score: number | undefined;
        if (typeof payload.score === 'number') {
          score = payload.score;
        } else if (typeof payload.score === 'string') {
          const parsed = Number.parseFloat(payload.score);
          if (Number.isFinite(parsed)) {
            score = parsed;
          }
        }
        return { label, score };
      })
      .filter((entry): entry is { label: string; score?: number } => Boolean(entry));

    const initialMatchCount = typeof record.initialMatchCount === 'number' ? record.initialMatchCount : undefined;
    const totalUniqueRecipes = typeof record.totalUniqueRecipes === 'number' ? record.totalUniqueRecipes : undefined;
    const fallbackUsed = Boolean(record.fallbackUsed);
    const fallbackQuery = typeof record.fallbackQuery === 'string' ? record.fallbackQuery : undefined;
    const fallbackMatchCount = typeof record.fallbackMatchCount === 'number' ? record.fallbackMatchCount : undefined;
    const customContextCount = typeof record.customContextCount === 'number' ? record.customContextCount : undefined;
    const rewriteApplied =
      Boolean(record.rewriteApplied) ||
      (rewrittenQuestion && originalQuestion && rewrittenQuestion.toLowerCase() !== originalQuestion.toLowerCase());

    const hasMeaningfulQuestion = Boolean(originalQuestion && originalQuestion.trim().length > 0);
    const hasInsights =
      rewriteApplied ||
      fallbackUsed ||
      queryVariants.length > 1 ||
      customContextHits.length > 0 ||
      (hasMeaningfulQuestion && typeof initialMatchCount === 'number') ||
      (hasMeaningfulQuestion && typeof totalUniqueRecipes === 'number') ||
      (typeof customContextCount === 'number' && customContextCount > 0);

    if (!hasInsights) {
      return null;
    }

    return {
      originalQuestion,
      rewrittenQuestion,
      rewriteNotes,
      rewriteApplied,
      initialMatchCount,
      totalUniqueRecipes,
      fallbackUsed,
      fallbackQuery,
      fallbackMatchCount,
      queryVariantsTried: queryVariants,
      customContextHits,
      customContextCount,
      hasInsights,
    };
  }, [meta]);

  const handleAddCustomContext = useCallback(() => {
    const trimmedContent = contextContentDraft.trim();
    const trimmedUrl = contextUrlDraft.trim();
    const trimmedLabel = contextLabelDraft.trim();

    if (!trimmedContent) {
      toast({
        variant: 'destructive',
        title: 'Content required',
        description: 'Add some context text before attaching it to the request.',
      });
      return;
    }

    if (contextSourceDraft === 'url' && !trimmedUrl) {
      toast({
        variant: 'destructive',
        title: 'Link required',
        description: 'Provide a URL for link-based context or switch to note mode.',
      });
      return;
    }

    if (contextLimitReached) {
      toast({
        variant: 'destructive',
        title: 'Context limit reached',
        description: `You can attach up to ${MAX_CONTEXTS} context items per run.`,
      });
      return;
    }

    setCustomContexts((prev) => [
      ...prev,
      {
        id: generateId(),
        label: trimmedLabel,
        content: trimmedContent,
        sourceType: contextSourceDraft,
        url: contextSourceDraft === 'url' ? trimmedUrl : undefined,
      },
    ]);

    setContextLabelDraft('');
    setContextUrlDraft('');
    setContextContentDraft('');
  }, [
    contextContentDraft,
    contextLabelDraft,
    contextSourceDraft,
    contextUrlDraft,
    contextLimitReached,
    toast,
  ]);

  const handleRemoveCustomContext = useCallback((id: string) => {
    setCustomContexts((prev) => prev.filter((context) => context.id !== id));
  }, []);

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = prompt.trim();
      if (!trimmed) {
        toast({
          variant: 'destructive',
          title: 'Question required',
          description: 'Enter a question for the LangChain workflow.',
        });
        return;
      }

      setHasSubmitted(true);
      setMeta(undefined);
      startTransition(async () => {
        setAnswer('');
        setRecipes([]);
        setMeta(undefined);
        try {
          const response = await askWithLangChain(trimmed, {
            customContexts: customContexts.map(({ label, content, sourceType, url }) => ({
              label,
              content,
              sourceType,
              url,
            })),
          });
          setAnswer(response.answer);
          setRecipes(
            response.recipes.map((recipe) => ({
              ...recipe,
              instructions: recipe.instructions,
              ingredients: recipe.ingredients,
              imageUrl: recipe.imageUrl ?? '/food.png',
              source: recipe.source ?? 'User',
            }))
          );
          setMeta(response.meta as Record<string, unknown> | undefined);
        } catch (error) {
          console.error('LangChain workflow failed:', error);
          setMeta(undefined);
          toast({
            variant: 'destructive',
            title: 'Workflow error',
            description: 'Unable to complete the LangChain request. Please try again later.',
          });
        }
      });
    },
    [prompt, customContexts, toast]
  );

  const coerceRecipe = useCallback((entry: RecipeSummary | Recipe): Recipe | null => {
    if ('instructions' in entry) {
      return entry;
    }
    return null;
  }, []);

  const handleRecipeClick = useCallback(
    (recipe: RecipeSummary | Recipe) => {
      const fullRecipe = coerceRecipe(recipe);
      if (!fullRecipe) {
        return;
      }
      setSelectedRecipe(fullRecipe);
      setIsDetailOpen(true);
    },
    [coerceRecipe]
  );

  const handleAiChatClick = useCallback(
    (recipe: RecipeSummary | Recipe) => {
      const fullRecipe = coerceRecipe(recipe);
      if (!fullRecipe) {
        return;
      }
      setCurrentRecipeForAi(fullRecipe);
      setContextLabel(`LangChain · ${fullRecipe.name}`);
      setIsAiChatOpen(true);
    },
    [coerceRecipe]
  );

  const handleCloseDetail = useCallback(() => {
    setIsDetailOpen(false);
    setSelectedRecipe(null);
  }, []);

  const handleCloseAiChat = useCallback(() => {
    setIsAiChatOpen(false);
    setCurrentRecipeForAi(null);
    setContextLabel(undefined);
  }, []);

  const resultMessage = useMemo(() => {
    if (isPending) {
      return 'LangChain agent is thinking...';
    }
    if (hasSubmitted && recipes.length === 0) {
      return "LangChain couldn't surface matching recipes.";
    }
    return undefined;
  }, [isPending, hasSubmitted, recipes.length]);

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-10">
        <section className="space-y-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold font-headline">LangChain Lab</h1>
              <p className="text-muted-foreground mt-2">
                Demonstrates how LangChain orchestrates the same recipe retrieval pipeline with a chain-of-thought workflow.
              </p>
            </div>
            <FeatureNav active="langchain" />
          </div>
          <form onSubmit={handleSubmit} className="space-y-3">
            <Textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="e.g., Plan a Mediterranean dinner with chickpeas and roasted vegetables"
              rows={3}
              className="resize-none"
              disabled={isPending}
            />
            <div className="flex items-center justify-end gap-3">
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setPrompt('');
                  setAnswer('');
                  setRecipes([]);
                  setHasSubmitted(false);
                  setMeta(undefined);
                  setCustomContexts([]);
                  setContextLabelDraft('');
                  setContextUrlDraft('');
                  setContextContentDraft('');
                  setContextSourceDraft('note');
                }}
                disabled={isPending || (!prompt && !hasSubmitted)}
              >
                Clear
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? 'Running LangChain...' : 'Run LangChain' }
              </Button>
            </div>
          </form>
        </section>

        <section className="bg-card/40 border rounded-xl p-6 space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-lg font-semibold">Attach Custom Context</h2>
              <p className="text-sm text-muted-foreground">
                Add up to {MAX_CONTEXTS} notes or links to steer the LangChain answer.
              </p>
            </div>
            <span className="text-xs text-muted-foreground">{customContexts.length}/{MAX_CONTEXTS} attached</span>
          </div>

          <div className="grid gap-3">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant={contextSourceDraft === 'note' ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setContextSourceDraft('note')}
                disabled={isPending}
              >
                Note
              </Button>
              <Button
                type="button"
                variant={contextSourceDraft === 'url' ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setContextSourceDraft('url')}
                disabled={isPending}
              >
                Link
              </Button>
            </div>

            <Input
              value={contextLabelDraft}
              onChange={(event) => setContextLabelDraft(event.target.value)}
              placeholder="Context label (optional, e.g., Client brief)"
              maxLength={80}
              disabled={isPending}
            />

            {contextSourceDraft === 'url' && (
              <Input
                value={contextUrlDraft}
                onChange={(event) => setContextUrlDraft(event.target.value)}
                placeholder="https://example.com/context"
                maxLength={400}
                disabled={isPending}
                type="url"
              />
            )}

            <Textarea
              value={contextContentDraft}
              onChange={(event) => setContextContentDraft(event.target.value)}
              placeholder={
                contextSourceDraft === 'url'
                  ? 'Paste a summary or key points from the link (max 4,000 characters).'
                  : 'Add notes, requirements, or any extra guidance for this run.'
              }
              rows={contextSourceDraft === 'url' ? 4 : 5}
              maxLength={4000}
              disabled={isPending}
            />

            <div className="flex items-center gap-3">
              <Button
                type="button"
                onClick={handleAddCustomContext}
                disabled={isPending || contextLimitReached}
              >
                Add Context
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setContextLabelDraft('');
                  setContextUrlDraft('');
                  setContextContentDraft('');
                  setContextSourceDraft('note');
                }}
                disabled={isPending}
              >
                Reset Draft
              </Button>
            </div>
          </div>

          {customContexts.length > 0 && (
            <div className="space-y-3">
              {customContexts.map((context) => (
                <div
                  key={context.id}
                  className="flex flex-col gap-2 rounded-lg border bg-background/60 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm font-medium">
                      <span className="px-2 py-0.5 rounded-full border text-xs">
                        {context.sourceType === 'url' ? 'Link' : 'Note'}
                      </span>
                      <span>{context.label || 'Untitled context'}</span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => handleRemoveCustomContext(context.id)}
                      disabled={isPending}
                    >
                      Remove
                    </Button>
                  </div>
                  {context.sourceType === 'url' && context.url && (
                    <a
                      href={context.url}
                      className="text-xs text-primary break-all"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {context.url}
                    </a>
                  )}
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">
                    {context.content.slice(0, 220)}
                    {context.content.length > 220 ? '…' : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>

        {isPending && (
          <div className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-4">
            <FireLoader />
            <p>Orchestrating tools via LangChain...</p>
          </div>
        )}

        {!isPending && answer && (
          <section className="bg-card border rounded-xl shadow-sm p-6 space-y-2">
            <h2 className="text-xl font-semibold">LangChain Response</h2>
            <p className="text-muted-foreground whitespace-pre-line">{answer}</p>
          </section>
        )}

        {diagnostics && (
          <section className="bg-card/60 border rounded-xl shadow-sm p-6 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold">LangChain Insights</h2>
              {diagnostics.rewriteApplied && <Badge variant="secondary">Prompt optimized</Badge>}
              {diagnostics.fallbackUsed && <Badge variant="outline">Fallback search</Badge>}
            </div>

            <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
              {typeof diagnostics.initialMatchCount === 'number' && (
                <span className="rounded-full border px-3 py-1 bg-background/60">
                  Initial matches: {diagnostics.initialMatchCount}
                </span>
              )}
              {typeof diagnostics.totalUniqueRecipes === 'number' && (
                <span className="rounded-full border px-3 py-1 bg-background/60">
                  Recipes merged: {diagnostics.totalUniqueRecipes}
                </span>
              )}
              {typeof diagnostics.customContextCount === 'number' && (
                <span className="rounded-full border px-3 py-1 bg-background/60">
                  Context attached: {diagnostics.customContextCount}
                </span>
              )}
              {diagnostics.fallbackUsed && typeof diagnostics.fallbackMatchCount === 'number' && (
                <span className="rounded-full border px-3 py-1 bg-background/60">
                  Fallback matches: {diagnostics.fallbackMatchCount}
                </span>
              )}
            </div>

            {diagnostics.rewriteApplied && (
              <div className="space-y-2 rounded-lg border bg-background/60 p-3 text-sm text-muted-foreground">
                <div className="text-sm font-medium text-foreground">Prompt rewrite</div>
                {diagnostics.originalQuestion && (
                  <p>
                    <span className="font-semibold">Original:</span> {diagnostics.originalQuestion}
                  </p>
                )}
                {diagnostics.rewrittenQuestion && (
                  <p>
                    <span className="font-semibold">Optimized:</span> {diagnostics.rewrittenQuestion}
                  </p>
                )}
                {diagnostics.rewriteNotes && <p className="text-xs">{diagnostics.rewriteNotes}</p>}
              </div>
            )}

            {diagnostics.fallbackUsed && (
              <div className="space-y-2 rounded-lg border bg-background/60 p-3 text-sm text-muted-foreground">
                <div className="text-sm font-medium text-foreground">Fallback search engaged</div>
                <p>
                  Broadened the search with "{diagnostics.fallbackQuery ?? 'alternative phrasing'}" to surface matches.
                </p>
                {typeof diagnostics.fallbackMatchCount === 'number' && (
                  <p className="text-xs">Fallback retrieved {diagnostics.fallbackMatchCount} candidate(s).</p>
                )}
              </div>
            )}

            {diagnostics.queryVariantsTried.length > 1 && (
              <div className="space-y-2">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Query variants</p>
                <div className="flex flex-wrap gap-2">
                  {diagnostics.queryVariantsTried.map((variant) => (
                    <Badge key={variant} variant="outline" className="text-xs">
                      {variant}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            {diagnostics.customContextHits.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Context signals</p>
                <ul className="space-y-1 text-sm text-muted-foreground">
                  {diagnostics.customContextHits.map((hit) => (
                    <li key={hit.label} className="flex items-center gap-2">
                      <span className="font-semibold text-foreground">{hit.label}</span>
                      {typeof hit.score === 'number' && (
                        <span className="text-xs text-muted-foreground">score {hit.score}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        <section className="pb-16">
          <RecipeGrid
            recipes={recipes}
            onRecipeClick={handleRecipeClick}
            onAiChatClick={handleAiChatClick}
            message={resultMessage}
          />
        </section>
      </div>

      <RecipeDetailModal
        recipe={selectedRecipe}
        isOpen={isDetailOpen}
        onClose={handleCloseDetail}
        onAiChatClick={() => selectedRecipe && handleAiChatClick(selectedRecipe)}
        loading={false}
      />

      <AiChatModal
        isOpen={isAiChatOpen}
        onClose={handleCloseAiChat}
        recipe={currentRecipeForAi}
        contextLabel={contextLabel}
        askAiFunction={askAI}
        onSaveChat={() => {}}
      />
    </div>
  );
}
