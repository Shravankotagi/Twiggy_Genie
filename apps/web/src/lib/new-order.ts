import type { OrderResponse, OrderStatus } from '@/lib/contracts';

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return status === 'DELIVERED' || status === 'CANCELLED';
}

/** Keep an in-progress order visible; hide a delivered/cancelled order the user dismissed with New Order. */
export function resolveTrackedOrder(
  newest: OrderResponse | null,
  dismissedTerminalOrderId: string | null,
): OrderResponse | null {
  if (!newest) {
    return null;
  }
  if (
    dismissedTerminalOrderId &&
    newest.id === dismissedTerminalOrderId &&
    isTerminalOrderStatus(newest.status)
  ) {
    return null;
  }
  return newest;
}

export function shouldClearDismissal(
  newest: OrderResponse | null,
  dismissedTerminalOrderId: string | null,
): boolean {
  if (!dismissedTerminalOrderId) {
    return false;
  }
  if (!newest) {
    return true;
  }
  return newest.id !== dismissedTerminalOrderId;
}
