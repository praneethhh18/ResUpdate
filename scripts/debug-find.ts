import 'dotenv/config';
import { findSimilarRecipes } from '../src/lib/vector-store';

async function main() {
  const query = process.argv[2] ?? 'vegan sushi burrito ideas';
  const matches = await findSimilarRecipes(query, { matchCount: 5, matchThreshold: 0.4 });
  console.log(`Query: ${query}`);
  console.log(`Matches found: ${matches.length}`);
  for (const match of matches) {
    console.log({ id: match.recipe_id, similarity: match.similarity });
  }
}

main().catch((error) => {
  console.error('Debug find failed', error);
  process.exit(1);
});
