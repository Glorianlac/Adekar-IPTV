const DEFAULT_TTL_SECONDS = 240;

const sessionCache = new Map();
const samsungCatalogCache = new Map();

const DEFAULT_ALLOWED_HOSTS = [
  "cdn-redge.media",
  "tvradiozap.com",
  "ipv4.pluto.tv",
  "api.pluto.tv",
  "boot.pluto.tv",
  "siloh.pluto.tv",
  "service-stitcher.clusters.pluto.tv",
  "pluto.tv",
  "*.pluto.tv",
  "stream4free.tv",
  "data-stream.top",
  "ftven.fr",
  "vedge.infomaniak.com",
  "doubo.tv",
  "akamaihd.net",
  "akamaized.net",
  "cloudfront.net",
  "llnwd.net",
  "jmp2.uk",
];

function getAllowedHosts(env) {
  if (!env || !env.ALLOWED_HOSTS) return DEFAULT_ALLOWED_HOSTS;
  return env.ALLOWED_HOSTS
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
}

function isAllowedHost(hostname, allowedHosts) {
  const host = (hostname || "").toLowerCase();
  return allowedHosts.some((rule) => {
    if (rule.startsWith("*.")) {
      const suffix = rule.slice(1);
      return host === rule.slice(2) || host.endsWith(suffix);
    }
    return host === rule || host.endsWith(`.${rule}`);
  });
}

function corsHeaders(extra = {}) {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, OPTIONS",
    "access-control-allow-headers": "*",
    "access-control-expose-headers": "*",
    ...extra,
  };
}

function toProxiedUrl(rawUri, baseUrl, workerOrigin, proxyPath) {
  if (!rawUri) return rawUri;
  const trimmed = rawUri.trim();
  if (trimmed.startsWith(`${workerOrigin}${proxyPath}`)) return trimmed;

  try {
    const abs = new URL(trimmed, baseUrl).toString();
    return `${workerOrigin}${proxyPath}?url=${encodeURIComponent(abs)}`;
  } catch {
    return rawUri;
  }
}

function rewriteM3u8(manifestText, baseUrl, workerOrigin, proxyPath = "/proxy") {
  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;

      if (trimmed.startsWith("#")) {
        return line.replace(/URI=(["'])([^"']+)\1/g, (_, quote, uri) => {
          const proxied = toProxiedUrl(uri, baseUrl, workerOrigin, proxyPath);
          return `URI=${quote}${proxied}${quote}`;
        });
      }

      return toProxiedUrl(trimmed, baseUrl, workerOrigin, proxyPath);
    })
    .join("\n");
}

async function getPlutoSession(env, forceRefresh = false) {
  const region = (env?.PLUTO_REGION || "FR").toUpperCase();
  const ttlMs = (Number(env?.SESSION_TTL_SECONDS) || DEFAULT_TTL_SECONDS) * 1000;
  const cacheKey = `pluto:${region}`;
  const now = Date.now();

  const existing = sessionCache.get(cacheKey);
  if (!forceRefresh && existing && existing.expiresAt > now) {
    return existing.data;
  }

  const deviceId = crypto.randomUUID();
  const sid = crypto.randomUUID();

  const bootUrl =
    `https://boot.pluto.tv/v4/start?appName=web&appVersion=9.20.0` +
    `&deviceVersion=122.0.0&deviceModel=web&deviceMake=chrome&deviceType=web` +
    `&clientModelNumber=chrome` +
    `&clientID=${encodeURIComponent(deviceId)}&deviceId=${encodeURIComponent(deviceId)}` +
    `&sid=${encodeURIComponent(sid)}&serverSideAds=false`;

  const res = await fetch(bootUrl, {
    redirect: "follow",
    headers: {
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36",
      accept: "application/json, text/plain, */*",
    },
  });

  if (!res.ok) {
    const details = await res.text().catch(() => "");
    throw new Error(`Pluto boot HTTP ${res.status}: ${details.slice(0, 200)}`);
  }

  const json = await res.json();
  const jwt = json.sessionToken || json.jwt || json.token || "";
  const stitcherParams = json.stitcherParams || "";

  if (!jwt) {
    throw new Error("Pluto boot sans sessionToken");
  }

  const data = { jwt, stitcherParams, sid, deviceId, region };
  sessionCache.set(cacheKey, { data, expiresAt: now + ttlMs });
  return data;
}

async function handlePluto(request, env, channelId) {
  const url = new URL(request.url);
  let session = await getPlutoSession(env, false);

  const buildUrl = (s) =>
    `https://ipv4.pluto.tv/api/tn/video/playout/v2/stitch/hls/channel/${channelId}/master.m3u8` +
    `?jwt=${encodeURIComponent(s.jwt)}&includeExtendedEvents=true` +
    (s.stitcherParams ? `&${s.stitcherParams}` : "");

  const reqHeaders = {
    "user-agent": request.headers.get("user-agent") || "Mozilla/5.0",
    accept: "*/*",
    origin: "https://pluto.tv",
    referer: "https://pluto.tv/",
  };

  const masterUrl = buildUrl(session);
  let upstream = await fetch(masterUrl, { redirect: "follow", headers: reqHeaders });

  if (upstream.status === 401 || upstream.status === 403) {
    session = await getPlutoSession(env, true);
    const refreshedUrl = buildUrl(session);
    upstream = await fetch(refreshedUrl, { redirect: "follow", headers: reqHeaders });
    if (!upstream.ok) {
      const body = await upstream.text().catch(() => "");
      return new Response(`Pluto upstream ${upstream.status}: ${body.slice(0, 200)}`, {
        status: upstream.status,
        headers: corsHeaders({ "content-type": "text/plain; charset=utf-8" }),
      });
    }
    const manifest = await upstream.text();
    const rewritten = rewriteM3u8(manifest, upstream.url || refreshedUrl, url.origin, "/proxy");
    return new Response(rewritten, {
      status: 200,
      headers: corsHeaders({
        "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
        "cache-control": "no-store",
      }),
    });
  }

  if (!upstream.ok) {
    const body = await upstream.text().catch(() => "");
    return new Response(`Pluto upstream ${upstream.status}: ${body.slice(0, 200)}`, {
      status: upstream.status,
      headers: corsHeaders({ "content-type": "text/plain; charset=utf-8" }),
    });
  }

  const manifest = await upstream.text();
  const rewritten = rewriteM3u8(manifest, upstream.url || masterUrl, url.origin, "/proxy");

  return new Response(rewritten, {
    status: 200,
    headers: corsHeaders({
      "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
      "cache-control": "no-store",
    }),
  });
}

async function getSamsungCatalog(region, forceRefresh = false) {
  const code = (region || "fr").toLowerCase();
  const now = Date.now();
  const ttlMs = 15 * 60 * 1000;

  const cached = samsungCatalogCache.get(code);
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.channels;
  }

  const listUrl = `https://raw.githubusercontent.com/iptv-org/iptv/master/streams/${code}.m3u`;
  const res = await fetch(listUrl, {
    headers: { "user-agent": "Mozilla/5.0" },
  });

  if (!res.ok) {
    throw new Error(`Samsung/IPTV source HTTP ${res.status}`);
  }

  const text = await res.text();
  const map = new Map();
  let currentName = "";

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("#EXTINF:")) {
      const commaIdx = line.lastIndexOf(",");
      currentName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : "";
    } else if (line && !line.startsWith("#")) {
      const key = (currentName || line).toLowerCase();
      map.set(key, { name: currentName, url: line });
      const idMatch = line.match(/([A-Za-z0-9_-]{6,})/);
      if (idMatch) {
        map.set(idMatch[1].toLowerCase(), { name: currentName, url: line });
      }
      currentName = "";
    }
  }

  samsungCatalogCache.set(code, { channels: map, expiresAt: now + ttlMs });
  return map;
}

async function handleSamsung(request, env, channelKey) {
  const url = new URL(request.url);
  const region = (
    url.searchParams.get("region") ||
    env?.SAMSUNG_DEFAULT_REGION ||
    "fr"
  ).toLowerCase();
  const directUrl = url.searchParams.get("url");

  let targetUrl = directUrl;
  if (!targetUrl) {
    const catalog = await getSamsungCatalog(region, false);
    const entry = catalog.get(channelKey.toLowerCase());
    if (!entry) {
      return new Response(`Samsung channel not found: ${channelKey}`, {
        status: 404,
        headers: corsHeaders({ "content-type": "text/plain; charset=utf-8" }),
      });
    }
    targetUrl = entry.url;
  }

  const upstream = await fetch(targetUrl, {
    redirect: "follow",
    headers: {
      "user-agent": request.headers.get("user-agent") || "Mozilla/5.0",
      accept: "*/*",
    },
  });

  if (!upstream.ok) {
    return new Response(`Samsung upstream ${upstream.status}`, {
      status: upstream.status,
      headers: corsHeaders({ "content-type": "text/plain; charset=utf-8" }),
    });
  }

  const ct = upstream.headers.get("content-type") || "";
  const finalUrl = upstream.url || targetUrl;
  if (finalUrl.includes(".m3u8") || ct.toLowerCase().includes("mpegurl")) {
    const manifest = await upstream.text();
    const rewritten = rewriteM3u8(manifest, finalUrl, url.origin, "/proxy");
    return new Response(rewritten, {
      status: 200,
      headers: corsHeaders({
        "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
        "cache-control": "no-store",
      }),
    });
  }

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: 200,
    headers: corsHeaders({
      "content-type": ct || "application/octet-stream",
      "cache-control": "no-store",
    }),
  });
}

async function handleProxy(request, env, proxyPath = "/proxy") {
  const url = new URL(request.url);
  const target = url.searchParams.get("url");
  if (!target) {
    return new Response("Missing url", { status: 400, headers: corsHeaders() });
  }

  let parsed;
  try {
    parsed = new URL(target);
  } catch {
    return new Response("Invalid url", { status: 400, headers: corsHeaders() });
  }

  const allowedHosts = getAllowedHosts(env);
  if (!isAllowedHost(parsed.hostname, allowedHosts)) {
    return new Response(`Host not allowed: ${parsed.hostname}`, {
      status: 403,
      headers: corsHeaders(),
    });
  }

  const isPlutoHost =
    parsed.hostname === "pluto.tv" || parsed.hostname.endsWith(".pluto.tv");

  const forwardHeaders = {
    "user-agent": request.headers.get("user-agent") || "Mozilla/5.0",
    accept: "*/*",
    ...(isPlutoHost
      ? { origin: "https://pluto.tv", referer: "https://pluto.tv/" }
      : {}),
  };

  const range = request.headers.get("range");
  if (range) forwardHeaders.range = range;

  const upstream = await fetch(parsed.toString(), {
    method: request.method === "HEAD" ? "HEAD" : "GET",
    redirect: "follow",
    headers: forwardHeaders,
  });

  const ct = upstream.headers.get("content-type") || "";
  const finalUrl = upstream.url || parsed.toString();
  const isPlaylist =
    new URL(finalUrl).pathname.toLowerCase().endsWith(".m3u8") ||
    ct.toLowerCase().includes("mpegurl");

  if (upstream.ok && isPlaylist && request.method !== "HEAD") {
    const text = await upstream.text();
    const rewritten = rewriteM3u8(text, finalUrl, url.origin, proxyPath);
    return new Response(rewritten, {
      status: 200,
      headers: corsHeaders({
        "content-type": "application/vnd.apple.mpegurl; charset=utf-8",
        "cache-control": "no-store",
      }),
    });
  }

  const outHeaders = {
    "content-type": ct || "application/octet-stream",
  };
  const acceptRanges = upstream.headers.get("accept-ranges");
  const contentRange = upstream.headers.get("content-range");
  if (acceptRanges) outHeaders["accept-ranges"] = acceptRanges;
  if (contentRange) outHeaders["content-range"] = contentRange;

  return new Response(request.method === "HEAD" ? null : upstream.body, {
    status: upstream.status,
    headers: corsHeaders(outHeaders),
  });
}

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    try {
      const url = new URL(request.url);
      const rawPath = decodeURIComponent(url.pathname || "/");
      const path = rawPath.replace(/\/+$/, "") || "/";
      const allowedHosts = getAllowedHosts(env);

      if (path === "/" || path === "/health") {
        return new Response(
          JSON.stringify({
            ok: true,
            service: "pluto-samsung-worker",
            allowedHosts,
            routes: [
              "/stream/pluto-<channelId>.m3u8",
              "/stream/samsung-<channelKey>.m3u8?region=fr",
              "/proxy?url=...",
              "/doubo?url=...",
              "/s4f?url=...",
            ],
          }),
          { headers: corsHeaders({ "content-type": "application/json; charset=utf-8" }) }
        );
      }

      if (path === "/debug/ddc") {
        return new Response(
          JSON.stringify({
            worker: "pluto-samsung-worker",
            allowedHosts,
            time: new Date().toISOString(),
          }),
          { headers: corsHeaders({ "content-type": "application/json; charset=utf-8" }) }
        );
      }

      if (path === "/proxy" || path === "/doubo" || path === "/s4f") {
        return await handleProxy(request, env, path);
      }

      const plutoMatch = path.match(/\/stream\/pluto-([a-zA-Z0-9_-]+)\.m3u8$/i);
      if (plutoMatch) {
        return await handlePluto(request, env, plutoMatch[1]);
      }

      const samsungMatch = path.match(/\/stream\/samsung-([a-zA-Z0-9_-]+)\.m3u8$/i);
      if (samsungMatch) {
        return await handleSamsung(request, env, samsungMatch[1]);
      }

      return new Response(
        `Not found: raw=${url.pathname} normalized=${path}`,
        {
          status: 404,
          headers: corsHeaders({ "content-type": "text/plain; charset=utf-8" }),
        }
      );
    } catch (err) {
      return new Response(`Worker error: ${err?.message || String(err)}`, {
        status: 500,
        headers: corsHeaders({ "content-type": "text/plain; charset=utf-8" }),
      });
    }
  },
};
