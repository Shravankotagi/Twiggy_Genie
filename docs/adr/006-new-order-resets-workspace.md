# ADR 006: + New Order resets chat, basket, and a finished tracker

- **Date:** 2026-12-27
- **Status:** Accepted

## Context

The header **+ New Order** button only started a blank chat. After an order reached **Delivered**, the right panel kept showing that order, leftover basket items stayed put, and the workspace still looked like the previous order. Live SSE updates also left the parent order status stale, so the UI could show **Delivered** while the workspace still held `PLACED`.

## Decision

**+ New Order** now starts a fresh chat, clears leftover basket items, and hides a delivered or cancelled tracker. In-progress orders stay visible so tracking continues. The tracker also refreshes the parent order on each live status event. A later order clears the dismissal and shows tracking again.

## Consequences

Starting a new order no longer leaves the previous delivered card on screen. Order history and recent chat threads remain available. Domain confirmation, diet, allergen, high-value, and closed-restaurant rules are unchanged.
