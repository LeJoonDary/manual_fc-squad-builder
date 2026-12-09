import os
import sys
import csv
import hashlib
import datetime
import argparse
import urllib.request
import urllib.error
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor, as_completed

from dotenv import load_dotenv
from supabase import create_client, Client

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8")


def log(msg: str):
    now_str = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    print(f"[{now_str}] {msg}", flush=True)


def init_supabase() -> Client:
    if Path(".env.local").exists():
        load_dotenv(".env.local")
    elif Path(".env").exists():
        load_dotenv(".env")
    else:
        load_dotenv()

    url = (
        os.getenv("SUPABASE_URL")
        or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
        or os.getenv("VITE_SUPABASE_URL")
    )
    key = (
        os.getenv("SUPABASE_SERVICE_ROLE_KEY")
        or os.getenv("SERVICE_ROLE_KEY")
        or os.getenv("NEXT_PUBLIC_SUPABASE_ANON_KEY")
        or os.getenv("SUPABASE_ANON_KEY")
        or os.getenv("VITE_SUPABASE_ANON_KEY")
    )
    if not url or not key:
        raise ValueError("Supabase URL 또는 KEY를 환경변수에서 찾을 수 없습니다.")
    return create_client(url, key)


def fetch_md5(url: str, timeout: int = 12):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = resp.read()
            return True, resp.status, len(data), hashlib.md5(data).hexdigest()
    except urllib.error.HTTPError as e:
        return False, e.code, 0, ""
    except Exception as e:
        return False, str(e), 0, ""


def fetch_all_cards(supabase: Client):
    rows, offset, page_size = [], 0, 1000
    while True:
        res = (
            supabase.table("card_versions")
            .select("id, player_id, api_id, overall, card_type, version, image_url")
            .order("id")
            .range(offset, offset + page_size - 1)
            .execute()
        )
        batch = res.data or []
        rows.extend(batch)
        if len(batch) < page_size:
            break
        offset += page_size
    return rows


def fetch_player_names(supabase: Client, player_ids):
    names = {}
    for i in range(0, len(player_ids), 200):
        res = supabase.table("players").select("id, name").in_("id", player_ids[i : i + 200]).execute()
        for r in (res.data or []):
            names[int(r["id"])] = r.get("name", "")
    return names


def main():
    parser = argparse.ArgumentParser(description="NORMAL 카드 스페셜 이미지 덮어쓰기 검출")
    parser.add_argument("--workers", type=int, default=16)
    parser.add_argument("--out", type=str, default="overwritten_normal_images.csv")
    args = parser.parse_args()

    supabase = init_supabase()
    log("[1/4] card_versions 전체 조회 중...")
    all_cards = fetch_all_cards(supabase)

    by_player = {}
    for c in all_cards:
        if c.get("player_id") is None:
            continue
        grp = by_player.setdefault(int(c["player_id"]), {"normal": [], "special": []})
        grp["normal" if c.get("card_type") == "NORMAL" else "special"].append(c)

    target_pids = [pid for pid, g in by_player.items() if g["normal"] and g["special"]]
    log(f"[2/4] NORMAL + 스페셜 동시 보유 선수: {len(target_pids)}명")
    if not target_pids:
        return

    names = fetch_player_names(supabase, target_pids)
    urls = {
        (c.get("image_url") or "").strip()
        for pid in target_pids
        for c in (by_player[pid]["normal"] + by_player[pid]["special"])
        if (c.get("image_url") or "").strip() and "placeholders/" not in (c.get("image_url") or "")
    }

    log(f"[3/4] Supabase Storage 이미지 {len(urls)}개 해시 비교 중...")
    info_map = {}
    with ThreadPoolExecutor(max_workers=args.workers) as ex:
        futs = {ex.submit(fetch_md5, u): u for u in urls}
        for i, fut in enumerate(as_completed(futs), 1):
            info_map[futs[fut]] = fut.result()
            if i % 300 == 0 or i == len(urls):
                log(f"      진행률: {i}/{len(urls)}")

    log("[4/4] 덮어쓰기 검출 중...")
    findings, exact_cnt, same_url_cnt, broken_cnt = [], 0, 0, 0

    for pid in sorted(target_pids):
        normals = by_player[pid]["normal"]
        specials = by_player[pid]["special"]

        sp_urls = {(sc.get("image_url") or "").strip(): sc for sc in specials if (sc.get("image_url") or "").strip()}
        sp_md5s = {}
        for su, sc in sp_urls.items():
            ok, _, _, md5 = info_map.get(su, (False, 0, 0, ""))
            if ok and md5:
                sp_md5s.setdefault(md5, sc)

        for nc in normals:
            nu = (nc.get("image_url") or "").strip()
            if not nu or "placeholders/" in nu:
                continue
            ok, status, size, md5 = info_map.get(nu, (False, "ERR", 0, ""))

            reason, matched = None, None
            if not ok:
                reason = f"NORMAL_HTTP_{status}"
                broken_cnt += 1
            elif nu in sp_urls:
                reason, matched = "SAME_URL_AS_SPECIAL", sp_urls[nu]
                same_url_cnt += 1
            elif md5 in sp_md5s:
                reason, matched = "EXACT_IMAGE_MATCH", sp_md5s[md5]
                exact_cnt += 1

            if reason:
                findings.append({
                    "reason": reason,
                    "player_id": pid,
                    "player_name": names.get(pid, ""),
                    "normal_card_id": nc["id"],
                    "normal_api_id": nc.get("api_id", ""),
                    "normal_overall": nc.get("overall", ""),
                    "normal_version": nc.get("version", ""),
                    "normal_bytes": size,
                    "matched_special_type": matched.get("card_type", "") if matched else "",
                    "normal_url": nu,
                    "matched_special_url": matched.get("image_url", "") if matched else "",
                })

    findings.sort(key=lambda r: (r["reason"], -int(r["normal_overall"] or 0)))

    if findings:
        with open(args.out, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(findings[0].keys()))
            writer.writeheader()
            writer.writerows(findings)
        log(f"[저장 완료] {args.out} ({len(findings)}건)")
    else:
        log("[결과] 스페셜 사진과 동일한 NORMAL 카드가 없습니다.")

    log(f"[요약] 점검 {len(target_pids)}명 | 파일동일(덮어쓰기): {exact_cnt}건 | URL동일: {same_url_cnt}건 | 깨짐: {broken_cnt}건")


if __name__ == "__main__":
    main()
