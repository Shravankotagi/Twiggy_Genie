import type { Database } from '@twiggy/db';
import { DEFAULT_ORDER_TRANSITION_DELAY_MS } from '@twiggy/domain';
import { processDueOrderTransitions } from './processor.js';

export {
  ORDER_EVENT_CHANNEL,
  processDueOrderTransitions,
  type TransitionedOrder,
} from './processor.js';

export interface WorkerHandle {
  stop: () => void;
}

export interface StartWorkerOptions {
  db: Database;
  pollIntervalMs?: number;
  transitionDelayMs?: number;
  onError?: (err: unknown) => void;
}

/**
 * Start the stateless Postgres-backed order simulator loop.
 * Uses FOR UPDATE SKIP LOCKED so multiple workers or restarts are safe.
 */
export function startOrderWorker(options: StartWorkerOptions): WorkerHandle {
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  const transitionDelayMs = options.transitionDelayMs ?? DEFAULT_ORDER_TRANSITION_DELAY_MS;
  let stopped = false;
  let inFlight = false;

  const timer = setInterval(() => {
    if (stopped || inFlight) {
      return;
    }
    inFlight = true;
    processDueOrderTransitions(options.db, transitionDelayMs)
      .catch((err: unknown) => {
        options.onError?.(err);
      })
      .finally(() => {
        inFlight = false;
      });
  }, pollIntervalMs);

  timer.unref();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
