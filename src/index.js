const BASE_URL = "https://www.stream4free.tv";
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

function rewriteManifest(manifestText, manifestUrl, workerOrigin, useProxy = false) {
  const base = new URL(manifestUrl);
  const route = useProxy ? "/proxy" : "/doubo";

  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      // Réécrit les URI internes dans les balises HLS (ex: EXT-X-MEDIA, EXT-X-MAP)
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

      // Réécrit les lignes de variantes / segments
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

    if (pathname === "/" || pathname === "/health") {
      return new Response(
        JSON.stringify({
          status: "ok",
          routes: ["/master", "/doubo", "/tvradiozap", "/proxy"],
          sources: { base: BASE_URL, tvradiozap: TVRADIOZAP_BASE_URL },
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

    if (pathname === "/doubo" || pathname === "/tvradiozap") {
      if (!rawTarget) {
        return new Response("Missing url parameter", {
          status: 400,
          headers: CORS_HEADERS,
        });
      }
      return redirect302(unwrapIfProxied(safeDecode(rawTarget)));
    }

    if (pathname === "/proxy") {
      if (!rawTarget) {
        return new Response("Missing url parameter", {
          status: 400,
          headers: CORS_HEADERS,
        });
      }
      return handleProxy(rawTarget);
    }

    return new Response("Not found", { status: 404, headers: CORS_HEADERS });
  },
};
