from entity_matcher import (EntityMatcher, EntityMatchError, CLUB_ALIAS_MAP, NATION_ALIAS_MAP,
                            LEAGUE_ALIAS_MAP, NATION_ID_MAP, SPECIAL_CLUB_ID_MAP)
import argparse
import html as html_lib
import json
import os
import random
import re
import sys
import time
import unicodedata
from bs4 import BeautifulSoup
from dotenv import load_dotenv
import requests
from supabase import Client, create_client

# 1. Supabase 관리자 초기화
load_dotenv()
SUPABASE_URL = os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL")
SERVICE_ROLE_KEY = (
    os.getenv("SUPABASE_SERVICE_ROLE_KEY")
    or os.getenv("SERVICE_ROLE_KEY")
    or os.getenv("SUPABASE_KEY")
)

if not SUPABASE_URL or not SERVICE_ROLE_KEY:
    print("[오류] Supabase 환경 변수를 확인하세요.")
    sys.exit(1)

supabase: Client = create_client(SUPABASE_URL, SERVICE_ROLE_KEY)

BASE_URL = "https://www.fut.gg"
TOTW_VERSION = "special_totw"
STORAGE_BUCKET = "fc-assets"
STORAGE_BASE_URL = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/public/{STORAGE_BUCKET}"
TOTW_BG_URL = f"{SUPABASE_URL.rstrip('/')}/storage/v1/object/public/card-templates/special_totw_edited.png"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML,"
        " like Gecko) Chrome/129.0.0.0 Safari/537.36"
    ),
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": "https://www.fut.gg/",
}

def upload_to_supabase_storage(source_url, storage_path, content_type="image/webp"):
    if not source_url: return None
    try:
        resp = requests.get(source_url, headers=HEADERS, timeout=12)
        if resp.status_code != 200: return None
        supabase.storage.from_(STORAGE_BUCKET).upload(
            path=storage_path,
            file=resp.content,
            file_options={"content-type": content_type, "upsert": "true"}
        )
        return f"{STORAGE_BASE_URL}/{storage_path}"
    except Exception as e:
        return None

def extract_asset_url_from_html(html_text, asset_type, entity=None):
    """HTML 본문 전체에서 /club/ 또는 /league/ 이미지 URL 직접 추출"""
    if isinstance(entity, dict) and entity.get("imagePath"):
        path = entity["imagePath"]
        if path.startswith("https://game-assets.fut.gg/"):
            return path
        if not path.startswith(("http:", "https:", "//")):
            return f"https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=80/{path.lstrip('/')}"
    if entity is not None:
        paths = list(dict.fromkeys(re.findall(rf'202\d/{asset_type}/[^"\'\s)<>]+\.png', html_text)))
        entity_id = entity.get("eaId") if isinstance(entity, dict) else None
        if entity_id is not None:
            paths = [path for path in paths if re.search(
                rf"(?<!\d){re.escape(str(entity_id))}(?!\d)", path.rsplit("/", 1)[-1])]
        else:
            soup = BeautifulSoup(html_text, "html.parser")
            scoped = []
            for label in soup.find_all(string=re.compile(rf"^\s*{asset_type}\s*:?\s*$", re.I)):
                parent = label.parent
                if parent.name == "dt":
                    parent = parent.find_next_sibling("dd")
                else:
                    parent = parent.parent
                scoped.extend(re.findall(rf'202\d/{asset_type}/[^"\'\s)<>]+\.png', str(parent)))
            if scoped:
                paths = list(dict.fromkeys(scoped))
        return (f"https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=80/{paths[0]}"
                if len(paths) == 1 else None)
    full_pattern = rf'https?://game-assets\.fut\.gg/[^"\'\s)]+/{asset_type}/[^"\'\s)]+\.png'
    m = re.search(full_pattern, html_text)
    if m:
        return m.group(0)

    rel_pattern = rf'202\d/{asset_type}/[^"\'\s)]+\.png'
    m = re.search(rel_pattern, html_text)
    if m:
        return f"https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=80/{m.group(0)}"
    return None

EA_POS_MAP = {
    0: ("GK", 10), 2: ("RWB", 15), 3: ("RB", 9), 5: ("CB", 8),
    7: ("LB", 7), 8: ("LWB", 14), 10: ("CDM", 6), 12: ("RM", 13),
    13: ("RM", 13), 14: ("CM", 4), 16: ("LM", 12), 18: ("CAM", 5),
    21: ("CF", 11), 23: ("RW", 3), 25: ("ST", 1), 27: ("LW", 2),
}

EA_ROLE_TO_DB = {
    1: 48, 2: 49, 45: 47, 3: 40, 4: 39, 5: 42, 6: 38, 46: 41,
    7: 35, 8: 34, 9: 37, 10: 33, 47: 36, 11: 44, 12: 45, 13: 43, 48: 46,
    14: 31, 15: 29, 16: 30, 17: 32, 49: 28, 18: 23, 19: 26, 20: 24, 21: 27, 22: 25,
    23: 22, 24: 20, 25: 21, 26: 19, 27: 18, 28: 16, 29: 17, 30: 15, 31: 13, 32: 14,
    33: 12, 34: 11, 35: 10, 36: 8, 37: 9, 38: 7, 39: 5, 40: 6, 41: 1, 42: 3, 43: 2, 44: 4,
}

EA_PLAYSTYLE_TO_DB = {
    0: 2, 1: 25, 2: 3, 3: 16, 4: 22, 5: 4, 6: 17, 7: 12, 8: 27, 9: 5,
    10: 24, 11: 14, 12: 9, 13: 8, 14: 29, 15: 10, 16: 7, 17: 6, 18: 18,
    19: 19, 20: 28, 21: 23, 22: 1, 23: 20, 24: 13, 25: 21, 26: 30,
    27: 11, 28: 15, 29: 33, 30: 26, 31: 31, 32: 34, 33: 32, 34: 37,
    35: 39, 36: 35, 37: 38, 38: 40, 39: 36,
}

DETAIL_KEYS = {
    "acceleration": "attributeAcceleration", "sprint_speed": "attributeSprintSpeed",
    "positioning": "attributePositioning", "finishing": "attributeFinishing",
    "shot_power": "attributeShotPower", "long_shots": "attributeLongShots",
    "volleys": "attributeVolleys", "penalties": "attributePenalties",
    "vision": "attributeVision", "crossing": "attributeCrossing",
    "fk_accuracy": "attributeFkAccuracy", "short_passing": "attributeShortPassing",
    "long_passing": "attributeLongPassing", "curve": "attributeCurve",
    "agility": "attributeAgility", "balance": "attributeBalance",
    "reactions": "attributeReactions", "ball_control": "attributeBallControl",
    "dribbling": "attributeDribbling", "composure": "attributeComposure",
    "interceptions": "attributeInterceptions", "heading_accuracy": "attributeHeadingAccuracy",
    "def_awareness": "attributeDefensiveAwareness", "standing_tackle": "attributeStandingTackle",
    "sliding_tackle": "attributeSlidingTackle", "jumping": "attributeJumping",
    "stamina": "attributeStamina", "strength": "attributeStrength",
    "aggression": "attributeAggression", "gk_diving": "attributeGkDiving",
    "gk_handling": "attributeGkHandling", "gk_kicking": "attributeGkKicking",
    "gk_reflexes": "attributeGkReflexes", "gk_positioning": "attributeGkPositioning",
}

def normalize_league_key(name):
    """리그명 정규화: 특수 아포스트로피(’/‘), 악센트(é/ü/ó/č/ž 등), 하이픈/공백 통일"""
    if not name:
        return ""
    s = str(name).strip()
    s = s.replace("\u2019", "'").replace("\u2018", "'").replace("`", "'").replace("\u00b4", "'")
    s = s.replace("ß", "ss").replace("ẞ", "ss").replace("ø", "o").replace("Ø", "o").replace("ł", "l").replace("Ł", "l")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[-_/]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s



def normalize_text_key(name):
    """이름 정규화: 특수 아포스트로피(’/‘), 대시, 악센트(é/ü/ó/ñ 등), 하이픈/공백 통일"""
    if not name:
        return ""
    s = str(name).strip()
    s = s.replace("\u2019", "'").replace("\u2018", "'").replace("`", "'").replace("\u00b4", "'")
    s = s.replace("ß", "ss").replace("ẞ", "ss").replace("ø", "o").replace("Ø", "o").replace("ł", "l").replace("Ł", "l")
    s = unicodedata.normalize("NFKD", s)
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    s = re.sub(r"[-_/]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s


INVALID_ENTITY_NAMES = {"", "-", "\u2013", "\u2014", "unknown", "none", "null", "n/a", "n a"}





def get_table_columns(table_name):
    res = supabase.table(table_name).select("*").limit(1).execute()
    return set(res.data[0].keys()) if res.data else set()

ALLOW_NEW_ENTITIES = False
_ENTITY_MATCHER = None


def _entity_matcher():
    global _ENTITY_MATCHER
    if _ENTITY_MATCHER is None:
        _ENTITY_MATCHER = EntityMatcher(supabase, upload_to_supabase_storage, interactive=False)
    _ENTITY_MATCHER.allow_new_entities = ALLOW_NEW_ENTITIES
    return _ENTITY_MATCHER


def get_or_create_league(name, raw_img_url=None):
    return _entity_matcher().league(name, raw_img_url)



def get_or_create_club(name, league_id=None, raw_logo_url=None, player_id=None):
    return _entity_matcher().club(name, league_id, raw_logo_url, player_id)


def get_or_create_nation(name):
    return _entity_matcher().nation(name)



def get_totw_urls(limit=23, stop_at="tzolakis"):
    target_url = f"{BASE_URL}/players/?page=1&rarity_id=%5B3%5D&sorts=-created_at"
    print(f"▶ TOTW 최신 목록 조회 중: {target_url}")
    resp = requests.get(target_url, headers=HEADERS, timeout=12)
    if resp.status_code != 200: return []
    soup = BeautifulSoup(resp.text, "html.parser")
    urls = []
    for a in soup.find_all("a", href=True):
        href = a["href"]
        if re.match(r"^/players/\d+-[^/]+/27-\d+/?$", href):
            full_url = f"{BASE_URL}{href.rstrip('/')}/"
            if full_url not in urls:
                urls.append(full_url)
                if stop_at and stop_at.lower() in href.lower():
                    print(f"  [확인] 지정 종료 대상({stop_at}) 발견.")
                    break
                if len(urls) >= limit: break
    print(f"✔ 총 {len(urls)}개 대상 카드 링크 확보 완료")
    return urls

class _JsDataReader:
    """Read serialized data only; never eval/execute JavaScript."""
    def __init__(self, text):
        self.text = text
        self.refs = {m.group(1): m.end() for m in re.finditer(r"\$R\[(\d+)\]\s*=\s*", text)}
        self.active = set()

    def skip_value(self, pos):
        """Consume an expression without executing it, stopping at its delimiter."""
        stack, quote, escaped = [], None, False
        while pos < len(self.text):
            ch = self.text[pos]
            if quote:
                if escaped:
                    escaped = False
                elif ch == "\\":
                    escaped = True
                elif ch == quote:
                    quote = None
            elif ch in ('"', "'", '`'):
                quote = ch
            elif self.text.startswith('/*', pos):
                end = self.text.find('*/', pos + 2)
                pos = len(self.text) if end < 0 else end + 2
                continue
            elif self.text.startswith('//', pos):
                end = self.text.find('\n', pos + 2)
                pos = len(self.text) if end < 0 else end + 1
                continue
            elif ch in '([{':
                stack.append({'(': ')', '[': ']', '{': '}'}[ch])
            elif ch in ')]}':
                if not stack:
                    return pos
                if ch == stack[-1]:
                    stack.pop()
            elif ch in ',;' and not stack:
                return pos
            pos += 1
        return pos

    def field_value(self, pos, depth=0):
        end = self.skip_value(pos)
        try:
            value, parsed_end = self.value(pos, depth)
            if self.text[parsed_end:end].strip():
                return None, end
            return value, end
        except (ValueError, IndexError, RecursionError):
            return None, end

    def scan_object(self, pos, seen=None):
        """Independent top-level field recovery, including reference-only objects."""
        seen = set() if seen is None else seen
        while pos < len(self.text) and self.text[pos].isspace():
            pos += 1
        ref = re.match(r'\$R\[(\d+)\]\s*(=)?', self.text[pos:])
        if ref:
            key = ref.group(1)
            if key in seen:
                return {}
            seen.add(key)
            target = pos + ref.end() if ref.group(2) else self.refs.get(key)
            return self.scan_object(target, seen) if target is not None else {}
        if self.text[pos:pos + 1] != '{':
            return {}
        fields, pos = {}, pos + 1
        while pos < len(self.text):
            while pos < len(self.text) and (self.text[pos].isspace() or self.text[pos] == ','):
                pos += 1
            if self.text[pos:pos + 1] == '}':
                break
            end = self.skip_value(pos)
            match = re.match(r'''\s*(?:"([^"\n]+)"|'([^'\n]+)'|([\w$]+))\s*:\s*''', self.text[pos:end])
            if match:
                key = next(group for group in match.groups() if group is not None)
                start = pos + match.end()
                value, _ = self.field_value(start)
                if value is None and key in ('rarity', 'club', 'league', 'nation'):
                    value = self.scan_object(start, set(seen))
                fields[key] = value
            if end <= pos or self.text[end:end + 1] != ',':
                break
            pos = end + 1
        return fields

    def value(self, pos, depth=0):
        if depth > 80:
            raise ValueError("JS data nesting limit")
        text = self.text
        while pos < len(text) and text[pos].isspace():
            pos += 1
        literal = re.match(r'!(0|1)\b|void\s+0\b', text[pos:])
        if literal:
            return (literal.group(1) == '0' if literal.group(1) is not None else None), pos + literal.end()
        if re.match(r'(?:new\s+)?[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*\s*\(', text[pos:]):
            return None, self.skip_value(pos)
        ref = re.match(r"\$R\[(\d+)\]\s*(=)?", text[pos:])
        if ref:
            end = pos + ref.end()
            if ref.group(2):
                return self.value(end, depth + 1)
            key = ref.group(1)
            if key in self.active or key not in self.refs:
                return None, end
            self.active.add(key)
            try:
                result, _ = self.value(self.refs[key], depth + 1)
                return result, end
            finally:
                self.active.remove(key)
        if pos >= len(text):
            raise ValueError("Unexpected end of JS data")
        ch = text[pos]
        if ch in ('"', "'"):
            quote, start = ch, pos
            pos += 1
            out = []
            while pos < len(text):
                ch = text[pos]
                pos += 1
                if ch == quote:
                    return "".join(out), pos
                if ch == "\\":
                    ch = text[pos]
                    pos += 1
                    if ch in ('u', 'x'):
                        size = 4 if ch == 'u' else 2
                        out.append(chr(int(text[pos:pos + size], 16)))
                        pos += size
                    else:
                        out.append({'n': '\n', 'r': '\r', 't': '\t', 'b': '\b', 'f': '\f'}.get(ch, ch))
                else:
                    out.append(ch)
            raise ValueError("Unterminated JS string")
        if ch in '{[':
            obj = {} if ch == '{' else []
            closing = '}' if ch == '{' else ']'
            pos += 1
            while True:
                while pos < len(text) and (text[pos].isspace() or text[pos] == ','):
                    pos += 1
                if pos >= len(text):
                    raise ValueError("Unterminated JS container")
                if text[pos] == closing:
                    return obj, pos + 1
                if isinstance(obj, dict):
                    if text[pos] in ('"', "'"):
                        key, pos = self.value(pos, depth + 1)
                    else:
                        match = re.match(r"[\w$]+", text[pos:])
                        if not match:
                            raise ValueError("Unsupported JS key")
                        key = match.group()
                        pos += match.end()
                    while text[pos].isspace():
                        pos += 1
                    if text[pos] != ':':
                        raise ValueError("Missing JS colon")
                    val, pos = self.field_value(pos + 1, depth + 1)
                    obj[key] = val
                else:
                    val, pos = self.field_value(pos, depth + 1)
                    obj.append(val)
        token = re.match(r"-?(?:\d+(?:\.\d*)?(?:[eE][+-]?\d+)?|Infinity)|[A-Za-z_$][\w$]*", text[pos:])
        if not token:
            raise ValueError("Unsupported JS data expression")
        raw = token.group()
        if raw in ('true', 'false', 'null'):
            val = json.loads(raw)
        elif raw in ('undefined', 'NaN', 'Infinity', '-Infinity'):
            val = None
        else:
            try:
                val = json.loads(raw)
            except ValueError:
                val = None
        return val, pos + token.end()


def information_value(soup, label):
    for text in soup.find_all(string=re.compile(rf"^\s*{re.escape(label)}\s*:?\s*$", re.I)):
        node = text.parent
        if node.name == "dt":
            value = node.find_next_sibling("dd")
            if value:
                return value.get_text(" ", strip=True)
        for _ in range(2):
            sibling = node.find_next_sibling()
            if sibling and sibling.get_text(" ", strip=True):
                return sibling.get_text(" ", strip=True)
            node = node.parent
            if node is None:
                break
    clean = soup.get_text("\n", strip=True)
    match = re.search(rf"(?:^|\n){re.escape(label)}\s*:?\s*\n+([^\n]+)", clean, re.I)
    return match.group(1).strip() if match else None


def player_def_fields(text, card_api_id, player_id=None):
    reader = _JsDataReader(text)
    candidates = []
    for match in re.finditer(r"(?:\bplayerDef|[\"']playerDef[\"'])\s*:\s*", text):
        try:
            fields, _ = reader.value(match.end())
        except (ValueError, IndexError):
            fields = reader.scan_object(match.end())
        recovered = reader.scan_object(match.end())
        if not isinstance(fields, dict):
            fields = {}
        for key, value in recovered.items():
            if fields.get(key) is None and value is not None:
                fields[key] = value
        if fields:
            candidates.append(fields)
    # Exact item identity must win over an earlier base/recommended card.
    for fields in candidates:
        if str(fields.get("eaId")) == str(card_api_id):
            return fields
    for fields in candidates:
        if player_id and (str(fields.get("basePlayerEaId")) == str(player_id)
                          or str(fields.get("eaId")) == str(player_id)):
            return fields
    raise ValueError("대상 playerDef 데이터를 찾지 못했습니다.")

def owned_ids(card, *keys):
    for key in keys:
        if key in card and isinstance(card[key], list):
            return [int(v) for v in card[key] if isinstance(v, (int, str)) and str(v).isdigit()]
    return []

def extract_display_name(card, fallback_info_name=None):
    """카드 표시명 추출: commonName(예: Pedri, Vini Jr.) 최우선, 없을 때만 풀네임 사용"""
    common = (card.get("commonName") or "").strip() if isinstance(card, dict) else ""
    if common:
        return common
    first = (card.get("firstName") or "").strip() if isinstance(card, dict) else ""
    last = (card.get("lastName") or "").strip() if isinstance(card, dict) else ""
    full_from_card = " ".join(p for p in (first, last) if p).strip()
    if full_from_card:
        return full_from_card
    if fallback_info_name and str(fallback_info_name).strip():
        return str(fallback_info_name).strip()
    return "Unknown"


def parse_card_page(url):
    clean_url = re.sub(r"^(https?://(?:www\.)?fut\.gg)/[a-z]{2}(?=/players/)", r"\1",
                       url.strip(), flags=re.I)
    clean_url = re.split(r"[?#]", clean_url)[0].rstrip("/") + "/"
    resp = requests.get(clean_url, headers=HEADERS, timeout=12)
    if resp.status_code != 200: return None

    m_ids = re.search(r"/(\d+)-[^/]+/27-(\d+)/?", clean_url)
    if not m_ids: return None
    player_id = int(m_ids.group(1))
    card_api_id = int(m_ids.group(2))

    html_text = resp.text
    soup = BeautifulSoup(html_text, "html.parser")
    card = player_def_fields(html_text, card_api_id, player_id)

    info_text = ""
    for el in soup.find_all(["div", "section"]):
        if "Player Information" in el.get_text():
            info_text = el.get_text(separator="\n", strip=True)
            break

    def get_info(label):
        value = information_value(soup, label)
        if value:
            return value
        m = re.search(rf"{label}\n+([^\n]+)", info_text, re.IGNORECASE)
        return m.group(1).strip() if m else None

    name = extract_display_name(card, get_info("Name"))
    nation_name = (card.get("nation", {}).get("name") if isinstance(card.get("nation"), dict) else None) or get_info("Nation")
    league_name = (card.get("league", {}).get("name") if isinstance(card.get("league"), dict) else None) or get_info("League")
    club_name = (card.get("club", {}).get("name") if isinstance(card.get("club"), dict) else None) or get_info("Club")

    # ★ 클럽 및 리그 이미지 URL HTML 추출
    club_img_url = extract_asset_url_from_html(html_text, "club", card.get("club") or {})
    league_img_url = extract_asset_url_from_html(html_text, "league", card.get("league") or {})

    # ★ 선수 페이스 컷아웃 사진 fc-assets/players/ 폴더 업로드
    raw_img_path = card.get("imagePath")
    player_img_url = f"https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=500/{raw_img_path}" if raw_img_path else None
    uploaded_player_img = None
    if player_img_url:
        uploaded_player_img = upload_to_supabase_storage(player_img_url, f"players/{card_api_id}.webp", "image/webp")

    # ★ 헤드샷 여부 자동 감지 (Partners League 소속 카드 포함)
    is_partners_card = (
        normalize_league_key(league_name) == "partners league"
        or normalize_text_key(club_name) in ("club 113307", "partnerships", "partners league")
    )
    has_dynamic = card.get("hasDynamic")
    card_type = "SPECIAL_HEADSHOT" if (has_dynamic is False or is_partners_card) else "TOTW"

    overall = int(card.get("overall") or 80)
    preferred_foot = get_info("Foot") or {1: "Right", 2: "Left"}.get(card.get("foot"), "Right")
    clean_full = soup.get_text(separator=" ", strip=True)
    m_acc = re.search(r"AcceleRATE(?:\s*2\.0)?\s*[:\n\s\-]*(Mostly\s+Explosive|Controlled\s+Explosive|Explosive|Mostly\s+Lengthy|Controlled\s+Lengthy|Lengthy|Controlled)", clean_full, re.IGNORECASE)
    accele_type = " ".join(w.capitalize() for w in m_acc.group(1).split()) if m_acc else "Controlled"
    raw_body_type = card.get("bodyType")
    if isinstance(raw_body_type, dict):
        raw_body_type = raw_body_type.get("name")
    if not isinstance(raw_body_type, str) or not raw_body_type.strip():
        raw_body_type = get_info("Body Type")
    body_type = (
        None
        if (not raw_body_type or raw_body_type.strip().lower() in INVALID_ENTITY_NAMES)
        else raw_body_type.strip()
    )

    raw_wf = get_info("Weak Foot") or ""
    m_wf = re.search(r"(\d)", raw_wf)
    wf = int(m_wf.group(1)) if m_wf else int(card.get("weakFoot") or 3)

    raw_sm = get_info("Skill Moves") or ""
    m_sm = re.search(r"(\d)", raw_sm)
    sm = int(m_sm.group(1)) if m_sm else int(card.get("skillMoves") or 3)

    primary_pos_str, primary_pid = EA_POS_MAP.get(card.get("position"), ("ST", 1))
    sec_pos_ids = [EA_POS_MAP[p][1] for p in owned_ids(card, "alternativePositionIds") if p in EA_POS_MAP and EA_POS_MAP[p][1] != primary_pid]

    role_values = {}
    for field, level in (("rolesPlus", 1), ("rolesPlusPlus", 2)):
        for raw in owned_ids(card, field):
            base = raw - 100 if 101 <= raw <= 149 else raw
            if base in EA_ROLE_TO_DB:
                rid = EA_ROLE_TO_DB[base]
                role_values[rid] = max(level, role_values.get(rid, 0))
    roles_list = [{"role_id": rid, "level": level} for rid, level in role_values.items()]

    style_values = {}
    for fields, plus in ((("playStyleEaIds", "playstyles"), False), (("playStylePlusEaIds", "playstylesPlus"), True)):
        for raw in owned_ids(card, *fields):
            if raw in EA_PLAYSTYLE_TO_DB:
                sid = EA_PLAYSTYLE_TO_DB[raw]
                style_values[sid] = plus or style_values.get(sid, False)
    playstyles_list = [{"playstyle_id": sid, "is_plus": plus} for sid, plus in style_values.items()]

    is_gk = primary_pos_str == "GK"
    if is_gk:
        raw_spd = card.get("gkFaceSpeed")
        final_spd = int(raw_spd) if raw_spd and int(raw_spd) > 0 else int(card.get("attributeSprintSpeed") or 0)
        face_stats = {
            "pac": int(card.get("gkFaceDiving") or 0), "sho": int(card.get("gkFaceHandling") or 0),
            "pas": int(card.get("gkFaceKicking") or 0), "dri": int(card.get("gkFaceReflexes") or 0),
            "def": final_spd, "phy": int(card.get("gkFacePositioning") or 0),
        }
    else:
        face_stats = {
            "pac": int(card.get("facePace") or 0), "sho": int(card.get("faceShooting") or 0),
            "pas": int(card.get("facePassing") or 0), "dri": int(card.get("faceDribbling") or 0),
            "def": int(card.get("faceDefending") or 0), "phy": int(card.get("facePhysicality") or 0),
        }

    detail_stats = {}
    for db_k, pdef_k in DETAIL_KEYS.items():
        if pdef_k in card and card[pdef_k] is not None:
            detail_stats[db_k] = int(card[pdef_k])

    if is_gk:
        detail_stats["sprint_speed"] = face_stats["def"]
        detail_stats["acceleration"] = face_stats["def"]
        detail_stats["gk_diving"] = face_stats["pac"]
        detail_stats["gk_handling"] = face_stats["sho"]
        detail_stats["gk_kicking"] = face_stats["pas"]
        detail_stats["gk_reflexes"] = face_stats["dri"]
        detail_stats["gk_positioning"] = face_stats["phy"]

    return {
        "player_id": player_id,
        "api_id": card_api_id,
        "name": name,
        "nation_name": nation_name,
        "league_name": league_name,
        "league_raw_url": league_img_url,
        "club_name": club_name,
        "club_raw_url": club_img_url,
        "overall": overall,
        "card_type": card_type,
        "image_url": uploaded_player_img,
        "primary_position_str": primary_pos_str,
        "primary_pos_id": primary_pid,
        "secondary_pos_ids": sec_pos_ids,
        "roles": roles_list,
        "playstyles": playstyles_list,
        "preferred_foot": preferred_foot,
        "skill_moves": sm,
        "weak_foot": wf,
        "body_type": body_type,
        "accele_type": accele_type,
        "face_stats": face_stats,
        "detail_stats": detail_stats,
    }

def insert_totw_card(data):
    p_id = data["player_id"]
    card_api_id = data["api_id"]
    name = data["name"]

    _entity_matcher().context = f"{name} (player_id={p_id}, api_id={card_api_id})"
    try:
        league_id = get_or_create_league(data.get("league_name"), raw_img_url=data.get("league_raw_url"))
        club_id = get_or_create_club(data.get("club_name"), league_id=league_id, raw_logo_url=data.get("club_raw_url"), player_id=p_id)
        nation_id = get_or_create_nation(data.get("nation_name"))
    except EntityMatchError as exc:
        print(f"[카드 저장 중단] {exc}")
        return False


    player_cols = get_table_columns("players")
    player_payload = {"id": p_id, "name": name}
    if nation_id and "nation_id" in player_cols: player_payload["nation_id"] = nation_id
    if club_id and "club_id" in player_cols: player_payload["club_id"] = club_id
    if league_id and "league_id" in player_cols: player_payload["league_id"] = league_id

    p_exist = supabase.table("players").select("id, name").eq("id", p_id).execute()
    if p_exist.data:
        existing_name = (p_exist.data[0].get("name") or "").strip()
        update_payload = {k: v for k, v in player_payload.items() if k != "id"}
        if existing_name and existing_name.lower() != "unknown":
            update_payload.pop("name", None)
        if update_payload:
            supabase.table("players").update(update_payload).eq("id", p_id).execute()
    else:
        supabase.table("players").insert(player_payload).execute()

    cv_cols = get_table_columns("card_versions")
    cv_payload = {
        "player_id": p_id,
        "overall": data.get("overall", 80),
        "version": TOTW_VERSION,
        "card_type": data.get("card_type", "TOTW"),
        "background_url": TOTW_BG_URL,
    }
    if "api_id" in cv_cols: cv_payload["api_id"] = card_api_id
    if "image_url" in cv_cols and data.get("image_url"):
        cv_payload["image_url"] = data["image_url"]
    if nation_id and "nation_id" in cv_cols: cv_payload["nation_id"] = nation_id
    if club_id and "club_id" in cv_cols: cv_payload["club_id"] = club_id
    if league_id and "league_id" in cv_cols: cv_payload["league_id"] = league_id
    if "body_type" in cv_cols and data.get("body_type"): cv_payload["body_type"] = data["body_type"]
    if "wf" in cv_cols: cv_payload["wf"] = data.get("weak_foot", 3)
    if "sm" in cv_cols: cv_payload["sm"] = data.get("skill_moves", 3)
    if "preferred_foot" in cv_cols: cv_payload["preferred_foot"] = data.get("preferred_foot", "Right")
    if "accele_type" in cv_cols: cv_payload["accele_type"] = data.get("accele_type", "Controlled")

    exist_cv = supabase.table("card_versions").select("id, api_id").eq("api_id", card_api_id).execute()
    if not exist_cv.data:
        legacy_cv = supabase.table("card_versions").select("id, api_id").eq("player_id", p_id).eq("version", TOTW_VERSION).execute()
        exist_cv = legacy_cv
        exist_cv.data = [row for row in (legacy_cv.data or []) if row.get("api_id") is None]

    if exist_cv.data:
        card_id = exist_cv.data[0]["id"]
        supabase.table("card_versions").update(cv_payload).eq("id", card_id).execute()
        status_label = f"기존 카드(ID: {card_id}) 갱신"
    else:
        ins_cv = supabase.table("card_versions").insert(cv_payload).execute()
        card_id = ins_cv.data[0]["id"] if ins_cv.data else None
        status_label = f"신규 카드(ID: {card_id}) 생성"

    if not card_id: return

    cp_cols = get_table_columns("card_positions")
    cp_fk = "card_id" if "card_id" in cp_cols else "card_version_id"
    supabase.table("card_positions").delete().eq(cp_fk, card_id).execute()
    pos_batch = [{cp_fk: card_id, "position_id": data["primary_pos_id"], "is_primary": True}]
    for sec_pid in data.get("secondary_pos_ids", []):
        pos_batch.append({cp_fk: card_id, "position_id": sec_pid, "is_primary": False})
    supabase.table("card_positions").insert(pos_batch).execute()

    cr_cols = get_table_columns("card_roles")
    cr_fk = "card_id" if "card_id" in cr_cols else "card_version_id"
    supabase.table("card_roles").delete().eq(cr_fk, card_id).execute()
    if data.get("roles"):
        role_batch = []
        for r in data["roles"]:
            row = {cr_fk: card_id, "role_id": r["role_id"]}
            if "role_level" in cr_cols: row["role_level"] = r["level"]
            elif "level" in cr_cols: row["level"] = r["level"]
            role_batch.append(row)
        supabase.table("card_roles").insert(role_batch).execute()

    cpl_cols = get_table_columns("card_playstyles")
    cpl_fk = "card_id" if "card_id" in cpl_cols else "card_version_id"
    supabase.table("card_playstyles").delete().eq(cpl_fk, card_id).execute()
    if data.get("playstyles"):
        ps_batch = []
        for p in data["playstyles"]:
            row = {cpl_fk: card_id, "playstyle_id": p["playstyle_id"]}
            if "is_plus" in cpl_cols: row["is_plus"] = p["is_plus"]
            ps_batch.append(row)
        supabase.table("card_playstyles").insert(ps_batch).execute()

    ps_cols = get_table_columns("player_stats")
    ps_fk = "card_version_id" if "card_version_id" in ps_cols else "card_id"
    ps_payload = {ps_fk: card_id}
    for k in ["pac", "sho", "pas", "dri", "def", "phy"]:
        val = data["face_stats"].get(k)
        if k in ps_cols and val is not None: ps_payload[k] = val
    for k, v in data["detail_stats"].items():
        if k in ps_cols and v is not None: ps_payload[k] = v

    exist_ps = supabase.table("player_stats").select("id").eq(ps_fk, card_id).limit(1).execute()
    if exist_ps.data: supabase.table("player_stats").update(ps_payload).eq(ps_fk, card_id).execute()
    else: supabase.table("player_stats").insert(ps_payload).execute()

    print(f"  ✔ [{data.get('overall')} {data.get('primary_position_str')}] {name} ({data['card_type']}) ➔ {status_label}")

def run_pipeline(limit=23, stop_at="tzolakis"):
    print("=" * 65)
    print(f"🚀 TOTW 일괄 파이프라인 시작 (버전: {TOTW_VERSION}, 최대 {limit}명)")
    print("=" * 65)

    urls = get_totw_urls(limit=limit, stop_at=stop_at)
    if not urls:
        print("[종료] 파싱할 URL이 없습니다.")
        return

    success = 0
    for i, url in enumerate(urls, 1):
        print(f"\n[{i}/{len(urls)}] 진행 중: {url}")
        parsed = parse_card_page(url)
        if parsed:
            if insert_totw_card(parsed) is not False:
                success += 1

        if i < len(urls):
            delay = random.uniform(3.5, 5.0)
            print(f"  ⏳ 봇 차단 방지 대기 중: {delay:.2f}초...")
            time.sleep(delay)

    print("\n" + "=" * 65)
    _entity_matcher().summary()
    print(f"🎉 TOTW 총 {success}/{len(urls)}명 무오류 일괄 적재 완료!")
    print("=" * 65)

if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="FUT.GG TOTW 일괄 자동 적재기")
    parser.add_argument("--limit", type=int, default=23, help="수집할 카드 개수 (기본 23)")
    parser.add_argument("--stop-at", type=str, default="tzolakis", help="수집 중단 대상 슬러그")
    parser.add_argument("--allow-new-entities", action="store_true", help="미매칭 클럽/리그/국가의 신규 INSERT 명시적 허용")
    args = parser.parse_args()
    ALLOW_NEW_ENTITIES = args.allow_new_entities

    run_pipeline(limit=args.limit, stop_at=args.stop_at)
