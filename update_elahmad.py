import html as html_lib
import re
import urllib.parse
import urllib.request
from pathlib import Path

PAGE_URL = "https://www.elahmad.ru/tv-arab-online/"
M3U_PATH = Path("playlist.m3u")
CHANNEL_NAME = "Programme national"
GROUP_TITLE = "Algérie"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Referer": PAGE_URL,
}


def fetch_html(url: str, referer: str | None = None) -> str:
    headers = dict(HEADERS)
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=20) as resp:
        charset = resp.headers.get_content_charset() or "utf-8"
        return resp.read().decode(charset, errors="replace")


def find_m3u8_in_text(text: str, base_url: str) -> str | None:
    cleaned = html_lib.unescape(text).replace("\\/", "/")
    patterns = [
        r"""https?://[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*""",
        r"""["']([^"']*\.m3u8[^"']*)["']""",
    ]
    for pattern in patterns:
        match = re.search(pattern, cleaned, flags=re.IGNORECASE)
        if match:
            raw_url = match.group(1) if match.lastindex else match.group(0)
            return urllib.parse.urljoin(base_url, raw_url.strip())
    return None


def extract_stream_url(page_url: str) -> str | None:
    html = fetch_html(page_url)

    # 1. Recherche directe dans le HTML de la page principale
    direct = find_m3u8_in_text(html, page_url)
    if direct:
        return direct

    # 2. Recherche dans les iframes intégrées
    iframe_srcs = re.findall(
        r"""<iframe[^>]+src=["']([^"']+)["']""", html, flags=re.IGNORECASE
    )
    for src in iframe_srcs:
        iframe_url = urllib.parse.urljoin(page_url, html_lib.unescape(src))
        try:
            iframe_html = fetch_html(iframe_url, referer=page_url)
            found = find_m3u8_in_text(iframe_html, iframe_url)
            if found:
                return found
        except Exception:
            continue

    return None


def update_m3u(m3u_file: Path, channel_name: str, group_title: str, new_url: str) -> None:
    extinf_line = f'#EXTINF:-1 group-title="{group_title}",{channel_name}'

    if not m3u_file.exists():
        m3u_file.write_text(f"#EXTM3U\n{extinf_line}\n{new_url}\n", encoding="utf-8")
        return

    lines = m3u_file.read_text(encoding="utf-8").splitlines()
    updated_lines: list[str] = []
    replaced = False

    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith("#EXTINF:") and channel_name.lower() in line.lower():
            updated_lines.append(line)
            updated_lines.append(new_url)
            replaced = True
            if i + 1 < len(lines) and not lines[i + 1].startswith("#"):
                i += 1
        else:
            updated_lines.append(line)
        i += 1

    if not replaced:
        if not updated_lines or not updated_lines[0].startswith("#EXTM3U"):
            updated_lines.insert(0, "#EXTM3U")
        updated_lines.append(extinf_line)
        updated_lines.append(new_url)

    m3u_file.write_text("\n".join(updated_lines) + "\n", encoding="utf-8")


def main() -> None:
    stream_url = extract_stream_url(PAGE_URL)
    if not stream_url:
        raise RuntimeError(
            "Toujours aucun lien .m3u8 trouvé : le lien est probablement "
            "généré par JavaScript dans le navigateur ou bloqué sur l'IP du runner."
        )

    update_m3u(M3U_PATH, CHANNEL_NAME, GROUP_TITLE, stream_url)
    print(f"Playlist mise à jour : {stream_url}")


if __name__ == "__main__":
    main()
