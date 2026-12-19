import re
import time
import requests
from .base import BaseResolver, ResolvedStream


class Stream4FreeResolver(BaseResolver):
    name = "stream4free"
    default_ttl = 90

    def __init__(self, base_url: str = "https://www.stream4free.tv", timeout: int = 10):
        super().__init__()
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.session = requests.Session()
        self.session.headers.update({
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
            "Referer": f"{self.base_url}/",
            "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
        })

    def _extract_m3u8(self, html: str) -> str | None:
        patterns = [
            r'<source\b[^>]*\bsrc=["\']([^"\']+\.m3u8[^"\']*)["\']',
            r'["\'](https?://[^"\']+\.m3u8[^"\']*)["\']',
        ]
        for pattern in patterns:
            match = re.search(pattern, html, flags=re.IGNORECASE)
            if match:
                return match.group(1).replace("&amp;", "&").replace("\\/", "/").strip()
        return None

    def _is_valid_hls(self, url: str, headers: dict) -> bool:
        try:
            r = self.session.get(url, headers=headers, timeout=self.timeout)
            ctype = r.headers.get("Content-Type", "").lower()
            return r.status_code == 200 and (
                "#EXTM3U" in r.text
                or "#EXT-X-STREAM-INF" in r.text
                or "mpegurl" in ctype
                or "m3u" in ctype
            )
        except requests.RequestException:
            return False

    def _fetch_stream(self, slug: str) -> ResolvedStream | None:
        page_url = f"{self.base_url}/{slug.lstrip('/')}"
        try:
            r = self.session.get(page_url, timeout=self.timeout)
            if r.status_code != 200:
                return None

            m3u8 = self._extract_m3u8(r.text)
            if not m3u8:
                return None

            headers = {
                "User-Agent": self.session.headers["User-Agent"],
                "Referer": f"{self.base_url}/",
                "Origin": self.base_url,
            }
            if not self._is_valid_hls(m3u8, headers):
                return None

            return ResolvedStream(url=m3u8, headers=headers, expires_at=time.time() + self.default_ttl)
        except requests.RequestException:
            return None
