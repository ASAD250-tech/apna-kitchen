from datetime import date, datetime
from typing import Any, Dict, List

from google.adk.agents import LlmAgent, ParallelAgent, SequentialAgent
from pydantic import BaseModel, Field


def calculate_expiry_urgency(expiry_date: str) -> Dict[str, Any]:
    """Deterministic tool: computes days remaining until an ingredient expires."""
    if not expiry_date:
        return {"days_remaining": 30, "urgency": "nominal"}
    try:
        parsed = datetime.strptime(expiry_date[:10], "%Y-%m-%d").date()
        diff = (parsed - date.today()).days
        urgency = "critical" if diff <= 2 else ("warning" if diff <= 4 else "nominal")
        return {"days_remaining": max(0, diff), "urgency": urgency}
    except ValueError:
        return {"days_remaining": 14, "urgency": "nominal"}


def compute_pantry_match_score(available_count: int, missing_count: int) -> int:
    """Deterministic tool: calculates percentage of recipe ingredients already in pantry."""
    total = available_count + missing_count
    if total <= 0:
        return 0
    return round((available_count / total) * 100)


def estimate_missing_cost(missing_items: List[Dict[str, Any]]) -> float:
    """Deterministic tool: estimates USD cost for missing ingredients."""
    total = 0.0
    for item in missing_items:
        total += float(item.get("estimatedPrice", 3.5))
    return round(total, 2)


class AgentAnalysisOutput(BaseModel):
    pantryStrengths: List[str] = Field(default_factory=list)
    categoryGaps: List[str] = Field(default_factory=list)
    wastePreventionTips: List[str] = Field(default_factory=list)


def build_root_orchestrator() -> SequentialAgent:
    """Constructs the 6-agent Google ADK hierarchy."""
    model_name = "gemini-4-hydrogen"

    ingredient_analysis_agent = LlmAgent(
        name="ingredient_analysis_agent",
        model=model_name,
        description="Evaluates available grocery categories, inventory strengths, and missing staples.",
        instruction=(
            "Analyze the user's grocery inventory JSON. Identify pantry strengths, missing staples, "
            "and practical preparation tips without inventing items."
        ),
        output_key="ingredient_analysis",
    )

    food_waste_agent = LlmAgent(
        name="food_waste_prevention_agent",
        model=model_name,
        description="Identifies items nearing expiration using calculate_expiry_urgency and ranks rescue priority.",
        instruction=(
            "Call calculate_expiry_urgency for items with expiry dates. Prioritize items expiring in 0-4 days "
            "and recommend immediate rescue actions."
        ),
        tools=[calculate_expiry_urgency],
        output_key="waste_priority",
    )

    recipe_recommendation_agent = LlmAgent(
        name="recipe_recommendation_agent",
        model=model_name,
        description="Synthesizes 3 tailored recipes prioritizing expiring items and calculating match percentage.",
        instruction=(
            "Use ingredient_analysis and waste_priority from session state to recommend 3 practical recipes. "
            "Call compute_pantry_match_score for each recipe and return structured recipe details."
        ),
        tools=[compute_pantry_match_score],
        output_key="recommended_recipes",
    )

    nutrition_agent = LlmAgent(
        name="nutrition_information_agent",
        model=model_name,
        description="Produces clearly labeled estimated macro summaries per serving.",
        instruction=(
            "Review recommended_recipes and attach an estimated nutritional note per serving. "
            "Always explicitly label values as estimates."
        ),
        output_key="nutrition_notes",
    )

    budget_agent = LlmAgent(
        name="budget_optimization_agent",
        model=model_name,
        description="Calculates pantry savings and estimated extra grocery spend.",
        instruction=(
            "Evaluate missing ingredients in recommended_recipes using estimate_missing_cost. "
            "Report estimated pantry savings and extra spend needed."
        ),
        tools=[estimate_missing_cost],
        output_key="budget_summary",
    )

    meal_planning_agent = LlmAgent(
        name="meal_planning_agent",
        model=model_name,
        description="Builds daily or weekly breakfast/lunch/dinner meal schedules maximizing reuse.",
        instruction=(
            "Construct a balanced meal plan using the prioritized expiring ingredients and recommended recipes."
        ),
        output_key="meal_plan_draft",
    )

    phase1_inventory = ParallelAgent(
        name="phase1_inventory_and_waste",
        sub_agents=[ingredient_analysis_agent, food_waste_agent],
    )

    phase3_enrichment = ParallelAgent(
        name="phase3_nutrition_and_budget",
        sub_agents=[nutrition_agent, budget_agent],
    )

    root_orchestrator = SequentialAgent(
        name="cart_to_kitchen_root_orchestrator",
        sub_agents=[
            phase1_inventory,
            recipe_recommendation_agent,
            phase3_enrichment,
            meal_planning_agent,
        ],
    )

    return root_orchestrator
