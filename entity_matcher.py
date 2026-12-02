"""Shared conservative entity matching. New rows require explicit opt-in."""

import re
import sys
import unicodedata


class EntityMatchError(ValueError):
    """Stop this card before any player/card writes."""


def normalize_text_key(name):
    text = str(name or '').casefold()
    for old, new in {'ß': 'ss', 'ø': 'o', 'ł': 'l', 'ı': 'i', 'æ': 'ae', 'œ': 'oe'}.items():
        text = text.replace(old, new)
    text = ''.join(c for c in unicodedata.normalize('NFKD', text) if not unicodedata.combining(c))
    text = re.sub(r"[.'’‘`´]", '', text)
    return re.sub(r'\s+', ' ', re.sub(r'[-_/]+', ' ', text)).strip()


normalize_league_key = normalize_text_key
ADMIN_WORDS = set('fc cf afc sc ac as us uc ss ssc acf rc rcd cd ud ca sd sv tsg vfb vfl fsv sg ogc aj osc losc sl gd fk sk nk calcio club balompie sport 1 04 05 96 98 1899 1907 1909'.split())


def core_name(name):
    words = normalize_text_key(name).split()
    # Administrative prefixes/suffixes only; never strip distinguishing words.
    while words and words[0] in ADMIN_WORDS:
        words.pop(0)
    while words and words[-1] in ADMIN_WORDS:
        words.pop()
    return ' '.join(words)


def unique(rows):
    values = {row['id']: row for row in rows}
    return next(iter(values.values())) if len(values) == 1 else None


class EntityMatcher:
    def __init__(self, client, upload, *, interactive=False, allow_new_entities=False):
        self.client = client
        self.upload = upload
        self.interactive = interactive
        self.allow_new_entities = allow_new_entities
        self.cache = {}
        self.failures = []
        self.context = ''

    def rows(self, table):
        if table not in self.cache:
            result, offset = [], 0
            while True:
                page = (self.client.table(table).select('*').order('id')
                        .range(offset, offset + 999).execute()).data or []
                if not page:
                    break
                result.extend(page)
                offset += len(page)
            self.cache[table] = result
        return self.cache[table]

    def exact(self, rows, name):
        match = unique(r for r in rows if r['name'].strip() == str(name or '').strip())
        if match:
            return match
        key = normalize_text_key(name)
        return unique(r for r in rows if key and normalize_text_key(r['name']) == key)

    def missing(self, table, raw, rows, *, canonical=None, league_id=None, fixed_id=None):
        league = next((r['name'] for r in self.rows('leagues') if r['id'] == league_id), None) if league_id is not None else None
        detail = f"{table}: FUT.GG={raw!r}, league=[{league_id}] {league or '-'}"
        print(f"[매칭 실패] {self.context} {detail}")
        for row in rows:
            print(f"  [{row['id']}] {row['name']}")
        if not rows:
            print('  (해당 범위의 기존 후보 없음)')
        valid_name = normalize_text_key(raw) not in INVALID_ENTITY_NAMES
        if self.allow_new_entities and valid_name:
            # Refresh before inserting, so a stale process cache cannot create a duplicate.
            self.cache.pop(table, None)
            all_rows = self.rows(table)
            scoped = [r for r in all_rows if league_id is None or table != 'clubs' or r.get('league_id') == league_id]
            existing = self.exact(scoped, canonical or raw)
            if existing:
                return existing
            if fixed_id is not None and any(r['id'] == fixed_id for r in all_rows):
                raise EntityMatchError('고정 ID 충돌: 생성 중단')
            next_id = fixed_id if fixed_id is not None else max((r['id'] for r in all_rows), default={'clubs':999,'leagues':99,'nations':299}[table]) + 1
            payload = {'id': next_id, 'name': canonical or str(raw).strip()}
            if table == 'clubs' and league_id is not None:
                payload['league_id'] = league_id
            result = self.client.table(table).insert(payload).execute()
            if not result.data:
                raise EntityMatchError('신규 엔티티 저장 결과 없음')
            row = result.data[0]
            self.cache[table].append(row)
            print(f"[명시적 생성 허용] {table} [{row['id']}] {row['name']}")
            return row
        if self.interactive and sys.stdin.isatty():
            while True:
                answer = input('기존 ID 입력 (Enter: 카드 저장 중단): ').strip()
                if not answer:
                    break
                selected = next((r for r in rows if str(r['id']) == answer), None)
                if selected:
                    alias_map = {'clubs':'CLUB_ALIAS_MAP','leagues':'LEAGUE_ALIAS_MAP','nations':'NATION_ALIAS_MAP'}[table]
                    value = selected['id'] if table == 'leagues' else selected['name']
                    print(f"별칭 추천: {alias_map}[{normalize_text_key(raw)!r}] = {value!r}")
                    return selected
                print('표시된 범위의 기존 ID만 선택할 수 있습니다.')
        self.failures.append(f'{self.context} {detail}')
        raise EntityMatchError(detail)

    def logo(self, table, row, source):
        if source and (not row.get('logo_url') or 'fc-assets' not in str(row['logo_url'])):
            uploaded = self.upload(source, f"{table}/{row['id']}.png", 'image/png')
            if uploaded:
                self.client.table(table).update({'logo_url': uploaded}).eq('id', row['id']).execute()
                row['logo_url'] = uploaded
        return row['id']

    def league(self, name, raw_img_url=None):
        rows = self.rows('leagues')
        key = normalize_league_key(name)
        aliases = {normalize_league_key(k): v for k, v in LEAGUE_ALIAS_MAP.items()}
        row = next((r for r in rows if r['id'] == aliases.get(key)), None)
        row = row or self.exact(rows, name)
        if not row and key and key not in INVALID_ENTITY_NAMES:
            row = unique(r for r in rows if normalize_league_key(r['name']) and
                         (key in normalize_league_key(r['name']) or normalize_league_key(r['name']) in key))
        row = row or self.missing('leagues', name, rows)
        return self.logo('leagues', row, raw_img_url)

    def club(self, name, league_id=None, raw_logo_url=None, player_id=None):
        all_rows = self.rows('clubs')
        raw = str(name or '').strip()
        unslug = re.sub(r'^\d+-', '', raw)
        key = normalize_text_key(unslug)
        if not raw or raw.lower() in INVALID_ENTITY_NAMES or key in INVALID_ENTITY_NAMES:
            print(f"[안내] 클럽 없음(NULL) 처리: {self.context} FUT.GG={raw!r}")
            return None
        special = SPECIAL_CLUB_ID_MAP.get(key)
        if special is not None:
            # These explicit special teams are deliberately league-independent.
            row = next((r for r in all_rows if r['id'] == special), None)
            row = row or self.missing('clubs', name, [], league_id=league_id, fixed_id=special)
            return self.logo('clubs', row, raw_logo_url)
        rows = [r for r in all_rows if league_id is None or r.get('league_id') == league_id]
        row = self.exact(rows, raw) or self.exact(rows, unslug)
        aliases = {normalize_text_key(k): v for k, v in CLUB_ALIAS_MAP.items()}
        canonical = 'Portland Thorns' if league_id == 8 and key == 'portland timbers' else aliases.get(key, unslug)
        row = row or self.exact(rows, canonical)
        if not row and league_id is not None:
            cores = {core_name(n) for n in (unslug, canonical)} - {''}
            row = unique(r for r in rows if core_name(r['name']) in cores)
        if not row and player_id is not None and league_id is not None:
            previous, offset = [], 0
            while True:
                page = (self.client.table('card_versions').select('club_id').eq('player_id', player_id)
                        .eq('league_id', league_id).range(offset, offset + 999).execute()).data or []
                if not page:
                    break
                previous.extend(page)
                offset += len(page)
            ids = {r['club_id'] for r in previous}
            words = {w for w in core_name(unslug).split() if len(w) >= 3}
            row = unique(r for r in rows if r['id'] in ids and words.intersection(core_name(r['name']).split()))
        row = row or self.missing('clubs', name, rows, canonical=canonical, league_id=league_id)
        return self.logo('clubs', row, raw_logo_url)

    def nation(self, name):
        rows = self.rows('nations')
        key = normalize_text_key(name)
        ids = {normalize_text_key(k): v for k, v in NATION_ID_MAP.items()}
        row = next((r for r in rows if r['id'] == ids.get(key)), None)
        aliases = {normalize_text_key(k): v for k, v in NATION_ALIAS_MAP.items()}
        canonical = aliases.get(key, name)
        row = row or self.exact(rows, canonical) or self.exact(rows, name)
        row = row or self.missing('nations', name, rows, canonical=canonical)
        return row['id']

    def summary(self):
        if self.failures:
            print(f'엔티티 매칭 실패 / 카드 저장 건너뜀: {len(self.failures)}건')
            for failure in self.failures:
                print(f'  - {failure}')


LEAGUE_ALIAS_MAP = {
    # 1~15: 주요 5대 리그, 여자 주요 리그, 주요 글로벌 리그
    "barclays wsl": 1, "wsl": 1, "barclays women's super league": 1,
    "barclays womens super league": 1, "women's super league": 1, "womens super league": 1,
    "laliga ea sports": 2, "laliga": 2, "la liga": 2,
    "premier league": 3,
    "bundesliga": 4,
    "ligue 1 mcdonald's": 5, "ligue 1 mcdonalds": 5, "ligue 1": 5,
    "liga f moeve": 6, "liga f": 6,
    "mls": 7, "major league soccer": 7,
    "nwsl": 8, "national women's soccer league": 8, "national womens soccer league": 8,
    "gpfbl": 9, "google pixel frauen bundesliga": 9, "frauen bundesliga": 9,
    "arkema pl": 10, "arkema premiere ligue": 10,
    "trendyol super lig": 11, "super lig": 11, "tsl": 11,
    "serie a enilive": 12, "serie a": 12,
    "liga portugal": 13, "liga portugal betclic": 13,
    "roshn saudi league": 14, "saudi pro league": 14,
    "calcio a femminile": 15, "serie a femminile": 15,
    # 16~40
    "nederland vrouwen liga": 16, "vrouwen eredivisie": 16, "azerion vrouwen eredivisie": 16,
    "1a pro league": 17, "jupiler pro league": 17,
    "hellas liga": 18, "super league greece": 18,
    "efl championship": 19,
    "lpf": 20, "liga profesional de futbol": 20, "liga profesional": 20,
    "eredivisie": 21,
    "bundesliga 2": 22, "2. bundesliga": 22,
    "liga bbva mx": 23, "liga mx": 23,
    "united emirates league": 24, "uae pro league": 24,
    "eliteserien": 25,
    "metropolitan division": 26, "3f superliga": 26, "danish superliga": 26,
    "scottish premiership": 27,
    "sverige liga": 28, "obos damallsvenskan": 28, "damallsvenskan": 28,
    "ceska liga": 29, "chance liga": 29, "fortuna liga": 29,
    "laliga hypermotion": 30,
    "liga portugal feminino": 31, "liga bpi": 31,
    "conmebol libertadores": 32, "libertadores": 32,
    "ukrayina liha": 33,
    "liga hrvatska": 34,
    "conmebol sudamericana": 35, "sudamericana": 35,
    "liga do brasil": 36,
    "magyar liga": 37,
    "ceska liga zen": 38,
    "brack super league": 39, "credit suisse super league": 39, "swiss super league": 39, "cssl": 39,
    "o. bundesliga": 40, "osterreichische fussball bundesliga": 40, "austrian bundesliga": 40, "admiral bundesliga": 40,
    # 41~63 + 특수 리그
    "liga colombia": 41,
    "serie bkt": 42, "serie b": 42,
    "ligue 2 bkt": 43, "ligue 2": 43,
    "norge kvinner liga": 44, "toppserien": 44,
    "liga cyprus": 45,
    "ekstraklasa": 46, "pko bank polski ekstraklasa": 46, "pko bp ekstraklasa": 46,
    "csl": 47, "chinese super league": 47,
    "k league 1": 48,
    "scottish women's league": 49, "scottish womens league": 49, "swpl": 49,
    "liga bulgaria": 50,
    "liga azerbaijan": 51,
    "efl league one": 52,
    "schweizer damen liga": 53, "axa women's super league": 53, "axa womens super league": 53,
    "allsvenskan": 54,
    "superliga": 55, "superliga romania": 55,
    "thailand league": 56,
    "isuzu ute a league": 57, "a league": 57, "a league men": 57,
    "isl": 58, "indian super league": 58,
    "iceland league": 59,
    "sse airtricity men's premier division": 60, "sse airtricity mens premier division": 60,
    "3. liga": 61,
    "finnliiga": 62, "veikkausliiga": 62,
    "efl league two": 63,
    "icons": 2118, "icon": 2118, "fut icons": 2118,
    "partners league": 2265,
}

INVALID_ENTITY_NAMES = {"", "-", "\u2013", "\u2014", "unknown", "none", "null", "n/a", "n a"}

SPECIAL_CLUB_ID_MAP = {
    "icon": 112658,
    "icons": 112658,
    "fut icons": 112658,
    "club 113307": 113307,
    "partnerships": 113307,
    "partners league": 113307,
    "hall of fut": 132794,
}

CLUB_ALIAS_MAP = {
    "man utd": "Manchester Utd",
    "manchester united": "Manchester Utd",
    "ol": "OL Lyonnes",
    "ol lyonnes": "OL Lyonnes",
    "olympique lyonnais": "OL Lyonnes",
    "juventus fc": "Juventus",
    "juventus": "Juventus",
    "psg": "Paris SG",
    "paris saint germain": "Paris SG",
    "ss lazio": "Latium",
    "lazio": "Latium",
    "inter": "Lombardia FC",
    "inter milan": "Lombardia FC",
    "internazionale": "Lombardia FC",
    "ac milan": "Milano FC",
    "milan": "Milano FC",
    "atalanta": "Bergamo Calcio",
    "atalanta bc": "Bergamo Calcio",
    "as roma": "Roma",
    "bayern munich": "FC Bayern München",
    "bayern munchen": "FC Bayern München",
    "fc bayern munchen": "FC Bayern München",
    # DB 정제 시 확인된 중복 클럽 별칭
    "london city lionesses": "London City",
    "amed": "Amed Sportif Faaliyetler",
    "boston legacy": "Boston Legacy FC",
    "losc": "LOSC Lille",
    "diriyah": "Al Diriyah",
    "como 1907": "Como",
    "denver summit": "Denver Summit FC",
    "bologna fc": "Bologna",
    "venezia fc": "Venezia",
    "abha": "Abha Club",
    "academico": "Académico de Viseu FC",
    "academico de viseu": "Académico de Viseu FC",
    "logrono united": "DUX Logroño",
    "cagliari calcio": "Cagliari",
    "frosinone calcio": "Frosinone",
    "acf fiorentina": "Fiorentina",
    "us saint malo": "US Saint-Malo",
    "club 113307": "Partnerships",
}

NATION_ID_MAP = {
    "netherlands": 16,
    "holland": 16,
    "australia": 36,
    "korea republic": 49,
    "south korea": 49,
    "korea": 49,
    "kosovo": 51,
    "congo dr": 61,
    "dr congo": 61,
    "democratic republic of the congo": 61,
    "saudi arabia": 63,
    "bosnia and herzegovina": 65,
    "bosnia herzegovina": 65,
    "bosnia": 65,
    "dominican republic": 77,
}

NATION_ALIAS_MAP = {
    "netherlands": "Netherlands",
    "holland": "Netherlands",
    "bosnia herzegovina": "Bosnia and Herzegovina",
    "bosnia and herzegovina": "Bosnia and Herzegovina",
    "bosnia": "Bosnia and Herzegovina",
    "czechia": "Czech Republic",
    "czech republic": "Czech Republic",
    "south korea": "Korea Republic",
    "korea republic": "Korea Republic",
    "korea": "Korea Republic",
    "usa": "United States",
    "united states": "United States",
    "turkiye": "Turkey",
    "turkey": "Turkey",
    "ivory coast": "Côte d'Ivoire",
    "cote d'ivoire": "Côte d'Ivoire",
    "cote d ivoire": "Côte d'Ivoire",
    "dr congo": "Congo DR",
    "congo dr": "Congo DR",
    "democratic republic of the congo": "Congo DR",
    "cape verde": "Cape Verde Islands",
    "cape verde islands": "Cape Verde Islands",
    "netherlands antilles": "Curaçao",
    "curacao": "Curaçao",
    "car": "Central African Republic",
    "central african republic": "Central African Republic",
    "ireland": "Republic of Ireland",
    "republic of ireland": "Republic of Ireland",
    "china": "China PR",
    "china pr": "China PR",
}

CLUB_ALIAS_MAP["udinese calcio"] = "Udinese"
NATION_ALIAS_MAP.update({
    "saint lucia": "St. Lucia", "st lucia": "St. Lucia",
    "saint kitts and nevis": "St. Kitts and Nevis", "st kitts and nevis": "St. Kitts and Nevis",
    "republic of the congo": "Congo", "congo republic": "Congo",
    "north korea": "Korea DPR", "dpr korea": "Korea DPR",
    "sao tome and principe": "São Tomé e Príncipe", "sao tome e principe": "São Tomé e Príncipe",
    "uae": "United Arab Emirates", "taiwan": "Chinese Taipei",
    "macedonia": "North Macedonia", "fyr macedonia": "North Macedonia",
})
