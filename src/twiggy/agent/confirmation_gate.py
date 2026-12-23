from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final, Literal

ConfirmAction = Literal["confirm", "confirm_high_value"]


@dataclass(frozen=True, slots=True)
class ConfirmationGateState:
    pending_confirmation_id: str | None
    pending_high_value: bool
    high_value_confirmed: bool


@dataclass(frozen=True, slots=True)
class ConfirmationGateDecision:
    allow_place_order: bool
    confirm_high_value: bool
    next_high_value_confirmed: bool
    gate_prompt_hint: str | None


_DISQUALIFYING_PATTERNS: Final[tuple[re.Pattern[str], ...]] = (
    re.compile(r"\?"),
    re.compile(
        r"\b(no|nope|nah|not|never|don't|dont|do not|wait|hold|stop|cancel|change|"
        r"swap|replace|remove|instead|add|edit|modify|actually|maybe|except|but)\b",
        re.IGNORECASE,
    ),
)

_AFFIRMATIVE_PATTERNS: Final[tuple[re.Pattern[str], ...]] = (
    re.compile(
        r"^(yes|yeah|yep|yup|ok|okay|sure|confirm|confirmed|proceed|go ahead|"
        r"place it|place order|place the order|confirm order|yes please|yes confirm|"
        r"yes place it|haan|haa|ji|theek hai|kar do)[.! ]*$",
        re.IGNORECASE,
    ),
    re.compile(
        r"\b(yes,?\s*(please|confirm|go ahead|place (the )?order|proceed))\b",
        re.IGNORECASE,
    ),
)


def is_explicit_affirmative(text: str) -> bool:
    """Return True only for unambiguous affirmative approvals without edits or negation."""
    trimmed = text.strip()
    if not trimmed or len(trimmed) > 120:
        return False
    if any(p.search(trimmed) for p in _DISQUALIFYING_PATTERNS):
        return False
    return any(p.search(trimmed) for p in _AFFIRMATIVE_PATTERNS)


def evaluate_confirmation_gate(
    state: ConfirmationGateState,
    *,
    user_text: str,
    confirm_action: ConfirmAction | None = None,
) -> ConfirmationGateDecision:
    """Server code gate withholding place_order until explicit user confirmation."""
    if not state.pending_confirmation_id:
        return ConfirmationGateDecision(
            allow_place_order=False,
            confirm_high_value=False,
            next_high_value_confirmed=False,
            gate_prompt_hint=(
                "No active preview confirmation is pending. Use preview_order after building "
                "the cart and wait for explicit user approval before ordering."
            ),
        )

    approved_by_button = confirm_action in ("confirm", "confirm_high_value")
    approved_by_text = is_explicit_affirmative(user_text)

    if not approved_by_button and not approved_by_text:
        has_cancel_or_edit = any(p.search(user_text.strip()) for p in _DISQUALIFYING_PATTERNS[1:])
        return ConfirmationGateDecision(
            allow_place_order=False,
            confirm_high_value=False,
            next_high_value_confirmed=(False if has_cancel_or_edit else state.high_value_confirmed),
            gate_prompt_hint=(
                "The user has NOT explicitly confirmed the latest order preview yet. "
                "Do NOT attempt to place the order; answer their request or ask clearly "
                'for a "yes" to confirm.'
            ),
        )

    if state.pending_high_value and not state.high_value_confirmed:
        return ConfirmationGateDecision(
            allow_place_order=False,
            confirm_high_value=False,
            next_high_value_confirmed=True,
            gate_prompt_hint=(
                "This order exceeds ₹2,000. The user gave their first confirmation; DO NOT call "
                "add_to_cart or preview_order again. Reply directly asking for a SECOND explicit "
                "confirmation clearly stating the total above ₹2,000."
            ),
        )

    return ConfirmationGateDecision(
        allow_place_order=True,
        confirm_high_value=state.pending_high_value,
        next_high_value_confirmed=state.pending_high_value,
        gate_prompt_hint=(
            f"The user explicitly confirmed preview '{state.pending_confirmation_id}'. "
            f"Call `place_order(confirmationId='{state.pending_confirmation_id}', "
            f"confirmHighValue={str(state.pending_high_value).lower()})` NOW. "
            "Do NOT call `preview_order` or `add_to_cart`."
        ),
    )
