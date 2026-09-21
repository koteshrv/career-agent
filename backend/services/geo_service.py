import io
import logging
import os
import re
import sqlite3
import urllib.request
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

logger = logging.getLogger(__name__)

CACHE_DIR = Path(".data/cache")
GEONAMES_COUNTRY_URL = "http://download.geonames.org/export/dump/countryInfo.txt"
GEONAMES_CITIES_URL = "http://download.geonames.org/export/dump/cities15000.zip"

REMOTE_PATTERN = re.compile(
    r"\b(remote|anywhere|telecommute|virtual|wfh|work from home)\b", re.IGNORECASE
)

US_STATES = {
    "AL": "Alabama", "AK": "Alaska", "AZ": "Arizona", "AR": "Arkansas", "CA": "California",
    "CO": "Colorado", "CT": "Connecticut", "DE": "Delaware", "FL": "Florida", "GA": "Georgia",
    "HI": "Hawaii", "ID": "Idaho", "IL": "Illinois", "IN": "Indiana", "IA": "Iowa",
    "KS": "Kansas", "KY": "Kentucky", "LA": "Louisiana", "ME": "Maine", "MD": "Maryland",
    "MA": "Massachusetts", "MI": "Michigan", "MN": "Minnesota", "MS": "Mississippi", "MO": "Missouri",
    "MT": "Montana", "NE": "Nebraska", "NV": "Nevada", "NH": "New Hampshire", "NJ": "New Jersey",
    "NM": "New Mexico", "NY": "New York", "NC": "North Carolina", "ND": "North Dakota", "OH": "Ohio",
    "OK": "Oklahoma", "OR": "Oregon", "PA": "Pennsylvania", "RI": "Rhode Island", "SC": "South Carolina",
    "SD": "South Dakota", "TN": "Tennessee", "TX": "Texas", "UT": "Utah", "VT": "Vermont",
    "VA": "Virginia", "WA": "Washington", "WV": "West Virginia", "WI": "Wisconsin", "WY": "Wyoming",
    "DC": "District of Columbia"
}

# Custom high-density tech clusters to map multiple cities
TECH_CLUSTERS = [
    {
        "name": "SF Bay Area",
        "alternate_names": "Silicon Valley,Bay Area,San Francisco Bay Area",
        "country_code": "US",
        "country_name": "United States",
        "admin1_code": "CA",
        "cities": ["san francisco", "san jose", "palo alto", "sunnyvale", "mountain view", "cupertino", "menlo park", "oakland", "berkeley", "fremont", "redwood city"],
        "population": 7700000,
    },
    {
        "name": "Delhi NCR",
        "alternate_names": "National Capital Region,Delhi-NCR,NCR",
        "country_code": "IN",
        "country_name": "India",
        "admin1_code": "DL",
        "cities": ["delhi", "new delhi", "noida", "gurgaon", "gurugram", "faridabad", "ghaziabad", "greater noida"],
        "population": 33000000,
    },
    {
        "name": "Greater Seattle",
        "alternate_names": "Seattle Metro,Puget Sound",
        "country_code": "US",
        "country_name": "United States",
        "admin1_code": "WA",
        "cities": ["seattle", "bellevue", "redmond", "kirkland", "renton"],
        "population": 4000000,
    },
]


@dataclass
class GeoResolution:
    raw: str
    is_remote: bool
    city: Optional[str] = None
    state: Optional[str] = None
    country: Optional[str] = None
    country_code: Optional[str] = None  # ISO 3166-1 alpha-2, e.g. "IN", "US", "DE"
    feature_type: Optional[str] = None  # "city", "country", "cluster"


def _get_connection_for_db(engine_or_conn=None):
    """Obtains a raw sqlite3 connection or SQLAlchemy connection for FTS5 queries."""
    if engine_or_conn is not None:
        if hasattr(engine_or_conn, "raw_connection"):
            return engine_or_conn.raw_connection()
        if hasattr(engine_or_conn, "connection"):
            return engine_or_conn.connection
        if isinstance(engine_or_conn, sqlite3.Connection):
            return engine_or_conn

    # Default to global jobs.db
    from backend.database.database import engine
    return engine.raw_connection()


def ensure_fts_table(conn: sqlite3.Connection):
    """Ensures the FTS5 table exists on the SQLite database."""
    cursor = conn.cursor()
    cursor.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS geo_locations_fts USING fts5(
            location_id UNINDEXED,
            name,
            alternate_names,
            country_name,
            country_code,
            admin1_code,
            feature_type UNINDEXED,
            tokenize='unicode61 remove_diacritics 2'
        );
        """
    )
    conn.commit()


def seed_geo_database(engine_or_conn=None, force: bool = False) -> int:
    """Downloads and populates the GeoNames table + FTS5 index if not already seeded.
    Returns the total number of locations indexed.
    """
    raw_conn = _get_connection_for_db(engine_or_conn)
    cursor = raw_conn.cursor()

    # Ensure tables exist
    ensure_fts_table(raw_conn)

    cursor.execute("SELECT COUNT(*) FROM geo_locations")
    count = cursor.fetchone()[0]
    if count > 0 and not force:
        logger.debug(f"Geo database already contains {count} locations.")
        return count

    logger.info("Seeding GeoNames geographic database (countries and cities > 15k population)...")
    CACHE_DIR.mkdir(parents=True, exist_ok=True)

    country_file = CACHE_DIR / "countryInfo.txt"
    cities_zip = CACHE_DIR / "cities15000.zip"

    # 1. Download countryInfo.txt if not cached
    if not country_file.exists():
        logger.info(f"Fetching {GEONAMES_COUNTRY_URL}...")
        try:
            req = urllib.request.Request(GEONAMES_COUNTRY_URL, headers={"User-Agent": "CareerAgent/3.0"})
            with urllib.request.urlopen(req, timeout=20) as resp:
                country_file.write_bytes(resp.read())
        except Exception as e:
            logger.error(f"Failed to download GeoNames countryInfo: {e}")
            return 0

    # 2. Download cities15000.zip if not cached
    if not cities_zip.exists():
        logger.info(f"Fetching {GEONAMES_CITIES_URL}...")
        try:
            req = urllib.request.Request(GEONAMES_CITIES_URL, headers={"User-Agent": "CareerAgent/3.0"})
            with urllib.request.urlopen(req, timeout=45) as resp:
                cities_zip.write_bytes(resp.read())
        except Exception as e:
            logger.error(f"Failed to download GeoNames cities15000: {e}")
            return 0

    # 3. Parse countries
    country_data = country_file.read_text(encoding="utf-8")
    countries = {}
    country_rows = []
    fts_country_rows = []

    for line in country_data.splitlines():
        if line.startswith("#") or not line.strip():
            continue
        parts = line.split("\t")
        if len(parts) > 7:
            iso, iso3, _, _, c_name = parts[0], parts[1], parts[2], parts[3], parts[4]
            pop = int(parts[7]) if parts[7].isdigit() else 0
            countries[iso] = c_name
            gid = int(parts[16]) if len(parts) > 16 and parts[16].isdigit() else None
            if gid:
                alts = f"{iso},{iso3}"
                country_rows.append((gid, c_name, c_name, alts, "country", iso, c_name, "", pop))
                fts_country_rows.append((gid, c_name, alts, c_name, iso, "", "country"))

    # 4. Parse cities from zip
    city_rows = []
    fts_city_rows = []
    with zipfile.ZipFile(cities_zip) as z:
        with z.open("cities15000.txt") as f:
            for b_line in f:
                line = b_line.decode("utf-8", errors="ignore")
                parts = line.split("\t")
                if len(parts) >= 15:
                    gid = int(parts[0])
                    name = parts[1]
                    ascii_name = parts[2]
                    alt_names = parts[3]
                    country_code = parts[8]
                    c_name = countries.get(country_code, country_code)
                    admin1 = parts[10]
                    pop = int(parts[14]) if parts[14].isdigit() else 0

                    alts = ",".join(alt_names.split(",")[:25]) if alt_names else ""
                    city_rows.append((gid, name, ascii_name, alts, "city", country_code, c_name, admin1, pop))
                    fts_city_rows.append((gid, name, alts, c_name, country_code, admin1, "city"))

    # 5. Add custom clusters
    cluster_rows = []
    fts_cluster_rows = []
    base_cluster_id = 90000000
    for i, cl in enumerate(TECH_CLUSTERS):
        cid = base_cluster_id + i
        cluster_rows.append(
            (cid, cl["name"], cl["name"], cl["alternate_names"], "cluster", cl["country_code"], cl["country_name"], cl["admin1_code"], cl["population"])
        )
        fts_cluster_rows.append(
            (cid, cl["name"], cl["alternate_names"], cl["country_name"], cl["country_code"], cl["admin1_code"], "cluster")
        )

    # 6. Insert all into SQLite in a single transaction
    cursor.execute("DELETE FROM geo_locations")
    cursor.execute("DELETE FROM geo_locations_fts")

    cursor.executemany(
        """
        INSERT OR IGNORE INTO geo_locations 
        (id, name, ascii_name, alternate_names, feature_type, country_code, country_name, admin1_code, population)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        country_rows + city_rows + cluster_rows,
    )

    cursor.executemany(
        """
        INSERT INTO geo_locations_fts
        (location_id, name, alternate_names, country_name, country_code, admin1_code, feature_type)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        fts_country_rows + fts_city_rows + fts_cluster_rows,
    )

    raw_conn.commit()
    total_indexed = len(country_rows) + len(city_rows) + len(cluster_rows)
    logger.info(f"GeoNames database successfully seeded with {total_indexed} locations!")
    return total_indexed


def resolve_location_string(raw_location: str, engine_or_conn=None) -> GeoResolution:
    """Parses an arbitrary ATS location string into standardized {country, country_code, state, city, is_remote}
    using FTS5 search, US state disambiguation, and population-weighted gazetteer records.
    """
    if not raw_location or not raw_location.strip():
        return GeoResolution(raw="", is_remote=False)

    text = raw_location.strip()
    is_remote = bool(REMOTE_PATTERN.search(text))

    cleaned = re.sub(r"[^\w\s-]", " ", text)
    tokens = [t.strip() for t in re.split(r"[\s,;/|]+", cleaned) if len(t.strip()) >= 2]
    if not tokens:
        return GeoResolution(raw=raw_location, is_remote=is_remote)

    tokens_upper = {t.upper() for t in tokens}

    try:
        raw_conn = _get_connection_for_db(engine_or_conn)
        cursor = raw_conn.cursor()

        detected_country = None
        detected_state = None

        # 1. Detect explicit Country full names
        for t in tokens:
            if len(t) > 2:
                cursor.execute(
                    "SELECT country_code, country_name FROM geo_locations WHERE feature_type = 'country' AND LOWER(name) = ?",
                    (t.lower(),),
                )
                r = cursor.fetchone()
                if r:
                    detected_country = r
                    break

        # 2. Check US state code if no country yet or country is US
        for t in tokens:
            tu = t.upper()
            if tu in US_STATES and tu != "IN":  # "IN" for Indiana is only checked if US is explicit
                detected_state = tu
                if not detected_country:
                    detected_country = ("US", "United States")
                break

        # 3. Check country acronyms (US, USA, UK, IND)
        if not detected_country:
            if "USA" in tokens_upper or "US" in tokens_upper or "UNITED STATES" in text.upper():
                detected_country = ("US", "United States")
            elif "UK" in tokens_upper or "UNITED KINGDOM" in text.upper():
                detected_country = ("GB", "United Kingdom")
            elif "INDIA" in text.upper() or "IND" in tokens_upper:
                detected_country = ("IN", "India")

        # 4. Search for City or Cluster candidates
        candidates = []
        for i in range(len(tokens) - 1):
            candidates.append(f"{tokens[i]} {tokens[i+1]}")
        candidates.extend(tokens)

        detected_city = None
        feature_type = "country" if detected_country else None

        for c in candidates:
            if detected_country and c.lower() in (detected_country[0].lower(), detected_country[1].lower()):
                continue
            if len(c) <= 2:
                continue

            sql = """
                SELECT g.id, g.name, g.country_name, g.country_code, g.admin1_code, g.feature_type, g.population
                FROM geo_locations_fts f
                JOIN geo_locations g ON g.id = f.location_id
                WHERE geo_locations_fts MATCH ? AND f.feature_type IN ('city', 'cluster')
            """
            params = [f'{{name alternate_names}}: "{c}"']
            if detected_country:
                sql += " AND g.country_code = ?"
                params.append(detected_country[0])
            if detected_state:
                sql += " AND g.admin1_code = ?"
                params.append(detected_state)

            sql += " ORDER BY g.population DESC LIMIT 1"
            cursor.execute(sql, params)
            r = cursor.fetchone()
            if r:
                detected_city = r[1]
                feature_type = r[5]
                if not detected_country:
                    detected_country = (r[3], r[2])
                if not detected_state:
                    detected_state = r[4]
                break

        return GeoResolution(
            raw=raw_location,
            is_remote=is_remote,
            city=detected_city,
            state=detected_state,
            country=detected_country[1] if detected_country else None,
            country_code=detected_country[0] if detected_country else None,
            feature_type=feature_type or ("city" if detected_city else None),
        )

    except Exception as e:
        logger.debug(f"Error querying geo FTS table: {e}")

    return GeoResolution(raw=raw_location, is_remote=is_remote)


def match_job_location(job_location: str, user_locations: List[str], engine_or_conn=None) -> bool:
    """Determines whether a job's location matches the user's location preferences.
    Handles country-to-city matching, city aliases, and remote policies.
    """
    if not user_locations:
        return True

    if not job_location or not job_location.strip():
        # Do not discard jobs with completely missing location metadata at Level 1
        return True

    job_res = resolve_location_string(job_location, engine_or_conn)
    job_loc_lower = job_location.lower()

    for user_loc in user_locations:
        if not user_loc or not user_loc.strip():
            continue

        u_str = user_loc.strip().lower()

        # Case 1: User specified "remote"
        if u_str == "remote":
            if job_res.is_remote:
                return True
            continue

        # Resolve user's location preference
        user_res = resolve_location_string(user_loc, engine_or_conn)

        # Case 2: User specified a Country (e.g. "India", "United States", "Germany")
        if user_res.feature_type == "country" or (user_res.country_code and not user_res.city):
            target_cc = user_res.country_code
            target_country = (user_res.country or "").lower()

            # A. If job resolved to the same country (e.g. job in "Bengaluru" -> IN, user is "India" -> IN)
            if job_res.country_code and job_res.country_code.upper() == target_cc.upper():
                return True

            # B. If job location text contains country name or code as word boundary
            if target_country and re.search(rf"\b{re.escape(target_country)}\b", job_loc_lower):
                return True

            # C. If job is Remote and has no country restriction OR restricted to matching country
            if job_res.is_remote:
                if not job_res.country_code or job_res.country_code.upper() == target_cc.upper():
                    return True

        # Case 3: User specified a City or Cluster (e.g. "Bangalore", "San Francisco", "Delhi NCR")
        if user_res.city:
            target_city = user_res.city.lower()
            # If job resolved to the same city
            if job_res.city and job_res.city.lower() == target_city:
                return True
            # Check cluster expansion (e.g. "Delhi NCR" covers "Noida", "Gurgaon")
            if user_res.feature_type == "cluster":
                for cl in TECH_CLUSTERS:
                    if cl["name"].lower() == target_city:
                        if any(c in job_loc_lower for c in cl["cities"]):
                            return True

            # Check if canonical city name appears in job location
            if re.search(rf"\b{re.escape(target_city)}\b", job_loc_lower):
                return True

        # Case 4: Direct safe word-boundary match fallback
        # Prevents "in" matching "berlin" or "us" matching "belarus"
        if len(u_str) <= 3 and u_str.isalnum():
            if re.search(rf"\b{re.escape(u_str)}\b", job_loc_lower):
                return True
        else:
            if u_str in job_loc_lower:
                return True

    return False
