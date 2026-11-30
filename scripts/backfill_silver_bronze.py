"""Local, resumable FC 27 silver/bronze detail backfill (no schema changes).

Run from the project: python scripts/backfill_silver_bronze.py --limit 500
Uses the same dependencies/env names as batch_sync_75_79_gold.py and
batch_update_80plus_bodytype.py. Never import those scripts (they have side effects).
Photo uploads and confirmed absent photos are recorded separately and atomically in
sync_reports/backfill_silver_bronze.json. Keep this file between runs. To revisit
previously checked pages, pass --retry-checked. HTTP/parse/DB failures stay retryable.
Legacy page-only checkpoints are retried. Photos are uploaded to fc-assets;
existing physical traits survive. No price, player, or schema writes.
Run one instance at a time.
"""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import random
import re
import sys
import time
import unicodedata
from urllib.parse import urlsplit

import requests
from bs4 import BeautifulSoup
from dotenv import load_dotenv
from supabase import create_client

ROOT = Path(__file__).resolve().parents[1]
FIELDS = ("image_url", "body_type", "body_type_group", "accele_type")
SELECT = "id,player_id,api_id,overall,image_url,body_type,body_type_group,accele_type,players(name)"
STORAGE_BUCKET = "fc-assets"
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.fut.gg/",
}


class Blocked(RuntimeError):
    pass


class Fetcher:
    def __init__(self):
        self.session = requests.Session()
        self.session.headers.update(HEADERS)
        self.blocked = 0
        self.requested = False
        self.delay = 0.0

    def get(self, url):
        for attempt in range(2):
            if self.requested:
                self.delay = random.uniform(3.0, 5.0)
                time.sleep(self.delay)
            self.requested = True
            response = self.session.get(url, timeout=(10, 30))
            if response.status_code not in (403, 429):
                self.blocked = 0
                response.raise_for_status()
                return response
            self.blocked += 1
            if self.blocked >= 3:
                raise Blocked("연속 3회 HTTP 403/429: 저장된 진행 상태를 유지하고 종료합니다.")
            if attempt == 0:
                wait = random.uniform(30.0, 60.0)
                print(f"  HTTP {response.status_code}: {wait:.1f}초 대기 후 1회 재시도", flush=True)
                time.sleep(wait)
            else:
                response.raise_for_status()


def extract_player_def(html, api_id):
    """Same FUT.GG playerDef parser as batch_update_80plus_bodytype.py."""
    for match in re.finditer(r"\bplayerDef\s*:\s*(?:\$R\[\d+\]\s*=\s*)?\{", html):
        depth, quote, escaped = 1, None, False
        begin = match.end()
        fields = {}
        for idx in range(begin, len(html)):
            ch = html[idx]
            if quote:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == quote:
                    quote = None
                continue
            if ch in ('"', "'"):
                quote = ch
            elif ch in "{[":
                depth += 1
            elif ch in "}]":
                depth -= 1
            if (ch == "," and depth == 1) or depth == 0:
                key, sep, value = html[begin:idx].partition(":")
                if sep:
                    value = re.sub(r"^\s*\$R\[\d+\]\s*=\s*", "", value).strip()
                    try:
                        fields[key.strip().strip("\"'")] = json.loads(value)
                    except ValueError:
                        pass
                begin = idx + 1
            if depth == 0:
                break
        if str(fields.get("eaId")) == str(api_id):
            return fields
    return None


def card_url_matches(url, player_id, item_id):
    parsed = urlsplit(url)
    return (parsed.hostname in ("www.fut.gg", "fut.gg") and re.fullmatch(
        rf"/players/{re.escape(str(player_id))}-[^/]+/27-{re.escape(str(item_id))}/?",
        parsed.path) is not None)


def get_or_404(fetcher, url):
    """Only 404 is absence; all transient errors retain their existing handling."""
    try:
        return fetcher.get(url)
    except requests.HTTPError as exc:
        if exc.response is not None and exc.response.status_code == 404:
            return None
        raise


def resolve_card_page(fetcher, card, slug):
    player_id = card["player_id"]
    api_id = card.get("api_id") or player_id
    base = f"https://www.fut.gg/players/{player_id}-{slug}/"
    response = get_or_404(fetcher, f"{base}27-{api_id}/")
    if response is not None and card_url_matches(response.url, player_id, api_id):
        return response, api_id

    overview = get_or_404(fetcher, base)
    if overview is None:
        return None
    soup = BeautifulSoup(overview.text, "html.parser")
    candidates = {}
    pattern = rf"(/players/{re.escape(str(player_id))}-[^\"'/<>\s]+/27-(\d+)/)"
    for path, item_id in re.findall(pattern, overview.text):
        candidates.setdefault(int(item_id), "https://www.fut.gg" + path)
    if not candidates:
        # Do not permanently checkpoint a 200 challenge or unrelated redirect.
        title = soup.title.get_text() if soup.title else ""
        if (not soup.find("h1") or re.search(r"just a moment|access denied|verify|captcha", title, re.I)
                or not re.match(rf"/players/{re.escape(str(player_id))}-", urlsplit(overview.url).path)):
            raise ValueError("선수 종합 페이지 미확인: 재실행 대상으로 유지")
        return None

    def priority(item_id):
        definition = extract_player_def(overview.text, item_id) or {}
        overall = definition.get("overall", definition.get("rating"))
        same_overall = str(overall) == str(card["overall"])
        transfer_base = (item_id - int(player_id)) % 16777216 == 0
        return (not same_overall, not transfer_base)

    # Stable ordering preserves FUT.GG's order among otherwise equal candidates.
    for item_id in sorted(candidates, key=priority):
        resolved = get_or_404(fetcher, candidates[item_id])
        if resolved is not None and card_url_matches(resolved.url, player_id, item_id):
            return resolved, item_id
    # Existing links that currently fail may be transient/stale; do not mark absent.
    raise ValueError("FC 27 후보 링크 확인 실패: 재실행 대상으로 유지")


def parse_profile(html, card, resolved_item_id=None):
    api_id = resolved_item_id if resolved_item_id is not None else (card.get("api_id") or card["player_id"])
    # A 200 challenge/error/layout change must never become a completed checkpoint.
    if extract_player_def(html, api_id) is None:
        raise ValueError("대상 eaId의 playerDef 미확인: 재실행 대상으로 남깁니다")
    soup = BeautifulSoup(html, "html.parser")
    sections = [el for el in soup.find_all(["div", "section"])
                if "Player Information" in el.get_text()]
    if not sections:
        raise ValueError("Player Information 미확인: 파싱 실패로 유지합니다")
    # The smallest matching div may contain only the section heading.
    info = sections[0].get_text("\n", strip=True)
    body_match = re.search(r"Body\s*Type\s*\n+([^\n;]+)", info, re.I)
    body = body_match.group(1).strip() if body_match else None
    if body and body.lower() in {"-", "—", "n/a", "none", "unknown", "real face", "age"}:
        body = None
    clean = soup.get_text(" ", strip=True)
    acc = re.search(
        r"AcceleRATE(?:\s*2\.0)?\s*[:\s\-]*(Mostly\s+Explosive|Controlled\s+Explosive|"
        r"Explosive|Mostly\s+Lengthy|Controlled\s+Lengthy|Lengthy|Controlled)", clean, re.I)
    # Select the current card's portrait, never the first recommended player's image.
    paths = re.findall(r"202\d/player-item/[^\"'\s)<>]+\.(?:webp|png)", html)
    image = next((path for path in paths if re.search(
        rf"(?<!\d){re.escape(str(api_id))}(?!\d)", path.rsplit("/", 1)[-1])), None)
    return {
        "image_url": ("https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=500/" + image)
                     if image else None,
        "body_type": body,
        "accele_type": " ".join(word.capitalize() for word in acc.group(1).split()) if acc else None,
    }


def body_group(body):
    if not body:
        return None
    standard = {f"{build} {height}" for build in ("Lean", "Average", "Stocky")
                for height in ("Short", "Medium", "Tall")}
    return body if body in standard else "Unique"


def payload_for(card, profile):
    # image_url is now the successfully uploaded public Storage URL.
    payload = {"image_url": profile["image_url"]} if profile.get("image_url") else {}
    for field in ("body_type", "accele_type"):
        current = card.get(field)
        missing = not current or not str(current).strip()
        if missing and profile.get(field):
            payload[field] = profile[field]
    # body_type_group is generated by the DB; never include it in updates.
    return payload


def upload_photo(client, fetcher, source_url, api_id, supabase_url):
    if not source_url:
        return None
    # Same bucket, filename, MIME and upsert convention as the gold synchronizer.
    # Explicit WebP avoids format=auto returning AVIF/PNG with a WebP MIME type.
    response = fetcher.get(source_url.replace("format=auto", "format=webp"))
    content = response.content
    if len(content) < 12 or content[:4] != b"RIFF" or content[8:12] != b"WEBP":
        raise ValueError("사진 응답이 WebP 이미지가 아님: 업로드/완료 기록 생략")
    storage_path = f"players/{api_id}.webp"
    client.storage.from_(STORAGE_BUCKET).upload(
        path=storage_path, file=content,
        file_options={"content-type": "image/webp", "upsert": "true"},
    )
    return f"{supabase_url.rstrip('/')}/storage/v1/object/public/{STORAGE_BUCKET}/{storage_path}"


def signature(card):
    return {key: card.get(key) for key in ("player_id", "api_id", "overall", *FIELDS)}


def save_checkpoint(path, state):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(".tmp")
    with temp.open("w", encoding="utf-8") as stream:
        json.dump(state, stream, ensure_ascii=False, indent=2)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temp, path)


def targets(client, checked, limit, retry_checked):
    total, offset, batch = 0, 0, []
    # Read pages before updating so mutations cannot shift pagination offsets.
    # Scan candidates for an accurate remaining count; process at most --limit.
    while True:
        rows = (client.table("card_versions").select(SELECT).lte("overall", 74)
                .order("overall", desc=True).order("id")
                .range(offset, offset + 999).execute()).data or []
        if not rows:
            break
        for card in rows:
            previous = checked.get(str(card["id"]), {})
            # Old checkpoints only proved a page was parsed, not that a file exists.
            # Keep confirmed missing photos distinct from successful uploads, avoiding
            # endless retries; --retry-checked explicitly revisits either outcome.
            if (not retry_checked and (previous.get("photo_status") in ("uploaded", "unavailable")
                    or previous.get("status") == "not_found_on_futgg_27")
                    and previous.get("snapshot") == signature(card)):
                continue
            total += 1
            if len(batch) < limit:
                batch.append(card)
        offset += len(rows)
    return total, batch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--limit", type=int, default=500)
    parser.add_argument("--retry-checked", action="store_true",
                        help="정상 확인 후 정보가 없었던 카드도 다시 조회")
    args = parser.parse_args()
    if args.limit < 1:
        parser.error("--limit must be positive")
    load_dotenv(ROOT / ".env")
    load_dotenv(ROOT / ".env.local")
    url = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
    key = (os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("SERVICE_ROLE_KEY")
           or os.getenv("SUPABASE_KEY"))
    if not url or not key:
        raise ValueError("Supabase URL / 서비스 키 환경변수를 확인하세요")
    client = create_client(url, key)
    path = ROOT / "sync_reports" / "backfill_silver_bronze.json"
    state = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    project = hashlib.sha256(url.rstrip("/").encode()).hexdigest()
    checked = state.setdefault(project, {})
    total, batch = targets(client, checked, args.limit, args.retry_checked)
    print(f"남은 전체 대상: {total:,}명 / 이번 실행: {len(batch):,}명", flush=True)
    fetcher = Fetcher()
    started, saved = time.monotonic(), 0
    try:
        for index, card in enumerate(batch, 1):
            player = card.get("players") or {}
            if isinstance(player, list):
                player = player[0] if player else {}
            name = player.get("name") or str(card["player_id"])
            slug = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
            slug = re.sub(r"[^a-zA-Z0-9]+", "-", slug).strip("-").lower() or "player"
            api_id = card.get("api_id") or card["player_id"]
            try:
                resolved = resolve_card_page(fetcher, card, slug)
                if resolved is None:
                    checked[str(card["id"])] = {
                        "checked_at": datetime.now(timezone.utc).isoformat(),
                        "snapshot": signature(card),
                        "status": "not_found_on_futgg_27",
                    }
                    save_checkpoint(path, state)
                    saved += 1
                    print(f"[{index}/{len(batch)}] OVR {card['overall']} {name} -> "
                          "FC 27 미등록 (체크포인트 저장)", flush=True)
                    continue
                response, resolved_item_id = resolved
                profile = parse_profile(response.text, card, resolved_item_id)
                # Keep DB api_id and the existing Storage filename convention intact.
                profile["image_url"] = upload_photo(client, fetcher, profile["image_url"], api_id, url)
                # Re-read just before writing; preserve changes made since the initial scan.
                fresh = client.table("card_versions").select(SELECT).eq("id", card["id"]).execute().data
                if not fresh or signature(fresh[0]) != signature(card):
                    raise ValueError("조회 이후 카드가 변경됨: 다음 실행에서 재확인")
                payload = payload_for(card, profile)
                if payload:
                    result = client.table("card_versions").update(payload).eq("id", card["id"]).execute()
                    if not result.data:
                        raise ValueError("DB 업데이트 결과가 비어 있음")
                    card = result.data[0]
                checked[str(card["id"])] = {
                    "checked_at": datetime.now(timezone.utc).isoformat(),
                    "snapshot": signature(card),
                    "photo_status": "uploaded" if profile["image_url"] else "unavailable",
                    "unavailable": [field for field, value in profile.items() if not value],
                }
                # Checkpoint errors abort: never continue without durable progress.
            except (requests.RequestException, ValueError) as exc:
                print(f"[{index}/{len(batch)}] OVR {card['overall']} {name}: {exc} (재시도 가능)", flush=True)
                continue
            save_checkpoint(path, state)
            saved += 1
            eta = (time.monotonic() - started) / index * (len(batch) - index)
            print(f"[{index}/{len(batch)}] OVR {card['overall']} {name} -> "
                  f"img: {'OK' if profile['image_url'] else '없음'}, "
                  f"body: {card.get('body_type') or '없음'}, accele: {card.get('accele_type') or '없음'} "
                  f"({fetcher.delay:.1f}s 대기 적용), 예상 남은 시간 {eta / 60:.1f}분", flush=True)
    finally:
        fetcher.session.close()
        print(f"확인 완료 {saved}명 / 남은 대상 {total - saved:,}명. 체크포인트: {path}")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    try:
        main()
    except KeyboardInterrupt:
        print("\n사용자 중단: 완료된 DB 저장/체크포인트는 유지됩니다.")
        sys.exit(130)
    except Exception as exc:
        print(f"안전 종료: {exc}", file=sys.stderr)
        sys.exit(1)
