'use client';

import { useMemo, useState, useTransition, useCallback } from 'react';
import { askAiWithRecipes, askAI } from '@/lib/actions';
import { RagRecipe, Recipe, RecipeSummary } from '@/lib/types';
import { RecipeGrid } from '@/components/app/recipe-grid';
import { RecipeDetailModal } from '@/components/app/recipe-detail-modal';
import { AiChatModal } from '@/components/app/ai-chat-modal';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import FireLoader from '@/components/app/FireLoader';
import { FeatureNav } from '@/components/app/feature-nav';

function mapRagRecipeToRecipe(recipe: RagRecipe): Recipe {
  return {
    id: recipe.id,
    name: recipe.name,
    description: recipe.description,
    instructions: recipe.instructions,
    ingredients: recipe.ingredients.map((ingredient) => ({
      name: ingredient.name,
      measure: ingredient.measure ?? '',
    })),
    imageUrl: recipe.imageUrl ?? '/food.png',
    source: recipe.source ?? 'User',
    category: recipe.category,
    area: recipe.area,
    tags: recipe.tags,
  };
}

export default function ExplorePage() {
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [hasSubmitted, setHasSubmitted] = useState(false);
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);
  const [currentRecipeForAi, setCurrentRecipeForAi] = useState<Recipe | null>(null);
  const [isAiChatOpen, setIsAiChatOpen] = useState(false);
  const [aiChatContextLabel, setAiChatContextLabel] = useState<string | undefined>();
  const [isPending, startTransition] = useTransition();
  const { toast } = useToast();

  const handleSubmit = useCallback(
    (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const trimmed = prompt.trim();
      if (!trimmed) {
        toast({
          variant: 'destructive',
          title: 'Question required',
          description: 'Tell the AI what you are looking for so it can recommend recipes.',
        });
        return;
      }

      setHasSubmitted(true);
      startTransition(async () => {
        setAnswer('');
        setRecipes([]);
        try {
          const response = await askAiWithRecipes(trimmed);
          setAnswer(response.answer);
          setRecipes(response.recipes.map(mapRagRecipeToRecipe));
        } catch (error) {
          console.error('Explore RAG query failed:', error);
          toast({
            variant: 'destructive',
            title: 'Something went wrong',
            description: 'Unable to fetch recommendations. Please try again.',
          });
        }
      });
    },
    [prompt, toast]
  );

  const coerceRecipe = useCallback((entry: RecipeSummary | Recipe): Recipe | null => {
    if ('instructions' in entry) {
      return entry;
    }

    // RAG always returns fully fleshed recipes, but guard for safety.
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
      setAiChatContextLabel(fullRecipe.name);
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
    setAiChatContextLabel(undefined);
  }, []);

  const resultMessage = useMemo(() => {
    if (isPending) {
      return 'Gathering fresh ideas...';
    }
    if (hasSubmitted && recipes.length === 0) {
      return "I couldn't find matching recipes for that question.";
    }
    return undefined;
  }, [isPending, hasSubmitted, recipes.length]);

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-12 space-y-10">
        <section className="space-y-4">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <h1 className="text-3xl sm:text-4xl font-bold font-headline">Explore with AI</h1>
              <p className="text-muted-foreground mt-2">
                Ask anything—ingredients you have, cuisines you love, or dietary needs—and let the RAG assistant surface the best recipes.
              </p>
            </div>
            <FeatureNav active="explore" />
          </div>
          <form onSubmit={handleSubmit} className="space-y-3">
            <Textarea
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder="e.g., Suggest vegetarian tandoori ideas with under 30 minutes of prep"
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
                }}
                disabled={isPending || (!prompt && !hasSubmitted)}
              >
                Clear
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? 'Thinking...' : 'Ask the AI Chef'}
              </Button>
            </div>
          </form>
        </section>

        {isPending && (
          <div className="flex flex-col items-center justify-center py-16 text-muted-foreground gap-4">
            <FireLoader />
            <p>Finding delicious matches...</p>
          </div>
        )}

        {!isPending && answer && (
          <section className="bg-card border rounded-xl shadow-sm p-6 space-y-2">
            <h2 className="text-xl font-semibold">AI Recommendation</h2>
            <p className="text-muted-foreground whitespace-pre-line">{answer}</p>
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
        contextLabel={aiChatContextLabel}
        askAiFunction={askAI}
        onSaveChat={() => {}}
      />
    </div>
  );
}
