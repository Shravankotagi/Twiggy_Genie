from __future__ import annotations

import time
from collections import deque


class SlidingWindowRateLimiter:
    """In-memory single-instance sliding window rate limiter with bounded bucket eviction."""

    def __init__(self, *, max_requests: int, window_seconds: float, max_keys: int = 10_000) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.max_keys = max_keys
        self._hits: dict[str, deque[float]] = {}
        self._checks = 0

    def _prune_stale(self, cutoff: float) -> None:
        stale = [k for k, dq in self._hits.items() if not dq or dq[-1] <= cutoff]
        for k in stale:
            del self._hits[k]
        while len(self._hits) >= self.max_keys:
            oldest_key = next(iter(self._hits))
            del self._hits[oldest_key]

    def check(self, key: str) -> bool:
        now = time.monotonic()
        cutoff = now - self.window_seconds
        self._checks += 1
        if self._checks % 128 == 0 or (key not in self._hits and len(self._hits) >= self.max_keys):
            self._prune_stale(cutoff)
        bucket = self._hits.setdefault(key, deque())
        while bucket and bucket[0] <= cutoff:
            bucket.popleft()
        if len(bucket) >= self.max_requests:
            return False
        bucket.append(now)
        return True
