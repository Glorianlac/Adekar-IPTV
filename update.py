import urllib.request
import xml.etree.ElementTree as ET
import subprocess

CHANNEL_ID = "UC-k9Z9hRvx30VxEH2VEhI0w"
RSS_URL = f"https://www.youtube.com/feeds/videos.xml?channel_id={CHANNEL_ID}"
GROUP_TITLE = "Recitations' Mesk | مِسكُ التِلاوات"
LOGO_URL = "https://yt3.googleusercontent.com/ytc/AIdro_k00000000000000000000000000000000000000=s176-c-k-c0x00ffffff-no-rj"
OUTPUT_FILE = "adekar.m3u"

def get_videos_from_rss(rss_url):
    req = urllib.request.Request(rss_url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as resp:
        xml_data = resp.read()
    root = ET.fromstring(xml_data)
    ns = {
        "atom": "http://www.w3.org/2005/Atom",
        "yt": "http://www.youtube.com/xml/schemas/2015",
        "media": "http://search.yahoo.com/mrss/",
    }
    entries = []
    for entry in root.findall("atom:entry", ns):
        video_id_el = entry.find("yt:videoId", ns)
        title_el = entry.find("atom:title", ns)
        thumb_el = entry.find("media:group/media:thumbnail", ns)
        if video_id_el is not None and title_el is not None:
            vid = video_id_el.text.strip()
            title = title_el.text.strip().replace(",", " -")
            thumb = thumb_el.attrib.get("url", LOGO_URL) if thumb_el is not None else LOGO_URL
            entries.append((vid, title, thumb))
    return entries

def resolve_stream_url(video_id):
    url = f"https://www.youtube.com/watch?v={video_id}"
    cmd = [
        "yt-dlp",
        "-f", "best[ext=mp4]/best",
        "-g",
        "--no-warnings",
        url
    ]
    try:
        res = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if res.returncode == 0 and res.stdout.strip():
            return res.stdout.strip().splitlines()[0]
    except Exception as e:
        print(f"Erreur sur {video_id}: {e}")
    return None

def main():
    videos = get_videos_from_rss(RSS_URL)
    lines = ["#EXTM3U"]
    for vid, title, thumb in videos:
        stream_url = resolve_stream_url(vid)
        if stream_url:
            lines.append(f'#EXTINF:-1 tvg-id="{vid}" tvg-logo="{thumb}" group-title="{GROUP_TITLE}",{title}')
            lines.append(stream_url)
            print(f"Ajouté : {title}")
    with open(OUTPUT_FILE, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

if __name__ == "__main__":
    main()
