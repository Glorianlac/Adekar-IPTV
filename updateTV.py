#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
updateTV.py - Mise à jour automatique de playlist.m3u depuis stream4free.tv.
Conserve l'ordre des chaînes et les métadonnées existantes.
"""

import re
import sys
from urllib.parse import urljoin
import requests

PLAYLIST = "playlist.m3u"
BASE_URL = "https://www.stream4free.tv"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/124.0.0.0 Safari/537.36"
)
REFERRER = "https://www.stream4free.tv/"

HEADERS = {
    "User-Agent": USER_AGENT,
    "Referer": REFERRER,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "fr-FR,fr;q=0.9,en-US;q=0.8,en;q=0.7",
}

STREAM_HEADERS = {
    "User-Agent": USER_AGENT,
    "Referer": REFERRER,
    "Origin": "https://www.stream4free.tv",
}

STREAM_TIMEOUT = 10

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
    """Retourne les entrées (meta, url) en conservant l'ordre et les balises."""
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


def ensure_vlc_headers(meta):
    """Ajoute #EXTVLCOPT:http-referrer et #EXTVLCOPT:http-user-agent s'ils manquent."""
    existing = set(meta)
    ref_opt = f"#EXTVLCOPT:http-referrer={REFERRER}"
    ua_opt = f"#EXTVLCOPT:http-user-agent={USER_AGENT}"
    if ref_opt not in existing:
        meta.append(ref_opt)
    if ua_opt not in existing:
        meta.append(ua_opt)


def get_channel_name(entry):
    """Extrait le nom de chaîne après la dernière virgule de #EXTINF."""
    for line in entry["meta"]:
        if line.startswith("#EXTINF"):
            return line.split(",")[-1].strip()
    return ""


def normalize_channel_name(name):
    """Nettoie les tags courants pour retrouver le slug de la chaîne."""
    cleaned = re.sub(r"\[[^\]]*\]|\([^\)]*\)", " ", name.upper())
    cleaned = re.sub(r"\b(FHD|UHD|4K|HD|SD|FR|VF|VOSTFR|LIVE|1080P|720P)\b", " ", cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def check_first_media_uri(playlist_url, m3u8_text):
    """Vérifie rapidement si la première sous-playlist ou le premier segment est accessible."""
    for raw_line in m3u8_text.splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        media_url = urljoin(playlist_url, line)
        try:
            r = requests.get(media_url, headers=STREAM_HEADERS, stream=True, timeout=STREAM_TIMEOUT)
            r.close()
            return r.status_code == 200
        except requests.RequestException:
            return False
    return False


def is_stream_alive(url):
    """Vérifie que le .m3u8 répond et que son premier média/sous-flux est joignable."""
    try:
        r = requests.get(url, headers=STREAM_HEADERS, timeout=STREAM_TIMEOUT)
        content_type = r.headers.get("Content-Type", "").lower()
        looks_like_hls = (
            "#EXTM3U" in r.text
            or "#EXT-X-STREAM-INF" in r.text
            or "mpegurl" in content_type
            or "m3u" in content_type
        )
        if r.status_code == 200 and looks_like_hls:
            return check_first_media_uri(url, r.text)
    except requests.RequestException:
        pass
    return False


def resolve_slug(channel_name):
    """Retrouve le slug de page pour un nom de chaîne."""
    upper_name = channel_name.upper().strip()
    if upper_name in CHANNEL_PAGES:
        return CHANNEL_PAGES[upper_name]

    normalized = normalize_channel_name(channel_name)
    if normalized in CHANNEL_PAGES:
        return CHANNEL_PAGES[normalized]

    base_for_slug = normalized or channel_name.lower()
    return re.sub(r"[^a-z0-9]+", "-", base_for_slug.lower()).strip("-")


def extract_m3u8_candidates(html):
    """Extrait en priorité les URLs .m3u8 des balises <source type='application/x-mpegURL'>."""
    candidates = []
    seen = set()

    mpegurl_sources = re.findall(
        r'<source\b(?=[^>]*\btype=["\']application/x-mpegURL["\'])[^>]*\bsrc=["\']([^"\']+\.m3u8[^"\']*)["\']',
        html,
        flags=re.IGNORECASE,
    )
    any_sources = re.findall(
        r'<source\b[^>]*\bsrc=["\']([^"\']+\.m3u8[^"\']*)["\']',
        html,
        flags=re.IGNORECASE,
    )
    fallback_urls = re.findall(
        r'https?://[^\s"\'<>]+\.m3u8[^\s"\'<>]*',
        html,
        flags=re.IGNORECASE,
    )

    for raw_url in mpegurl_sources + any_sources + fallback_urls:
        clean_url = raw_url.strip().replace("&amp;", "&")
        if clean_url and clean_url not in seen:
            seen.add(clean_url)
            candidates.append(clean_url)

    return candidates


def get_fresh_url(channel_name):
    """Récupère le nouveau lien .m3u8 depuis la page de la chaîne sur stream4free."""
    slug = resolve_slug(channel_name)
    url = f"{BASE_URL}/{slug}"
    try:
        r = requests.get(url, headers=HEADERS, timeout=STREAM_TIMEOUT)
        if r.status_code != 200:
            print(f"  [!] HTTP {r.status_code} sur {url}")
            return None

        candidates = extract_m3u8_candidates(r.text)
        if not candidates:
            print(f"  [!] Aucun lien .m3u8 trouvé dans le HTML de {url}")
            return None

        for candidate in candidates:
            if is_stream_alive(candidate):
                return candidate

        print(f"  [!] {len(candidates)} lien(s) trouvé(s) mais aucun flux/segment n'a répondu")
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
            if new_url:
                print(f"  [OK] Nouveau flux : {new_url}")
                entry["url"] = new_url
                ensure_vlc_headers(entry["meta"])
                updated += 1
            else:
                print("  [!] Aucun nouveau flux fonctionnel trouvé")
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


if __name__ == "__main__":
    main()
