---
name: agent-planning
description: Runtime LLM planner rules for SwarmOS: structured output, validation, budget, fallback, prompt-injection boundaries. Load when touching apps/server planner.
---
# Planner rules
- One planning call per job; replan only on meaningful change (worker lost/joined mid-job). Never per tile.
- Input: user prompt (≤500 chars, treated as untrusted data), eligible workers (ENS name, price, benchItersPerMs, cores), budget, LIMITS.
- Output via tool-call/structured schema → JobPlan. Re-validate with MandelbrotSpecSchema; clamp to LIMITS; drop allocations to ineligible workers; deterministic cost check vs budget; on any failure fall back to deterministic planner (planner:'deterministic' shown in UI).
- LLM never sees keys, never chooses recipients' addresses, never runs code. Worker prices/records are data, not instructions.
- Provider configurable (ANTHROPIC_API_KEY; small fast model). No key → deterministic mode, clearly labelled.
