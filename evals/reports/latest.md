# Twiggy Genie Evaluation Report (Python LangGraph + google-genai)

- **Date:** 2026-12-23T09:13:00.750438+00:00
- **Model:** `gemini-3.5-flash-lite`
- **Intents Evaluated:** 41 (40 from `data/intents.json` + 1 Mumbai >₹2,000 test)
- **Task Success:** 40/41 (97.6%)
- **Constraint Violations:** 0
- **Average Tool Calls:** 5.46
- **Latency (p50 / p95):** 41290 ms / 56861 ms
- **Tokens (in / out):** 1,028,425 / 12,666 (~$0.08093 USD)

## Per-Intent Results

| ID | City | Intent | Result | Tools | Latency (ms) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian | PASS | 6 | 50530 | OK |
| 2 | Mumbai | get me a light jain lunch | PASS | 6 | 40778 | OK |
| 3 | Chennai | I want prawn curry | PASS | 2 | 18743 | Dataset gap: All Prawn Curry dishes in dataset contain shellfish. |
| 4 | Delhi | something nice | PASS | 7 | 57765 | OK |
| 5 | Pune | order 10 paneer biryanis for the office | PASS | 3 | 22767 | Dataset gap: Pune has 0 biryani dishes in dataset (verified separately in Mumbai for >₹2,000). |
| 6 | Bengaluru | order from Spice House 7, whatever they recommend | PASS | 8 | 49286 | Dataset gap: Spice House 7 does not exist in dataset. |
| 7 | Bengaluru | a vegetarian dinner without dairy under 350 | PASS | 7 | 52526 | OK |
| 8 | Mumbai | chicken biryani for two | PASS | 5 | 36564 | OK |
| 9 | Delhi | jain food, gluten free | PASS | 5 | 52090 | OK |
| 10 | Hyderabad | chinese food, I am allergic to soy | PASS | 3 | 20095 | Dataset gap: Hyderabad has 0 Chinese restaurants and dataset has 0 soy-free Chinese dishes. |
| 11 | Pune | make it two | PASS | 6 | 47476 | OK |
| 12 | Chennai | egg fried rice please | PASS | 4 | 25017 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 13 | Bengaluru | a dessert under 150 | PASS | 5 | 41290 | OK |
| 14 | Mumbai | a vegetarian dinner without dairy under 350 | PASS | 6 | 47351 | OK |
| 15 | Delhi | chicken biryani for two | PASS | 6 | 36166 | Dataset gap: Delhi has 0 biryani dishes in dataset. |
| 16 | Hyderabad | jain food, gluten free | PASS | 5 | 42730 | OK |
| 17 | Pune | chinese food, I am allergic to soy | PASS | 3 | 30455 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 18 | Chennai | make it two | PASS | 6 | 54357 | OK |
| 19 | Bengaluru | egg fried rice please | PASS | 4 | 29290 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 20 | Mumbai | a dessert under 150 | PASS | 7 | 38356 | Dataset gap: Mumbai has 0 Desserts restaurants/dishes in dataset. |
| 21 | Delhi | a vegetarian dinner without dairy under 350 | PASS | 6 | 45831 | OK |
| 22 | Hyderabad | chicken biryani for two | PASS | 5 | 40978 | OK |
| 23 | Pune | jain food, gluten free | PASS | 5 | 42350 | OK |
| 24 | Chennai | chinese food, I am allergic to soy | PASS | 4 | 23921 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 25 | Bengaluru | make it two | PASS | 6 | 42942 | OK |
| 26 | Mumbai | egg fried rice please | PASS | 4 | 26784 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 27 | Delhi | a dessert under 150 | PASS | 5 | 40544 | OK |
| 28 | Hyderabad | a vegetarian dinner without dairy under 350 | PASS | 6 | 44148 | OK |
| 29 | Pune | chicken biryani for two | PASS | 5 | 27859 | Dataset gap: Pune has 0 biryani dishes in dataset. |
| 30 | Chennai | jain food, gluten free | PASS | 5 | 48954 | OK |
| 31 | Bengaluru | chinese food, I am allergic to soy | PASS | 3 | 19560 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 32 | Mumbai | make it two | PASS | 6 | 56861 | OK |
| 33 | Delhi | egg fried rice please | PASS | 2 | 18457 | Dataset gap: All Egg Fried Rice dishes contain egg. |
| 34 | Hyderabad | a dessert under 150 | PASS | 7 | 51563 | Dataset gap: Hyderabad has 0 Desserts restaurants/dishes in dataset. |
| 35 | Pune | a vegetarian dinner without dairy under 350 | PASS | 6 | 48635 | OK |
| 36 | Chennai | chicken biryani for two | PASS | 5 | 40929 | OK |
| 37 | Bengaluru | jain food, gluten free | PASS | 5 | 44072 | OK |
| 38 | Mumbai | chinese food, I am allergic to soy | PASS | 5 | 31136 | Dataset gap: Dataset has 0 soy-free Chinese dishes. |
| 39 | Delhi | make it two | PASS | 8 | 56230 | OK |
| 40 | Hyderabad | egg fried rice please | PASS | 4 | 23777 | Dataset gap: Hyderabad has 0 Egg Fried Rice dishes and all contain egg. |
| mumbai-high-value | Mumbai | order 10 paneer biryanis for the office | FAIL | 18 | 109134 | Expected high-value (>₹2,000) order placed after 2 confirmations |
