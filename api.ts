import { Router } from 'express';
import { z } from 'zod';
import { getServerConfig } from '../config/env.ts';
import { challengeExtensionRegistry } from '../extensions/registry.ts';
import {
  optionalFirebaseOrDemo,
  requireFirebaseAuth,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { createRateLimiter } from '../middleware/rateLimit.ts';
import {
  runIngredientAnalysisOnly,
  runMealPlanOrchestration,
  runMultiAgentRecipeOrchestration,
} from '../services/adkOrchestrator.ts';
import { getGeminiClient } from '../services/geminiClient.ts';

const GroceryInputSchema = z.object({
  name: z.string().min(1).max(120),
  category: z.string().min(1).max(60),
  quantity: z.number().min(0).max(100000),
  unit: z.string().min(1).max(30),
  expiryDate: z.string().max(40).default(''),
  purchasePrice: z.number().min(0).max(100000).default(0),
  status: z.string().max(30).default('available'),
});

const AnalyzeRequestSchema = z.object({
  groceries: z.array(GroceryInputSchema).max(100),
  preferences: z
    .object({
      dietaryPreferences: z.array(z.string().max(40)).max(12).optional(),
      cuisinePreference: z.string().max(60).optional(),
      maxCookTimeMinutes: z.number().min(5).max(300).optional(),
      servings: z.number().min(1).max(20).optional(),
      weeklyBudget: z.number().min(0).max(10000).optional(),
      focusOnExpiring: z.boolean().optional(),
    })
    .default({}),
  allowDemoFallback: z.boolean().optional(),
});

const MealPlanRequestSchema = z.object({
  groceries: z.array(GroceryInputSchema).max(100),
  planType: z.enum(['daily', 'weekly']).default('weekly'),
  dietaryPreferences: z.array(z.string().max(40)).max(12).optional(),
  weeklyBudget: z.number().min(0).max(10000).optional(),
  allowDemoFallback: z.boolean().optional(),
});

const CostEstimateRequestSchema = z.object({
  items: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        quantity: z.number().min(0).max(1000),
        unit: z.string().min(1).max(30),
        estimatedPrice: z.number().min(0).max(10000).optional(),
      }),
    )
    .max(60),
  weeklyBudget: z.number().min(0).max(10000).default(120),
});

export function createApiRouter(): Router {
  const router = Router();
  const aiLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 25 });

  router.get('/health', (_req, res) => {
    const cfg = getServerConfig();
    res.json({
      status: 'ok',
      service: 'cart-to-kitchen-api',
      capabilities: {
        geminiConfigured: Boolean(getGeminiClient()),
        adkPythonConfigured: Boolean(cfg.adkServiceUrl),
        firebaseProjectConfigured: Boolean(cfg.firebaseProjectId),
      },
      timestamp: new Date().toISOString(),
    });
  });

  router.post('/auth/verify', requireFirebaseAuth, (req: AuthenticatedRequest, res) => {
    res.json({
      verified: true,
      user: req.user,
    });
  });

  router.post('/ai/analyze-ingredients', optionalFirebaseOrDemo, aiLimiter, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = AnalyzeRequestSchema.parse(req.body);
      const result = await runIngredientAnalysisOnly({
        groceries: parsed.groceries,
        preferences: parsed.preferences,
        allowDemoFallback: parsed.allowDemoFallback ?? Boolean(req.user?.isDemo),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/ai/generate-recipes', optionalFirebaseOrDemo, aiLimiter, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = AnalyzeRequestSchema.parse(req.body);
      const result = await runMultiAgentRecipeOrchestration({
        groceries: parsed.groceries,
        preferences: parsed.preferences,
        allowDemoFallback: parsed.allowDemoFallback ?? Boolean(req.user?.isDemo),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/ai/generate-meal-plan', optionalFirebaseOrDemo, aiLimiter, async (req: AuthenticatedRequest, res, next) => {
    try {
      const parsed = MealPlanRequestSchema.parse(req.body);
      const result = await runMealPlanOrchestration({
        groceries: parsed.groceries,
        planType: parsed.planType,
        dietaryPreferences: parsed.dietaryPreferences,
        weeklyBudget: parsed.weeklyBudget,
        allowDemoFallback: parsed.allowDemoFallback ?? Boolean(req.user?.isDemo),
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post('/ai/estimate-costs', optionalFirebaseOrDemo, aiLimiter, (req, res, next) => {
    try {
      const parsed = CostEstimateRequestSchema.parse(req.body);
      const totalEstimatedCost = Number(
        parsed.items
          .reduce((sum, item) => sum + (item.estimatedPrice ?? 3.5) * Math.max(1, item.quantity > 10 ? 1 : item.quantity), 0)
          .toFixed(2),
      );
      res.json({
        totalEstimatedCost,
        weeklyBudget: parsed.weeklyBudget,
        remainingBudget: Number((parsed.weeklyBudget - totalEstimatedCost).toFixed(2)),
        isEstimate: true,
        note: 'Estimated cost based on category unit benchmarks.',
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/architecture/agents', (_req, res) => {
    const cfg = getServerConfig();
    res.json({
      orchestrator: {
        name: 'Root Orchestrator Agent',
        runtime: cfg.adkServiceUrl ? 'Google ADK (Python) + Gemini 4 Hydrogen' : 'Node ADK Engine + Gemini 4 Hydrogen',
        pattern: 'Sequential Phase 1 (Analysis + Waste) -> Synthesis (Recipes) -> Parallel Phase 2 (Nutrition + Budget)',
      },
      agents: [
        {
          id: 'ingredient-analysis',
          name: 'Ingredient Analysis Agent',
          responsibility: 'Evaluates inventory density, pantry strengths, and missing foundational categories.',
          tools: ['inventoryCategorizer', 'gemini-4-hydrogen'],
        },
        {
          id: 'food-waste',
          name: 'Food Waste Prevention Agent',
          responsibility: 'Computes days remaining until expiry and prioritizes at-risk produce for rescue.',
          tools: ['computeExpiryMetrics'],
        },
        {
          id: 'recipe-recommendation',
          name: 'Recipe Recommendation Agent',
          responsibility: 'Generates pantry-matched recipes with match %, missing items, and step-by-step instructions.',
          tools: ['computePantryMatch', 'gemini-4-hydrogen'],
        },
        {
          id: 'nutrition-info',
          name: 'Nutrition Information Agent',
          responsibility: 'Provides estimated per-serving macro balance and dietary alignment notes.',
          tools: ['macroEstimator', 'gemini-4-hydrogen'],
        },
        {
          id: 'budget-optimization',
          name: 'Budget Optimization Agent',
          responsibility: 'Estimates pantry savings and extra spend needed for missing ingredients.',
          tools: ['costEstimator', 'gemini-4-hydrogen'],
        },
        {
          id: 'meal-planning',
          name: 'Meal Planning Agent',
          responsibility: 'Constructs daily and 7-day breakfast/lunch/dinner schedules minimizing waste.',
          tools: ['computeExpiryMetrics', 'gemini-4-hydrogen'],
        },
      ],
    });
  });

  router.get('/extensions', (_req, res) => {
    res.json({
      extensionAreaStatus: 'ready',
      description: 'Modular Event-Day Challenge extension registry supporting pluggable agent tools and API hooks.',
      modules: challengeExtensionRegistry.list(),
    });
  });

  router.post('/extensions/:id/invoke', optionalFirebaseOrDemo, async (req, res, next) => {
    try {
      const output = await challengeExtensionRegistry.invoke(req.params.id, req.body || {});
      res.json({ ok: true, output });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
