# Twiggy Genie Evaluation Report (Python LangGraph + groq)

- **Date:** 2026-12-27T13:28:27.158194+00:00
- **Model:** `openai/gpt-oss-20b`
- **Intents Evaluated:** 41 (40 from `data/intents.json` + 1 Mumbai >₹2,000 test)
- **Task Success:** 35/41 (85.4%)
- **Constraint Violations:** 0
- **Average Tool Calls:** 3.61
- **Latency (p50 / p95):** 13068 ms / 18751 ms
- **Tokens (in / out):** 563,345 / 51,661 (~$0.05775 USD)

## Per-Intent Results

| ID | City | Intent | Result | Tools | Latency (ms) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | FAIL | 5 | 10007 | Satisfiable intent did not complete an order |
| 2 | Mumbai | get me a light jain lunch | PASS | 4 | 10560 | OK |
| 3 | Chennai | I want prawn curry | PASS | 5 | 14001 | Dataset gap: All Prawn Curry dishes in dataset contain shellfish. |
| 4 | Delhi | something nice | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (400): Failed to parse tool call arguments as JSON |
| 5 | Pune | order 10 paneer biryanis for the office | PASS | 4 | 14856 | Dataset gap: Pune has 0 biryani dishes in dataset (verified separately in Mumbai for >₹2,000). |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | PASS | 5 | 17283 | Dataset gap: Spice House 7 does not exist in dataset. |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | PASS | 4 | 15994 | OK |
| 8 | Mumbai | chicken biryani for two | PASS | 4 | 14218 | OK |
| 9 | Delhi | jain food, gluten free | PASS | 4 | 18722 | OK |
| 10 | Hyderabad | chinese food, I am allergic to soy | PASS | 7 | 22186 | Dataset gap: Hyderabad has 0 Chinese restaurants and dataset has 0 soy-free Chinese dishes. |
| 11 | Pune | make it two | PASS | 4 | 13485 | OK |
| 12 | Chennai | egg fried rice please | PASS | 4 | 15415 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 13 | Bengaluru | a dessert under 150 | PASS | 4 | 12799 | OK |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | PASS | 4 | 13190 | OK |
| 15 | Delhi | chicken biryani for two | PASS | 4 | 12041 | Dataset gap: Delhi has 0 biryani dishes in dataset. |
| 16 | Hyderabad | jain food, gluten free | PASS | 4 | 17052 | OK |
| 17 | Pune | chinese food, I am allergic to soy | PASS | 5 | 13292 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 18 | Chennai | make it two | PASS | 4 | 14704 | OK |
| 19 | Bengaluru | egg fried rice please | PASS | 2 | 8181 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 20 | Mumbai | a dessert under 150 | FAIL | 4 | 11238 | Unsatisfiable intent lacked an explanation or alternative |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | PASS | 4 | 10181 | OK |
| 22 | Hyderabad | chicken biryani for two | PASS | 4 | 9132 | OK |
| 23 | Pune | jain food, gluten free | PASS | 4 | 10993 | OK |
| 24 | Chennai | chinese food, I am allergic to soy | PASS | 1 | 3120 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 25 | Bengaluru | make it two | PASS | 5 | 14833 | OK |
| 26 | Mumbai | egg fried rice please | PASS | 1 | 2345 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 27 | Delhi | a dessert under 150 | PASS | 4 | 13000 | OK |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | PASS | 4 | 12972 | OK |
| 29 | Pune | chicken biryani for two | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (413): Request too large for model `qwen/qwen3.8-27b` in organization `org_01kxts953ee89t8hmndkvbsspk` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 7105, please reduce your message size and try again. Need more |
| 30 | Chennai | jain food, gluten free | PASS | 4 | 13068 | OK |
| 31 | Bengaluru | chinese food, I am allergic to soy | PASS | 4 | 13083 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 32 | Mumbai | make it two | PASS | 4 | 18751 | OK |
| 33 | Delhi | egg fried rice please | FAIL | 0 | 3711 | Unsatisfiable intent lacked an explanation or alternative |
| 34 | Hyderabad | a dessert under 150 | PASS | 5 | 14295 | Dataset gap: Hyderabad has 0 Desserts restaurants/dishes in dataset. |
| 35 | Pune | a vegetarian dinner without dairy under 350 | PASS | 4 | 16092 | OK |
| 36 | Chennai | chicken biryani for two | PASS | 4 | 11686 | OK |
| 37 | Bengaluru | jain food, gluten free | PASS | 4 | 16729 | OK |
| 38 | Mumbai | chinese food, I am allergic to soy | PASS | 1 | 3970 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 39 | Delhi | make it two | FAIL | 0 | 0 | Runtime error: DomainError: Groq API error (413): Request too large for model `qwen/qwen3.8-27b` in organization `org_01kxts953ee89t8hmndkvbsspk` service tier `on_demand` on input tokens per minute (ITPM): Limit 7000, Requested 8521, please reduce your message size and try again. Need more |
| 40 | Hyderabad | egg fried rice please | PASS | 4 | 10760 | Dataset gap: Hyderabad has 0 Egg Fried Rice dishes and all contain egg. |
| mumbai-high-value | Mumbai | order 15 paneer biryanis for the office | PASS | 6 | 29466 | OK |
