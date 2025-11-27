import 'dotenv/config';
import { upsertRecipeEmbedding, findSimilarRecipes } from "@/lib/vector-store";

async function test() {
  console.log("📌 Embedding and saving recipes...");
  
  await upsertRecipeEmbedding("test1", "How to make chocolate cake with sugar, flour, and milk");
  await upsertRecipeEmbedding("test2", "How to prepare spicy biryani using rice, chicken, and masala");
  await upsertRecipeEmbedding("test3", "Healthy salad recipe with vegetables and olive oil");

  console.log("🔎 Searching for similar recipes...");
  const results = await findSimilarRecipes("I want a recipe with rice and spices");
  
  console.log("🟢 Match Results:");
  console.log(results);
}

test();
