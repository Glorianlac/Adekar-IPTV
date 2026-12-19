import json
import re
import sys
from resolvers import ResolverRegistry

PLAYLIST_IN = "playlist.m3u"
PLAYLIST_OUT = "playlist.m3u"
CHANNELS_FILE = "channels.json"
WORKER_BASE = "https://iptv-resolver.<ton-sous-domaine>.workers.dev"


def load_channels():
    with open(CHANNELS_FILE, "r", encoding="utf-8") as f:
        return json.load(f)


def parse_entries(content: str):
    lines = content.splitlines()
    entries = []
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if line.startswith("#EXTINF"):
            meta = [line]
            j = i + 1
            while j < len(lines) and (not lines[j].strip() or lines[j].strip().startswith("#")):
                if lines[j].strip():
                    meta.append(lines[j].strip())
                j += 1
            if j < len(lines) and lines[j].strip().startswith("http"):
                entries.append({"meta": meta, "url": lines[j].strip()})
                i = j + 1
                continue
        i += 1
    return entries


def preserve_group_title(extinf_line: str, group_name: str | None) -> str:
    if not group_name:
        return extinf_line
    if re.search(r'group-title="[^"]*"', extinf_line):
        return re.sub(r'group-title="[^"]*"', f'group-title="{group_name}"', extinf_line)
    return extinf_line.replace("#EXTINF:-1", f'#EXTINF:-1 group-title="{group_name}"', 1)


def main():
    channels = load_channels()
    registry = ResolverRegistry()

    with open(PLAYLIST_IN, "r", encoding="utf-8") as f:
        content = f.read()

    if "#EXTM3U" not in content:
        print("Playlist M3U invalide")
        sys.exit(1)

    entries = parse_entries(content)
    output = ["#EXTM3U"]

    for entry in entries:
        name = entry["meta"][0].split(",")[-1].strip().upper()
        cfg = channels.get(name)
        if cfg:
            entry["meta"][0] = preserve_group_title(entry["meta"][0], cfg.get("group"))
            resolved = registry.resolve(cfg["resolver"], cfg["slug"], ttl=cfg.get("ttl", 90))
            if resolved:
                # URL stable du resolver (évite l'expiration dans la playlist)
                entry["url"] = f"{WORKER_BASE}/stream/{cfg['slug']}.m3u8"
        output.extend(entry["meta"])
        output.append(entry["url"])

    with open(PLAYLIST_OUT, "w", encoding="utf-8") as f:
        f.write("\n".join(output) + "\n")

    print(f"Playlist mise à jour ({len(entries)} chaînes, ordre et groupes conservés).")


if __name__ == "__main__":
    main()
