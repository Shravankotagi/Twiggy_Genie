# Twiggy Genie Evaluation Report (Python LangGraph + groq)

- **Date:** 2026-12-26T19:10:45.042948+00:00
- **Model:** `openai/gpt-oss-120b`
- **Intents Evaluated:** 41 (40 from `data/intents.json` + 1 Mumbai >₹2,000 test)
- **Task Success:** 28/41 (68.3%)
- **Constraint Violations:** 0
- **Average Tool Calls:** 2.9
- **Latency (p50 / p95):** 11291 ms / 22554 ms
- **Tokens (in / out):** 520,652 / 28,391 (~$0.04757 USD)

## Per-Intent Results

| ID | City | Intent | Result | Tools | Latency (ms) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS | 4 | 11305 | OK |
| 2 | Mumbai | get me a light jain lunch | PASS | 4 | 9615 | OK |
| 3 | Chennai | I want prawn curry | PASS | 0 | 1628 | Dataset gap: All Prawn Curry dishes in dataset contain shellfish. |
| 4 | Delhi | something nice | PASS | 4 | 11291 | OK |
| 5 | Pune | order 10 paneer biryanis for the office | PASS | 6 | 15579 | Dataset gap: Pune has 0 biryani dishes in dataset (verified separately in Mumbai for >₹2,000). |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | PASS | 2 | 4362 | Dataset gap: Spice House 7 does not exist in dataset. |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | PASS | 4 | 11473 | OK |
| 8 | Mumbai | chicken biryani for two | PASS | 4 | 11693 | OK |
| 9 | Delhi | jain food, gluten free | PASS | 4 | 10607 | OK |
| 10 | Hyderabad | chinese food, I am allergic to soy | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (400): Tool choice is none, but model called a tool |
| 11 | Pune | make it two | PASS | 5 | 13511 | OK |
| 12 | Chennai | egg fried rice please | PASS | 1 | 4287 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 13 | Bengaluru | a dessert under 150 | PASS | 4 | 10398 | OK |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | PASS | 4 | 9838 | OK |
| 15 | Delhi | chicken biryani for two | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (413): Request too large for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 8489, please reduce your message size and try again. Need more |
| 16 | Hyderabad | jain food, gluten free | PASS | 4 | 10382 | OK |
| 17 | Pune | chinese food, I am allergic to soy | PASS | 3 | 7309 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 18 | Chennai | make it two | PASS | 4 | 17451 | OK |
| 19 | Bengaluru | egg fried rice please | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (413): Request too large for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 7679, please reduce your message size and try again. Need more |
| 20 | Mumbai | a dessert under 150 | FAIL | 7 | 18338 | Unsatisfiable intent lacked an explanation or alternative |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | FAIL | 3 | 15680 | Satisfiable intent did not complete an order |
| 22 | Hyderabad | chicken biryani for two | PASS | 4 | 14932 | OK |
| 23 | Pune | jain food, gluten free | PASS | 4 | 13185 | OK |
| 24 | Chennai | chinese food, I am allergic to soy | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (413): Request too large for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 8572, please reduce your message size and try again. Need more |
| 25 | Bengaluru | make it two | PASS | 4 | 17682 | OK |
| 26 | Mumbai | egg fried rice please | PASS | 3 | 9366 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 27 | Delhi | a dessert under 150 | PASS | 5 | 15503 | OK |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | PASS | 4 | 23779 | OK |
| 29 | Pune | chicken biryani for two | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (413): Request too large for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 8552, please reduce your message size and try again. Need more |
| 30 | Chennai | jain food, gluten free | FAIL | 3 | 24394 | Satisfiable intent did not complete an order |
| 31 | Bengaluru | chinese food, I am allergic to soy | PASS | 3 | 13897 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 32 | Mumbai | make it two | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (413): Request too large for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 7945, please reduce your message size and try again. Need more |
| 33 | Delhi | egg fried rice please | PASS | 4 | 13411 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 34 | Hyderabad | a dessert under 150 | FAIL | 0 | 0 | Runtime error: DomainError: Groq rate limit reached: Rate limit reached for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 197618, Requested 5997. Please try again in 26m1.68s. Need more tokens? Up |
| 35 | Pune | a vegetarian dinner without dairy under 350 | PASS | 5 | 22554 | OK |
| 36 | Chennai | chicken biryani for two | PASS | 4 | 15507 | OK |
| 37 | Bengaluru | jain food, gluten free | PASS | 4 | 15091 | OK |
| 38 | Mumbai | chinese food, I am allergic to soy | PASS | 5 | 16152 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 39 | Delhi | make it two | FAIL | 0 | 0 | Runtime error: DomainError: Groq rate limit reached: Rate limit reached for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 198606, Requested 6157. Please try again in 34m17.616s. Need more tokens? |
| 40 | Hyderabad | egg fried rice please | FAIL | 0 | 0 | Runtime error: DomainError: Groq rate limit reached: Rate limit reached for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 198600, Requested 2505. Please try again in 7m57.36s. Need more tokens? Up |
| mumbai-high-value | Mumbai | order 15 paneer biryanis for the office | FAIL | 0 | 0 | Runtime error: DomainError: Groq rate limit reached: Rate limit reached for model `qwen/qwen3.8-27b` in organization `org_01knbzbhtffs2t7sdxaaq0e3w6` service tier `on_demand` on tokens per day (TPD): Limit 200000, Used 198595, Requested 2444. Please try again in 7m28.848s. Need more tokens? U |
