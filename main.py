import json
import os
import time
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException
from google.adk.runners import Runner
from google.adk.sessions import InMemorySessionService
from google.genai import types
from pydantic import BaseModel, Field

from agents import build_root_orchestrator, calculate_expiry_urgency

app = FastAPI(title="Cart-to-Kitchen Google ADK Service", version="1.0.0")
session_service = InMemorySessionService()


class GroceryPayload(BaseModel):
    name: str
    category: str
    quantity: float
    unit: str
    expiryDate: str = ""
    purchasePrice: float = 0.0
    status: str = "available"


class OrchestrateRequest(BaseModel):
    groceries: List[GroceryPayload]
    preferences: Dict[str, Any] = Field(default_factory=dict)


@app.get("/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "cart-to-kitchen-adk",
        "geminiConfigured": bool(os.getenv("GEMINI_API_KEY")),
    }


@app.post("/orchestrate/recipes")
async def orchestrate_recipes(req: OrchestrateRequest) -> Dict[str, Any]:
    if not os.getenv("GEMINI_API_KEY"):
        raise HTTPException(status_code=503, detail="GEMINI_API_KEY not configured for ADK service.")

    start = time.time()
    orchestrator = build_root_orchestrator()
    runner = Runner(
        agent=orchestrator,
        app_name="cart_to_kitchen_adk",
        session_service=session_service,
    )

    session = await session_service.create_session(
        app_name="cart_to_kitchen_adk",
        user_id="api_caller",
    )

    user_message = types.Content(
        role="user",
        parts=[
            types.Part(
                text=json.dumps(
                    {
                        "groceries": [g.model_dump() for g in req.groceries],
                        "preferences": req.preferences,
                    }
                )
            )
        ],
    )

    events_trace: List[Dict[str, Any]] = []
    async for event in runner.run_async(
        user_id="api_caller",
        session_id=session.id,
        new_message=user_message,
    ):
        if event.author:
            events_trace.append({"agent": event.author, "final": event.is_final_response()})

    updated_session = await session_service.get_session(
        app_name="cart_to_kitchen_adk",
        user_id="api_caller",
        session_id=session.id,
    )
    state = updated_session.state if updated_session else {}

    expiring = []
    for item in req.groceries:
        urgency = calculate_expiry_urgency(item.expiryDate)
        if urgency["days_remaining"] <= 5:
            expiring.append(
                {
                    "name": item.name,
                    "daysRemaining": urgency["days_remaining"],
                    "urgency": urgency["urgency"],
                    "suggestedAction": "Use in priority recipe",
                }
            )

    duration_ms = int((time.time() - start) * 1000)
    return {
        "source": "gemini-adk",
        "orchestrationMode": "adk-python",
        "state": state,
        "expiringSoon": expiring,
        "agentTraces": [
            {
                "agentName": "Google ADK Root Orchestrator",
                "role": "Sequential & Parallel ADK Runner executing 6 specialized LlmAgents",
                "status": "completed",
                "durationMs": duration_ms,
                "summary": f"Completed {len(events_trace)} ADK agent event steps.",
                "toolsUsed": ["google-adk", "calculate_expiry_urgency", "compute_pantry_match_score"],
                "outputPreview": {"events": len(events_trace)},
            }
        ],
        "warnings": [],
    }
