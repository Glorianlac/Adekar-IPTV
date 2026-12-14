from pathlib import Path
from playwright.sync_api import sync_playwright

PAGE_URL = "https://www.elahmad.ru/tv/samira-tv.php"
STREAM_KEYWORD = "samira"

M3U_PATH = Path("adekar.m3u")
CHANNEL_NAME = "Samira TV"
GROUP_TITLE = "Algérie"


def capture_m3u8_url(page_url: str, keyword: str) -> str | None:
    captured: list[str] = []

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        context = browser.new_context(
            user_agent=(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0.0.0 Safari/537.36"
            ),
            extra_http_headers={"Referer": "https://www.elahmad.ru/tv-arab-online/"},
        )
        page = context.new_page()

        def handle_response(response) -> None:
            url = response.url
            if ".m3u8" in url.lower() and url not in captured:
                captured.append(url)
                print("URL .m3u8 interceptée :", url)

        page.on("response", handle_response)
        page.goto(page_url, wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(12000)
        browser.close()

    for url in captured:
        if keyword.lower() in url.lower():
            return url

    return captured[0] if captured else None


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
    stream_url = capture_m3u8_url(PAGE_URL, STREAM_KEYWORD)
    if not stream_url:
        raise RuntimeError(
            "Aucun flux .m3u8 intercepté avec Playwright. "
            "Le site bloque probablement le chargement automatique ou exige une interaction/challenge."
        )

    update_m3u(M3U_PATH, CHANNEL_NAME, GROUP_TITLE, stream_url)
    print(f"Playlist mise à jour avec Samira TV : {stream_url}")


if __name__ == "__main__":
    main()
