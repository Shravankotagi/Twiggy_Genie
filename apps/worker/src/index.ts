export interface WorkerHandle {
  stop: () => void;
}

/** Start the Postgres-backed order simulator loop (transition logic added in Phase 3). */
export function startOrderWorker(): WorkerHandle {
  return {
    stop: () => {
      // No-op in Phase 0 skeleton
    },
  };
}
