import os
import re
import sys
import csv
import html as html_lib
import time
import random
import argparse
import datetime
import email.utils
import unicodedata
from pathlib import Path
from typing import Optional, Tuple, List, Dict

from dotenv import load_dotenv
from supabase import create_client, Client
from curl_cffi import requests

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")


# FUT.GG 원본 페이지 자체에 몸무게가 비어 있는 것으로 확인된 아이콘/HOF ID 목록
KNOWN_BLANK_WEIGHT_IDS = {
    84415,   # Hege Riise
    226895,  # Formiga
    226330,  # Tobin Heath
    120533,  # Pepe
    227270,  # Ellen White
    203551,  # Alessandro Florenzi
    155885,  # Aiden McGeady
    241224, 85271, 253257
}

GAME_VERSION = "27"


# ★ 실시간 날짜/시간 타임스탬프 로거 (scrape_prices.py와 동일 형식) ★
def log(msg: str):
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{now_str}] {msg}", flush=True)


def init_supabase() -> Client:
    env_path = Path(".env")
    env_local_path = Path(".env.local")

    if env_local_path.exists():
        load_dotenv(dotenv_path=env_local_path)
    elif env_path.exists():
        load_dotenv(dotenv_path=env_path)
    else:
        load_dotenv()

    supabase_url = (
        os.getenv("SUPABASE_URL")
        or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
        or os.getenv("VITE_SUPABASE_URL")
    )
    supabase_key = (
        os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SERVICE_ROLE_KEY")
        or os.getenv("NEXT_PUBLIC_SUPABASE_ANON_KEY")
        or os.getenv("SUPABASE_ANON_KEY")
        or os.getenv("VITE_SUPABASE_ANON_KEY")
    )

    if not supabase_url or not supabase_key:
        raise ValueError("Supabase URL 또는 KEY를 환경변수(.env / .env.local)에서 찾을 수 없습니다.")

    return create_client(supabase_url, supabase_key)


def init_session() -> requests.Session:
    cookie_string = os.getenv("FUTGG_COOKIE", "")
    session = requests.Session(impersonate="chrome124")

    if cookie_string:
        for item in cookie_string.split(";"):
            if "=" in item:
                k, v = item.strip().split("=", 1)
                session.cookies.set(k.strip(), v.strip(), domain="fut.gg")

    # HTML 페이지 조회용 브라우저 네비게이션 헤더
    session.headers.update({
        "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "accept-language": "en-US,en;q=0.9",
        "sec-ch-ua": '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
        "sec-ch-ua-mobile": "?0",
        "sec-ch-ua-platform": '"Windows"',
        "sec-fetch-dest": "document",
        "sec-fetch-mode": "navigate",
        "sec-fetch-site": "none",
        "sec-fetch-user": "?1",
        "upgrade-insecure-requests": "1",
        "user-agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/124.0.0.0 Safari/537.36"
        ),
    })
    return session


def slugify_name(name: str) -> str:
    """선수 이름을 FUT.GG URL 슬러그 형식으로 변환 (예: Dušan Tadić -> dusan-tadic)."""
    if not name:
        return "player"
    normalized = unicodedata.normalize("NFKD", str(name))
    ascii_str = normalized.encode("ascii", "ignore").decode("ascii").lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_str).strip("-")
    return slug or "player"


def parse_retry_after(header_val):
    if not header_val:
        return None
    try:
        return int(header_val)
    except ValueError:
        try:
            dt = email.utils.parsedate_to_datetime(header_val)
            diff = (dt - datetime.datetime.now(datetime.timezone.utc)).total_seconds()
            return max(int(diff), 10)
        except Exception:
            return None


def countdown_sleep(seconds: int, reason: str = ""):
    log(f"[대기 안내] {reason}속도 제한 해제까지 {seconds}초 대기합니다.")
    time.sleep(seconds)


def parse_height_weight_from_html(raw_html: str, expected_player_id: int) -> Tuple[Optional[int], Optional[int]]:
    """
    FUT.GG 선수 페이지 HTML/SSR 데이터에서 키(cm)와 몸무게(kg)를 안전하게 추출.
    HTML 엔티티(&#x27;, &quot; 등)를 먼저 복원하고, 이미지 치수 오탐을 방지.
    """
    if not raw_html:
        return None, None

    decoded = html_lib.unescape(raw_html)

    # 페이지가 해당 선수(player_id)와 관련된 페이지인지 1차 검증
    if str(expected_player_id) not in decoded:
        return None, None

    height: Optional[int] = None
    weight: Optional[int] = None

    # 1순위: FUT.GG 고유 단위 표기 - 예: 178cm (5'10"), 65kg (143lbs)
    h_match = re.search(r"\b(1[4-9]\d|2[0-2]\d)\s*cm\s*\(\s*\d+'\d+\"", decoded, re.IGNORECASE)
    if h_match:
        height = int(h_match.group(1))

    w_match = re.search(r"\b([4-9]\d|1[0-3]\d)\s*kg\s*\(\s*\d+\s*lbs?\)", decoded, re.IGNORECASE)
    if w_match:
        weight = int(w_match.group(1))

    # 2순위: 태그 제거 텍스트에서 'Height ... 178cm' / 'Weight ... 65kg' 패턴 탐색
    if height is None or weight is None:
        plain = re.sub(r"<[^>]+>", " ", decoded)
        plain = re.sub(r"\s+", " ", plain)

        if height is None:
            m = re.search(r"(?:Height|키)\s*[:\-]?\s*(1[4-9]\d|2[0-2]\d)\s*cm\b", plain, re.IGNORECASE)
            if m:
                height = int(m.group(1))

        if weight is None:
            m = re.search(r"(?:Weight|몸무게)\s*[:\-]?\s*([4-9]\d|1[0-3]\d)\s*kg\b", plain, re.IGNORECASE)
            if m:
                weight = int(m.group(1))

    # 3순위: Next.js/RSC JSON 페이로드 내 선수 객체 근방의 height / weight 키 탐색
    if height is None or weight is None:
        unescaped_json = decoded.replace('\\"', '"')
        for m in re.finditer(
            r'"height"\s*:\s*(1[4-9]\d|2[0-2]\d)\b.{0,250}?"weight"\s*:\s*([4-9]\d|1[0-3]\d|null)\b',
            unescaped_json,
            re.DOTALL,
        ):
            h_cand = int(m.group(1))
            w_raw = m.group(2)
            w_cand = int(w_raw) if w_raw != "null" else None
            if height is None:
                height = h_cand
            if weight is None and w_cand is not None:
                weight = w_cand
            break

    # 최종 정상 범위 검증
    if height is not None and not (140 <= height <= 220):
        height = None
    if weight is not None and not (40 <= weight <= 130):
        weight = None

    return height, weight


def fetch_player_height_weight(
    session: requests.Session,
    player_id: int,
    name: str,
    candidate_api_ids: List[int],
) -> Tuple[Optional[int], Optional[int], str]:
    """
    FUT.GG 선수 페이지를 조회하여 (height, weight, status) 반환.
    URL 후보들을 순차 시도하여 슬러그/카드 ID 차이로 인한 404를 최소화.
    """
    slug = slugify_name(name)

    urls: List[str] = []
    seen_urls = set()

    def add_url(u: str):
        if u not in seen_urls:
            seen_urls.add(u)
            urls.append(u)

    # 1) DB의 실제 card_versions.api_id 기반 URL (가장 정확)
    for api_id in candidate_api_ids:
        add_url(f"https://www.fut.gg/players/{player_id}-{slug}/{GAME_VERSION}-{api_id}/")

    # 2) 기본 카드 ID(= player_id) 기반 URL
    add_url(f"https://www.fut.gg/players/{player_id}-{slug}/{GAME_VERSION}-{player_id}/")

    # 3) 슬러그가 다른 선수(별명·개명 등) 대비 단축 URL
    add_url(f"https://www.fut.gg/players/{player_id}/")

    last_status = "NOT_FOUND"

    for url in urls:
        retry_attempt = 0
        while True:
            try:
                res = session.get(url, timeout=15, allow_redirects=True)

                if res.status_code == 429:
                    retry_attempt += 1
                    wait_sec = parse_retry_after(res.headers.get("Retry-After")) or min(60 * retry_attempt, 300)
                    countdown_sleep(wait_sec, "FUT.GG ")
                    continue

                if res.status_code == 403 or "Just a moment" in res.text:
                    return None, None, "CLOUDFLARE_403_BLOCKED"

                if res.status_code == 404:
                    last_status = "HTTP_404"
                    break

                if res.status_code != 200:
                    last_status = f"HTTP_{res.status_code}"
                    break

                h, w = parse_height_weight_from_html(res.text, expected_player_id=player_id)
                if h is not None and w is not None:
                    return h, w, "OK"
                if h is not None and w is None:
                    return h, None, "HEIGHT_ONLY"

                last_status = "PARSE_EMPTY"
                break

            except Exception as e:
                retry_attempt += 1
                if retry_attempt > 2:
                    last_status = f"ERROR_{str(e)}"
                    break
                countdown_sleep(4, "재시도 - ")

    return None, None, last_status


def fetch_card_meta_for_players(supabase: Client, player_ids: List[int]) -> Dict[int, Dict]:
    """
    card_versions에서 각 player_id의 max_overall과 후보 api_id 목록을 일괄 조회.
    기본 카드(api_id == player_id)를 최우선, 이후 overall 높은 순으로 최대 2개 선정.
    """
    meta: Dict[int, Dict] = {}
    batch_size = 200

    for i in range(0, len(player_ids), batch_size):
        chunk = player_ids[i : i + batch_size]
        res = (
            supabase.table("card_versions")
            .select("player_id, api_id, overall")
            .in_("player_id", chunk)
            .execute()
        )
        for row in (res.data or []):
            pid = int(row["player_id"])
            ovr = int(row.get("overall") or 0)
            api_id = row.get("api_id")

            entry = meta.setdefault(pid, {"max_overall": 0, "cards": []})
            if ovr > entry["max_overall"]:
                entry["max_overall"] = ovr
            if api_id is not None:
                entry["cards"].append((int(api_id), ovr))

    for pid, entry in meta.items():
        cards = entry["cards"]
        cards.sort(key=lambda x: (x[0] == pid, x[1]), reverse=True)
        unique_apis = []
        for aid, _ in cards:
            if aid not in unique_apis:
                unique_apis.append(aid)
            if len(unique_apis) >= 2:
                break
        entry["api_ids"] = unique_apis

    return meta


def load_targets_from_csv(supabase: Client, csv_path: str, exclude_known_blank: bool) -> List[Dict]:
    targets = []
    with open(csv_path, "r", encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        for row in reader:
            pid = int(row["id"])
            if exclude_known_blank and pid in KNOWN_BLANK_WEIGHT_IDS:
                continue
            targets.append({
                "id": pid,
                "name": row.get("name", ""),
                "max_overall": int(row["max_overall"]) if row.get("max_overall") else 0,
                "height": None,
                "weight": None,
            })

    if not targets:
        return []

    pids = [t["id"] for t in targets]
    cur_map = {}
    for i in range(0, len(pids), 200):
        chunk = pids[i : i + 200]
        res = supabase.table("players").select("id, height, weight").in_("id", chunk).execute()
        for r in (res.data or []):
            cur_map[int(r["id"])] = r

    card_meta = fetch_card_meta_for_players(supabase, pids)

    enriched = []
    for t in targets:
        pid = t["id"]
        cur = cur_map.get(pid, {})
        t["height"] = cur.get("height")
        t["weight"] = cur.get("weight")
        # 이미 둘 다 채워진 선수는 자동 건너뜀
        if t["height"] is not None and t["weight"] is not None:
            continue
        cm = card_meta.get(pid, {})
        if not t["max_overall"]:
            t["max_overall"] = cm.get("max_overall", 0)
        t["api_ids"] = cm.get("api_ids", [])
        enriched.append(t)

    return enriched


def load_targets_from_db(
    supabase: Client,
    min_ovr: int,
    exclude_known_blank: bool,
) -> List[Dict]:
    """Supabase players 테이블에서 height 또는 weight가 NULL인 선수 전체를 페이지네이션 조회."""
    missing_players = []
    page_size = 1000
    offset = 0

    while True:
        res = (
            supabase.table("players")
            .select("id, name, height, weight")
            .or_("height.is.null,weight.is.null")
            .range(offset, offset + page_size - 1)
            .execute()
        )
        rows = res.data or []
        missing_players.extend(rows)
        if len(rows) < page_size:
            break
        offset += page_size

    if not missing_players:
        return []

    filtered_raw = [
        p for p in missing_players
        if not (exclude_known_blank and int(p["id"]) in KNOWN_BLANK_WEIGHT_IDS)
    ]
    pids = [int(p["id"]) for p in filtered_raw]
    card_meta = fetch_card_meta_for_players(supabase, pids)

    targets = []
    for p in filtered_raw:
        pid = int(p["id"])
        cm = card_meta.get(pid)
        if not cm:
            continue
        max_ovr = cm["max_overall"]
        if max_ovr < min_ovr:
            continue
        targets.append({
            "id": pid,
            "name": p.get("name", ""),
            "height": p.get("height"),
            "weight": p.get("weight"),
            "max_overall": max_ovr,
            "api_ids": cm.get("api_ids", []),
        })

    targets.sort(key=lambda x: (-x["max_overall"], x["id"]))
    return targets


def update_player_hw(supabase: Client, player_id: int, height: Optional[int], weight: Optional[int]):
    payload = {}
    if height is not None:
        payload["height"] = height
    if weight is not None:
        payload["weight"] = weight
    if payload:
        supabase.table("players").update(payload).eq("id", player_id).execute()


def main():
    parser = argparse.ArgumentParser(
        description="FUT.GG 선수 키(height)/몸무게(weight) 누락 자동 보정 스크립트"
    )
    parser.add_argument(
        "--csv",
        type=str,
        default="",
        help="CSV 파일 경로 지정 시 해당 파일 대상만 처리 (미지정 시 Supabase DB에서 직접 조회)",
    )
    parser.add_argument(
        "--min-ovr",
        type=int,
        default=75,
        help="DB 직접 조회 시 최소 max_overall 기준 (기본값: 75, 전체 수집 시 0)",
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="최대 처리 인원 제한 (테스트 시 --limit 5 권장, 0이면 전체 처리)",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=2.5,
        help="요청 간 기본 딜레이 초 (기본값: 2.5초)",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="DB를 수정하지 않고 수집 결과 확인 및 SQL 백업 파일만 생성",
    )
    parser.add_argument(
        "--sql-out",
        type=str,
        default="update_height_weight_backup.sql",
        help="수집된 결과를 백업 저장할 SQL 파일 경로 (기본값: update_height_weight_backup.sql)",
    )
    parser.add_argument(
        "--include-known-blank",
        action="store_true",
        help="FUT.GG 원본에 몸무게가 없는 것으로 확인된 아이콘/HOF 7명도 포함",
    )
    args = parser.parse_args()

    supabase = init_supabase()
    session = init_session()

    exclude_blank = not args.include_known_blank

    log("=" * 65)
    if args.csv:
        log(f"[INFO] CSV 모드: '{args.csv}'에서 대상 선수를 불러옵니다...")
        targets = load_targets_from_csv(supabase, args.csv, exclude_known_blank=exclude_blank)
    else:
        log(f"[INFO] DB 직접 조회 모드: height/weight 누락 & overall >= {args.min_ovr} 선수를 조회합니다...")
        targets = load_targets_from_db(supabase, min_ovr=args.min_ovr, exclude_known_blank=exclude_blank)

    if args.limit > 0:
        targets = targets[: args.limit]

    total = len(targets)
    log(f"[타겟] 총 처리 대상: {total}명 | 모드: {'DRY-RUN (DB 미반영)' if args.dry_run else 'LIVE (DB 즉시 반영)'}")
    log(f"[안내] 예상 소요 시간: 약 {max(1, int(total * (args.delay + 1.0) // 60))}분")
    log("=" * 65)

    if total == 0:
        log("[INFO] 보정할 선수가 없습니다.")
        return

    success_count = 0
    partial_count = 0
    fail_count = 0
    consecutive_403_count = 0

    sql_records = []
    failed_rows = []

    for idx, t in enumerate(targets, start=1):
        pid = t["id"]
        name = t["name"]
        ovr = t["max_overall"]
        cur_h = t["height"]
        cur_w = t["weight"]
        api_ids = t["api_ids"]

        fetched_h, fetched_w, status = fetch_player_height_weight(session, pid, name, api_ids)

        # [서킷 브레이커: scrape_prices.py와 동일하게 403 연속 2회 시 안전 중단]
        if status == "CLOUDFLARE_403_BLOCKED":
            consecutive_403_count += 1
            log(f"[{idx}/{total}] [{ovr}] {name} (ID {pid}) -> ⚠️ Cloudflare 403 감지 ({consecutive_403_count}/2회)")
            if consecutive_403_count >= 2:
                log("!" * 65)
                log("[서킷 브레이커 발동] Cloudflare 차단 감지! 현재까지 결과를 저장하고 안전 종료합니다.")
                log("!" * 65)
                break
            time.sleep(5)
            continue
        else:
            consecutive_403_count = 0

        # 기존 DB에 이미 들어 있던 값은 유지하고 NULL인 컬럼만 채움
        final_h = cur_h if cur_h is not None else fetched_h
        final_w = cur_w if cur_w is not None else fetched_w

        changed = (final_h != cur_h) or (final_w != cur_w)

        if status == "OK" and changed:
            if not args.dry_run:
                update_player_hw(supabase, pid, final_h, final_w)
            sql_records.append((pid, name, final_h, final_w))
            log(f"[{idx}/{total}] [{ovr}] {name} (ID {pid}) -> ✅ {final_h}cm / {final_w}kg")
            success_count += 1
        elif status == "HEIGHT_ONLY" and changed:
            if not args.dry_run:
                update_player_hw(supabase, pid, final_h, final_w)
            sql_records.append((pid, name, final_h, final_w))
            failed_rows.append({"id": pid, "name": name, "max_overall": ovr, "reason": "WEIGHT_BLANK_ON_FUTGG"})
            log(f"[{idx}/{total}] [{ovr}] {name} (ID {pid}) -> ⚠️ 키만 반영 ({final_h}cm / 몸무게 원본 없음)")
            partial_count += 1
        else:
            failed_rows.append({"id": pid, "name": name, "max_overall": ovr, "reason": status})
            log(f"[{idx}/{total}] [{ovr}] {name} (ID {pid}) -> ❌ 수집 실패 ({status})")
            fail_count += 1

        # 랜덤 딜레이 + 50건마다 안전 휴식
        time.sleep(random.uniform(args.delay, args.delay + 1.2))
        if idx % 50 == 0 and idx < total:
            rest_time = random.uniform(6.0, 9.0)
            log(f"[안전 대기] {idx}명 처리 완료. 휴식 중 ({rest_time:.1f}초)...")
            time.sleep(rest_time)

    # SQL 백업 파일 저장
    if args.sql_out and sql_records:
        with open(args.sql_out, "w", encoding="utf-8") as sf:
            sf.write("BEGIN;\n")
            for pid, name, h, w in sql_records:
                h_sql = str(h) if h is not None else "NULL"
                w_sql = str(w) if w is not None else "NULL"
                sf.write(
                    f"UPDATE players SET height = COALESCE(height, {h_sql}), "
                    f"weight = COALESCE(weight, {w_sql}) WHERE id = {pid}; -- {name}\n"
                )
            sf.write("COMMIT;\n")
        log(f"[백업] SQL 파일 저장 완료: {args.sql_out} ({len(sql_records)}건)")

    # 실패/원본누락 목록 CSV 저장
    if failed_rows:
        fail_csv = "failed_height_weight.csv"
        with open(fail_csv, "w", encoding="utf-8-sig", newline="") as ff:
            writer = csv.DictWriter(ff, fieldnames=["id", "name", "max_overall", "reason"])
            writer.writeheader()
            writer.writerows(failed_rows)
        log(f"[로그] 미수집/부분수집 목록 저장: {fail_csv} ({len(failed_rows)}건)")

    log("=" * 65)
    log(
        f"[완료] 대상 {total}명 중 완료: {success_count}명 | 키만 반영: {partial_count}명 | 실패: {fail_count}명"
    )
    log("=" * 65)


if __name__ == "__main__":
    main()
