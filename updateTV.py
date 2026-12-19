#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
getflux.py - Récupère l'URL EXACTE de <source src="...m3u8..."> depuis le HTML
de stream4free.tv (identique à view-source), avec session, cookies,
retries et validation du manifest + du premier segment.
"""

import re
import sys
import time
import requests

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
RETRIES = 3          # nombre d'essais par page
RETRY_DELAY = 3      # secondes entre les essais


def new_session():
    """Session avec cookies obtenus en visitant d'abord la page d'accueil."""
    s = requests.Session()
    s.headers.update(HEADERS)
    try:
        s.get(BASE_URL, timeout=TIMEOUT)  # récupère les cookies anti-bot
    except requests.RequestException:
        pass
    return s


def extract_view_source_url(html):
    """Extrait EXACTEMENT la valeur de src="..." de la balise <source>."""
    # 1) Balise <source> classique
    match = re.search(
        r'<source\b[^>]*\bsrc=["\']([^"\']+)["\']',
        html, flags=re.IGNORECASE,
    )
    if match:
        return match.group(1).strip().replace("&amp;", "&")

    # 2) Fallback : premier .m3u8 dans le HTML brut (au cas où la balise change)
    match = re.search(r'https?://[^"\'\s<>]+\.m3u8[^"\'\s<>]*', html)
    if match:
        return match.group(0).replace("&amp;", "&")

    return None


def get_first_segment_uri(manifest_text, manifest_url):
    """Retourne l'URL du premier segment/variant d'un manifest HLS."""
    for line in manifest_text.splitlines():
        line = line.strip()
        if line.startswith("#EXT-X-STREAM-INF"):
            continue
        if line and not line.startswith("#"):
            # URL relative possible
            if line.startswith("http"):
                return line
            base = manifest_url.rsplit("/", 1)[0]
            return f"{base}/{line}"
    return None


def check_stream(url, check_segment=True):
    """Vérifie que le flux répond 200 et est un HLS valide (+ 1er segment)."""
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
            return True  # manifest media directement
        rs = requests.get(seg, headers=STREAM_HEADERS, timeout=TIMEOUT)
        # Un segment valide : 200 + contenu binaire (pas une page d'erreur HTML)
        return rs.status_code == 200 and not rs.headers.get("Content-Type", "").startswith("text/html")
    except requests.RequestException:
        return False


def get_exact_source_url(slug, session=None):
    """
    Retourne l'URL exacte de <source src="..."> de la page.
    Retente plusieurs fois : le token affiché peut être en cours de rotation.
    """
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
            # Nouvelle session pour obtenir un token tout frais à la prochaine passe
            s = new_session()
            time.sleep(RETRY_DELAY)
        except requests.RequestException as e:
            print(f"  [!] Erreur sur {url} : {e}")
            time.sleep(RETRY_DELAY)

    return None


def main():
    if len(sys.argv) < 2:
        print("Usage : python3 getflux.py <slug> [<slug2> ...]")
        print("Exemple : python3 getflux.py tf1-live-streaming")
        sys.exit(1)

    session = new_session()
    for slug in sys.argv[1:]:
        print(f"[i] Récupération : {slug}")
        exact = get_exact_source_url(slug, session)
        if exact:
            print(f"  [OK] URL exacte (view-source) : {exact}")
        else:
            print("  [X] Échec : aucune URL active trouvée")


if __name__ == "__main__":
    main()
