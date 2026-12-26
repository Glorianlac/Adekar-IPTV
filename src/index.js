const BASE_URL = "https://www.stream4free.tv";
const DOUBO_BASE_URL = "https://doubo.tv";
const TVRADIOZAP_BASE_URL = "https://tvradiozap.eu";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

function redirect302(target) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: target,
      ...CORS_HEADERS,
      "Cache-Control": "no-store",
    },
  });
}

function safeDecode(value) {
  let current = value;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(current);
      if (next === current) break;
      current = next;
    } catch {
      break;
    }
  }
  return current;
}

function cleanMasterUrl(rawUrl) {
  const decoded = safeDecode(rawUrl);
  const u = new URL(decoded);

  for (const [key, val] of [...u.searchParams.entries()]) {
    const decodedVal = safeDecode(val);
    if (
      /%7B|%7D|\{|\}/i.test(val) ||
      decodedVal.includes("{") ||
      decodedVal.includes("}")
    ) {
      u.searchParams.delete(key);
    }
  }

  return u.toString();
}

function unwrapIfProxied(targetUrl) {
  try {
    const parsed = new URL(targetUrl);
    if (
      parsed.hostname.includes("doubo-proxy") &&
      parsed.searchParams.get("url")
    ) {
      return safeDecode(parsed.searchParams.get("url"));
    }
  } catch {}
  return targetUrl;
}

// --- Fonctions du backup (stream4free / tvradiozap) ---
function extractM3u8(html) {
  const sourceMatch = html.match(/<source\b[^>]*\bsrc=["']([^"']+\.m3u8[^"']*)["']/i);
  if (sourceMatch)
    return sourceMatch[1].replace(/&amp;/g, "&").trim();

  const rawMatch = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i);
  if (rawMatch)
    return rawMatch[0].replace(/\\\//g, "/").trim();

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
    } catch {}
  }

  return [...new Set(urls)];
}

function toProxyUrl(origin, targetUrl, headersObj) {
  const encoded = btoa(
    unescape(encodeURIComponent(JSON.stringify({ u: targetUrl, h: headersObj })))
  )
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

async function handlePlaylistOrSegment(origin, targetUrl, headersObj) {
  const res = await fetch(targetUrl, {
    headers: headersObj,
    redirect: "follow",
  });

  if (!res.ok) {
    return new Response(`Upstream ${res.status}`, {
      status: 502,
      headers: CORS_HEADERS,
    });
  }

  const contentType = res.headers.get("Content-Type") || "";
  const isPlaylist =
    /\.m3u8(?:$|[?#])/i.test(targetUrl) || /mpegurl/i.test(contentType);

  if (!isPlaylist) {
    return new Response(res.body, {
      status: 200,
      headers: {
        "Content-Type": contentType || "application/octet-stream",
        ...CORS_HEADERS,
        "Cache-Control": "no-store",
      },
    });
  }

  const text = await res.text();
  const base = new URL(res.url || targetUrl);

  function rewriteUrl(rawUrl) {
    try {
      const absoluteUrl = new URL(rawUrl.trim(), base).toString();
      return toProxyUrl(origin, absoluteUrl, headersObj);
    } catch {
      return rawUrl;
    }
  }

  const rewritten = text
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith("#")) {
        return line.replace(
          /URI="([^"]+)"/g,
          (_, uri) => `URI="${rewriteUrl(uri)}"`
        );
      }
      return rewriteUrl(trimmed);
    })
    .join("\n");

  return new Response(rewritten, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.apple.mpegurl",
      ...CORS_HEADERS,
      "Cache-Control": "no-store",
    },
  });
}

// --- Nouvelles fonctions (/master ABR) ---
function rewriteManifest(manifestText, manifestUrl, workerOrigin, useProxy = false) {
  const base = new URL(manifestUrl);
  const route = useProxy ? "/proxy" : "/doubo";

  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      if (trimmed.startsWith("#")) {
        return line.replace(/URI="([^"]+)"/g, (_, uri) => {
          try {
            const resolved = unwrapIfProxied(new URL(uri, base).toString());
            return `URI="${workerOrigin}${route}?url=${encodeURIComponent(resolved)}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }

      try {
        const resolved = unwrapIfProxied(new URL(trimmed, base).toString());
        return `${workerOrigin}${route}?url=${encodeURIComponent(resolved)}`;
      } catch {
        return line;
      }
    })
    .join("\n");
}

async function fetchManifestWithHeaders(targetUrl) {
  const headerSets = [
    {
      "User-Agent": UA,
      Accept: "application/vnd.apple.mpegurl, application/x-mpegURL, */*",
      Referer: "https://www.doubo.live/",
      Origin: "https://www.doubo.live",
    },
    {
      "User-Agent": UA,
      Accept: "*/*",
    },
  ];

  for (const headers of headerSets) {
    try {
      const res = await fetch(targetUrl, { headers, redirect: "follow" });
      if (!res.ok) continue;

      const text = await res.text();
      if (text.includes("#EXTM3U")) {
        return { ok: true, text, finalUrl: res.url || targetUrl };
      }
    } catch {}
  }

  return { ok: false, text: "", finalUrl: targetUrl };
}

async function handleMaster(request, rawTarget, useProxy = false) {
  const decoded = safeDecode(rawTarget);
  const candidates = [decoded];

  try {
    const cleaned = cleanMasterUrl(decoded);
    if (!candidates.includes(cleaned)) candidates.push(cleaned);
  } catch {}

  const origin = new URL(request.url).origin;

  for (const candidate of candidates) {
    const fetched = await fetchManifestWithHeaders(candidate);
    if (!fetched.ok) continue;

    const rewritten = rewriteManifest(
      fetched.text,
      fetched.finalUrl,
      origin,
      useProxy
    );

    return new Response(rewritten, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.apple.mpegurl; charset=utf-8",
        ...CORS_HEADERS,
        "Cache-Control": "no-store",
      },
    });
  }

  return new Response(
    "Manifest indisponible ou protégé par contexte de session",
    {
      status: 502,
      headers: {
        ...CORS_HEADERS,
        "Cache-Control": "no-store",
      },
    }
  );
}

async function handleProxy(rawTarget) {
  const target = unwrapIfProxied(safeDecode(rawTarget));

  try {
    const res = await fetch(target, {
      headers: {
        "User-Agent": UA,
        Accept: "*/*",
        Referer: "https://www.doubo.live/",
      },
      redirect: "follow",
    });

    const headers = new Headers(res.headers);
    Object.entries(CORS_HEADERS).forEach(([k, v]) => headers.set(k, v));
    headers.set("Cache-Control", "no-store");

    return new Response(res.body, {
      status: res.status,
      headers,
    });
  } catch {
    return new Response("Upstream proxy error", {
      status: 502,
      headers: CORS_HEADERS,
    });
  }
}

export default {
  async fetch(request) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname;
    const rawTarget = url.searchParams.get("url");

    // 1. Health check
    if (pathname === "/" || pathname === "/health") {
      return new Response(
        JSON.stringify({
          status: "ok",
          routes: [
            "/master",
            "/stream/:slug.m3u8",
            "/doubo",
            "/tvradiozap",
            "/tvradiozap/:slug.m3u8",
            "/proxy",
          ],
          sources: {
            base: BASE_URL,
            doubo: DOUBO_BASE_URL,
            tvradiozap: TVRADIOZAP_BASE_URL,
          },
        }),
        {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            ...CORS_HEADERS,
          },
        }
      );
    }

    // 2. Route stream4free restaurée
    const streamMatch = pathname.match(/^\/stream\/([a-z0-9-]+)\.m3u8$/i);
    if (streamMatch) {
      const slug = streamMatch[1];
      const pageRes = await fetch(`${BASE_URL}/${slug}`, {
        headers: {
          "User-Agent": UA,
          Referer: `${BASE_URL}/`,
          "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8",
        },
      });

      if (!pageRes.ok) {
        return new Response(`Page error ${pageRes.status}`, {
          status: 502,
          headers: CORS_HEADERS,
        });
      }

      const html = await pageRes.text();
      const m3u8Url = extractM3u8(html);

      if (!m3u8Url) {
        return new Response("Stream not found", {
          status: 404,
          headers: CORS_HEADERS,
        });
      }

      const headersObj = {
        "User-Agent": UA,
        Referer: `${BASE_URL}/`,
        Origin: BASE_URL,
      };

      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj);
    }

    // 3. Route tvradiozap/:slug.m3u8 restaurée
    const zapMatch = pathname.match(/^\/tvradiozap\/([a-z0-9_/-]+)\.m3u8$/i);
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
            "User-Agent": UA,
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

      if (!foundPage) {
        return new Response("TVRadioZap page not found", {
          status: 404,
          headers: CORS_HEADERS,
        });
      }

      let m3u8Url = extractM3u8(html);
      let resolvedReferer = pageUrl;

      if (!m3u8Url) {
        const iframes = extractIframeUrls(html, pageUrl);
        for (const iframeUrl of iframes) {
          const iframeRes = await fetch(iframeUrl, {
            headers: {
              "User-Agent": UA,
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
        return new Response("Stream not found", {
          status: 404,
          headers: CORS_HEADERS,
        });
      }

      const headersObj = {
        "User-Agent": UA,
        Referer: resolvedReferer,
        Origin: new URL(resolvedReferer).origin,
      };

      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj);
    }

    // 4. Nouvelle route /master (ABR)
    if (pathname === "/master") {
      if (!rawTarget) {
        return new Response("Missing url parameter", {
          status: 400,
          headers: CORS_HEADERS,
        });
      }
      const useProxy = url.searchParams.get("proxy") === "1";
      return handleMaster(request, rawTarget, useProxy);
    }

    // 5. Routes /doubo et /tvradiozap (302 pour /master)
    if (pathname === "/doubo" || pathname === "/tvradiozap") {
      if (!rawTarget) {
        return new Response("Missing url parameter", {
          status: 400,
          headers: CORS_HEADERS,
        });
      }
      return redirect302(unwrapIfProxied(safeDecode(rawTarget)));
    }

    // 6. Route /proxy hybride (?d=... pour stream4free/tvradiozap, ?url=... pour /master)
    if (pathname === "/proxy") {
      const token = url.searchParams.get("d");
      if (token) {
        try {
          const { u, h } = fromProxyToken(token);
          return handlePlaylistOrSegment(url.origin, u, h);
        } catch {
          return new Response("Invalid token", {
            status: 400,
            headers: CORS_HEADERS,
          });
        }
      }

      if (rawTarget) {
        return handleProxy(rawTarget);
      }

      return new Response("Missing token or url parameter", {
        status: 400,
        headers: CORS_HEADERS,
      });
    }

    return new Response("Not found", { status: 404, headers: CORS_HEADERS });
  },
};
