import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OrderResponse } from './contracts.ts';
import {
  isTerminalOrderStatus,
  resolveTrackedOrder,
  shouldClearDismissal,
} from './new-order.ts';

function order(id: string, status: OrderResponse['status']): OrderResponse {
  return {
    id,
    userId: 'user-1',
    restaurantId: 'R085',
    restaurantName: 'Sweet Corner 85',
    confirmationId: 'conf-1',
    status,
    totalPaise: 27200,
    etaMinutes: 21,
    deliveryAddress: '12th Main Indiranagar',
    items: [],
    createdAt: '2026-12-27T08:00:00.000Z',
    updatedAt: '2026-12-27T08:00:00.000Z',
    events: [],
  };
}

describe('new order tracker reset', () => {
  it('treats delivered and cancelled orders as terminal', () => {
    assert.equal(isTerminalOrderStatus('DELIVERED'), true);
    assert.equal(isTerminalOrderStatus('CANCELLED'), true);
    assert.equal(isTerminalOrderStatus('PLACED'), false);
    assert.equal(isTerminalOrderStatus('OUT_FOR_DELIVERY'), false);
  });

  it('hides a dismissed delivered order and keeps a live order visible', () => {
    const delivered = order('ord-1', 'DELIVERED');
    const live = order('ord-2', 'PREPARING');
    assert.equal(resolveTrackedOrder(delivered, 'ord-1'), null);
    assert.equal(resolveTrackedOrder(live, 'ord-1')?.id, 'ord-2');
    assert.equal(resolveTrackedOrder(delivered, null)?.id, 'ord-1');
  });

  it('clears the dismissal once a newer order exists', () => {
    assert.equal(shouldClearDismissal(order('ord-2', 'PLACED'), 'ord-1'), true);
    assert.equal(shouldClearDismissal(order('ord-1', 'DELIVERED'), 'ord-1'), false);
    assert.equal(shouldClearDismissal(null, 'ord-1'), true);
  });
});
