# ADR 005: Align search and menu ETA with max prep plus travel

- **Date:** 2026-12-26
- **Status:** Accepted

## Context

`docs/SPEC.md` defines delivery ETA as `max(prep_minutes) + travel`. Cart and order already used the slowest dish prep time. Search and menu in `src/twiggy/domain/catalog_service.py` previously used the minimum prep of matching safe dishes, so a restaurant could pass a tight `maxEtaMinutes` filter even when slower listed dishes could not arrive in that window.

## Decision

Search and menu ETA now use `max(prep_minutes)` of the same matching or safe dish set, then add distance-based travel through `calculate_eta_minutes`. `maxEtaMinutes` filters on that max-prep ETA.

## Consequences

Search, menu, cart, and order ETAs share the SPEC formula. A restaurant whose matching dishes have mixed prep times can drop out of a tight ETA search. That is the intended SPEC behavior. `tests/test_catalog_eta.py` covers the max-prep ETA and the tight `maxEtaMinutes` exclusion.
