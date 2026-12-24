import json
import re
import urllib.request
from pathlib import Path

LIST_FILE = Path("list.m3u")
OUTPUT_FILE = Path("sources_map.json")

# Sources publiques M3U (tu pourras en ajouter d'autres ici)
SOURCE_M3US = [
    "https://iptv-org.github.io/iptv/index.m3u",
]

def fetch_text(url: str) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8", errors="ignore")

def parse_m3u_by_tvg_id(content: str) -> dict:
    """Associe chaque tvg-id (en minuscules) à sa dernière URL trouvée."""
    mapping = {}
    current_id = None
    for line in content.splitlines():
        line = line.strip()
        if line.startswith("#EXTINF"):
            m = re.search(r'tvg-id="([^"]+)"', line, re.IGNORECASE)
            current_id = m.group(1).strip().lower() if m else None
        elif line and not line.startswith("#"):
            if current_id:
                mapping[current_id] = line
            current_id = None
    return mapping

def main():
    if not LIST_FILE.exists():
        print("list.m3u introuvable.")
        return

    # 1. Lire list.m3u en LECTURE SEULE (jamais modifié)
    list_text = LIST_FILE.read_text(encoding="utf-8", errors="ignore")
    needed = {}
    current_id = None
    for line in list_text.splitlines():
        line = line.strip()
        if line.startswith("#EXTINF"):
            m = re.search(r'tvg-id="([^"]+)"', line, re.IGNORECASE)
            current_id = m.group(1).strip().lower() if m else None
        elif line and not line.startswith("#"):
            if current_id:
                needed[current_id] = line
            current_id = None

    # 2. Télécharger les sources et construire la table de remplacement
    fresh_pool = {}
    for src in SOURCE_M3US:
        try:
            print(f"Lecture de {src}...")
            fresh_pool.update(parse_m3u_by_tvg_id(fetch_text(src)))
        except Exception as e:
            print(f"Erreur sur {src}: {e}")

    # 3. Garder uniquement les correspondances utiles à list.m3u
    resolved = {}
    for tvg_id, old_url in needed.items():
        if tvg_id in fresh_pool:
            resolved[old_url] = fresh_pool[tvg_id]

    OUTPUT_FILE.write_text(
        json.dumps(resolved, indent=2, ensure_ascii=False),
        encoding="utf-8"
    )
    print(f"{len(resolved)} flux mis à jour dans {OUTPUT_FILE}")

if __name__ == "__main__":
    main()
