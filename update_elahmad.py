import html as html_lib
import re
import urllib.parse
import urllib.request
from pathlib import Path

PAGE_URL = "https://www.elahmad.ru/tv/samira-tv.php"
STREAM_KEYWORD = "samira"

M3U_PATH = Path("adekar.m3u")
CHANNEL_NAME = "Samira TV"
GROUP_TITLE = "Algérie"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/124.0.0.0 Safari/537.36"
    ),
    "Referer": PAGE_URL,
}


def fetch_html(url: str, referer: str | None = None) -> tuple[str, int]:
    headers = dict(HEADERS)
    if referer:
        headers["Referer"] = referer
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=20) as resp:
        status = resp.getcode() or 200
        charset = resp.headers.get_content_charset() or "utf-8"
        text = resp.read().decode(charset, errors="replace")
        return text, status


def find_all_m3u8(text: str, base_url: str) -> list[str]:
    cleaned = html_lib.unescape(text).replace("\\/", "/")
    matches = re.findall(
        r"""https?://[^\s"'<>\\]+\.m3u8[^\s"'<>\\]*""",
        cleaned,
        flags=re.IGNORECASE,
    )
    results: list[str] = []
    for raw in matches:
        full_url = urllib.parse.urljoin(base_url, raw.strip())
        if full_url not in results:
            results.append(full_url)
    return results


def inspect_iframe_details(iframe_url: str, iframe_html: str) -> None:
    print(f"--- Détails iframe ({len(iframe_html)} car.) : {iframe_url} ---")
    scripts_src = re.findall(
        r"""<script[^>]+src=["']([^"']+)["']""", iframe_html, flags=re.IGNORECASE
    )
    for src in scripts_src:
        print("  Script src :", urllib.parse.urljoin(iframe_url, html_lib.unescape(src)))

    inline_scripts = re.findall(
        r"""<script(?![^>]*\bsrc=)[^>]*>(.*?)</script>""",
        iframe_html,
        flags=re.IGNORECASE | re.DOTALL,
    )
    print(f"  Scripts inline : {len(inline_scripts)}")
    for idx, block in enumerate(inline_scripts[:5], start=1):
        compact = re.sub(r"\s+", " ", block).strip()
        if compact:
            print(f"  Inline #{idx} :", compact[:300])


def extract_stream_url(page_url: str, keyword: str) -> str | None:
    html, status = fetch_html(page_url)
    print(f"HTTP {status} sur {page_url}")

    candidates = find_all_m3u8(html, page_url)

    iframe_srcs = re.findall(
        r"""<iframe[^>]+src=["']([^"']+)["']""", html, flags=re.IGNORECASE
    )
    for src in iframe_srcs:
        iframe_url = urllib.parse.urljoin(page_url, html_lib.unescape(src))
        try:
            iframe_html, iframe_status = fetch_html(iframe_url, referer=page_url)
            print(f"HTTP {iframe_status} sur iframe {iframe_url}")
            inspect_iframe_details(iframe_url, iframe_html)
            for u in find_all_m3u8(iframe_html, iframe_url):
                if u not in candidates:
                    candidates.append(u)
        except Exception as exc:
            print(f"Erreur sur iframe {iframe_url} : {exc}")

    print(f"Flux .m3u8 détectés ({len(candidates)}) :")
    for c in candidates:
        print(" -", c)

    for url in candidates:
        if keyword.lower() in url.lower():
            return url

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
    stream_url = extract_stream_url(PAGE_URL, STREAM_KEYWORD)
    if not stream_url:
        raise RuntimeError(
            f"Aucun flux correspondant à '{STREAM_KEYWORD}' trouvé. "
            "L'URL du flux est probablement générée après exécution JavaScript."
        )

    update_m3u(M3U_PATH, CHANNEL_NAME, GROUP_TITLE, stream_url)
    print(f"Playlist mise à jour avec Samira TV : {stream_url}")


if __name__ == "__main__":
    main()
