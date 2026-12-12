# Architecture, API Contracts & Deployment Guide

## System Architecture
- **Frontend (`src/`)**: React 19, Vite, Tailwind CSS v4, React Router, Axios, Recharts, Lucide React.
- **Backend (`server.ts`, `server/`)**: Express REST API with Firebase ID token middleware (`server/middleware/auth.ts`), sliding-window rate limiting (`server/middleware/rateLimit.ts`), Zod input validation, and centralized error handling (`server/middleware/errorHandler.ts`).
- **Multi-Agent Orchestrator (`server/services/adkOrchestrator.ts` & `adk_service/`)**:
  - Phase 1 (Parallel): *Ingredient Analysis Agent* + *Food Waste Prevention Agent* (`computeExpiryMetrics`)
  - Phase 2 (Synthesis): *Recipe Recommendation Agent* (`computePantryMatch`)
  - Phase 3 (Parallel): *Nutrition Information Agent* + *Budget Optimization Agent*
  - Phase 4: *Meal Planning Agent*
  - Supports partial-failure degradation: if an enrichment agent errors, recipes still return with explicit warnings.

## REST API Endpoints
| Method | Endpoint | Auth | Purpose |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/health` | Public | Server & integration capability status |
| `POST` | `/api/auth/verify` | Bearer ID Token | Verifies Firebase ID token on server |
| `POST` | `/api/ai/analyze-ingredients` | Bearer or Demo | Ingredient & expiry urgency analysis |
| `POST` | `/api/ai/generate-recipes` | Bearer or Demo | Full 6-agent recipe orchestration |
| `POST` | `/api/ai/generate-meal-plan` | Bearer or Demo | Daily/7-day meal plan synthesis |
| `POST` | `/api/ai/estimate-costs` | Bearer or Demo | Shopping item cost estimator |
| `GET` | `/api/architecture/agents` | Public | Live multi-agent topology descriptor |
| `GET` | `/api/extensions` | Public | Registered Event-Day Challenge extensions |
| `POST` | `/api/extensions/:id/invoke` | Bearer or Demo | Invoke pluggable extension hook |

## Event-Day Challenge Modularity
New event-day requirements can register cleanly in `server/extensions/registry.ts` via `challengeExtensionRegistry.register(...)` without modifying core routes, Firestore security rules, or frontend shell components.

## Cloud Run Deployment
1. Build frontend assets: `npm run build`
2. Deploy Node.js full-stack app (`npm start`) to Cloud Run with `GEMINI_API_KEY` set as a Secret Manager environment variable.
3. Deploy `adk_service/` to Cloud Run (`adk_service/Dockerfile`) and set `ADK_SERVICE_URL` on the Node.js service.
