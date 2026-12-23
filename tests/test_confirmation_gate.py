from __future__ import annotations

from twiggy.agent.confirmation_gate import (
    ConfirmationGateState,
    evaluate_confirmation_gate,
    is_explicit_affirmative,
)


def test_explicit_affirmative_filters_questions_and_edits() -> None:
    assert is_explicit_affirmative("yes") is True
    assert is_explicit_affirmative("Yes, confirm order!") is True
    assert is_explicit_affirmative("haan") is True

    assert is_explicit_affirmative("yes?") is False
    assert is_explicit_affirmative("yes but remove paneer") is False
    assert is_explicit_affirmative("no, cancel") is False
    assert is_explicit_affirmative("maybe wait") is False


def test_confirmation_gate_enforces_human_yes_and_high_value_double_confirm() -> None:
    empty = ConfirmationGateState(None, False, False)
    assert evaluate_confirmation_gate(empty, user_text="yes").allow_place_order is False

    normal_pending = ConfirmationGateState("conf-1", False, False)
    assert (
        evaluate_confirmation_gate(normal_pending, user_text="looks nice").allow_place_order
        is False
    )
    ok_normal = evaluate_confirmation_gate(normal_pending, user_text="yes")
    assert ok_normal.allow_place_order is True
    assert ok_normal.confirm_high_value is False

    hv_pending = ConfirmationGateState("conf-hv", True, False)
    first_yes = evaluate_confirmation_gate(hv_pending, user_text="yes")
    assert first_yes.allow_place_order is False
    assert first_yes.next_high_value_confirmed is True

    hv_step2 = ConfirmationGateState("conf-hv", True, True)
    second_yes = evaluate_confirmation_gate(hv_step2, user_text="yes, confirm order")
    assert second_yes.allow_place_order is True
    assert second_yes.confirm_high_value is True
