"""A scraped job stores its ISO country, so country filters have data to group by."""
import os, sys
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from backend.services import common


class _Bind:
    pass


class _FakeDB:
    """Just enough Session surface for upsert_job's happy path."""
    def __init__(self):
        self.added = []

    def query(self, *a, **kw):
        return self

    def filter(self, *a, **kw):
        return self

    def first(self):
        return None

    def add(self, obj):
        self.added.append(obj)

    def get_bind(self):
        return _Bind()


def _insert(location, resolver):
    db = _FakeDB()
    from backend.services import geo_service
    real = geo_service.resolve_location_string
    try:
        geo_service.resolve_location_string = resolver
        common.record_job(db, company="Acme", title="Engineer",
                          url=f"https://acme.example/{location or 'none'}", location=location)
    finally:
        geo_service.resolve_location_string = real
    return db.added[0]


def test_resolved_location_is_stored():
    job = _insert("Pune, India", lambda loc, bind=None: type("R", (), {"country_code": "IN"})())
    assert job.country_code == "IN"


def test_unresolvable_location_stores_none_not_an_error():
    job = _insert("Headquarter", lambda loc, bind=None: type("R", (), {"country_code": None})())
    assert job.country_code is None


def test_a_broken_gazetteer_never_blocks_a_scrape():
    def boom(loc, bind=None):
        raise RuntimeError("geo_locations table missing")
    job = _insert("Pune, India", boom)
    assert job.country_code is None  # inserted anyway


def test_empty_location_skips_the_gazetteer_entirely():
    def must_not_run(loc, bind=None):
        raise AssertionError("resolver called for an empty location")
    assert _insert("", must_not_run).country_code is None


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn(); print("ok", name)
