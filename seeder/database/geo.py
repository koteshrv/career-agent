"""
database/geo.py — Geographic inference and normalization for job locations.
Maps messy freeform location strings to canonical ISO-2 country codes.
"""

import re
from typing import List, Optional, Tuple

TAXONOMY: List[Tuple[str, str, List[str]]] = [
    ('IN', 'India', [
        'india', 'bengaluru', 'bangalore', 'hyderabad', 'chennai', 'pune', 'mumbai', 'delhi',
        'noida', 'gurgaon', 'gurugram', 'kolkata', 'ahmedabad', 'karnataka', 'telangana',
        'maharashtra', 'tamil nadu', 'kerala', 'kochi', 'coimbatore', 'trivandrum',
        'thiruvananthapuram', 'chandigarh', 'jaipur', 'indore', 'lucknow', 'bhubaneswar',
        'bhubaneshwar', 'mysore', 'mysuru', 'madras', 'ncr', 'goa', 'gujarat', 'uttar pradesh',
        'haryana', 'west bengal', 'rajasthan', 'punjab', 'andhra pradesh', 'visakhapatnam', 'vizag',
        'vadodara', 'surat', 'nagpur', 'mangalore', 'mangaluru', 'calicut', 'kozhikode',
        'gandhinagar', 'dehradun', 'uttarakhand', 'raipur', 'chhattisgarh', 'patna', 'bihar',
        'bhopal', 'madhya pradesh', 'ranchi', 'jharkhand', 'guwahati', 'assam', 'nashik',
        'aurangabad', 'jamshedpur', 'ind', 'bengaluru, karnataka, india', 'pune, india'
    ]),
    ('US', 'United States', [
        'united states', 'usa', 'u.s.a', 'u.s.', 'united states of america', 'us',
        'san francisco', 'new york', 'seattle', 'austin', 'mountain view', 'sunnyvale',
        'chicago', 'los angeles', 'boston', 'atlanta', 'denver', 'redmond', 'palo alto',
        'cambridge, ma', 'san jose', 'california', 'texas', 'washington', 'pittsburgh',
        'dallas', 'miami', 'cupertino', 'menlo park', 'san diego', 'plano', 'purchase',
        'o fallon', 'houston', 'philadelphia', 'phoenix', 'san antonio', 'charlotte',
        'detroit', 'minneapolis', 'tampa', 'orlando', 'baltimore', 'raleigh', 'durham',
        'salt lake city', 'nashville', 'portland', 'las vegas', 'arlington', 'reston',
        'mclean', 'bellevue', 'irvine', 'santa clara', 'fremont', 'newark', 'jersey city',
        'bridgewater', 'dearborn', 'irving', 'san mateo', 'foster city', 'redwood city',
        'columbus', 'indianapolis', 'cincinnati', 'kansas city', 'st. louis', 'milwaukee',
        'brooklyn', 'manhattan', 'silicon valley', 'jacksonville', 'wichita', 'burlington',
        'north carolina', 'south carolina', 'florida', 'illinois', 'pennsylvania', 'ohio',
        'georgia', 'michigan', 'virginia', 'arizona', 'massachusetts', 'tennessee', 'indiana',
        'missouri', 'maryland', 'wisconsin', 'colorado', 'minnesota', 'alabama', 'louisiana',
        'kentucky', 'oregon', 'oklahoma', 'connecticut', 'utah', 'iowa', 'nevada', 'arkansas',
        'mississippi', 'kansas', 'new mexico', 'nebraska', 'idaho', 'west virginia', 'hawaii',
        'new hampshire', 'maine', 'montana', 'rhode island', 'delaware', 'south dakota',
        'north dakota', 'alaska', 'vermont', 'wyoming'
    ]),
    ('GB', 'United Kingdom', [
        'united kingdom', 'uk', 'u.k.', 'great britain', 'england', 'scotland', 'wales',
        'london', 'manchester', 'birmingham', 'cambridge, uk', 'oxford', 'edinburgh',
        'bristol', 'reading', 'leeds', 'glasgow', 'sheffield', 'newcastle', 'nottingham',
        'belfast', 'cardiff', 'liverpool', 'southampton', 'aberdeen', 'dundee'
    ]),
    ('DE', 'Germany', [
        'germany', 'deutschland', 'deu', 'berlin', 'munich', 'münchen', 'frankfurt', 'hamburg',
        'cologne', 'köln', 'stuttgart', 'düsseldorf', 'dusseldorf', 'dingolfing', 'hannover',
        'nuremberg', 'nürnberg', 'leipzig', 'dresden', 'bonn', 'mannheim', 'karlsruhe',
        'regensburg', 'osnabrück', 'osnabrueck', 'walldorf', 'potsdam', 'aachen',
        'wolfsburg', 'bochum', 'ingolstadt', 'sindelfingen'
    ]),
    ('CA', 'Canada', [
        'canada', 'can', 'toronto', 'vancouver', 'montreal', 'montréal', 'ottawa', 'waterloo',
        'calgary', 'edmonton', 'mississauga', 'ontario', 'british columbia', 'quebec', 'alberta',
        'nova scotia', 'manitoba', 'saskatchewan', 'winnipeg', 'halifax', 'markham', 'burnaby',
        'richmond', 'victoria', 'mirabel'
    ]),
    ('FR', 'France', [
        'france', 'fra', 'paris', 'issy-les-moulineaux', 'toulouse', 'aix-en-provence',
        'lyon', 'bordeaux', 'nantes', 'lille', 'sophia antipolis', 'sophia-antipolis',
        'blagnac', 'merignac', 'cesson sevigne', 'equeurdreville', 'marseille', 'strasbourg',
        'rennes', 'grenoble', 'montpellier', 'nice', 'meudon', 'courbevoie', 'puteaux',
        'montbonnot-st-martin', 'schiltigheim', 'châtillon', 'chatillon', 'villeurbanne',
        'valbonne', 'pau', 'brest'
    ]),
    ('NL', 'Netherlands', [
        'netherlands', 'the netherlands', 'holland', 'nld', 'amsterdam', 'utrecht',
        'rotterdam', 'the hague', 'eindhoven', 'den haag', 'delft', 'groningen', 'leiden', 'zwolle'
    ]),
    ('GT', 'Guatemala', ['guatemala city', 'guatemala', 'gtm']),
    ('IE', 'Ireland', [
        'ireland', 'irl', 'dublin', 'cork', 'galway', 'limerick', 'waterford'
    ]),
    ('SG', 'Singapore', ['singapore', 'sgp']),
    ('JP', 'Japan', ['japan', 'jpn', 'tokyo', 'osaka', 'kyoto', 'yokohama', 'nagoya', 'fukuoka', 'sapporo', 'kobe']),
    ('AU', 'Australia', ['australia', 'aus', 'sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra']),
    ('ES', 'Spain', ['spain', 'españa', 'esp', 'madrid', 'barcelona', 'valencia', 'seville', 'sevilla', 'bilbao', 'malaga', 'málaga', 'zaragoza']),
    ('PL', 'Poland', ['poland', 'polska', 'pol', 'warsaw', 'warszawa', 'krakow', 'kraków', 'wroclaw', 'wrocław', 'gdansk', 'gdańsk', 'poznan', 'poznań', 'lodz', 'łódź', 'katowice']),
    ('CH', 'Switzerland', ['switzerland', 'che', 'zurich', 'zürich', 'geneva', 'genève', 'basel', 'lausanne', 'bern', 'zug', 'lucerne']),
    ('IL', 'Israel', ['israel', 'isr', 'tel aviv', 'herzliya', 'haifa', 'jerusalem', 'raanana', 'petah tikva']),
    ('BR', 'Brazil', ['brazil', 'brasil', 'bra', 'são paulo', 'sao paulo', 'rio de janeiro', 'curitiba', 'florianopolis', 'barueri', 'belo horizonte', 'porto alegre', 'campinas']),
    ('MX', 'Mexico', ['mexico', 'méxico', 'mex', 'mexico city', 'aguascalientes', 'guadalajara', 'monterrey', 'querétaro', 'queretaro', 'puebla', 'tijuana', 'ciudad de méxico', 'cdmx']),
    ('SE', 'Sweden', ['sweden', 'swe', 'stockholm', 'gothenburg', 'göteborg', 'malmö', 'uppsala', 'lund']),
    ('AE', 'United Arab Emirates', ['united arab emirates', 'uae', 'u.a.e.', 'are', 'dubai', 'abu dhabi', 'sharjah']),
    ('PH', 'Philippines', ['philippines', 'phl', 'manila', 'taguig', 'cebu', 'makati', 'pasig', 'quezon city']),
    ('PT', 'Portugal', ['portugal', 'prt', 'lisbon', 'lisboa', 'porto', 'vila nova gaia', 'braga', 'coimbra', 'aveiro', 'oeiras']),
    ('BE', 'Belgium', ['belgium', 'belgique', 'belgië', 'bel', 'brussels', 'bruxelles', 'diegem', 'antwerp', 'antwerpen', 'gent', 'ghent', 'leuven', 'liege', 'liège']),
    ('IT', 'Italy', ['italy', 'italia', 'ita', 'milan', 'milano', 'rome', 'roma', 'turin', 'torino', 'bologna', 'florence', 'firenze', 'naples', 'napoli']),
    ('MA', 'Morocco', ['morocco', 'maroc', 'mar', 'casablanca', 'rabat', 'marrakech', 'tangier', 'tanger']),
    ('RO', 'Romania', ['romania', 'rou', 'bucharest', 'bucuresti', 'cluj-napoca', 'cluj', 'iasi', 'iași', 'timisoara', 'timișoara', 'brasov']),
    ('AT', 'Austria', ['austria', 'österreich', 'aut', 'vienna', 'wien', 'graz', 'linz', 'salzburg', 'innsbruck']),
    ('NZ', 'New Zealand', ['new zealand', 'nzl', 'auckland', 'wellington', 'christchurch']),
    ('ZA', 'South Africa', ['south africa', 'zaf', 'johannesburg', 'cape town', 'durban', 'pretoria']),
    ('KR', 'South Korea', ['south korea', 'korea', 'kor', 'seoul', 'busan', 'incheon', 'pangyo', 'daejeon', 'suwon']),
    ('TW', 'Taiwan', ['taiwan', 'twn', 'taipei', 'new taipei', 'hsinchu', 'taichung', 'kaohsiung']),
    ('CN', 'China', ['china', 'chn', 'shanghai', 'beijing', 'shenzhen', 'hangzhou', 'guangzhou', 'chengdu', 'wuhan']),
    ('EG', 'Egypt', ['egypt', 'egy', 'cairo', 'alexandria', 'giza']),
    ('CO', 'Colombia', ['colombia', 'col', 'bogotá', 'bogota', 'medellín', 'medellin', 'cali', 'barranquilla']),
    ('AR', 'Argentina', ['argentina', 'arg', 'buenos aires', 'cordoba', 'córdoba', 'rosario', 'mendoza']),
    ('HU', 'Hungary', ['hungary', 'hun', 'budapest', 'debrecen', 'szeged', 'miskolc']),
    ('BG', 'Bulgaria', ['bulgaria', 'bgr', 'sofia', 'plovdiv', 'varna']),
    ('MY', 'Malaysia', ['malaysia', 'mys', 'kuala lumpur', 'penang', 'george town', 'johor bahru', 'cyberjaya', 'petaling jaya']),
    ('LK', 'Sri Lanka', ['sri lanka', 'lka', 'colombo', 'kandy']),
    ('CZ', 'Czech Republic', ['czech republic', 'czechia', 'cze', 'prague', 'praha', 'brno', 'ostrava', 'plzen']),
    ('DK', 'Denmark', ['denmark', 'danmark', 'dnk', 'copenhagen', 'københavn', 'aarhus', 'odense', 'aalborg']),
    ('FI', 'Finland', ['finland', 'suomi', 'fin', 'helsinki', 'espoo', 'tampere', 'vantaa', 'oulu']),
    ('NO', 'Norway', ['norway', 'norge', 'nor', 'oslo', 'bergen', 'trondheim', 'stavanger']),
    ('GR', 'Greece', ['greece', 'grc', 'athens', 'thessaloniki', 'patras', 'heraklion']),
    ('TR', 'Turkey', ['turkey', 'türkiye', 'tur', 'istanbul', 'ankara', 'izmir', 'bursa', 'antalya']),
    ('ID', 'Indonesia', ['indonesia', 'idn', 'jakarta', 'bali', 'bandung', 'surabaya', 'yogyakarta']),
    ('TH', 'Thailand', ['thailand', 'tha', 'bangkok', 'chiang mai', 'phuket', 'nonthaburi']),
    ('VN', 'Vietnam', ['vietnam', 'vnm', 'ho chi minh', 'hồ chí minh', 'hanoi', 'hà nội', 'da nang', 'đà nẵng']),
    ('CL', 'Chile', ['chile', 'chl', 'santiago', 'valparaíso', 'concepción']),
    ('CR', 'Costa Rica', ['costa rica', 'cri', 'san josé', 'san jose', 'heredia', 'alajuela']),
    ('EE', 'Estonia', ['estonia', 'est', 'tallinn', 'tartu']),
    ('LT', 'Lithuania', ['lithuania', 'ltu', 'vilnius', 'kaunas', 'klaipeda']),
    ('LV', 'Latvia', ['latvia', 'lva', 'riga']),
    ('UA', 'Ukraine', ['ukraine', 'ukr', 'kyiv', 'kiev', 'lviv', 'odessa', 'kharkiv']),
    ('HR', 'Croatia', ['croatia', 'hrvatska', 'hrv', 'zagreb', 'split']),
    ('RS', 'Serbia', ['serbia', 'srb', 'belgrade', 'novi sad']),
    ('SK', 'Slovakia', ['slovakia', 'svk', 'bratislava', 'kosice']),
    ('SI', 'Slovenia', ['slovenia', 'svn', 'ljubljana', 'maribor']),
    ('LU', 'Luxembourg', ['luxembourg', 'lux', 'bertrange', 'esch-sur-alzette']),
    ('HK', 'Hong Kong', ['hong kong', 'hkg', 'hk']),
    ('KE', 'Kenya', ['kenya', 'ken', 'nairobi', 'mombasa']),
    ('NG', 'Nigeria', ['nigeria', 'nga', 'lagos', 'abuja']),
]

US_STATE_CODES = set([
    'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL','IN','IA',
    'KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT','NE','NV','NH','NJ',
    'NM','NY','NC','ND','OH','OK','OR','PA','RI','SC','SD','TN','TX','UT','VT',
    'VA','WA','WV','WI','WY','DC'
])

COMPILED_RULES = []
for code, country_name, aliases in TAXONOMY:
    sorted_aliases = sorted(aliases, key=len, reverse=True)
    pattern = re.compile(r'(?:\b|^)(?:' + '|'.join(re.escape(a) for a in sorted_aliases) + r')(?:\b|$)', re.IGNORECASE)
    COMPILED_RULES.append((code, country_name, pattern))

US_STATE_REGEX = re.compile(r',\s*([A-Z]{2})\b')
REMOTE_REGEX = re.compile(r'\b(remote|virtual|anywhere|worldwide|global|headquarter)\b', re.IGNORECASE)


def infer_country(location: Optional[str]) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """
    Infers (country_code, country_name, workplace_override) from raw location string.
    """
    if not location:
        # No location says nothing about the workplace: calling it 'remote' put every
        # location-less job in the API's country=IN results (NULL country + remote).
        return None, None, None

    loc = location.strip()
    if not loc or loc.lower() in ('unknown', 'n/a', 'none', 'null', 'multiple locations'):
        return None, None, None

    is_remote = bool(REMOTE_REGEX.search(loc))
    workplace = 'remote' if is_remote else None

    for code, country_name, pattern in COMPILED_RULES:
        if pattern.search(loc):
            return code, country_name, workplace

    state_match = US_STATE_REGEX.search(loc)
    if state_match:
        st = state_match.group(1)
        if st in US_STATE_CODES:
            if st == 'IN':
                # An Indian city has already matched the IN rules above; a bare
                # "<town>, IN" is far more often Indiana ("Fishers, IN"), and a
                # wrong IN puts a US job in India results. Unknown is safer.
                if 'indiana' in loc.lower():
                    return 'US', 'United States', workplace
                return None, None, workplace
            return 'US', 'United States', workplace

    if is_remote:
        return None, None, 'remote'

    return None, None, workplace


# ---------------------------------------------------------------------------
# Push-time location normalization (database.db._row_for_sync). The stored
# seeded_jobs.location stays exactly what the board said; this is what the
# central store shows, with the original kept as location_raw.
# ---------------------------------------------------------------------------
_CITY_ALIASES = [
    (re.compile(r"\bchennai\s*\(\s*ex\.?\s*madras\s*\)", re.I), "Chennai"),
    (re.compile(r"\bbangalore\b", re.I), "Bengaluru"),
    (re.compile(r"\bgurgaon\b", re.I), "Gurugram"),
    (re.compile(r"\bbombay\b", re.I), "Mumbai"),
    (re.compile(r"\bmadras\b", re.I), "Chennai"),
]
# Region acronyms that are legitimately all caps (everything else of 4+ capitals is a shouted name).
_KEEP_CAPS = {"EMEA", "EMEIA", "APAC", "AMER", "LATAM", "DACH", "MENA", "STPI"}
_ALL_CAPS_WORD = re.compile(r"\b[A-Z]{4,}\b")
_MULTI = re.compile(r"^(?:\d+\s+locations?|multiple\s+(?:locations?|cities|sites|countries))$", re.I)
# A "·"-separated segment that is only a workplace label (EXL, IBM: "Noida, Uttar Pradesh, India · Hybrid").
_WORKPLACE_SEGMENT = {
    "hybrid": "hybrid", "remote": "remote", "on-site": "onsite", "onsite": "onsite", "on site": "onsite",
    "in office": "onsite", "in-office": "onsite", "work from office": "onsite", "work from home": "remote",
}
_HYBRID_WORD = re.compile(r"\bhybrid\b", re.I)
_INDIA_JUNK_PART = re.compile(r"^(?:IND-\d{1,2}|IN-[A-Z]{2}|\d{6})$")  # state codes and PIN codes


def _india_place(text: str) -> bool:
    """A real Indian place name (not the bare 'IN'/'IND' codes, which are what is being decided)."""
    return bool(COMPILED_RULES[0][2].search(re.sub(r"\bIND\b", "", text)))


def normalize_location(raw: Optional[str]) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """
    A listing's location string -> (display location, country_code, workplace from the string).
    Trims, title-cases shouted names, maps old city names (Bangalore -> Bengaluru), turns
    "IND" / "IND-29" / PIN codes / a trailing "IN" into ", India" when the place is clearly
    Indian (a bare "Fishers, IN" stays as is: that is Indiana), collapses "3 Locations" /
    "Multiple Cities" to "Multiple locations", and lifts a "· Hybrid" label into the third value.
    """
    s = " ".join((raw or "").split())
    if not s or s.lower() in ("unknown", "n/a", "none", "null"):
        return None, None, None

    workplace = None
    segments = []
    for seg in (p.strip() for p in s.split("·")):
        wp = _WORKPLACE_SEGMENT.get(seg.lower())
        if wp:
            workplace = workplace or wp
        elif seg:
            segments.append(seg)
    if not segments:  # "Remote · Remote"
        segments = [s.split("·")[0].strip()]
    if workplace is None and _HYBRID_WORD.search(s):
        workplace = "hybrid"  # "Hybrid - San Francisco", "Pune (Hybrid)"

    out_segments = []
    for seg in segments:
        seg = _ALL_CAPS_WORD.sub(lambda m: m.group(0) if m.group(0) in _KEEP_CAPS else m.group(0).title(), seg)
        for pat, name in _CITY_ALIASES:
            seg = pat.sub(name, seg)
        parts = [p.strip() for p in seg.split(",")]
        india = _india_place(seg)
        kept: List[str] = []
        for i, p in enumerate(parts):
            if not p:
                continue
            if _MULTI.match(p):
                p = "Multiple locations"
            elif india and _INDIA_JUNK_PART.match(p):
                continue
            elif india and (p == "IND" or (p == "IN" and i == len(parts) - 1)):
                p = "India"
            if p.lower() not in (k.lower() for k in kept):
                kept.append(p)
        if kept:
            out_segments.append(", ".join(kept))
    display = " · ".join(dict.fromkeys(out_segments)) or None
    cc = infer_country(display)[0] if display else None
    return display, cc, workplace or infer_country(s)[2]


# Remote postings limited to another region. Matched on the location first, then
# (only when the location names no country) on the JD. Values: an ISO country,
# or a region code for remote_region.
_REGION_NAMES = [
    (r"united states|u\.s\.a?\.?|usa|us", "US"), (r"canada", "CA"), (r"united kingdom|uk", "GB"),
    (r"europe|european union|eu", "EU"), (r"emea", "EMEA"), (r"north america|americas|amer", "AMER"),
    (r"latam|latin america", "LATAM"), (r"apac|asia[- ]pacific", "APAC"),
]
_REGION_ALT = "|".join(f"(?:{p})" for p, _ in _REGION_NAMES)
_LOCATION_REGION = re.compile(rf"(?<![\w.])({_REGION_ALT})(?![\w])", re.I)
_JD_REGION = [
    re.compile(rf"\b(?:must|need to|needs to|required to|should)\s+(?:be\s+)?(?:based|located|living|reside|residing)\s+(?:with)?in\s+(?:the\s+)?({_REGION_ALT})\b", re.I),
    re.compile(rf"\bremote\b[^.\n]{{0,25}}?\(?\b({_REGION_ALT})\b[- ]only\b", re.I),
    re.compile(rf"\b({_REGION_ALT})[- ]only\b", re.I),
    re.compile(r"\b(?:legally\s+)?authori[sz]ed\s+to\s+work\s+in\s+(?:the\s+)?(united states|us|usa|canada|united kingdom|uk)\b", re.I),
]


def _region_code(name: str) -> Optional[str]:
    for pat, code in _REGION_NAMES:
        if re.fullmatch(pat, name, re.I):
            return code
    return None


def remote_region(location: Optional[str], text: Optional[str]) -> Optional[str]:
    """
    Where a posting whose location names no country is restricted to: "US", "CA", "GB"
    (countries) or "EU", "EMEA", "AMER", "LATAM", "APAC" (regions), else None.
    "Remote (North America)" -> AMER; a JD saying "must be based in the US" -> US.
    """
    m = _LOCATION_REGION.search(location or "")
    if m:
        return _region_code(m.group(1))
    head = (text or "")[:20000]
    for pat in _JD_REGION:
        m = pat.search(head)
        if m:
            return _region_code(m.group(1))
    return None


def jd_tier(location: Optional[str], target_countries=()) -> int:
    """
    JD fetch / AI priority of a listing. 1: India, or remote and open to India
    (worldwide, APAC or no region named). 2: onsite (or remote limited to) a
    country or region users target, or a location we cannot place at all, so an
    unparsed Indian city is never starved. 3: everything else, fetched only on
    request.
    """
    cc, _, workplace = infer_country(location)
    if cc == "IN":
        return 1
    targets = {t.upper() for t in target_countries}
    if cc is None and workplace == "remote":
        region = remote_region(location, None)
        if region in (None, "APAC"):
            return 1
        return 2 if region in targets else 3
    if cc is None:
        return 2
    return 2 if cc in targets else 3
