'use client';

import { useCallback, useMemo, useState, useTransition } from 'react';
import { askSmartChef, askAI } from '@/lib/actions';
import { SmartChefResult, Recipe, RecipeSummary, RagRecipe } from '@/lib/types';
import { RecipeGrid } from '@/components/app/recipe-grid';
import { RecipeDetailModal } from '@/components/app/recipe-detail-modal';
import { AiChatModal } from '@/components/app/ai-chat-modal';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/hooks/use-toast';
import FireLoader from '@/components/app/FireLoader';
import { FeatureNav } from '@/components/app/feature-nav';

function ragRecipeToRecipe(recipe: RagRecipe): Recipe {
  return {
    id: recipe.id,
    name: recipe.name,
    description: recipe.description,
    instructions: recipe.instructions,
    ingredients: recipe.ingredients,
    imageUrl: recipe.imageUrl ?? '/food.png',
    source: recipe.source ?? 'User',
    category: recipe.category,
    area: recipe.area,
    tags: recipe.tags,
  };
}

const STRATEGY_LABEL: Record<SmartChefResult['strategy'], string> = {
  rag: 'RAG Explore',
  langchain: 'LangChain Reasoning',
  generative: 'Gemini Creative',
};

export default function SmartChefPage() {
  const { toast } = useToast();
  const [prompt, setPrompt] = useState('');
  const [result, setResult] = useState<SmartChefResult | null>(null);
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [isAiChatOpen, setIsAiChatOpen] = useState(false);
  const [currentRecipeForAi, setCurrentRecipeForAi] = useState<Recipe | null>(null);
  const [contextLabel, setContextLabel] = useState<string | undefined>(undefined);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [isPending, startTransition] = useTransition();

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = prompt.trim();
      if (!trimmed) {
        toast({
          variant: 'destructive',
          title: 'Question required',
          description: 'Add a culinary question so Smart Chef can pick the right approach.',
        });
        return;
      }

      setHasSubmitted(true);
      startTransition(async () => {
        setResult(null);
        setRecipes([]);
        try {
          const smartResponse = await askSmartChef(trimmed);
          setResult(smartResponse);
          setRecipes(smartResponse.recipes.map(ragRecipeToRecipe));
        } catch (error) {
          console.error('Smart Chef failed:', error);
          toast({
            variant: 'destructive',
            title: 'Smart Chef error',
            description: 'I could not complete the request. Please try again soon.',
          });
        }
      });
    },
    [prompt, toast]
  );

  const handleClear = useCallback(() => {
    setPrompt('');
    setResult(null);
    setRecipes([]);
    setHasSubmitted(false);
  }, []);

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
      setContextLabel(`Smart Chef · ${fullRecipe.name}`);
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
      return 'Smart Chef is orchestrating the best approach...';
    }
    if (hasSubmitted && recipes.length === 0) {
      return "I couldn't find recipes to show yet.";
    }
    return undefined;
  }, [isPending, hasSubmitted, recipes.length]);

  const strategyLabel = result ? STRATEGY_LABEL[result.strategy] : null;
  const fallbackNotes = result?.fallbackNotes ?? [];

  const signalEntries = useMemo(() => {
    if (!result?.signals) {
      return [];
    }
    return Object.entries(result.signals).filter(([, value]) =>
      typeof value === 'boolean' ? value : value !== 0 && value !== ''
    );
  }, [result]);

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-10">
        <section className="space-y-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold font-headline">Smart Chef</h1>
              <p className="text-muted-foreground mt-2">
                Let the app pick between RAG, LangChain reasoning, or Gemini creativity to answer your culinary prompt.
              </p>
            </div>
            <FeatureNav active="smart" />
          </div>
          <form onSubmit={handleSubmit} className="space-y-3">
            <Textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="Ask Smart Chef anything — e.g., Plan a tapas night with vegetarian bites under 30 minutes"
              rows={3}
              className="resize-none"
              disabled={isPending}
            />
            <div className="flex items-center justify-end gap-3">
              <Button
                type="button"
                variant="ghost"
                onClick={handleClear}
                disabled={isPending || (!prompt && !hasSubmitted)}
              >
                Clear
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? 'Choosing best strategy...' : 'Ask Smart Chef'}
              </Button>
            </div>
          </form>
        </section>

        {isPending && (
          <div className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-4">
            <FireLoader />
            <p>Evaluating RAG, LangChain, and Gemini paths...</p>
          </div>
        )}

        {!isPending && result && (
          <section className="bg-card border rounded-xl shadow-sm p-6 space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              {strategyLabel && <Badge variant="secondary">{strategyLabel}</Badge>}
              <span className="text-sm text-muted-foreground">{result.rationale}</span>
            </div>
            {fallbackNotes.length > 0 && (
              <div className="flex flex-col gap-2 text-xs text-muted-foreground">
                {fallbackNotes.map((note, index) => (
                  <span key={`${note}-${index}`} className="rounded-full border px-3 py-1 bg-background">
                    {note}
                  </span>
                ))}
              </div>
            )}
            {signalEntries.length > 0 && (
              <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                {signalEntries.map(([key, value]) => (
                  <span
                    key={key}
                    className="rounded-full border px-3 py-1 bg-background"
                  >
                    {key}: {String(value)}
                  </span>
                ))}
              </div>
            )}
            <div>
              <h2 className="text-xl font-semibold mb-2">Response</h2>
              <p className="text-muted-foreground whitespace-pre-line">{result.answer}</p>
              <div className="flex flex-wrap gap-2 mt-4">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setCurrentRecipeForAi(null);
                    setContextLabel('Smart Chef Follow-up');
                    setIsAiChatOpen(true);
                  }}
                >
                  Ask follow-up
                </Button>
              </div>
            </div>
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
