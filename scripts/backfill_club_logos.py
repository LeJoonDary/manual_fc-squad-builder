"""Backfill missing clubs.logo_url files using up to three member cards.

Run: python scripts/backfill_club_logos.py
Uses existing Python packages and read-only helpers from backfill_silver_bronze.
Only writes fc-assets/clubs/{club_id}.png and clubs.logo_url. Existing reports
are read, never changed. Re-running skips healthy Storage URLs.
"""

import hashlib
import json
import os
from pathlib import Path
import re
import sys
import unicodedata
from urllib.parse import urlsplit

import requests
from bs4 import BeautifulSoup
from dotenv import load_dotenv
from supabase import create_client

# This module has a main guard: importing helpers does not run its backfill.
from backfill_silver_bronze import Blocked, Fetcher, extract_player_def, resolve_card_page

ROOT = Path(__file__).resolve().parents[1]
CARD_SELECT = "id,player_id,api_id,overall,club_id,players(name)"


def all_clubs(client):
    rows, offset = [], 0
    while True:
        page = (client.table("clubs").select("id,name,logo_url").order("id")
                .range(offset, offset + 999).execute()).data or []
        if not page:
            return rows
        rows.extend(page)
        offset += len(page)


def needs_logo(club, session):
    url = str(club.get("logo_url") or "").strip()
    if not url:
        return True
    if "/storage/v1/object/public/fc-assets/" not in urlsplit(url).path:
        return False
    # GET avoids false 405/403 results from servers that do not support HEAD.
    with session.get(url, timeout=(10, 20), stream=True) as response:
        return response.status_code != 200


def checked_card_ids(supabase_url):
    path = ROOT / "sync_reports" / "backfill_silver_bronze.json"
    if not path.exists():
        return []
    try:
        state = json.loads(path.read_text(encoding="utf-8"))
        project = hashlib.sha256(supabase_url.rstrip("/").encode()).hexdigest()
        return [key for key, value in state.get(project, {}).items()
                if value.get("checked_at") and value.get("status") != "not_found_on_futgg_27"]
    except (OSError, ValueError, AttributeError):
        print("체크포인트를 읽을 수 없어 OVR 순서로 후보를 선택합니다.")
        return []


def preferred_cards(client, ids):
    """Batch-load checked cards once, rather than scanning them for every club."""
    by_club = {}
    for offset in range(0, len(ids), 100):
        rows = (client.table("card_versions").select(CARD_SELECT)
                .in_("id", ids[offset:offset + 100]).execute()).data or []
        for card in rows:
            by_club.setdefault(card.get("club_id"), []).append(card)
    for cards in by_club.values():
        cards.sort(key=lambda c: (-(c.get("overall") or 0), c["id"]))
    return by_club


def candidates(client, club_id, preferred):
    chosen, seen = [], set()
    for card in preferred.get(club_id, []):
        if card["player_id"] not in seen:
            chosen.append(card)
            seen.add(card["player_id"])
        if len(chosen) == 3:
            return chosen
    # Each query returns at most the remaining three slots; exclude already
    # chosen players so another version of one player does not waste a retry.
    while len(chosen) < 3:
        query = (client.table("card_versions").select(CARD_SELECT)
                 .eq("club_id", club_id).order("overall", desc=True).order("id"))
        if seen:
            query = query.not_.in_("player_id", list(seen))
        rows = query.limit(3 - len(chosen)).execute().data or []
        if not rows:
            break
        for card in rows:
            if card["player_id"] not in seen:
                chosen.append(card)
                seen.add(card["player_id"])
    return chosen


def club_image(html, item_id):
    definition = extract_player_def(html, item_id)
    if definition is None:
        raise ValueError("대상 카드 playerDef 미확인")
    # Only /club/ assets: never nation/league/portrait assets. Do not compare
    # FUT.GG identifiers or names with our local clubs table identifiers/names.
    pattern = r"202\d/club/[^\"'\s)<>]+\.png"
    paths = list(dict.fromkeys(re.findall(pattern, html)))
    source_club = definition.get("clubId") or definition.get("teamId")
    if source_club is not None:
        paths = [path for path in paths if re.search(
            rf"(?<!\d){re.escape(str(source_club))}(?!\d)", path.rsplit("/", 1)[-1])]
    elif len(paths) > 1:
        # Prefer a Club-labelled information row over unrelated recommended cards.
        soup = BeautifulSoup(html, "html.parser")
        labelled = []
        for label in soup.find_all(string=re.compile(r"^\s*Club\s*$", re.I)):
            parent = label.parent
            for _ in range(3):
                parent = parent.parent if parent else None
                if parent is None:
                    break
                matches = list(dict.fromkeys(re.findall(pattern, str(parent))))
                if matches:
                    if len(matches) == 1:
                        labelled.extend(matches)
                    break
        paths = list(dict.fromkeys(labelled))
    if len(paths) != 1:
        raise ValueError("클럽 엠블럼 없음 또는 여러 엠블럼으로 식별 불가")
    return "https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=png,width=80/" + paths[0]


def upload_logo(client, fetcher, image_url, club_id, supabase_url):
    response = fetcher.get(image_url)
    if not response.content.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("이미지 응답이 PNG가 아님")
    storage_path = f"clubs/{club_id}.png"
    client.storage.from_("fc-assets").upload(
        path=storage_path, file=response.content,
        file_options={"content-type": "image/png", "upsert": "true"},
    )
    return f"{supabase_url.rstrip('/')}/storage/v1/object/public/fc-assets/{storage_path}"


def main():
    load_dotenv(ROOT / ".env")
    load_dotenv(ROOT / ".env.local")
    url = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
    key = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SERVICE_ROLE_KEY")
           or os.getenv("SUPABASE_KEY"))
    if not url or not key:
        raise ValueError("Supabase URL / 서비스 키 환경변수를 확인하세요")
    client = create_client(url, key)
    targets = []
    clubs = all_clubs(client)
    print(f"전체 {len(clubs)}개 클럽의 로고 상태 확인 중...", flush=True)
    with requests.Session() as session:
        for index, club in enumerate(clubs, 1):
            try:
                if needs_logo(club, session):
                    targets.append(club)
            except requests.RequestException as exc:
                print(f"{club['name']}: 로고 존재 확인 실패, 이번 실행 건너뜀 ({type(exc).__name__})")
            if index % 50 == 0:
                print(f"로고 확인 {index}/{len(clubs)} / 수집 대상 {len(targets)}", flush=True)
    print(f"로고 수집 대상: {len(targets)}개", flush=True)
    if not targets:
        return
    preferred = preferred_cards(client, checked_card_ids(url))
    fetcher = Fetcher()
    saved = 0
    try:
        for index, club in enumerate(targets, 1):
            prefix = f"[{index}/{len(targets)}] {club['name']} (ID: {club['id']})"
            for card in candidates(client, club["id"], preferred):
                player = card.get("players") or {}
                if isinstance(player, list):
                    player = player[0] if player else {}
                name = player.get("name") or str(card["player_id"])
                slug = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
                slug = re.sub(r"[^a-zA-Z0-9]+", "-", slug).strip("-").lower() or "player"
                try:
                    resolved = resolve_card_page(fetcher, card, slug)
                    if resolved is None:
                        raise ValueError("FC 27 카드 없음")
                    response, item_id = resolved
                    image_url = club_image(response.text, item_id)
                    public_url = upload_logo(client, fetcher, image_url, club["id"], url)
                except (requests.RequestException, ValueError) as exc:
                    print(f"{prefix} 선수 {name}: {exc} (다음 후보 확인)", flush=True)
                    continue
                # DB/Storage errors abort without pretending the club was completed.
                result = (client.table("clubs").update({"logo_url": public_url})
                          .eq("id", club["id"]).execute())
                if not result.data:
                    raise ValueError(f"{prefix}: DB 업데이트 결과 없음")
                saved += 1
                print(f"{prefix} -> logo: OK (선수: {name}, {fetcher.delay:.1f}s 대기)", flush=True)
                break
            else:
                print(f"{prefix} -> logo: 없음 (후보 없음 또는 최대 3명 수집 실패)", flush=True)
    finally:
        fetcher.session.close()
        print(f"저장 완료: {saved}/{len(targets)}개 클럽")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        main()
    except KeyboardInterrupt:
        print("\n사용자 중단: 이미 저장한 로고는 유지됩니다.")
        sys.exit(130)
    except Exception as exc:
        print(f"안전 종료: {exc}", file=sys.stderr)
        sys.exit(1)
