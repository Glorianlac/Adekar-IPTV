const BASE_URL = "https://www.stream4free.tv";
const DOUBO_BASE_URL = "https://doubo.tv";
const TVRADIOZAP_BASE_URL = "https://tvradiozap.eu";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function extractM3u8(html) {
  const sourceMatch = html.match(/<source\b[^>]*\bsrc=["']([^"']+\.m3u8[^"']*)["']/i);
  if (sourceMatch) return sourceMatch[1].replace(/&amp;/g, "&").trim();

  const rawMatch = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i);
  if (rawMatch) return rawMatch[0].replace(/\\\//g, "/").trim();

  return null;
}

function extractIframeUrls(html, baseUrl) {
  const urls = [];
  const regex = /<iframe\b[^>]*\bsrc=["']([^"']+)["']/gi;
  let match;
  while ((match = regex.exec(html)) !== null) {
    const raw = match[1].replace(/&amp;/g, "&").trim();
    if (!raw || raw.startsWith("about:") || raw.includes("cdn-cgi")) continue;
    try {
      urls.push(new URL(raw, baseUrl).toString());
    } catch {
      // Ignore URL invalide
    }
  }
  return [...new Set(urls)];
}

function toProxyUrl(origin, targetUrl, headersObj) {
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify({ u: targetUrl, h: headersObj }))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `${origin}/proxy?d=${encoded}`;
}

function fromProxyToken(token) {
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - (b64.length % 4)) : "";
  return JSON.parse(decodeURIComponent(escape(atob(b64 + pad))));
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Endpoint principal : /stream/<slug>.m3u8 (Stream4Free)
    const match = url.pathname.match(/^\/stream\/([a-z0-9-]+)\.m3u8$/i);
    if (match) {
      const slug = match[1];
      const pageRes = await fetch(`${BASE_URL}/${slug}`, {
        headers: {
          "User-Agent": USER_AGENT,
          Referer: `${BASE_URL}/`,
          "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8",
        },
      });
      if (!pageRes.ok) return new Response(`Page error ${pageRes.status}`, { status: 502 });

      const html = await pageRes.text();
      const m3u8Url = extractM3u8(html);
      if (!m3u8Url) return new Response("Stream not found", { status: 404 });

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: `${BASE_URL}/`,
        Origin: BASE_URL,
      };
      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj);
    }

    // 1b. Endpoint Doubo TV : /doubo?url=<URL_M3U8>
    if (url.pathname === "/doubo") {
      const m3u8Url = url.searchParams.get("url");
      if (!m3u8Url) return new Response("Missing url parameter", { status: 400 });

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: `${DOUBO_BASE_URL}/`,
        Origin: DOUBO_BASE_URL,
      };
      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj);
    }

    // 1c. Endpoint TVRadioZap : /tvradiozap/<slug>.m3u8 ou /tvradiozap?url=<URL_M3U8>
    if (url.pathname === "/tvradiozap") {
      const directUrl = url.searchParams.get("url");
      if (!directUrl) return new Response("Missing url parameter", { status: 400 });

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: `${TVRADIOZAP_BASE_URL}/`,
        Origin: TVRADIOZAP_BASE_URL,
      };
      return handlePlaylistOrSegment(url.origin, directUrl, headersObj);
    }

    const zapMatch = url.pathname.match(/^\/tvradiozap\/([a-z0-9_/-]+)\.m3u8$/i);
    if (zapMatch) {
      const slug = zapMatch[1].replace(/^\/+/, "");
      const candidateUrls = [
        `${TVRADIOZAP_BASE_URL}/${slug}`,
        `${TVRADIOZAP_BASE_URL}/${slug}.html`,
        `${TVRADIOZAP_BASE_URL}/tv/${slug}.php`,
      ];

      let html = "";
      let pageUrl = candidateUrls[0];
      let foundPage = false;

      for (const candidate of candidateUrls) {
        const res = await fetch(candidate, {
          headers: {
            "User-Agent": USER_AGENT,
            Referer: `${TVRADIOZAP_BASE_URL}/`,
            "Accept-Language": "fr-FR,fr;q=0.9,ar;q=0.8,en-US;q=0.7",
          },
        });
        if (res.ok) {
          html = await res.text();
          pageUrl = candidate;
          foundPage = true;
          break;
        }
      }

      if (!foundPage) return new Response("TVRadioZap page not found", { status: 404 });

      let m3u8Url = extractM3u8(html);
      let resolvedReferer = pageUrl;

      if (!m3u8Url) {
        const iframes = extractIframeUrls(html, pageUrl);
        for (const iframeUrl of iframes) {
          const iframeRes = await fetch(iframeUrl, {
            headers: {
              "User-Agent": USER_AGENT,
              Referer: pageUrl,
              "Accept-Language": "fr-FR,fr;q=0.9,ar;q=0.8,en-US;q=0.7",
            },
          });
          if (!iframeRes.ok) continue;

          const iframeHtml = await iframeRes.text();
          m3u8Url = extractM3u8(iframeHtml);
          if (m3u8Url) {
            resolvedReferer = iframeUrl;
            break;
          }
        }
      }

      if (!m3u8Url) {
        return new Response(
          JSON.stringify(
            {
              pageUrl,
              iframes: extractIframeUrls(html, pageUrl),
              htmlPreview: html.slice(0, 1200),
            },
            null,
            2
          ),
          { status: 404, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: resolvedReferer,
        Origin: new URL(resolvedReferer).origin,
      };
      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj);
    }

    // 2. Proxy segments / sous-playlists / clés
    if (url.pathname === "/proxy") {
      const token = url.searchParams.get("d");
      if (!token) return new Response("Missing token", { status: 400 });
      try {
        const { u, h } = fromProxyToken(token);
        return handlePlaylistOrSegment(url.origin, u, h);
      } catch {
        return new Response("Invalid token", { status: 400 });
      }
    }

    return new Response("Not found", { status: 404 });
  },
};

async function handlePlaylistOrSegment(origin, targetUrl, headersObj) {
  const res = await fetch(targetUrl, { headers: headersObj });
  if (!res.ok) {
    return new Response(`Upstream ${res.status}`, { status: 502 });
  }

  const contentType = res.headers.get("Content-Type") || "";
  const isPlaylist =
    targetUrl.includes(".m3u8") ||
    contentType.includes("mpegurl") ||
    contentType.includes("x-mpegurl");

  if (!isPlaylist) {
    return new Response(res.body, {
      status: res.status,
      headers: {
        "Content-Type": contentType || "video/MP2T",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-store",
      },
    });
  }

  const text = await res.text();
  const base = new URL(targetUrl);

  const rewritten = text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Réécrit URI="..." (ex: #EXT-X-KEY, sous-titres, playlists alternatives)
      if (trimmed.startsWith("#") && trimmed.includes('URI="')) {
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          const abs = new URL(uri, base).toString();
          return `URI="${toProxyUrl(origin, abs, headersObj)}"`;
        });
      }

      if (trimmed.startsWith("#")) return line;

      const absUrl = new URL(trimmed, base).toString();
      return toProxyUrl(origin, absUrl, headersObj);
    })
    .join("\n");

  return new Response(rewritten, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.apple.mpegurl",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    },
  });
}
