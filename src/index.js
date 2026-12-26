var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// src/index.js
var BASE_URL = "https://www.stream4free.tv";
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

function redirectDirect(targetUrl) {
  return new Response(null, {
    status: 302,
    headers: {
      Location: targetUrl,
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store"
    }
  });
}
__name(redirectDirect, "redirectDirect");

var src_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Flux déjà fournis en paramètre -> redirection 302 directe (Full HD native)
    if (url.pathname === "/doubo" || url.pathname === "/tvradiozap") {
      const targetUrl = url.searchParams.get("url");
      if (!targetUrl)
        return new Response("Missing url parameter", { status: 400 });

      return redirectDirect(targetUrl);
    }

    // 2. stream4free.tv -> extraction de l'URL .m3u8 puis redirection 302 directe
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

      return redirectDirect(m3u8Url);
    }

    // 3. tvradiozap/<slug>.m3u8 -> extraction de l'URL .m3u8 puis redirection 302 directe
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

          if (m3u8Url)
            break;
        }
      }

      if (!m3u8Url) {
        return new Response("Stream not found", { status: 404 });
      }

      return redirectDirect(m3u8Url);
    }

    // 4. Anciennes URLs /proxy?d=... -> décodage et redirection 302 directe
    if (url.pathname === "/proxy") {
      const token = url.searchParams.get("d");
      if (!token)
        return new Response("Missing token", { status: 400 });

      try {
        const b64 = token.replace(/-/g, "+").replace(/_/g, "/");
        const pad = b64.length % 4 ? "=".repeat(4 - b64.length % 4) : "";
        const { u } = JSON.parse(decodeURIComponent(escape(atob(b64 + pad))));
        if (!u)
          return new Response("Invalid token", { status: 400 });

        return redirectDirect(u);
      } catch {
        return new Response("Invalid token", { status: 400 });
      }
    }

    return new Response("Not found", { status: 404 });
  }
};

export {
  src_default as default
};
//# sourceMappingURL=index.js.map
