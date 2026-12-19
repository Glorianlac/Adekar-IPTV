from .base import BaseResolver
from .stream4free import Stream4FreeResolver


class ResolverRegistry:
    def __init__(self):
        self._resolvers: dict[str, BaseResolver] = {
            "stream4free": Stream4FreeResolver(),
        }

    def get(self, name: str) -> BaseResolver:
        if name not in self._resolvers:
            raise KeyError(f"Resolver inconnu : {name}")
        return self._resolvers[name]

    def resolve(self, resolver_name: str, key: str, ttl: int | None = None):
        return self.get(resolver_name).resolve(key, ttl=ttl)
