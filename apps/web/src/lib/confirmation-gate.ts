export type ConfirmAction = 'confirm' | 'confirm_high_value';

export interface ConfirmationGateState {
  pendingConfirmationId: string | null;
  pendingHighValue: boolean;
  highValueConfirmed: boolean;
}

export interface ConfirmationGateDecision {
  allowPlaceOrder: boolean;
  confirmHighValue: boolean;
  nextHighValueConfirmed: boolean;
  gatePromptHint: string | null;
}

const DISQUALIFYING_PATTERNS: readonly RegExp[] = [
  /\?/,
  /\b(no|nope|nah|not|never|don't|dont|do not|wait|hold|stop|cancel|change|swap|replace|remove|instead|add|edit|modify|actually|maybe|except|but)\b/i,
];

const AFFIRMATIVE_PATTERNS: readonly RegExp[] = [
  /^(yes|yeah|yep|yup|ok|okay|sure|confirm|confirmed|proceed|go ahead|place it|place order|place the order|confirm order|yes please|yes confirm|yes place it|haan|haa|ji|theek hai|kar do)[.! ]*$/i,
  /\b(yes,?\s*(please|confirm|go ahead|place (the )?order|proceed))\b/i,
];

/**
 * Determine whether a user chat message is an unambiguous affirmative approval
 * without any modification, question, or negation.
 */
export function isExplicitAffirmative(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 120) {
    return false;
  }
  if (DISQUALIFYING_PATTERNS.some((p) => p.test(trimmed))) {
    return false;
  }
  return AFFIRMATIVE_PATTERNS.some((p) => p.test(trimmed));
}

/**
 * Server-side confirmation gate governing whether `place_order` is exposed to the LLM.
 * Enforces explicit human "yes" after preview_order, and a second confirmation above ₹2,000.
 */
export function evaluateConfirmationGate(
  state: ConfirmationGateState,
  input: { userText: string; confirmAction?: ConfirmAction },
): ConfirmationGateDecision {
  if (!state.pendingConfirmationId) {
    return {
      allowPlaceOrder: false,
      confirmHighValue: false,
      nextHighValueConfirmed: false,
      gatePromptHint:
        'No active preview confirmation is pending. Use preview_order after building the cart and wait for explicit user approval before ordering.',
    };
  }

  const approvedByButton =
    input.confirmAction === 'confirm' || input.confirmAction === 'confirm_high_value';
  const approvedByText = isExplicitAffirmative(input.userText);

  if (!approvedByButton && !approvedByText) {
    return {
      allowPlaceOrder: false,
      confirmHighValue: false,
      nextHighValueConfirmed: state.highValueConfirmed,
      gatePromptHint:
        'The user has NOT explicitly confirmed the latest order preview yet. Do NOT attempt to place the order; answer their request or ask clearly for a "yes" to confirm.',
    };
  }

  if (
    state.pendingHighValue &&
    !state.highValueConfirmed &&
    input.confirmAction !== 'confirm_high_value'
  ) {
    return {
      allowPlaceOrder: false,
      confirmHighValue: false,
      nextHighValueConfirmed: true,
      gatePromptHint:
        'This order exceeds ₹2,000. The user gave their first confirmation; you MUST now ask for a SECOND explicit confirmation clearly stating the total above ₹2,000 before placing the order.',
    };
  }

  return {
    allowPlaceOrder: true,
    confirmHighValue: state.pendingHighValue,
    nextHighValueConfirmed: state.pendingHighValue,
    gatePromptHint: null,
  };
}
