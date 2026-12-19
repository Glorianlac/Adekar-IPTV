#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
updateTV.py - Met à jour playlist.m3u en récupérant l'URL EXACTE de
<source src="..."> depuis le HTML de stream4free.tv (identique à view-source).

Modes :
  - Sans argument          : met à jour playlist.m3u (test + remplacement des flux morts)
  - Avec des slugs         : affiche juste l'URL exacte pour chaque slug
    Exemple : python3 updateTV.py tf1-live-streaming
"""

import re
import sys
import time
import requests

PLAYLIST = "playlist.m3u"
BASE_URL = "https://www.stream4free.tv"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)

HEADERS = {
    "User-Agent": USER_AGENT,
    "Referer": f"{BASE_URL}/",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Upgrade-Insecure-Requests": "1",
}

STREAM_HEADERS = {
    "User-Agent": USER_AGENT,
    "Referer": f"{BASE_URL}/",
    "Origin": BASE_URL,
    "Accept": "*/*",
}

TIMEOUT = 15
RETRIES = 3
RETRY_DELAY = 3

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


def new_session():
    s = requests.Session()
    s.headers.update(HEADERS)
    try:
        s.get(BASE_URL, timeout=TIMEOUT)
    except requests.RequestException:
        pass
    return s


def extract_view_source_url(html):
    match = re.search(r'<source\b[^>]*\bsrc=["\']([^"\']+)["\']', html, flags=re.IGNORECASE)
    if match:
        return match.group(1).strip().replace("&amp;", "&")
    match = re.search(r'https?://[^"\'\s<>]+\.m3u8[^"\'\s<>]*', html)
    if match:
        return match.group(0).replace("&amp;", "&")
    return None


def get_first_segment_uri(manifest_text, manifest_url):
    for line in manifest_text.splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-STREAM-INF"):
            continue
        if line and not line.startswith("#"):
            if line.startswith("http"):
                return line
            return f"{manifest_url.rsplit('/', 1)[0]}/{line}"
    return None


def check_stream(url, check_segment=True):
    try:
        r = requests.get(url, headers=STREAM_HEADERS, timeout=TIMEOUT)
        ct = r.headers.get("Content-Type", "").lower()
        if r.status_code != 200 or (
            "#EXTM3U" not in r.text
            and "#EXT-X-STREAM-INF" not in r.text
            and "mpegurl" not in ct
            and "m3u" not in ct
        ):
            return False
        if not check_segment:
            return True
        seg = get_first_segment_uri(r.text, url)
        if not seg:
            return True
        rs = requests.get(seg, headers=STREAM_HEADERS, timeout=TIMEOUT)
        return rs.status_code == 200 and not rs.headers.get("Content-Type", "").startswith("text/html")
    except requests.RequestException:
        return False


def get_exact_source_url(slug, session=None):
    s = session or new_session()
    url = f"{BASE_URL}/{slug}"
    for attempt in range(1, RETRIES + 1):
        try:
            r = s.get(url, timeout=TIMEOUT)
            if r.status_code != 200:
                print(f"  [!] HTTP {r.status_code} sur {url}")
                time.sleep(RETRY_DELAY)
                continue
            src_url = extract_view_source_url(r.text)
            if not src_url:
                print(f"  [!] Aucune balise <source src='...'> dans {url}")
                time.sleep(RETRY_DELAY)
                continue
            if check_stream(src_url):
                return src_url
            print(f"  [!] Essai {attempt}/{RETRIES} : URL trouvée mais morte : {src_url}")
            s = new_session()
            time.sleep(RETRY_DELAY)
        except requests.RequestException as e:
            print(f"  [!] Erreur sur {url} : {e}")
            time.sleep(RETRY_DELAY)
    return None


def resolve_slug(channel_name):
    upper = channel_name.upper().strip()
    if upper in CHANNEL_PAGES:
        return CHANNEL_PAGES[upper]
    cleaned = re.sub(r"\[[^\]]*\]|\([^\)]*\)", " ", upper)
    cleaned = re.sub(r"\b(FHD|UHD|4K|HD|SD|FR|VF|VOSTFR|LIVE|1080P|720P)\b", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned in CHANNEL_PAGES:
        return CHANNEL_PAGES[cleaned]
    return re.sub(r"[^a-z0-9]+", "-", cleaned.lower()).strip("-")


def parse_playlist(content):
    lines = content.splitlines()
    entries = []
    i = 0
    while i < len(lines):
        line = lines[i].strip()
        if line.startswith("#EXTINF"):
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
    for line in entry["meta"]:
        if line.startswith("#EXTINF"):
            return line.split(",")[-1].strip()
    return ""


def update_playlist():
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
    session = new_session()
    for entry in entries:
        name = get_channel_name(entry)
        print(f"[i] Test : {name}")
        if check_stream(entry["url"]):
            print("  [OK] Flux actif, conservé")
        else:
            print("  [X] Flux mort, récupération depuis view-source...")
            new_url = get_exact_source_url(resolve_slug(name), session)
            if new_url:
                print(f"  [OK] Nouveau flux : {new_url}")
                entry["url"] = new_url
                updated += 1
            else:
                print("  [!] Aucun flux actif trouvé")
                dead.append(name)

    out = ["#EXTM3U"]
    for entry in entries:
        out.extend(entry["meta"])
        out.append(entry["url"])

    with open(PLAYLIST, "w", encoding="utf-8") as f:
        f.write("\n".join(out) + "\n")

    print(f"\nTerminé : {updated} flux mis à jour, {len(dead)} en échec")
    if dead:
        print("Chaînes en échec :", ", ".join(dead))


def main():
    if len(sys.argv) > 1:
        session = new_session()
        for slug in sys.argv[1:]:
            print(f"[i] Récupération : {slug}")
            exact = get_exact_source_url(slug, session)
            print(f"  [OK] {exact}" if exact else "  [X] Échec")
    else:
        update_playlist()


if __name__ == "__main__":
    main()
