"""SEEDER_GLOBAL: foreign jobs are ingested, bounded per run. No network, no database. Run: python3 -m unittest tests.test_global_flag"""
import importlib.util
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))


def load(name):
    spec = importlib.util.spec_from_file_location(name + "_script", ROOT / "scripts" / f"{name}.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


fresh = load("freshness")
GOOD = "<p>" + "We build payment systems and need engineers who own services end to end. " * 12 + "</p>"


def listing(fp, loc, desc=None):
    return {"company": "Acme", "fingerprint": fp, "location": loc, "title": "Backend Engineer", "url": "https://x/" + fp, "description": desc}


def work(rows, known=None, **env):
    with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, env):
        d = Path(d) / "2026-11-12-00-b0"
        d.mkdir()
        (d / "listings.jsonl").write_text("\n".join(json.dumps(r) for r in rows))
        counts = fresh.build_work(d, known or {})
        return counts, [json.loads(l) for l in (d / "work" / "new.jsonl").read_text().splitlines()]


class GlobalFlag(unittest.TestCase):
    rows = [listing("in1", "Pune, India"), listing("de1", "Berlin, Germany", GOOD), listing("de2", "Berlin, Germany"), listing("de3", "Berlin, Germany")]

    def test_off_by_default_drops_foreign(self):
        c, w = work(self.rows)
        self.assertEqual([r["fingerprint"] for r in w], ["in1"])
        self.assertEqual(c["gate_drop"], 3)

    def test_on_ingests_foreign_marked_and_inline_not_refetched(self):
        c, w = work(self.rows, SEEDER_GLOBAL="1")
        by = {r["fingerprint"]: r for r in w}
        self.assertEqual(set(by), {"in1", "de1", "de2", "de3"})
        self.assertNotIn("_india", by["in1"])                      # Indian rows are untouched
        self.assertIs(by["de1"]["_india"], False)
        self.assertTrue(by["de1"]["no_fetch"])                     # usable inline description: no page fetch
        self.assertNotIn("no_fetch", by["de2"])                    # no description: needs the page
        self.assertEqual((c["global_inline"], c["global_fetch"]), (1, 2))
        self.assertEqual(by["de2"]["_gate"], "keep")               # fetch_jds keeps it as is, no JD gate

    def test_known_jobs_are_not_requeued(self):
        _, w = work(self.rows, {"de1": "Acme", "de2": "Acme"}, SEEDER_GLOBAL="1")
        self.assertEqual({r["fingerprint"] for r in w}, {"in1", "de3"})

    def test_fetch_budget_and_max_new_bound_the_run_and_inline_goes_first(self):
        rows = [listing(f"f{i}", "Berlin, Germany") for i in range(20)] + [listing("ok", "Paris, France", GOOD)]
        c, w = work(rows, SEEDER_GLOBAL="1", SEEDER_GLOBAL_MAX_FETCH="5")
        self.assertEqual((c["global_inline"], c["global_fetch"], c["gate_drop"]), (1, 5, 15))
        c, w = work(rows, SEEDER_GLOBAL="1", SEEDER_GLOBAL_MAX_NEW="3")
        self.assertEqual(len(w), 3)
        self.assertIn("ok", {r["fingerprint"] for r in w})
        c, w = work(rows, SEEDER_GLOBAL="1", SEEDER_GLOBAL_MAX_NEW="0")
        self.assertEqual(w, [])

    def test_indian_rows_are_never_capped(self):
        rows = [listing(f"i{i}", "Pune, India") for i in range(10)]
        _, w = work(rows, SEEDER_GLOBAL="1", SEEDER_GLOBAL_MAX_NEW="0")
        self.assertEqual(len(w), 10)

    def test_selection_is_stable_within_a_run_and_differs_across_runs(self):
        rows = [listing(f"f{i}", "Berlin, Germany") for i in range(200)]
        pick = lambda: {r["fingerprint"] for r in work(rows, SEEDER_GLOBAL="1", SEEDER_GLOBAL_MAX_FETCH="20")[1]}
        self.assertEqual(pick(), pick())
        with tempfile.TemporaryDirectory() as d, mock.patch.dict(os.environ, {"SEEDER_GLOBAL": "1", "SEEDER_GLOBAL_MAX_FETCH": "20"}):
            d = Path(d) / "2026-11-12-02-b1"
            d.mkdir()
            (d / "listings.jsonl").write_text("\n".join(json.dumps(r) for r in rows))
            fresh.build_work(d, {})
            other = {json.loads(l)["fingerprint"] for l in (d / "work" / "new.jsonl").read_text().splitlines()}
        self.assertNotEqual(pick(), other)


class AiSample(unittest.TestCase):
    def test_foreign_rows_skip_gemini_except_a_sample(self):
        en = load("enrich_new")
        self.assertTrue(en.wants_ai({"fingerprint": "a"}))                 # Indian / older rows: as before
        self.assertTrue(en.wants_ai({"fingerprint": "a", "india": True}))
        fps = [f"fp{i}" for i in range(5000)]
        n = sum(en.wants_ai({"fingerprint": f, "india": False}) for f in fps)
        self.assertTrue(30 < n < 200, n)                                   # ~2%
        with mock.patch.dict(os.environ, {"SEEDER_GLOBAL_AI_SAMPLE": "0"}):
            self.assertFalse(any(en.wants_ai({"fingerprint": f, "india": False}) for f in fps))


if __name__ == "__main__":
    unittest.main()
