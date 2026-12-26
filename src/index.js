var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.js
var BASE_URL = "https://www.stream4free.tv";
var DOUBO_BASE_URL = "https://doubo.tv";
var TVRADIOZAP_BASE_URL = "https://tvradiozap.eu";
var USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

function extractM3u8(html) {
  const sourceMatch = html.match(/<source\b[^>]*\bsrc=["']([^"']+\.m3u8[^"']*)["']/i);
  if (sourceMatch)
    return sourceMatch[1].replace(/&amp;/g, "&").trim();

  const rawMatch = html.match(/https?:\/\/[^\s"'<>]+\.m3u8[^\s"'<>]*/i);
  if (rawMatch)
    return rawMatch[0].replace(/\\\//g, "/").trim();

  return null;
}
__name(extractM3u8, "extractM3u8");

function extractIframeUrls(html, baseUrl) {
  const urls = [];
  const regex = /<iframe\b[^>]*\bsrc=["']([^"']+)["']/gi;
  let match;

  while ((match = regex.exec(html)) !== null) {
    const raw = match[1].replace(/&amp;/g, "&").trim();

    if (!raw || raw.startsWith("about:") || raw.includes("cdn-cgi"))
      continue;

    try {
      urls.push(new URL(raw, baseUrl).toString());
    } catch {
    }
  }

  return [...new Set(urls)];
}
__name(extractIframeUrls, "extractIframeUrls");

function toProxyUrl(origin, targetUrl, headersObj) {
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify({
    u: targetUrl,
    h: headersObj
  }))))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

  return `${origin}/proxy?d=${encoded}`;
}
__name(toProxyUrl, "toProxyUrl");

function fromProxyToken(token) {
  const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
  const pad = b64.length % 4 ? "=".repeat(4 - b64.length % 4) : "";

  return JSON.parse(decodeURIComponent(escape(atob(b64 + pad))));
}
__name(fromProxyToken, "fromProxyToken");

var src_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const rangeHeader = request.headers.get("Range");

    const match = url.pathname.match(/^\/stream\/([a-z0-9-]+)\.m3u8$/i);

    if (match) {
      const slug = match[1];

      const pageRes = await fetch(`${BASE_URL}/${slug}`, {
        headers: {
          "User-Agent": USER_AGENT,
          Referer: `${BASE_URL}/`,
          "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8"
        }
      });

      if (!pageRes.ok)
        return new Response(`Page error ${pageRes.status}`, { status: 502 });

      const html = await pageRes.text();
      const m3u8Url = extractM3u8(html);

      if (!m3u8Url)
        return new Response("Stream not found", { status: 404 });

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: `${BASE_URL}/`,
        Origin: BASE_URL
      };

      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj, rangeHeader);
    }

    if (url.pathname === "/doubo") {
      const m3u8Url = url.searchParams.get("url");

      if (!m3u8Url)
        return new Response("Missing url parameter", { status: 400 });

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: `${DOUBO_BASE_URL}/`,
        Origin: DOUBO_BASE_URL
      };

      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj, rangeHeader);
    }

    if (url.pathname === "/tvradiozap") {
      const directUrl = url.searchParams.get("url");

      if (!directUrl)
        return new Response("Missing url parameter", { status: 400 });

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: `${TVRADIOZAP_BASE_URL}/`,
        Origin: TVRADIOZAP_BASE_URL
      };

      return handlePlaylistOrSegment(url.origin, directUrl, headersObj, rangeHeader);
    }

    const zapMatch = url.pathname.match(/^\/tvradiozap\/([a-z0-9_/-]+)\.m3u8$/i);

    if (zapMatch) {
      const slug = zapMatch[1].replace(/^\/+/, "");

      const candidateUrls = [
        `${TVRADIOZAP_BASE_URL}/${slug}`,
        `${TVRADIOZAP_BASE_URL}/${slug}.html`,
        `${TVRADIOZAP_BASE_URL}/tv/${slug}.php`
      ];

      let html = "";
      let pageUrl = candidateUrls[0];
      let foundPage = false;

      for (const candidate of candidateUrls) {
        const res = await fetch(candidate, {
          headers: {
            "User-Agent": USER_AGENT,
            Referer: `${TVRADIOZAP_BASE_URL}/`,
            "Accept-Language": "fr-FR,fr;q=0.9,ar;q=0.8,en-US;q=0.7"
          }
        });

        if (res.ok) {
          html = await res.text();
          pageUrl = candidate;
          foundPage = true;
          break;
        }
      }

      if (!foundPage)
        return new Response("TVRadioZap page not found", { status: 404 });

      let m3u8Url = extractM3u8(html);
      let resolvedReferer = pageUrl;

      if (!m3u8Url) {
        const iframes = extractIframeUrls(html, pageUrl);

        for (const iframeUrl of iframes) {
          const iframeRes = await fetch(iframeUrl, {
            headers: {
              "User-Agent": USER_AGENT,
              Referer: pageUrl,
              "Accept-Language": "fr-FR,fr;q=0.9,ar;q=0.8,en-US;q=0.7"
            }
          });

          if (!iframeRes.ok)
            continue;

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
          JSON.stringify({
            pageUrl,
            iframes: extractIframeUrls(html, pageUrl),
            htmlPreview: html.slice(0, 1200)
          }, null, 2),
          {
            status: 404,
            headers: {
              "Content-Type": "application/json; charset=utf-8"
            }
          }
        );
      }

      const headersObj = {
        "User-Agent": USER_AGENT,
        Referer: resolvedReferer,
        Origin: new URL(resolvedReferer).origin
      };

      return handlePlaylistOrSegment(url.origin, m3u8Url, headersObj, rangeHeader);
    }

    if (url.pathname === "/proxy") {
      const token = url.searchParams.get("d");

      if (!token)
        return new Response("Missing token", { status: 400 });

      try {
        const { u, h } = fromProxyToken(token);
        return handlePlaylistOrSegment(url.origin, u, h, rangeHeader);
      } catch {
        return new Response("Invalid token", { status: 400 });
      }
    }

    return new Response("Not found", { status: 404 });
  }
};

async function handlePlaylistOrSegment(origin, targetUrl, headersObj, rangeHeader = null) {
  const host = new URL(targetUrl).hostname;
  const isCdnManifest = /(?:akamaized\.net|cloudfront\.net|cdn-redge\.media)$/i.test(host);
  const baseHeaders = isCdnManifest
    ? { "User-Agent": (headersObj && headersObj["User-Agent"]) || USER_AGENT }
    : headersObj;
  const fetchHeaders = rangeHeader ? { ...baseHeaders, Range: rangeHeader } : baseHeaders;

  const res = await fetch(targetUrl, {
    headers: fetchHeaders,
    redirect: "follow"
  });

  if (!res.ok && res.status !== 206) {
    return new Response(`Upstream ${res.status}`, { status: 502 });
  }

  const contentType = res.headers.get("Content-Type") || "";

  const isPlaylist =
    /\.m3u8(?:$|[?#])/i.test(targetUrl) ||
    /mpegurl/i.test(contentType);

  if (!isPlaylist) {
    const outHeaders = {
      "Content-Type": contentType || "application/octet-stream",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store"
    };
    const acceptRanges = res.headers.get("Accept-Ranges");
    const contentRange = res.headers.get("Content-Range");
    const contentLength = res.headers.get("Content-Length");
    if (acceptRanges) outHeaders["Accept-Ranges"] = acceptRanges;
    if (contentRange) outHeaders["Content-Range"] = contentRange;
    if (contentLength) outHeaders["Content-Length"] = contentLength;

    return new Response(res.body, {
      status: res.status,
      headers: outHeaders
    });
  }

  const text = await res.text();
  const base = new URL(res.url || targetUrl);

  function isDirectMediaSegment(absUrl) {
    return /\.(?:ts|m4s|mp4|aac|m4a|vtt|webvtt)(?:$|[?#])/i.test(absUrl);
  }

  function rewriteUrl(rawUrl, forceProxy = false) {
    try {
      const absoluteUrl = new URL(rawUrl.trim(), base).toString();
      if (!forceProxy && isDirectMediaSegment(absoluteUrl)) {
        return absoluteUrl;
      }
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

      if (!trimmed)
        return line;

      if (trimmed.startsWith("#")) {
        const forceKeyOrMapProxy = /^#EXT-X-(?:KEY|MAP)\b/i.test(trimmed);
        return line.replace(
          /URI="([^"]+)"/g,
          (_, uri) => `URI="${rewriteUrl(uri, forceKeyOrMapProxy)}"`
        );
      }

      return rewriteUrl(trimmed, false);
    })
    .join("\n");

  return new Response(rewritten, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.apple.mpegurl",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store"
    }
  });
}
__name(handlePlaylistOrSegment, "handlePlaylistOrSegment");

export {
  src_default as default
};
//# sourceMappingURL=index.js.map
