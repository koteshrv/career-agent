#!/usr/bin/env python3
"""scripts/prepare_tier_companies.py

Queries eligible companies from Postgres read-only with SET statement_timeout='10s',
normalises company names (stripping repeated trailing bracket tags, e.g. 'Cisco (cisco)' -> 'Cisco'),
skips companies that already have a non-junk row in company_logos (junk = md5 shared by several rows or null/not_found),
and exports ordered lists (biggest first) for Tier 2 (20-99 jobs) and Tier 3 (3-19 jobs).
"""
import json, os, re, subprocess, sys

def norm_company(raw: str) -> str:
    s = raw.strip()
    m = re.search(r'\s*\(([^)]+)\)$', s)
    if m:
        prefix = s[:m.start()].strip()
        tag = m.group(1).strip()
        if prefix:
            cp = re.sub(r'[^a-z0-9]', '', prefix.lower())
            ct = re.sub(r'[^a-z0-9]', '', tag.lower())
            if cp and ct and (cp == ct or ct.startswith(cp) or cp.startswith(ct)):
                s = prefix
    return s.lower().strip()

def get_non_junk_keys() -> set[str]:
    cmd = [
        'docker', 'exec', 'career-agent-postgres', 'psql', '-U', 'careeragent', '-d', 'careeragent',
        '-t', '-A',
        '-c', "SET statement_timeout='10s';",
        '-c', """
          WITH junk_hashes AS (
            SELECT md5(bytes) as h
            FROM company_logos
            WHERE bytes IS NOT NULL
            GROUP BY md5(bytes)
            HAVING count(*) > 1
          )
          SELECT company_key
          FROM company_logos
          WHERE bytes IS NOT NULL
            AND NOT not_found
            AND md5(bytes) NOT IN (SELECT h FROM junk_hashes);
        """
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    keys = set()
    for line in res.stdout.splitlines():
        line = line.strip().lower()
        if line and line != 'set':
            keys.add(line)
    return keys

def get_ranked_jobs():
    cmd = [
        'docker', 'exec', 'career-agent-postgres', 'psql', '-U', 'careeragent', '-d', 'careeragent',
        '-t', '-A', '-F\t',
        '-c', "SET statement_timeout='10s';",
        '-c', """
          WITH ranked_jobs AS (
            SELECT
              lower(trim(company)) AS company_key,
              ats_provider,
              url,
              apply_url,
              ROW_NUMBER() OVER (
                PARTITION BY lower(trim(company))
                ORDER BY posted_at DESC NULLS LAST, created_at DESC
              ) AS rn
            FROM jobs
            WHERE status = 'active' AND is_flagged = false
              AND ats_provider IS NOT NULL
              AND url IS NOT NULL
          ),
          company_counts AS (
            SELECT
              lower(trim(company)) AS company_key,
              count(*)::int AS job_count
            FROM jobs
            WHERE status = 'active' AND is_flagged = false
            GROUP BY lower(trim(company))
            HAVING count(*) >= 3
          )
          SELECT
            cc.company_key,
            cc.job_count,
            rj.ats_provider,
            rj.url AS sample_url,
            rj.apply_url
          FROM company_counts cc
          JOIN ranked_jobs rj ON rj.company_key = cc.company_key AND rj.rn = 1
          ORDER BY cc.job_count DESC;
        """
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    rows = []
    for line in res.stdout.splitlines():
        line = line.strip()
        if not line or line == 'SET':
            continue
        parts = line.split('\t')
        if len(parts) < 4:
            continue
        raw_key = parts[0]
        cnt = int(parts[1])
        ats = parts[2]
        url = parts[3]
        apply_url = parts[4] if len(parts) > 4 else None
        rows.append({
            'company_key': raw_key,
            'job_count': cnt,
            'ats_provider': ats,
            'sample_url': url,
            'apply_url': apply_url,
        })
    return rows

def main():
    os.makedirs('scratch', exist_ok=True)
    print("Fetching non-junk keys from company_logos...")
    non_junk = get_non_junk_keys()
    print(f"Found {len(non_junk)} non-junk logo keys in company_logos.")

    print("Querying eligible jobs from Postgres...")
    raw_rows = get_ranked_jobs()
    print(f"Retrieved {len(raw_rows)} raw company candidates.")

    # Aggregate by normalized company key
    comps = {}
    for r in raw_rows:
        key = norm_company(r['company_key'])
        if not key:
            continue
        if key not in comps:
            comps[key] = {
                'company_key': key,
                'job_count': r['job_count'],
                'ats_provider': r['ats_provider'],
                'sample_url': r['sample_url'],
                'apply_url': r['apply_url'],
            }
        else:
            comps[key]['job_count'] += r['job_count']
            if not comps[key]['sample_url'] and r['sample_url']:
                comps[key]['sample_url'] = r['sample_url']
                comps[key]['ats_provider'] = r['ats_provider']
                comps[key]['apply_url'] = r['apply_url']

    all_keys = list(comps.values())
    t2 = [c for c in all_keys if 20 <= c['job_count'] < 100 and c['company_key'] not in non_junk]
    t3 = [c for c in all_keys if 3 <= c['job_count'] < 20 and c['company_key'] not in non_junk]

    # Sort biggest first: job_count DESC, company_key ASC
    t2.sort(key=lambda c: (-c['job_count'], c['company_key']))
    t3.sort(key=lambda c: (-c['job_count'], c['company_key']))

    print(f"Tier 2 (20-99 jobs, skipping non-junk): {len(t2)} companies")
    print(f"Tier 3 (3-19 jobs, skipping non-junk):   {len(t3)} companies")

    with open('scratch/companies-tier2.json', 'w') as f:
        json.dump(t2, f, indent=2)
    with open('scratch/companies-tier3.json', 'w') as f:
        json.dump(t3, f, indent=2)
    print("Written scratch/companies-tier2.json and scratch/companies-tier3.json successfully.")

if __name__ == '__main__':
    main()
