from abc import ABC, abstractmethod
from dataclasses import dataclass
import time


@dataclass
class ResolvedStream:
    url: str
    headers: dict
    expires_at: float


class BaseResolver(ABC):
    name: str = "base"
    default_ttl: int = 90

    def __init__(self):
        self._cache: dict[str, ResolvedStream] = {}

    def resolve(self, key: str, ttl: int | None = None, force: bool = False) -> ResolvedStream | None:
        now = time.time()
        cached = self._cache.get(key)
        if cached and not force and cached.expires_at > now:
            return cached

        fresh = self._fetch_stream(key)
        if fresh:
            effective_ttl = ttl if ttl is not None else self.default_ttl
            fresh.expires_at = now + effective_ttl
            self._cache[key] = fresh
        return fresh

    @abstractmethod
    def _fetch_stream(self, key: str) -> ResolvedStream | None:
        ...
