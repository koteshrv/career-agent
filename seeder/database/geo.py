"""
database/geo.py — Geographic inference and normalization for job locations.
Maps messy freeform location strings to canonical ISO-2 country codes.
"""

import json
import re
import unicodedata
from functools import lru_cache
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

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
    ('CN', 'China', ['china', 'shanghai', 'beijing', 'shenzhen', 'hangzhou', 'guangzhou', 'chengdu', 'wuhan']),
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


# ---------------------------------------------------------------------------
# India gate. The seeder fetches, enriches and pushes only jobs located in India
# or remote and open to India. Place names come from config/india_places.json
# (scripts/build_india_places.py: GeoNames cities >= 50k + states, aliases, hubs).
# ---------------------------------------------------------------------------
def norm(text: Optional[str]) -> str:
    """ASCII, lower case, words only: "Thāne (W)" -> "thane w". Non-Latin scripts drop out."""
    s = unicodedata.normalize("NFKD", text or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return " ".join(re.sub(r"[^a-z0-9]+", " ", s).split())


def _load_places() -> dict:
    try:
        data = json.loads((Path(__file__).resolve().parent.parent / "config" / "india_places.json").read_text())
    except (OSError, ValueError):
        data = {}
    return {k: frozenset(data.get(k, ())) for k in ("places", "ambiguous", "context", "foreign_phrases", "foreign")}


_IP = _load_places()
_PLACES, _AMBIGUOUS, _CONTEXT = _IP["places"], _IP["ambiguous"], _IP["context"]
_FOREIGN_PHRASES, _FOREIGN = _IP["foreign_phrases"], _IP["foreign"]
_MAX_WORDS = max((len(p.split()) for v in _IP.values() for p in v), default=1)

_SEGMENTS = re.compile(r"[;|/·•\n]+|\(\s*also\b", re.I)
_IN_SUBDIVISION = re.compile(r"\bIN-(?:AN|AP|AR|AS|BR|CH|CT|CG|DH|DN|DD|DL|GA|GJ|HP|HR|JH|JK|KA|KL|LA|LD|MH|ML|MN|MP"
                             r"|MZ|NL|OR|OD|PB|PY|RJ|SK|TG|TS|TN|TR|UP|UT|UK|WB)\b")
# India's ISO3 code, upper case only ("Bengaluru, IND-29, IND"): "Fort Wayne, Ind." is Indiana.
_IND_CODE = re.compile(r"(?<![A-Za-z])IND(?![A-Za-z])")
_PIN = re.compile(r"(?<!\d)[1-8]\d{5}(?!\d)")
# A two-letter code standing alone between separators: "Austin, TX", "Delhi, NY 13753", "(CA)".
_CODE = re.compile(r"(?:^|[,(\-–\s])\s*([A-Z]{2})\s*(?:\d{5}(?:-\d{4})?)?\s*(?=$|[,)])")
_COMMA_CODE = re.compile(r",\s*([A-Z]{2})\s*(?:\d{5}(?:-\d{4})?)?\s*(?=$|[,)])")
# Foreign ISO 3166 alpha-3 codes boards put in locations ("JPN - TOKYO", "München, BY, DEU").
_ISO3_CODES = ("USA|GBR|CAN|DEU|FRA|CHN|JPN|SGP|ARE|AUS|NLD|IRL|POL|BRA|MEX|PHL|MYS|KOR|ESP|ITA|CHE|SWE|ISR|ZAF"
               "|CRI|ARG|COL|CHL|PER|ROU|HUN|CZE|PRT|BEL|AUT|DNK|FIN|NOR|TUR|EGY|SAU|QAT|KWT|BHR|OMN|LKA|BGD"
               "|PAK|NPL|IDN|THA|VNM|TWN|HKG|NZL|UKR|RUS|KAZ|GRC|BGR|SRB|HRV|SVK|SVN|LTU|LVA|EST|LUX|MAR|TUN"
               "|NGA|KEN|GTM|UAE")
# Bare CHN does not count: Indian boards use it for Chennai (Axis Bank). Workday's "CHN-190" does.
_ISO3 = re.compile(rf"(?<![A-Za-z])(?!CHN)({_ISO3_CODES})(?![A-Za-z])")
_ISO3_SUBDIVISION = re.compile(rf"(?<![A-Za-z])({_ISO3_CODES})-[A-Z0-9]{{1,3}}(?![A-Za-z0-9])")
# US codes that are also Indian state abbreviations (TN Tamil Nadu, CT Chhattisgarh, LA Ladakh,
# UT/UK Uttarakhand...) or India itself: next to an Indian place they mean India.
_INDIAN_ABBREVIATIONS = {"TN", "MN", "AR", "CT", "LA", "IN", "OR", "GA", "DE", "UT", "UK"}
_COUNTRY_WORDS = {"india", "republic of india", "bharat"}
# India, a state (or IN-XX) beats a foreign name in the same segment; Delhi and Goa are also
# places abroad (Delhi NY, Goa in the Philippines), so they do not.
_WEAK_CONTEXT = {"delhi", "goa"}
# Bengali and Devanagari are also Bangladesh's and Nepal's scripts.
_SOUTH_ASIA_FOREIGN = ("বাংলাদেশ", "ঢাকা", "নেপাল", "नेपाल", "काठमाडौं", "काठमाण्डौ", "ढाका")
_REMOTE_WORD = re.compile(r"\b(?:remote(?:ly)?|work from home|wfh|home[- ]?based|anywhere|worldwide|telecommut\w*"
                          r"|telework|virtual|distributed)\b", re.I)
# Bare "global" / "Asia" are left to _WEAK_REGION; "anywhere in <place>" is that place only.
_OPEN_REGION = re.compile(r"\b(?:worldwide|anywhere(?!\s+in\b(?!\s+the\s+world))|international|apac|asia[- ]?pacific"
                          r"|south asia)\b", re.I)
_PLACELESS_WORDS = {
    "unknown", "n", "a", "na", "none", "null", "nil", "tbd", "tba", "various", "multiple", "location", "locations",
    "city", "cities", "site", "sites", "country", "countries", "office", "offices", "not", "specified", "applicable",
    "any", "flexible", "hybrid", "onsite", "on", "in", "work", "field", "based", "all", "other", "others", "see",
    "description", "job", "more", "several", "global", "headquarters", "hq", "to", "be", "determined",
}

# What a plain "Remote" may say besides: "Remote · Remote", "Remote WFH", "Fully remote (full time)".
_PLAIN_REMOTE_WORDS = _PLACELESS_WORDS | {
    "remote", "remotely", "wfh", "home", "from", "virtual", "telework", "telecommute", "distributed", "fully",
    "full", "time", "first", "friendly", "only", "or", "and", "position", "role", "option", "opportunity", "100",
}


def _names(text: str) -> set:
    """Every 1.._MAX_WORDS-word phrase of `text`, minus foreign places that contain an Indian name."""
    toks = norm(text).split()
    grams = [(i, n, " ".join(toks[i:i + n])) for n in range(1, min(_MAX_WORDS, len(toks)) + 1)
             for i in range(len(toks) - n + 1)]
    masked = {k for i, n, g in grams if g in _FOREIGN_PHRASES for k in range(i, i + n)}
    return {g for i, n, g in grams if masked.isdisjoint(range(i, i + n))}


def _segment(seg: str) -> Tuple[str, str]:
    """One location segment -> ("india" | "foreign" | "ambiguous" | "", rule)."""
    names = _names(seg)
    places = names & _PLACES
    sure = places - _AMBIGUOUS
    context = names & _CONTEXT
    code = _IN_SUBDIVISION.search(seg) or _IND_CODE.search(seg)
    hint = bool(sure or context or code)
    # Next to an Indian place only a ", XX" code counts as a US state ("Bengaluru, Noida - MT" is not Montana).
    codes = set(_COMMA_CODE.findall(seg) if hint else _CODE.findall(seg))
    us_codes = (codes & US_STATE_CODES) - (_INDIAN_ABBREVIATIONS if hint else set())
    foreign = (names & _FOREIGN or _ISO3.search(seg) or _ISO3_SUBDIVISION.search(seg) or us_codes
               or "US" in codes or (not hint and "UK" in codes))
    if names & _COUNTRY_WORDS or (names & _CONTEXT) - _WEAK_CONTEXT or code:
        return "india", "india_named"
    if foreign:
        return "foreign", "foreign_named"
    if sure:
        return "india", "india_place"
    if context:
        return "india", "india_region"
    if places and _PIN.search(seg):
        return "india", "india_pin"
    if places:
        return "ambiguous", "ambiguous_place"
    return "", ""


def _script(text: str) -> str:
    """'indian' for Indian-script text, 'foreign' for other non-Latin letters, else ''."""
    if any(m in text for m in _SOUTH_ASIA_FOREIGN):
        return "foreign"
    if any(0x0900 <= ord(c) <= 0x0D7F for c in text):
        return "indian"
    if any(c.isalpha() and ord(c) >= 0x0370 and not 0x1E00 <= ord(c) <= 0x1EFF for c in text):
        return "foreign"
    return ""


def _foreign_country(loc: str) -> Optional[str]:
    """The TAXONOMY country (other than India) a location names, e.g. "London" -> GB."""
    for code, _, pattern in COMPILED_RULES:
        if code != "IN" and pattern.search(loc):
            return code
    return None


@lru_cache(maxsize=100_000)
def classify_location(location: Optional[str]) -> Tuple[str, str]:
    """
    A location string -> (class, rule). Classes: "india", "remote", "foreign",
    "ambiguous" (only an Indian name that is also a word or a foreign place, e.g. "Salem"),
    "placeless" ("Unknown", "", "3 Locations"), "unknown" (a place not in the Indian list).
    Segments split on ; | / · • and newlines: one Indian segment makes the whole string India
    ("Bengaluru · Austin, TX"). Inside a segment a named foreign country or US state beats
    an implicit Indian place ("Hyderabad, Pakistan", "Delhi, NY"); "India" itself beats both.
    """
    s = " ".join((location or "").split())
    if s.upper() == "IN":  # India's ISO code or Indiana's: the JD decides
        return "ambiguous", "bare_in"
    segs = [_segment(p) for p in _SEGMENTS.split(s) if p.strip()]
    india = [rule for cls, rule in segs if cls == "india"]
    if india:
        return "india", india[0]
    script = _script(s)
    if script == "indian":
        return "india", "india_script"
    if _REMOTE_WORD.search(s):
        return "remote", "remote"
    if any(cls == "foreign" for cls, _ in segs):
        return "foreign", "foreign_named"
    if script == "foreign":
        return "foreign", "foreign_script"
    if _foreign_country(s):
        return "foreign", "foreign_city"
    if any(cls == "ambiguous" for cls, _ in segs):
        return "ambiguous", "ambiguous_place"
    if {t for t in norm(s).split() if not t.isdigit()} <= _PLACELESS_WORDS:
        return "placeless", "no_location"
    return "unknown", "unknown_place"


def is_india_location(location: Optional[str]) -> bool:
    return classify_location(location)[0] == "india"


INDIA_ONLY_MIN = 20


def company_presence(location_counts: Iterable[Tuple[Optional[str], int]]) -> Tuple[bool, bool]:
    """
    One company's (location, listings) pairs -> (has an Indian listing, India-only). India-only:
    at least INDIA_ONLY_MIN Indian listings and none clearly abroad (another country, or remote
    limited to one), e.g. a bank whose branch towns are too small for the place list.
    """
    india = abroad = 0
    for loc, n in location_counts:
        cls, _ = classify_location(loc)
        if cls == "india":
            india += n
        elif cls == "foreign" or (cls == "remote" and india_gate_rule(loc)[1] in ("remote_restricted", "remote_foreign")):
            abroad += n
    return india > 0, india >= INDIA_ONLY_MIN and not abroad


# Location statements inside a JD: "Location: Pune", "### Job Location\nBengaluru",
# "based out of Chennai", "Country: India".
_JD_LOCATION = re.compile(
    r"(?:^|\b)(?:(?:job|work|office|primary|preferred|base|posting)\s+)?(?:locations?|location\(s\)|country|city"
    r"|place of work|work\s?place|based (?:in|out of|at)|located (?:in|at)|(?:position|role|job) is (?:based )?in)"
    r"[ \t]*[:\-–]?\s*([^\n.]{1,120})", re.I)
_JD_OPEN = re.compile(
    r"\b(?:remote|work from home|wfh)\b[^.\n]{0,60}\b(?:india|apac|asia[- ]pacific)\b"
    r"|\b(?:india|apac|asia[- ]pacific)\b[^.\n]{0,30}\b(?:remote|work from home|wfh)\b"
    r"|\bwork from anywhere\b(?!\s+in\b)|\banywhere in the world\b"
    r"|\bremote\b[^.\n]{0,20}\b(?:worldwide|globally)\b", re.I)
_TAGS = re.compile(r"<[^>]+>")


def _jd_names_india(text: str) -> bool:
    for m in _JD_LOCATION.finditer(text[:20000]):
        if any(_segment(p)[0] == "india" for p in _SEGMENTS.split(m.group(1))):
            return True
    return False


# A region or time zone that includes India, named anywhere in the location, even without "Remote"
# and even next to other regions: "APAC", "Asia Pacific", "Europe, USA, Canada, APAC", "Global",
# "Remote (IST ±3h)", "UTC+5:30", "UTC+3 to UTC+8". Southeast/East/Central/West Asia exclude India.
# "Global" counts next to other places ("United Kingdom, The Netherlands, Global / Remote") but not as a
# name ("Global HQ", "Global Campus"); "Anywhere in France" is France only.
_INDIA_REGION = re.compile(r"\b(?:apac|apj|japac|asia[- /]?pacific|south asia|worldwide"
                           r"|global(?:ly)?(?!\s+(?:hq|headquarters|head office|campus)\b)"
                           r"|anywhere(?!\s+in\b(?!\s+the\s+world)))\b", re.I)
# A bare "Asia" counts only when the location says nothing else: "Asia", "Remote - Asia" yes;
# "All Asia Broadcast Centre", "(Asia) Misawa Air Base-Japan" no.
_WEAK_REGION = re.compile(r"\b(?<!east )(?<!central )(?<!west )asia\b", re.I)
_REGION_ONLY_WORDS = _PLAIN_REMOTE_WORDS | {"anywhere", "global", "globally", "asia", "world", "the", "region"}
_IST = re.compile(r"\bIST\b|India Standard Time|\b(?:UTC|GMT)\s*\+\s*0?5(?::?30)?\b")
_UTC_RANGE = re.compile(r"\b(?:UTC|GMT)\s*([+\-−]\s*\d{1,2}(?::?\d{2})?)\s*(?:to|-|–|and)\s*(?:UTC|GMT)?\s*([+\-−]\s*\d{1,2}(?::?\d{2})?)", re.I)


def _utc_hours(v: str) -> float:
    v = v.replace(" ", "").replace("−", "-")
    sign = -1 if v.startswith("-") else 1
    h, _, m = v.lstrip("+-").partition(":")
    if not m and len(h) > 2:  # "+0530"
        h, m = h[:-2], h[-2:]
    return sign * (int(h) + (int(m) / 60 if m else 0))


def _open_to_india(location: str) -> Optional[str]:
    """The rule name when the location names a region or time zone that includes India, else None."""
    if _INDIA_REGION.search(location):
        return "india_region"
    if _WEAK_REGION.search(location) and set(norm(location).split()) <= _REGION_ONLY_WORDS:
        return "india_region"
    if _IST.search(location):
        return "ist_timezone"
    for a, b in _UTC_RANGE.findall(location):
        lo, hi = sorted((_utc_hours(a), _utc_hours(b)))
        if lo <= 5.5 <= hi:
            return "ist_timezone"
    return None


def india_gate_rule(location: Optional[str], jd_text: Optional[str] = None,
                    detail_locations: Optional[Iterable[str]] = None,
                    company_has_india: bool = False, company_india_only: bool = False) -> Tuple[str, str]:
    """
    (decision, rule) for one job; see india_gate. `jd_text` and `detail_locations`
    (the detail module's `locations`) are what the JD fetch returned: with either one
    given, a location-less listing is decided instead of answering "need_jd".
    """
    cls, rule = classify_location(location)
    if cls == "india":
        return "keep", rule
    open_rule = _open_to_india(" ".join((location or "").split()))
    if open_rule:
        return "keep", open_rule
    if cls in ("unknown", "ambiguous") and company_india_only:
        return "keep", "india_only_company"
    for d in detail_locations or ():
        if isinstance(d, str) and is_india_location(d):
            return "keep", "detail_location"
    text = _TAGS.sub(" ", jd_text) if jd_text else None
    if cls == "remote":
        loc = " ".join((location or "").split())
        if _OPEN_REGION.search(loc):
            return "keep", "remote_open"
        if remote_region(loc, None):
            return "drop", "remote_restricted"
        if (any(_segment(p)[0] == "foreign" for p in _SEGMENTS.split(loc)) or _script(loc) == "foreign"
                or _foreign_country(loc)):
            return "drop", "remote_foreign"
        if text:
            if remote_region(None, text) not in (None, "APAC"):
                return "drop", "remote_restricted_jd"
            if _jd_names_india(text) or _JD_OPEN.search(text[:20000]):
                return "keep", "remote_open_jd"
        if not {t for t in norm(loc).split() if not t.isdigit()} <= _PLAIN_REMOTE_WORDS:
            return "drop", "remote_unknown_place"  # "Bethesda Remote", "NYC or Remote"
        if company_has_india:
            return "keep", "remote_company_in_india"
        return "drop", "remote_plain"
    if cls in ("placeless", "ambiguous"):
        if text is None and detail_locations is None:
            return "need_jd", rule
        if text and (_jd_names_india(text) or _JD_OPEN.search(text[:20000])):
            return "keep", "jd_location"
        return "drop", "jd_no_india"
    return "drop", rule


def india_gate(location: Optional[str], jd_text: Optional[str] = None,
               detail_locations: Optional[Iterable[str]] = None, company_has_india: bool = False,
               company_india_only: bool = False) -> str:
    """
    "keep" | "drop" | "need_jd": whether a job is in India or remote and open to India.
      - An Indian place (or Indian script) in the location: keep. Another country: drop.
      - Remote: keep when the location or JD names India / APAC / worldwide / anywhere; drop
        when limited to another region (remote_region) or country; plain "Remote" is kept
        only when the company has Indian listings (`company_has_india`).
      - No usable location ("Unknown", "", "3 Locations") or only an ambiguous name ("Salem"):
        need_jd until the JD is fetched; then keep only if a `detail_locations` entry or a
        location statement in the JD ("Location: Pune") names India.
      - Any other place (not in the Indian list): drop, unless `company_india_only`
        (company_presence): then it, and an ambiguous name, is a small Indian town.
    """
    return india_gate_rule(location, jd_text, detail_locations, company_has_india, company_india_only)[0]


def infer_country(location: Optional[str]) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    """
    Infers (country_code, country_name, workplace_override) from raw location string.
    India is decided by classify_location (the India gate's place list), every other
    country by TAXONOMY.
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

    if is_india_location(loc):
        return 'IN', 'India', workplace
    for code, country_name, pattern in COMPILED_RULES:
        if code != 'IN' and pattern.search(loc):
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


def jd_tier(location: Optional[str], target_countries=(), jd_text: Optional[str] = None,
            detail_locations: Optional[Iterable[str]] = None, company_has_india: bool = False,
            company_india_only: bool = False) -> int:
    """
    JD fetch / AI / push scope of a job (the India gate, india_gate). 1: keep (India,
    or remote and open to India). 2: need_jd (no usable location yet), or onsite in /
    remote limited to a non-India target country or region (target_countries, when
    widened beyond IN). 3: out of scope: never fetched, enriched or pushed unless requested.
    """
    decision = india_gate(location, jd_text, detail_locations, company_has_india, company_india_only)
    if decision == "keep":
        return 1
    others = {t.upper() for t in target_countries} - {"IN"}
    if others:
        cc, _, workplace = infer_country(location)
        if cc in others or (cc is None and workplace == "remote" and remote_region(location, jd_text) in others):
            return 2
    return 2 if decision == "need_jd" else 3
