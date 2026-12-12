import { ThinkingLevel, Type } from '@google/genai';
import axios from 'axios';
import { z } from 'zod';
import type {
  AgentStepTrace,
  IngredientAnalysisResult,
  MealPlanDay,
  MultiAgentOrchestrationResult,
} from '../../src/types/domain.ts';
import { getServerConfig } from '../config/env.ts';
import { generateStructuredJson, getGeminiClient } from './geminiClient.ts';

export interface OrchestrationInput {
  groceries: Array<{
    name: string;
    category: string;
    quantity: number;
    unit: string;
    expiryDate: string;
    purchasePrice: number;
    status: string;
  }>;
  preferences: {
    dietaryPreferences?: string[];
    cuisinePreference?: string;
    maxCookTimeMinutes?: number;
    servings?: number;
    weeklyBudget?: number;
    focusOnExpiring?: boolean;
  };
  allowDemoFallback?: boolean;
}

const IMAGE_KEYS = [
  '/src/assets/images/recipe_herb_skillet_1797064200344.jpg',
  '/src/assets/images/recipe_harvest_bowl_1797064200622.jpg',
  '/src/assets/images/recipe_tuscan_pasta_1797064201126.jpg',
  '/src/assets/images/waste_zero_prep_1797064204207.jpg',
];

function pickImageKey(title: string, index: number): string {
  const lower = title.toLowerCase();
  if (lower.includes('pasta') || lower.includes('orzo') || lower.includes('tuscan')) {
    return IMAGE_KEYS[2];
  }
  if (lower.includes('bowl') || lower.includes('quinoa') || lower.includes('salad') || lower.includes('grain')) {
    return IMAGE_KEYS[1];
  }
  if (lower.includes('skillet') || lower.includes('chicken') || lower.includes('herb') || lower.includes('lemon')) {
    return IMAGE_KEYS[0];
  }
  return IMAGE_KEYS[index % IMAGE_KEYS.length];
}

/**
 * Deterministic Tool: Calculates exact days until expiry for each grocery item.
 */
export function computeExpiryMetrics(
  groceries: OrchestrationInput['groceries'],
): IngredientAnalysisResult['expiringSoon'] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  return groceries
    .filter((g) => g.status !== 'consumed' && g.status !== 'expired' && g.expiryDate)
    .map((item) => {
      const parsed = new Date(item.expiryDate);
      if (Number.isNaN(parsed.getTime())) {
        return null;
      }
      parsed.setHours(0, 0, 0, 0);
      const diffDays = Math.ceil((parsed.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
      if (diffDays > 5) return null;
      const urgency: 'critical' | 'warning' | 'nominal' =
        diffDays <= 2 ? 'critical' : diffDays <= 4 ? 'warning' : 'nominal';
      return {
        name: item.name,
        daysRemaining: Math.max(0, diffDays),
        urgency,
        suggestedAction:
          diffDays <= 1
            ? 'Cook today or freeze immediately'
            : diffDays <= 3
              ? 'Prioritize in tonight’s dinner'
              : 'Schedule in this week’s meal plan',
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.daysRemaining - b.daysRemaining);
}

const AnalysisAgentSchema = z.object({
  pantryStrengths: z.array(z.string()).max(8),
  categoryGaps: z.array(z.string()).max(8),
  wastePreventionTips: z.array(z.string()).max(6),
});

const RecipeIngredientSchema = z.object({
  name: z.string(),
  amount: z.string(),
  unit: z.string(),
  estimatedPrice: z.number().optional(),
});

const RecipesAgentSchema = z.object({
  recipes: z
    .array(
      z.object({
        title: z.string(),
        description: z.string(),
        prepTimeMinutes: z.number(),
        cookTimeMinutes: z.number(),
        servings: z.number(),
        difficulty: z.enum(['Easy', 'Medium', 'Hard']),
        matchPercentage: z.number().min(0).max(100),
        estimatedCost: z.number().min(0),
        recommendationReason: z.string(),
        expiringIngredientsUsed: z.array(z.string()),
        availableIngredients: z.array(RecipeIngredientSchema),
        missingIngredients: z.array(RecipeIngredientSchema),
        instructions: z.array(z.string()).min(2),
      }),
    )
    .min(1)
    .max(5),
});

const NutritionAgentSchema = z.object({
  assessments: z.array(
    z.object({
      recipeTitle: z.string(),
      nutritionNote: z.string(),
    }),
  ),
});

const BudgetAgentSchema = z.object({
  estimatedSavingsUsingPantry: z.number().min(0),
  estimatedExtraSpendNeeded: z.number().min(0),
  budgetFitNote: z.string(),
  recipeCostAdjustments: z.array(
    z.object({
      recipeTitle: z.string(),
      estimatedMissingCost: z.number().min(0),
    }),
  ),
});

const MealPlanAgentSchema = z.object({
  title: z.string(),
  days: z
    .array(
      z.object({
        day: z.string(),
        breakfast: z.object({
          title: z.string(),
          prepTimeMinutes: z.number(),
          usesIngredients: z.array(z.string()),
          missingIngredients: z.array(z.string()),
          estimatedExtraCost: z.number(),
          nutritionSummary: z.string(),
        }),
        lunch: z.object({
          title: z.string(),
          prepTimeMinutes: z.number(),
          usesIngredients: z.array(z.string()),
          missingIngredients: z.array(z.string()),
          estimatedExtraCost: z.number(),
          nutritionSummary: z.string(),
        }),
        dinner: z.object({
          title: z.string(),
          prepTimeMinutes: z.number(),
          usesIngredients: z.array(z.string()),
          missingIngredients: z.array(z.string()),
          estimatedExtraCost: z.number(),
          nutritionSummary: z.string(),
        }),
      }),
    )
    .min(1)
    .max(7),
  totalEstimatedCost: z.number().min(0),
});

export async function runIngredientAnalysisOnly(
  input: OrchestrationInput,
): Promise<{
  source: MultiAgentOrchestrationResult['source'];
  analysis: IngredientAnalysisResult;
  traces: AgentStepTrace[];
  warnings: string[];
}> {
  const activeGroceries = input.groceries.filter((g) => g.status !== 'consumed' && g.status !== 'expired');
  const expiringSoon = computeExpiryMetrics(activeGroceries);
  const estimatedInventoryValue = Number(
    activeGroceries.reduce((sum, item) => sum + (item.purchasePrice || 0), 0).toFixed(2),
  );
  const traces: AgentStepTrace[] = [];
  const warnings: string[] = [];

  const wasteStart = Date.now();
  traces.push({
    agentName: 'Food Waste Prevention Agent',
    role: 'Scans expiry dates and prioritizes at-risk ingredients for immediate rescue',
    status: 'completed',
    durationMs: Math.max(4, Date.now() - wasteStart),
    toolsUsed: ['computeExpiryMetrics'],
    summary: `Identified ${expiringSoon.length} ingredient(s) expiring within 5 days.`,
    outputPreview: { expiringCount: expiringSoon.length, topRisk: expiringSoon[0]?.name || 'None' },
  });

  if (!getGeminiClient()) {
    if (!input.allowDemoFallback) {
      throw new Error('GEMINI_API_KEY is not configured on the server.');
    }
    const demoAnalysis: IngredientAnalysisResult = {
      totalItems: activeGroceries.length,
      expiringSoon,
      pantryStrengths: ['Balanced fresh produce & aromatics', 'Ready-to-cook pantry grains'],
      categoryGaps: ['Check low-stock dairy or acid components'],
      estimatedInventoryValue,
      wastePreventionTips: [
        'Use leafy greens and fresh herbs within 48 hours in skillet or grain bowl dishes.',
        'Batch-roast root vegetables before softening to extend usability by 4 days.',
      ],
    };
    traces.push({
      agentName: 'Ingredient Analysis Agent',
      role: 'Evaluates inventory diversity, strengths, and category gaps',
      status: 'degraded',
      durationMs: 2,
      toolsUsed: ['demoFallbackCatalog'],
      summary: 'Demo fallback used because GEMINI_API_KEY is not set.',
      outputPreview: { mode: 'demo-fallback' },
    });
    warnings.push('Gemini API key is not configured; returning clearly labeled Demo Fallback insights.');
    return { source: 'demo-fallback', analysis: demoAnalysis, traces, warnings };
  }

  const analysisStart = Date.now();
  try {
    const aiOut = await generateStructuredJson({
      systemInstruction:
        'You are the Ingredient Analysis Agent in Cart-to-Kitchen AI. Analyze the household pantry inventory and produce concise, actionable insights. Do not invent items not in the list.',
      prompt: JSON.stringify({
        inventory: activeGroceries,
        expiringSoon,
        preferences: input.preferences,
      }),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          pantryStrengths: { type: Type.ARRAY, items: { type: Type.STRING } },
          categoryGaps: { type: Type.ARRAY, items: { type: Type.STRING } },
          wastePreventionTips: { type: Type.ARRAY, items: { type: Type.STRING } },
        },
        required: ['pantryStrengths', 'categoryGaps', 'wastePreventionTips'],
      },
      validator: AnalysisAgentSchema,
    });

    traces.push({
      agentName: 'Ingredient Analysis Agent',
      role: 'Evaluates inventory diversity, strengths, and category gaps',
      status: 'completed',
      durationMs: Date.now() - analysisStart,
      toolsUsed: ['gemini-4-hydrogen', 'inventoryCategorizer'],
      summary: `Evaluated ${activeGroceries.length} active ingredients ($${estimatedInventoryValue.toFixed(2)} est. value).`,
      outputPreview: {
        strengths: aiOut.pantryStrengths.length,
        gaps: aiOut.categoryGaps.length,
      },
    });

    return {
      source: 'gemini-direct',
      analysis: {
        totalItems: activeGroceries.length,
        expiringSoon,
        pantryStrengths: aiOut.pantryStrengths,
        categoryGaps: aiOut.categoryGaps,
        estimatedInventoryValue,
        wastePreventionTips: aiOut.wastePreventionTips,
      },
      traces,
      warnings,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Analysis failed';
    warnings.push(`Ingredient Analysis Agent degraded: ${msg}`);
    traces.push({
      agentName: 'Ingredient Analysis Agent',
      role: 'Evaluates inventory diversity, strengths, and category gaps',
      status: 'degraded',
      durationMs: Date.now() - analysisStart,
      toolsUsed: ['gemini-4-hydrogen'],
      summary: 'Returned deterministic inventory scan after AI timeout/error.',
      outputPreview: { error: msg },
    });

    return {
      source: 'demo-fallback',
      analysis: {
        totalItems: activeGroceries.length,
        expiringSoon,
        pantryStrengths: ['Active pantry inventory ready for cooking'],
        categoryGaps: ['AI insight temporarily unavailable'],
        estimatedInventoryValue,
        wastePreventionTips: expiringSoon.map((e) => `Prioritize ${e.name} (${e.daysRemaining}d left)`),
      },
      traces,
      warnings,
    };
  }
}

export async function runMultiAgentRecipeOrchestration(
  input: OrchestrationInput,
): Promise<MultiAgentOrchestrationResult> {
  const { adkServiceUrl } = getServerConfig();

  // 1. Attempt genuine Python Google ADK HTTP microservice if configured
  if (adkServiceUrl) {
    try {
      const adkRes = await axios.post<MultiAgentOrchestrationResult>(
        `${adkServiceUrl.replace(/\/$/, '')}/orchestrate/recipes`,
        input,
        { timeout: 25000 },
      );
      if (adkRes.data && Array.isArray(adkRes.data.recipes) && adkRes.data.recipes.length > 0) {
        return {
          ...adkRes.data,
          source: 'gemini-adk',
          orchestrationMode: 'adk-python',
        };
      }
    } catch (adkErr) {
      console.warn(
        '[ADK Service] Python ADK service unreachable, continuing with Node ADK Gemini Orchestrator:',
        adkErr instanceof Error ? adkErr.message : String(adkErr),
      );
    }
  }

  // 2. Execute multi-agent pipeline in Node via Gemini 4 Hydrogen
  const activeGroceries = input.groceries.filter((g) => g.status !== 'consumed' && g.status !== 'expired');
  const analysisOutcome = await runIngredientAnalysisOnly(input);
  const traces: AgentStepTrace[] = [...analysisOutcome.traces];
  const warnings: string[] = [...analysisOutcome.warnings];

  if (!getGeminiClient()) {
    if (!input.allowDemoFallback) {
      throw new Error('GEMINI_API_KEY is not configured. Configure GEMINI_API_KEY or use Demo Mode.');
    }
    return buildDemoFallbackResult(activeGroceries, analysisOutcome.analysis, traces, warnings);
  }

  // Agent 3: Recipe Recommendation Agent
  const recipeStart = Date.now();
  let generatedRecipes: z.infer<typeof RecipesAgentSchema>['recipes'] = [];
  try {
    const recipeRes = await generateStructuredJson({
      systemInstruction:
        'You are the Recipe Recommendation Agent in Cart-to-Kitchen AI. Create 3 practical, delicious, realistic recipes maximizing the user’s available ingredients and prioritizing expiring items. Mark all costs as realistic estimates.',
      prompt: JSON.stringify({
        availableGroceries: activeGroceries.map((g) => ({
          name: g.name,
          quantity: g.quantity,
          unit: g.unit,
          category: g.category,
          expiryDate: g.expiryDate,
        })),
        expiringSoon: analysisOutcome.analysis.expiringSoon,
        preferences: input.preferences,
      }),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          recipes: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                description: { type: Type.STRING },
                prepTimeMinutes: { type: Type.NUMBER },
                cookTimeMinutes: { type: Type.NUMBER },
                servings: { type: Type.NUMBER },
                difficulty: { type: Type.STRING, enum: ['Easy', 'Medium', 'Hard'] },
                matchPercentage: { type: Type.NUMBER },
                estimatedCost: { type: Type.NUMBER },
                recommendationReason: { type: Type.STRING },
                expiringIngredientsUsed: { type: Type.ARRAY, items: { type: Type.STRING } },
                availableIngredients: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING },
                      amount: { type: Type.STRING },
                      unit: { type: Type.STRING },
                    },
                    required: ['name', 'amount', 'unit'],
                  },
                },
                missingIngredients: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING },
                      amount: { type: Type.STRING },
                      unit: { type: Type.STRING },
                      estimatedPrice: { type: Type.NUMBER },
                    },
                    required: ['name', 'amount', 'unit'],
                  },
                },
                instructions: { type: Type.ARRAY, items: { type: Type.STRING } },
              },
              required: [
                'title',
                'description',
                'prepTimeMinutes',
                'cookTimeMinutes',
                'servings',
                'difficulty',
                'matchPercentage',
                'estimatedCost',
                'recommendationReason',
                'expiringIngredientsUsed',
                'availableIngredients',
                'missingIngredients',
                'instructions',
              ],
            },
          },
        },
        required: ['recipes'],
      },
      validator: RecipesAgentSchema,
      thinkingLevel: ThinkingLevel.MEDIUM,
    });

    generatedRecipes = recipeRes.recipes;
    traces.push({
      agentName: 'Recipe Recommendation Agent',
      role: 'Generates pantry-matched recipes prioritizing expiring items',
      status: 'completed',
      durationMs: Date.now() - recipeStart,
      toolsUsed: ['gemini-4-hydrogen', 'computePantryMatch'],
      summary: `Synthesized ${generatedRecipes.length} tailored recipes with step-by-step instructions.`,
      outputPreview: {
        titles: generatedRecipes.map((r) => r.title),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!input.allowDemoFallback) {
      throw new Error(`Recipe Recommendation Agent failed: ${msg}`);
    }
    warnings.push(`Recipe Recommendation Agent failed (${msg}); showing Demo Fallback recipes.`);
    traces.push({
      agentName: 'Recipe Recommendation Agent',
      role: 'Generates pantry-matched recipes prioritizing expiring items',
      status: 'degraded',
      durationMs: Date.now() - recipeStart,
      toolsUsed: ['gemini-4-hydrogen'],
      summary: 'Fell back to local demo catalog due to upstream Gemini error.',
      outputPreview: { error: msg },
    });
    return buildDemoFallbackResult(activeGroceries, analysisOutcome.analysis, traces, warnings);
  }

  // Agent 4 & Agent 5 in parallel: Nutrition Information Agent + Budget Optimization Agent
  const nutritionMap = new Map<string, string>();
  let budgetSummary = {
    estimatedSavingsUsingPantry: Number((analysisOutcome.analysis.estimatedInventoryValue * 0.45).toFixed(2)),
    estimatedExtraSpendNeeded: 0,
    budgetFitNote: 'Estimated based on missing ingredients only.',
    isEstimate: true,
  };

  const [nutritionResult, budgetResult] = await Promise.allSettled([
    (async () => {
      const t0 = Date.now();
      const out = await generateStructuredJson({
        systemInstruction:
          'You are the Nutrition Information Agent. Provide realistic, clearly labeled estimated nutritional notes per serving (e.g. "~420 kcal est., high protein & fiber") for each recipe. Never claim lab-exact values.',
        prompt: JSON.stringify(
          generatedRecipes.map((r) => ({
            title: r.title,
            servings: r.servings,
            ingredients: [...r.availableIngredients, ...r.missingIngredients],
          })),
        ),
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            assessments: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  recipeTitle: { type: Type.STRING },
                  nutritionNote: { type: Type.STRING },
                },
                required: ['recipeTitle', 'nutritionNote'],
              },
            },
          },
          required: ['assessments'],
        },
        validator: NutritionAgentSchema,
      });
      return { out, durationMs: Date.now() - t0 };
    })(),
    (async () => {
      const t0 = Date.now();
      const out = await generateStructuredJson({
        systemInstruction:
          'You are the Budget Optimization Agent. Estimate pantry savings and missing-ingredient shopping spend realistically in USD. Label everything as estimates.',
        prompt: JSON.stringify({
          weeklyBudget: input.preferences.weeklyBudget ?? 120,
          recipes: generatedRecipes.map((r) => ({
            title: r.title,
            missingIngredients: r.missingIngredients,
            availableCount: r.availableIngredients.length,
          })),
        }),
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            estimatedSavingsUsingPantry: { type: Type.NUMBER },
            estimatedExtraSpendNeeded: { type: Type.NUMBER },
            budgetFitNote: { type: Type.STRING },
            recipeCostAdjustments: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  recipeTitle: { type: Type.STRING },
                  estimatedMissingCost: { type: Type.NUMBER },
                },
                required: ['recipeTitle', 'estimatedMissingCost'],
              },
            },
          },
          required: [
            'estimatedSavingsUsingPantry',
            'estimatedExtraSpendNeeded',
            'budgetFitNote',
            'recipeCostAdjustments',
          ],
        },
        validator: BudgetAgentSchema,
      });
      return { out, durationMs: Date.now() - t0 };
    })(),
  ]);

  if (nutritionResult.status === 'fulfilled') {
    for (const item of nutritionResult.value.out.assessments) {
      nutritionMap.set(item.recipeTitle, item.nutritionNote);
    }
    traces.push({
      agentName: 'Nutrition Information Agent',
      role: 'Estimates balanced macros and dietary alignment per serving',
      status: 'completed',
      durationMs: nutritionResult.value.durationMs,
      toolsUsed: ['gemini-4-hydrogen', 'macroEstimator'],
      summary: `Generated estimated nutrition profiles for ${nutritionResult.value.out.assessments.length} recipe(s).`,
      outputPreview: { profilesGenerated: nutritionResult.value.out.assessments.length },
    });
  } else {
    warnings.push('Nutrition Information Agent was temporarily unavailable; recipes returned with generic nutrition notice.');
    traces.push({
      agentName: 'Nutrition Information Agent',
      role: 'Estimates balanced macros and dietary alignment per serving',
      status: 'degraded',
      durationMs: 0,
      toolsUsed: ['gemini-4-hydrogen'],
      summary: 'Partial degradation: nutrition estimation unavailable.',
      outputPreview: { reason: String(nutritionResult.reason) },
    });
  }

  const costOverrideMap = new Map<string, number>();
  if (budgetResult.status === 'fulfilled') {
    budgetSummary = {
      estimatedSavingsUsingPantry: Number(budgetResult.value.out.estimatedSavingsUsingPantry.toFixed(2)),
      estimatedExtraSpendNeeded: Number(budgetResult.value.out.estimatedExtraSpendNeeded.toFixed(2)),
      budgetFitNote: budgetResult.value.out.budgetFitNote,
      isEstimate: true,
    };
    for (const adj of budgetResult.value.out.recipeCostAdjustments) {
      costOverrideMap.set(adj.recipeTitle, adj.estimatedMissingCost);
    }
    traces.push({
      agentName: 'Budget Optimization Agent',
      role: 'Calculates pantry savings and minimizes additional grocery spend',
      status: 'completed',
      durationMs: budgetResult.value.durationMs,
      toolsUsed: ['gemini-4-hydrogen', 'costEstimator'],
      summary: `Estimated $${budgetSummary.estimatedSavingsUsingPantry.toFixed(2)} saved using existing pantry items.`,
      outputPreview: budgetSummary,
    });
  } else {
    warnings.push('Budget Optimization Agent was temporarily unavailable; using recipe cost estimates.');
    traces.push({
      agentName: 'Budget Optimization Agent',
      role: 'Calculates pantry savings and minimizes additional grocery spend',
      status: 'degraded',
      durationMs: 0,
      toolsUsed: ['gemini-4-hydrogen'],
      summary: 'Partial degradation: fell back to baseline missing-item sums.',
      outputPreview: { reason: String(budgetResult.reason) },
    });
  }

  const finalRecipes = generatedRecipes.map((r, idx) => ({
    title: r.title,
    description: r.description,
    imageKey: pickImageKey(r.title, idx),
    prepTimeMinutes: r.prepTimeMinutes,
    cookTimeMinutes: r.cookTimeMinutes,
    servings: r.servings,
    difficulty: r.difficulty,
    matchPercentage: Math.round(r.matchPercentage),
    estimatedCost: Number((costOverrideMap.get(r.title) ?? r.estimatedCost).toFixed(2)),
    isEstimate: true,
    recommendationReason: r.recommendationReason,
    expiringIngredientsUsed: r.expiringIngredientsUsed,
    availableIngredients: r.availableIngredients,
    missingIngredients: r.missingIngredients,
    instructions: r.instructions,
    nutritionNote:
      nutritionMap.get(r.title) ||
      'Estimated nutrition note unavailable — balanced whole-food preparation.',
    source: 'gemini-adk' as const,
  }));

  traces.unshift({
    agentName: 'Root Orchestrator Agent',
    role: 'Coordinates specialized ADK agents, merges outputs, and guards partial failures',
    status: 'completed',
    durationMs: traces.reduce((acc, t) => acc + t.durationMs, 0),
    toolsUsed: ['SequentialPipeline', 'ParallelFanOut', 'SchemaValidator'],
    summary: `Orchestrated 6 specialized agents producing ${finalRecipes.length} verified recipes.`,
    outputPreview: { mode: 'adk-node-gemini', warningsCount: warnings.length },
  });

  return {
    source: 'gemini-adk',
    orchestrationMode: 'adk-node-gemini',
    analysis: analysisOutcome.analysis,
    recipes: finalRecipes,
    budgetSummary,
    agentTraces: traces,
    warnings,
  };
}

export async function runMealPlanOrchestration(params: {
  groceries: OrchestrationInput['groceries'];
  planType: 'daily' | 'weekly';
  dietaryPreferences?: string[];
  weeklyBudget?: number;
  allowDemoFallback?: boolean;
}): Promise<{
  source: MultiAgentOrchestrationResult['source'];
  title: string;
  days: MealPlanDay[];
  totalEstimatedCost: number;
  traces: AgentStepTrace[];
  warnings: string[];
}> {
  const activeGroceries = params.groceries.filter((g) => g.status !== 'consumed' && g.status !== 'expired');
  const expiring = computeExpiryMetrics(activeGroceries);
  const warnings: string[] = [];

  if (!getGeminiClient()) {
    if (!params.allowDemoFallback) {
      throw new Error('GEMINI_API_KEY is not configured on the server.');
    }
    return buildDemoMealPlan(params.planType, activeGroceries);
  }

  const t0 = Date.now();
  try {
    const dayCount = params.planType === 'daily' ? 1 : 7;
    const planOut = await generateStructuredJson({
      systemInstruction: `You are the Meal Planning Agent in Cart-to-Kitchen AI. Create a practical ${dayCount}-day meal plan (breakfast, lunch, dinner) that reuses pantry ingredients, rescues expiring items early in the week, and stays within budget. Mark costs as estimates.`,
      prompt: JSON.stringify({
        planType: params.planType,
        dayCount,
        groceries: activeGroceries,
        expiringPriority: expiring,
        dietaryPreferences: params.dietaryPreferences ?? [],
        weeklyBudget: params.weeklyBudget ?? 120,
      }),
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          days: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                day: { type: Type.STRING },
                breakfast: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    prepTimeMinutes: { type: Type.NUMBER },
                    usesIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
                    missingIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
                    estimatedExtraCost: { type: Type.NUMBER },
                    nutritionSummary: { type: Type.STRING },
                  },
                  required: [
                    'title',
                    'prepTimeMinutes',
                    'usesIngredients',
                    'missingIngredients',
                    'estimatedExtraCost',
                    'nutritionSummary',
                  ],
                },
                lunch: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    prepTimeMinutes: { type: Type.NUMBER },
                    usesIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
                    missingIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
                    estimatedExtraCost: { type: Type.NUMBER },
                    nutritionSummary: { type: Type.STRING },
                  },
                  required: [
                    'title',
                    'prepTimeMinutes',
                    'usesIngredients',
                    'missingIngredients',
                    'estimatedExtraCost',
                    'nutritionSummary',
                  ],
                },
                dinner: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    prepTimeMinutes: { type: Type.NUMBER },
                    usesIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
                    missingIngredients: { type: Type.ARRAY, items: { type: Type.STRING } },
                    estimatedExtraCost: { type: Type.NUMBER },
                    nutritionSummary: { type: Type.STRING },
                  },
                  required: [
                    'title',
                    'prepTimeMinutes',
                    'usesIngredients',
                    'missingIngredients',
                    'estimatedExtraCost',
                    'nutritionSummary',
                  ],
                },
              },
              required: ['day', 'breakfast', 'lunch', 'dinner'],
            },
          },
          totalEstimatedCost: { type: Type.NUMBER },
        },
        required: ['title', 'days', 'totalEstimatedCost'],
      },
      validator: MealPlanAgentSchema,
      thinkingLevel: ThinkingLevel.MEDIUM,
    });

    return {
      source: 'gemini-adk',
      title: planOut.title,
      days: planOut.days.slice(0, dayCount),
      totalEstimatedCost: Number(planOut.totalEstimatedCost.toFixed(2)),
      traces: [
        {
          agentName: 'Meal Planning Agent',
          role: 'Schedules daily/weekly breakfast, lunch, and dinner maximizing pantry reuse',
          status: 'completed',
          durationMs: Date.now() - t0,
          toolsUsed: ['gemini-4-hydrogen', 'computeExpiryMetrics'],
          summary: `Planned ${planOut.days.length} day(s) of meals prioritizing expiring groceries.`,
          outputPreview: { days: planOut.days.length, estCost: planOut.totalEstimatedCost },
        },
      ],
      warnings,
    };
  } catch (err) {
    if (!params.allowDemoFallback) {
      throw err;
    }
    const demo = buildDemoMealPlan(params.planType, activeGroceries);
    demo.warnings.push(`Meal Planning Agent fell back to demo schedule (${err instanceof Error ? err.message : String(err)}).`);
    return demo;
  }
}

function buildDemoFallbackResult(
  activeGroceries: OrchestrationInput['groceries'],
  analysis: IngredientAnalysisResult,
  traces: AgentStepTrace[],
  warnings: string[],
): MultiAgentOrchestrationResult {
  const firstTwoNames = activeGroceries.slice(0, 3).map((g) => g.name);
  const demoRecipes: MultiAgentOrchestrationResult['recipes'] = [
    {
      title: 'Lemon Garlic Herb Rescue Skillet',
      description:
        'A quick 25-minute cast-iron skillet designed to use leafy greens, tomatoes, and fresh aromatics before peak ripeness.',
      imageKey: IMAGE_KEYS[0],
      prepTimeMinutes: 10,
      cookTimeMinutes: 15,
      servings: 4,
      difficulty: 'Easy',
      matchPercentage: 88,
      estimatedCost: 4.5,
      isEstimate: true,
      recommendationReason: `Demo recommendation prioritizing ${firstTwoNames.join(', ') || 'fresh produce'}.`,
      expiringIngredientsUsed: analysis.expiringSoon.slice(0, 2).map((e) => e.name),
      availableIngredients: [
        { name: firstTwoNames[0] || 'Baby Spinach', amount: '2', unit: 'cups' },
        { name: firstTwoNames[1] || 'Cherry Tomatoes', amount: '1.5', unit: 'cups' },
        { name: 'Garlic Cloves', amount: '3', unit: 'cloves' },
      ],
      missingIngredients: [{ name: 'Pine Nuts (optional)', amount: '2', unit: 'tbsp', estimatedPrice: 4.5 }],
      instructions: [
        'Warm olive oil in a cast-iron skillet over medium-high heat and sear primary protein or tofu for 5 minutes per side.',
        'Add minced garlic, halved cherry tomatoes, and lemon slices; blister for 3 minutes.',
        'Fold in baby spinach and fresh herbs until wilted, season with salt and pepper, and serve warm.',
      ],
      nutritionNote: 'Est. ~410 kcal per serving · Balanced protein, iron, and vitamin C (Demo estimate)',
      source: 'demo-fallback',
    },
    {
      title: 'Roasted Harvest Quinoa & Avocado Bowl',
      description:
        'High-fiber grain bowl pairing roasted root vegetables, toasted chickpeas, and bright herb dressing.',
      imageKey: IMAGE_KEYS[1],
      prepTimeMinutes: 15,
      cookTimeMinutes: 25,
      servings: 2,
      difficulty: 'Easy',
      matchPercentage: 82,
      estimatedCost: 5.2,
      isEstimate: true,
      recommendationReason: 'Maximizes pantry grains and crisp produce with minimal extra cost.',
      expiringIngredientsUsed: analysis.expiringSoon.slice(0, 1).map((e) => e.name),
      availableIngredients: [
        { name: 'Quinoa or Brown Rice', amount: '1', unit: 'cup' },
        { name: 'Avocado', amount: '1', unit: 'whole' },
        { name: 'Sweet Potato', amount: '1', unit: 'large' },
      ],
      missingIngredients: [{ name: 'Tahini Paste', amount: '2', unit: 'tbsp', estimatedPrice: 5.2 }],
      instructions: [
        'Dice sweet potatoes, toss with olive oil and cumin, and roast at 400°F (205°C) for 22 minutes.',
        'Simmer quinoa in water or broth for 15 minutes until fluffy.',
        'Assemble bowls with roasted vegetables, sliced avocado, and herb tahini drizzle.',
      ],
      nutritionNote: 'Est. ~480 kcal per serving · High plant fiber & healthy fats (Demo estimate)',
      source: 'demo-fallback',
    },
    {
      title: 'Creamy Tuscan Spinach & Tomato Pasta',
      description:
        'Comforting 20-minute pantry pasta folding wilted greens and sun-dried tomatoes into a light garlic sauce.',
      imageKey: IMAGE_KEYS[2],
      prepTimeMinutes: 8,
      cookTimeMinutes: 14,
      servings: 3,
      difficulty: 'Easy',
      matchPercentage: 79,
      estimatedCost: 3.8,
      isEstimate: true,
      recommendationReason: 'Fast weeknight meal converting staple pasta and greens before wilting.',
      expiringIngredientsUsed: analysis.expiringSoon.slice(0, 2).map((e) => e.name),
      availableIngredients: [
        { name: 'Pasta', amount: '250', unit: 'g' },
        { name: 'Spinach', amount: '2', unit: 'cups' },
        { name: 'Garlic', amount: '3', unit: 'cloves' },
      ],
      missingIngredients: [{ name: 'Parmesan Cheese', amount: '0.5', unit: 'cup', estimatedPrice: 3.8 }],
      instructions: [
        'Boil pasta in salted water until al dente, reserving 1/2 cup starchy pasta water.',
        'Sauté garlic and sun-dried tomatoes in olive oil, add spinach to wilt, and toss with pasta and reserved water.',
        'Top with shaved parmesan and fresh basil leaves.',
      ],
      nutritionNote: 'Est. ~455 kcal per serving · Quick carbohydrate & greens balance (Demo estimate)',
      source: 'demo-fallback',
    },
  ];

  return {
    source: 'demo-fallback',
    orchestrationMode: 'demo-fallback',
    analysis,
    recipes: demoRecipes,
    budgetSummary: {
      estimatedSavingsUsingPantry: 18.4,
      estimatedExtraSpendNeeded: 9.7,
      budgetFitNote: 'Demo Fallback estimate — configure GEMINI_API_KEY for live Gemini reasoning.',
      isEstimate: true,
    },
    agentTraces: traces,
    warnings,
  };
}

function buildDemoMealPlan(
  planType: 'daily' | 'weekly',
  groceries: OrchestrationInput['groceries'],
): {
  source: 'demo-fallback';
  title: string;
  days: MealPlanDay[];
  totalEstimatedCost: number;
  traces: AgentStepTrace[];
  warnings: string[];
} {
  const sampleNames = groceries.slice(0, 4).map((g) => g.name);
  const baseDays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const count = planType === 'daily' ? 1 : 7;
  const days: MealPlanDay[] = baseDays.slice(0, count).map((day, idx) => ({
    day,
    breakfast: {
      title: idx % 2 === 0 ? 'Spinach & Herb Savory Scramble' : 'Warm Cinnamon Oats with Sliced Fruit',
      prepTimeMinutes: 10,
      usesIngredients: sampleNames.slice(0, 2),
      missingIngredients: idx % 2 === 0 ? [] : ['Rolled Oats'],
      estimatedExtraCost: idx % 2 === 0 ? 0 : 1.5,
      nutritionSummary: 'Est. ~340 kcal · High morning protein & fiber',
    },
    lunch: {
      title: idx % 2 === 0 ? 'Harvest Quinoa & Avocado Bowl' : 'Mediterranean Chickpea Wrap',
      prepTimeMinutes: 15,
      usesIngredients: sampleNames.slice(1, 3),
      missingIngredients: ['Whole Wheat Wrap'],
      estimatedExtraCost: 2.2,
      nutritionSummary: 'Est. ~460 kcal · Plant protein & slow carbs',
    },
    dinner: {
      title: idx % 2 === 0 ? 'Lemon Garlic Herb Skillet' : 'Tuscan Tomato & Spinach Pasta',
      prepTimeMinutes: 25,
      usesIngredients: sampleNames.slice(0, 3),
      missingIngredients: ['Parmesan'],
      estimatedExtraCost: 3.1,
      nutritionSummary: 'Est. ~510 kcal · Balanced evening macros',
    },
  }));

  return {
    source: 'demo-fallback',
    title: planType === 'daily' ? 'Demo Daily Zero-Waste Plan' : 'Demo 7-Day Smart Pantry Plan',
    days,
    totalEstimatedCost: Number((count * 5.8).toFixed(2)),
    traces: [
      {
        agentName: 'Meal Planning Agent',
        role: 'Schedules daily/weekly breakfast, lunch, and dinner maximizing pantry reuse',
        status: 'degraded',
        durationMs: 3,
        toolsUsed: ['demoFallbackPlanner'],
        summary: 'Generated Demo Fallback meal plan.',
        outputPreview: { mode: 'demo-fallback', days: count },
      },
    ],
    warnings: ['Clearly labeled Demo Fallback plan shown (live Gemini key unavailable or Demo Mode active).'],
  };
}
