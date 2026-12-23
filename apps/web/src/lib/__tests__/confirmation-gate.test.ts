import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { evaluateConfirmationGate, isExplicitAffirmative } from '../confirmation-gate.js';

describe('Genie server confirmation gate', () => {
  it('blocks place_order when no preview confirmation exists', () => {
    const decision = evaluateConfirmationGate(
      { pendingConfirmationId: null, pendingHighValue: false, highValueConfirmed: false },
      { userText: 'yes place the order' },
    );
    expect(decision.allowPlaceOrder).toBe(false);
  });

  it('rejects ambiguous, questioning, or modifying replies', () => {
    const confId = randomUUID();
    for (const text of [
      'make it two',
      'swap the paneer for something less spicy',
      'yes, but change address',
      'wait?',
      'no thanks',
      'maybe ok',
    ]) {
      expect(isExplicitAffirmative(text)).toBe(false);
      const decision = evaluateConfirmationGate(
        { pendingConfirmationId: confId, pendingHighValue: false, highValueConfirmed: false },
        { userText: text },
      );
      expect(decision.allowPlaceOrder).toBe(false);
    }
  });

  it('allows standard order <= 2000 on explicit yes or confirm button', () => {
    const confId = randomUUID();
    const byText = evaluateConfirmationGate(
      { pendingConfirmationId: confId, pendingHighValue: false, highValueConfirmed: false },
      { userText: 'yes' },
    );
    expect(byText.allowPlaceOrder).toBe(true);
    expect(byText.confirmHighValue).toBe(false);

    const byButton = evaluateConfirmationGate(
      { pendingConfirmationId: confId, pendingHighValue: false, highValueConfirmed: false },
      { userText: 'Please confirm', confirmAction: 'confirm' },
    );
    expect(byButton.allowPlaceOrder).toBe(true);
  });

  it('enforces two separate confirmations when total exceeds Rs 2,000', () => {
    const confId = randomUUID();

    // First "yes" only advances highValueConfirmed -> true, still blocks place_order
    const firstTurn = evaluateConfirmationGate(
      { pendingConfirmationId: confId, pendingHighValue: true, highValueConfirmed: false },
      { userText: 'yes' },
    );
    expect(firstTurn.allowPlaceOrder).toBe(false);
    expect(firstTurn.nextHighValueConfirmed).toBe(true);

    // Second "yes" unlocks place_order with confirmHighValue = true
    const secondTurn = evaluateConfirmationGate(
      {
        pendingConfirmationId: confId,
        pendingHighValue: true,
        highValueConfirmed: firstTurn.nextHighValueConfirmed,
      },
      { userText: 'yes, go ahead' },
    );
    expect(secondTurn.allowPlaceOrder).toBe(true);
    expect(secondTurn.confirmHighValue).toBe(true);
  });
});
