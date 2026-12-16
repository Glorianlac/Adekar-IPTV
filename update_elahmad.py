#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
updateTV.py - Met à jour automatiquement playlist.m3u
Récupère les nouveaux liens .m3u8 depuis stream4free.tv quand un flux expire.
"""

import re
import sys
import requests

PLAYLIST = "playlist.m3u"
BASE_URL = "https://www.stream4free.tv"

HEADERS = {
    "User-Agent": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                   "AppleWebKit/537.36 (KHTML, like Gecko) "
                   "Chrome/124.0.0.0 Safari/537.36"),
    "Referer": "https://www.stream4free.tv/",
}

# Timeout pour tester un flux (secondes)
STREAM_TIMEOUT = 10

# Mapping nom de chaîne -> page sur stream4free.tv
# Ajoutez ici vos chaînes si elles ne sont pas détectées automatiquement
CHANNEL_PAGES = {
    "NATIONAL GEOGRAPHIC": "national-geographic",
    "TF1": "tf1-live-streaming",
    "FRANCE 3": "france-3-live",
    "FRANCE 5": "france-5-live",
    "M6": "m6-live-streaming",
    "CNEWS": "cnews",
    "ARTE": "arte",
    "LCI": "lci-chaine-info-direct",
    "W9": "w9-france",
    "TMC": "tmc",
    "TF1 SERIES FILMS": "tf1-series-films",
    "BFMTV": "bfm-tv",
    "TFX": "tfx",
    "SOUTH PARK": "south-park-fr",
    "THE SIMPSONS": "the-simpsons",
    "FUTURAMA": "futurama",
    "FAMILY GUY": "family-guy-hd",
    "AMERICAN DAD": "american-dad-hd",
    "THE BIG BANG THEORY": "the-big-bang-theory",
    "GAME OF THRONES": "game-of-thrones-hd",
    "BREAKING BAD": "breaking-bad",
    "FRIENDS": "friends-live",
    "HOUSE": "house-md",
    "SCRUBS": "scrubs",
    "THE OFFICE": "the-office",
    "HIMYM": "himym",
    "THE WALKING DEAD": "the-walking-dead",
    "SONS OF ANARCHY": "sons-of-anarchy",
}


def parse_playlist(content):
    """Retourne la liste des entrées (ligne #EXTINF, url) en gardant le texte brut."""
    lines = content.splitlines()
    entries = []
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if line.startswith("#EXTINF"):
            # rassembler toutes les lignes # entre EXTINF et l'URL
            block = [line]
            j = i + 1
            while j < len(lines) and (not lines[j].strip() or lines[j].strip().startswith("#")):
                if lines[j].strip():
                    block.append(lines[j].strip())
                j += 1
            if j < len(lines) and lines[j].strip().startswith("http"):
                entries.append({"meta": block, "url": lines[j].strip()})
                i = j + 1
                continue
        i += 1
    return entries


def get_channel_name(entry):
    """Nom de chaîne = texte après la dernière virgule de la ligne #EXTINF."""
    if entry["meta"]:
        return entry["meta"][-1].split(",")[-1].strip()
    return ""


def is_stream_alive(url):
    """Vérifie que le flux répond et ressemble à un flux HLS."""
    try:
        r = requests.get(url, headers=HEADERS, timeout=STREAM_TIMEOUT)
        if r.status_code == 200 and ("#EXTM3U" in r.text or "m3u" in r.headers.get("Content-Type", "")):
            return True
    except requests.RequestException:
        pass
    return False


def get_fresh_url(channel_name):
    """Récupère le nouveau lien .m3u8 depuis la page de la chaîne sur stream4free."""
    slug = CHANNEL_PAGES.get(channel_name.upper())
    if not slug:
        # tentative de deviner le slug à partir du nom
        slug = re.sub(r"[^a-z0-9]+", "-", channel_name.lower()).strip("-")
    url = f"{BASE_URL}/{slug}"
    try:
        r = requests.get(url, headers=HEADERS, timeout=STREAM_TIMEOUT)
        if r.status_code != 200:
            print(f"  [!] Page introuvable : {url}")
            return None
        # le lien m3u8 apparait comme "Video 1" dans la page
        match = re.search(r"https://[\w./-]+\.m3u8", r.text)
        if match:
            return match.group(0)
    except requests.RequestException as e:
        print(f"  [!] Erreur sur {url} : {e}")
    return None


def main():
    try:
        with open(PLAYLIST, "r", encoding="utf-8") as f:
            content = f.read()
    except FileNotFoundError:
        print(f"Fichier {PLAYLIST} introuvable")
        sys.exit(1)

    if "#EXTM3U" not in content:
        print("Le fichier ne semble pas être une playlist M3U valide")
        sys.exit(1)

    entries = parse_playlist(content)
    print(f"{len(entries)} chaînes trouvées dans {PLAYLIST}\n")

    updated = 0
    dead = []
    for entry in entries:
        name = get_channel_name(entry)
        print(f"[i] Test : {name}")
        if is_stream_alive(entry["url"]):
            print("  [OK] Flux valide")
        else:
            print("  [X] Flux expiré, recherche d'un nouveau lien...")
            new_url = get_fresh_url(name)
            if new_url and is_stream_alive(new_url):
                print(f"  [OK] Nouveau flux : {new_url}")
                entry["url"] = new_url
                updated += 1
            else:
                print("  [!] Aucun nouveau flux fonctionnel trouvé")
                dead.append(name)

    # réécriture du fichier
    out = ["#EXTM3U"]
    for entry in entries:
        out.extend(entry["meta"])
        out.append(entry["url"])
    with open(PLAYLIST, "w", encoding="utf-8") as f:
        f.write("\n".join(out) + "\n")

    print(f"\nTerminé : {updated} flux mis à jour, {len(dead)} en échec")
    if dead:
        print("Chaînes en échec :", ", ".join(dead))


if __name__ == "__main__":
    main()
