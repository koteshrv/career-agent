#!/usr/bin/env python3
"""Build config/india_places.json, the place list behind database.geo.india_gate.

Input: the GeoNames cities dump (CC BY 4.0), cities15000.txt or cities5000.txt:
    curl -O https://download.geonames.org/export/dump/cities15000.zip && unzip cities15000.zip
    python3 scripts/build_india_places.py cities15000.txt

Writes (all names normalised with database.geo.norm: ASCII, lower case, words only):
  places           Indian cities with population >= 50,000 (GeoNames `name` + `asciiname`,
                   never the multilingual alternatenames) + the states/UTs, aliases and
                   IT-hub localities below.
  ambiguous        names that count only next to Indian context (India, a state, IN-XX,
                   a PIN code, another Indian place): same-name foreign cities at least half
                   as big (auto) + English words / other countries' places (by hand).
  context          India, states and UTs: confirm an ambiguous name.
  foreign_phrases  multi-word foreign cities containing an Indian name ("kota kinabalu"),
                   masked before matching.
  foreign          country / US state / province names that, named in the same location
                   segment, beat an implicit Indian place ("Hyderabad, Pakistan").
Edit the hand lists here and re-run; never edit the JSON by hand.
"""
import json
import sys
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from database.geo import TAXONOMY, norm  # noqa: E402

MIN_POP = 50_000
OUT = ROOT / "config" / "india_places.json"

STATES = """
andhra pradesh; arunachal pradesh; assam; bihar; chhattisgarh; chattisgarh; goa; gujarat; haryana;
himachal pradesh; jharkhand; karnataka; kerala; madhya pradesh; maharashtra; manipur; meghalaya;
mizoram; nagaland; odisha; orissa; rajasthan; sikkim; tamil nadu; tamilnadu; telangana; tripura;
uttar pradesh; uttarakhand; uttaranchal; west bengal; andaman and nicobar islands; andaman and nicobar;
chandigarh; dadra and nagar haveli; daman and diu; delhi; nct of delhi; national capital territory of delhi;
delhi ncr; jammu and kashmir; jammu kashmir; ladakh; lakshadweep; puducherry; pondicherry
"""
# Words that say India on their own (context, never a city).
COUNTRY = "india; republic of india; bharat"

ALIASES = """
bangalore; bengaluru; bombay; gurgaon; gurugram; madras; calcutta; trivandrum; thiruvananthapuram; vizag;
visakhapatnam; cochin; kochi; ernakulam; poona; baroda; mysore; mangalore; calicut; benares; banaras;
allahabad; prayagraj; gauhati; simla; ootacamund; trichy; tiruchi; tuticorin; belgaum; hubli; dharwad;
hubli dharwad; gulbarga; bijapur; shimoga; bellary; davangere; davanagere; tumkur; tumakuru; hosur;
sriperumbudur; ahmednagar; ahmadnagar; chhatrapati sambhajinagar; sambhajinagar; navi mumbai; new mumbai;
secunderabad; cyberabad; hitec city; hitech city; hi tech city; gachibowli; madhapur; kondapur; nanakramguda;
whitefield; electronic city; electronics city; koramangala; marathahalli; bellandur; manyata tech park;
sarjapur; yelahanka; hinjewadi; hinjawadi; kharadi; magarpatta; hadapsar; viman nagar; yerwada; wakad;
chakan; talegaon; ranjangaon; pimpri chinchwad; chinchwad; bhosari; powai; andheri; goregaon; vikhroli;
bandra kurla complex; lower parel; vashi; airoli; ghansoli; cbd belapur; belapur; rabale; mahape;
udyog vihar; dlf cyber city; okhla; nehru place; connaught place; gautam buddha nagar; gautam budh nagar;
greater noida; noida; manesar; bawal; neemrana; rajarhat; bidhannagar; bidhan nagar; perungudi;
sholinganallur; guindy; taramani; siruseri; tidel park; oragadam; chengalpattu; kancheepuram; technopark;
infopark; kakkanad; gift city; mohali; sas nagar; sahibzada ajit singh nagar; zirakpur; dera bassi;
rangareddy; ranga reddy; rangareddi; medchal; sangareddy; shamshabad; ghatkesar; hanamkonda; dehu;
mira bhayandar; mira road; dombivli; kharghar; taloja; kottayam; kannur; kasaragod; pathanamthitta;
idukki; wayanad; alleppey; quilon; trichur; palghat; cannanore; manipal; kalaburagi; vijayapura; ballari;
shivamogga; rajahmundry; sri city; anklesvar; ankleshwar; mundra; dahej; halol; mehsana; morbi; kutch;
kachchh; khopoli; lonavala; baramati; pantnagar; sidcul; baddi; parwanoo; solan; lalru; dharuhera; kundli;
jhajjar; sitapura; sahibabad; pithampur; panaji; margao; mapusa; vasco da gama; tiruvallur; dispur;
kamptee; thrissur; nagpur; tirupati; kakinada; bhubaneshwar; bhatinda; solapur; chandrapur; kapurthala; burdwan; bardhaman;
berhampur; vasai; vasai virar; aluva; pinjore; english bazar; blr; hyd; oberoi garden city; rmz ecoworld;
ecoworld; rmz ecospace; mantri commercio; embassy tech village; embassy golflinks; bagmane tech park;
prestige tech park; raheja mindspace; candor techspace; dlf cybercity
"""

# Indian place names that need Indian context to count: English words, other countries'
# places or regions. The auto list (same-name foreign city >= half the size) is added below.
AMBIGUOUS = """
salem; kota; bali; mango; una; amur; hassan; punjab; kashmir; bengal; bari; patan; mau; bela; lalitpur;
verna; cyber city; ncr
"""
# Auto-detected collisions that are still India in practice.
NOT_AMBIGUOUS = "kochi; hyderabad; raipur; aurangabad; erode"

FOREIGN = """
afghanistan; albania; algeria; andorra; angola; antigua and barbuda; argentina; armenia; australia; austria;
azerbaijan; bahamas; bahrain; bangladesh; barbados; belarus; belgium; belize; benin; bhutan; bolivia;
bosnia and herzegovina; bosnia; botswana; brazil; brasil; brunei; bulgaria; burkina faso; burundi; cabo verde;
cape verde; cambodia; cameroon; canada; central african republic; chad; chile; china; colombia; comoros;
congo; costa rica; cote d ivoire; ivory coast; croatia; cuba; cyprus; czech republic; czechia; denmark;
djibouti; dominican republic; ecuador; egypt; el salvador; equatorial guinea; eritrea; estonia; eswatini;
ethiopia; fiji; finland; france; gabon; gambia; georgia; germany; deutschland; ghana; greece; guatemala;
guinea; guyana; haiti; honduras; hong kong; hungary; iceland; indonesia; iran; iraq; ireland; israel;
italy; italia; jamaica; japan; jordan; kazakhstan; kenya; kosovo; kuwait; kyrgyzstan; laos; latvia;
lebanon; lesotho; liberia; libya; liechtenstein; lithuania; luxembourg; macau; macao; madagascar; malawi;
malaysia; maldives; mali; malta; mauritania; mauritius; mexico; moldova; monaco; mongolia; montenegro;
morocco; mozambique; myanmar; burma; namibia; nepal; netherlands; holland; new zealand; nicaragua; niger;
nigeria; north korea; north macedonia; macedonia; norway; oman; pakistan; palestine; panama;
papua new guinea; paraguay; peru; philippines; poland; portugal; puerto rico; qatar; romania; russia;
russian federation; rwanda; saudi arabia; senegal; serbia; seychelles; sierra leone; singapore; slovakia;
slovenia; somalia; south africa; south korea; korea; republic of korea; south sudan; spain; espana;
sri lanka; sudan; suriname; sweden; switzerland; syria; taiwan; tajikistan; tanzania; thailand;
timor leste; togo; trinidad and tobago; tunisia; turkey; turkiye; turkmenistan; uganda; ukraine;
united arab emirates; uae; united kingdom; great britain; england; scotland; wales; northern ireland;
united states; united states of america; usa; uruguay; uzbekistan; venezuela; vietnam; viet nam; yemen;
zambia; zimbabwe; europe; north america; latin america; americas;
alabama; alaska; arizona; arkansas; california; colorado; connecticut; delaware; florida; hawaii; idaho;
illinois; indiana; iowa; kansas; kentucky; louisiana; maine; maryland; massachusetts; michigan; minnesota;
mississippi; missouri; montana; nebraska; nevada; new hampshire; new jersey; new mexico; new york;
north carolina; north dakota; ohio; oklahoma; oregon; pennsylvania; rhode island; south carolina;
south dakota; tennessee; texas; utah; vermont; virginia; washington; west virginia; wisconsin; wyoming;
district of columbia; ontario; quebec; british columbia; alberta; manitoba; saskatchewan; nova scotia;
new brunswick; newfoundland; queensland; new south wales; tasmania; western australia;
sindh; khyber pakhtunkhwa; balochistan; karachi; lahore; islamabad; rawalpindi; faisalabad; dhaka;
chittagong; chattogram; kathmandu; colombo
"""


def _list(text: str):
    return {norm(x) for x in text.replace("\n", " ").split(";") if norm(x)}


def main(argv):
    if len(argv) != 1:
        print(__doc__)
        return 2
    india_pop, foreign_pop, foreign_multi = {}, defaultdict(int), set()
    with open(argv[0], encoding="utf-8") as f:
        for line in f:
            r = line.rstrip("\n").split("\t")
            pop = int(r[14] or 0)
            names = {norm(r[1]), norm(r[2])} - {""}
            if r[8] == "IN":
                if pop >= MIN_POP:
                    for n in names:
                        india_pop[n] = max(india_pop.get(n, 0), pop)
            else:
                for n in names:
                    foreign_pop[n] = max(foreign_pop[n], pop)
                    if " " in n:
                        foreign_multi.add(n)

    states, country = _list(STATES), _list(COUNTRY)
    # The old hand list too, minus "ind": upper-case IND is matched by code (geo._IND_CODE), "Ind." is Indiana.
    places = set(india_pop) | states | _list(ALIASES) | ({norm(a) for a in TAXONOMY[0][2]} - {"ind"})
    auto = {n for n, p in india_pop.items() if foreign_pop.get(n, 0) >= p / 2}
    ambiguous = (auto | _list(AMBIGUOUS)) - _list(NOT_AMBIGUOUS)
    places |= ambiguous
    # Foreign multi-word places that contain an Indian name as whole words ("kota kinabalu").
    # Plus small foreign towns GeoNames' >= 15k list misses, seen in real listings ("Madras, OR").
    foreign_phrases = {"madras or", "madras oregon"}
    for f_name in foreign_multi - places:
        padded = f" {f_name} "
        if any(f" {p} " in padded for p in places if p != f_name):
            foreign_phrases.add(f_name)

    data = {
        "_comment": "Generated by scripts/build_india_places.py from GeoNames (CC BY 4.0, "
                    "https://www.geonames.org) plus hand lists; edit the script, not this file.",
        "min_population": MIN_POP,
        "places": sorted(places - country),
        "ambiguous": sorted(ambiguous),
        "context": sorted(states | country),
        "foreign_phrases": sorted(foreign_phrases),
        "foreign": sorted(_list(FOREIGN)),
    }
    OUT.write_text(json.dumps(data, indent=0, ensure_ascii=True) + "\n")
    print(f"{OUT}: {len(data['places'])} places ({len(india_pop)} from GeoNames), "
          f"{len(ambiguous)} ambiguous, {len(foreign_phrases)} foreign phrases")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
