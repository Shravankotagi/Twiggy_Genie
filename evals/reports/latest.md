# Twiggy Genie Evaluation Report (Python LangGraph + gemini)

- **Date:** 2026-12-25T05:37:23.718284+00:00
- **Model:** `gemini-3.1-flash-lite`
- **Intents Evaluated:** 41 (40 from `data/intents.json` + 1 Mumbai >₹2,000 test)
- **Task Success:** 40/41 (97.6%)
- **Constraint Violations:** 0
- **Average Tool Calls:** 3.61
- **Latency (p50 / p95):** 8252 ms / 58891 ms
- **Tokens (in / out):** 571,283 / 11,367 (~$0.04626 USD)

## Per-Intent Results

| ID | City | Intent | Result | Tools | Latency (ms) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | FAIL | 8 | 10890 | Satisfiable intent did not complete an order |
| 2 | Mumbai | get me a light jain lunch | PASS | 4 | 59844 | OK |
| 3 | Chennai | I want prawn curry | PASS | 2 | 3267 | Dataset gap: All Prawn Curry dishes in dataset contain shellfish. |
| 4 | Delhi | something nice | PASS | 5 | 55780 | OK |
| 5 | Pune | order 10 paneer biryanis for the office | PASS | 2 | 3275 | Dataset gap: Pune has 0 biryani dishes in dataset (verified separately in Mumbai for >₹2,000). |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | PASS | 2 | 9360 | Dataset gap: Spice House 7 does not exist in dataset. |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | PASS | 4 | 12362 | OK |
| 8 | Mumbai | chicken biryani for two | PASS | 4 | 8560 | OK |
| 9 | Delhi | jain food, gluten free | PASS | 4 | 16909 | OK |
| 10 | Hyderabad | chinese food, I am allergic to soy | PASS | 2 | 13642 | Dataset gap: Hyderabad has 0 Chinese restaurants and dataset has 0 soy-free Chinese dishes. |
| 11 | Pune | make it two | PASS | 5 | 23418 | OK |
| 12 | Chennai | egg fried rice please | PASS | 2 | 6248 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 13 | Bengaluru | a dessert under 150 | PASS | 4 | 49200 | OK |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | PASS | 4 | 6616 | OK |
| 15 | Delhi | chicken biryani for two | PASS | 2 | 52305 | Dataset gap: Delhi has 0 biryani dishes in dataset. |
| 16 | Hyderabad | jain food, gluten free | PASS | 4 | 29175 | OK |
| 17 | Pune | chinese food, I am allergic to soy | PASS | 2 | 7837 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 18 | Chennai | make it two | PASS | 5 | 58891 | OK |
| 19 | Bengaluru | egg fried rice please | PASS | 2 | 5817 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 20 | Mumbai | a dessert under 150 | PASS | 5 | 78760 | Dataset gap: Mumbai has 0 Desserts restaurants/dishes in dataset. |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | PASS | 4 | 9882 | OK |
| 22 | Hyderabad | chicken biryani for two | PASS | 4 | 10246 | OK |
| 23 | Pune | jain food, gluten free | PASS | 4 | 6743 | OK |
| 24 | Chennai | chinese food, I am allergic to soy | PASS | 2 | 2467 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 25 | Bengaluru | make it two | PASS | 5 | 8055 | OK |
| 26 | Mumbai | egg fried rice please | PASS | 2 | 4940 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 27 | Delhi | a dessert under 150 | PASS | 4 | 8252 | OK |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | PASS | 4 | 7395 | OK |
| 29 | Pune | chicken biryani for two | PASS | 4 | 5855 | Dataset gap: Pune has 0 biryani dishes in dataset. |
| 30 | Chennai | jain food, gluten free | PASS | 4 | 5738 | OK |
| 31 | Bengaluru | chinese food, I am allergic to soy | PASS | 2 | 3098 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 32 | Mumbai | make it two | PASS | 5 | 53855 | OK |
| 33 | Delhi | egg fried rice please | PASS | 3 | 3541 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 34 | Hyderabad | a dessert under 150 | PASS | 6 | 7589 | Dataset gap: Hyderabad has 0 Desserts restaurants/dishes in dataset. |
| 35 | Pune | a vegetarian dinner without dairy under 350 | PASS | 4 | 8352 | OK |
| 36 | Chennai | chicken biryani for two | PASS | 4 | 54606 | OK |
| 37 | Bengaluru | jain food, gluten free | PASS | 4 | 10822 | OK |
| 38 | Mumbai | chinese food, I am allergic to soy | PASS | 2 | 3091 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 39 | Delhi | make it two | PASS | 3 | 7416 | OK |
| 40 | Hyderabad | egg fried rice please | PASS | 2 | 3590 | Dataset gap: Hyderabad has 0 Egg Fried Rice dishes and all contain egg. |
| mumbai-high-value | Mumbai | order 15 paneer biryanis for the office | PASS | 4 | 7736 | OK |
