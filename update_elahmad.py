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


def fetch_html(url: str) -> str:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=20) as resp:
        charset = resp.headers.get_content_charset() or "utf-8"
        return resp.read().decode(charset, errors="replace")


def extract_stream_url(html: str, base_url: str) -> str | None:
    """
    Recherche un lien .m3u8 (ou flux HLS) dans le HTML/JS de la page.
    À adapter selon la structure réelle de la page ou du lecteur intégré.
    """
    patterns = [
        r"""https?://[^\s"'<>]+\.m3u8[^\s"'<>]*""",
        r"""["']([^"']*\.m3u8[^"']*)["']""",
    ]
    for pattern in patterns:
        match = re.search(pattern, html, flags=re.IGNORECASE)
        if match:
            raw_url = match.group(1) if match.lastindex else match.group(0)
            raw_url = raw_url.replace("\\/", "/")
            return urllib.parse.urljoin(base_url, raw_url)
    return None


def update_m3u(m3u_file: Path, channel_name: str, group_title: str, new_url: str) -> None:
    extinf_line = f'#EXTINF:-1 group-title="{group_title}",{channel_name}'

    if not m3u_file.exists():
        content = f"#EXTM3U\n{extinf_line}\n{new_url}\n"
        m3u_file.write_text(content, encoding="utf-8")
        return

    lines = m3u_file.read_text(encoding="utf-8").splitlines()
    updated_lines: list[str] = []
    replaced = False

    i = 0
    while i < len(lines):
        line = lines[i]
        if line.startswith("#EXTINF:") and channel_name.lower() in line.lower():
            updated_lines.append(line)  # Conserve group-title, tvg-id, logo, etc.
            updated_lines.append(new_url)
            replaced = True
            # Saute l'ancienne ligne d'URL si présente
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
    html = fetch_html(PAGE_URL)
    stream_url = extract_stream_url(html, PAGE_URL)

    if not stream_url:
        raise RuntimeError(
            "Aucun lien .m3u8 trouvé dans le HTML brut. "
            "Le lecteur charge peut-être le flux via JavaScript ou une iframe."
        )

    update_m3u(M3U_PATH, CHANNEL_NAME, GROUP_TITLE, stream_url)
    print(f"Playlist mise à jour : {stream_url}")


if __name__ == "__main__":
    main()
