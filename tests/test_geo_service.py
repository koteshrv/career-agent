import pytest
from backend.services.geo_service import (
    seed_geo_database,
    resolve_location_string,
    match_job_location,
)


@pytest.fixture(scope="module", autouse=True)
def setup_geo():
    seed_geo_database()


def test_country_matches_contained_cities():
    """A user filtering for 'India' must match jobs in Bengaluru, Pune, Hyderabad, and Mumbai."""
    assert match_job_location("Bengaluru, Karnataka", ["India"])
    assert match_job_location("Bangalore, India", ["India"])
    assert match_job_location("Pune, Maharashtra", ["India"])
    assert match_job_location("Hyderabad, Telangana", ["India"])
    assert match_job_location("Mumbai", ["India"])


def test_city_alias_resolution():
    """Searching for 'Bangalore' must match jobs posted as 'Bengaluru'."""
    assert match_job_location("Bengaluru", ["Bangalore"])
    assert match_job_location("Bangalore", ["Bengaluru"])


def test_us_state_code_and_city_resolution():
    """US state codes and cities must resolve to United States."""
    assert match_job_location("Seattle, WA", ["United States"])
    assert match_job_location("San Francisco, CA", ["United States"])
    assert match_job_location("Austin, TX", ["United States"])
    assert match_job_location("New York, NY", ["United States"])


def test_homonym_disambiguation():
    """'Dublin, OH' must match US but not Ireland; 'Dublin, Ireland' must not match US."""
    assert match_job_location("Dublin, OH", ["United States"])
    assert not match_job_location("Dublin, Ireland", ["United States"])
    assert match_job_location("Dublin, Ireland", ["Ireland"])


def test_tech_cluster_matching():
    """'Delhi NCR' must match Gurgaon and Noida."""
    assert match_job_location("Gurgaon, Haryana", ["Delhi NCR"])
    assert match_job_location("Noida, Uttar Pradesh", ["Delhi NCR"])


def test_remote_policy_matching():
    """Remote jobs must match matching countries or general remote preferences."""
    assert match_job_location("Remote - India", ["India"])
    assert not match_job_location("Remote - US", ["India"])
    assert match_job_location("Remote", ["Remote"])
    assert match_job_location("Work from home", ["Remote"])


def test_prevents_false_positive_substring_collisions():
    """Short tokens like 'in' or 'us' must not falsely match Berlin or Belarus."""
    assert not match_job_location("Berlin, Germany", ["in"])
    assert not match_job_location("Belarus", ["us"])


def test_unrelated_locations_are_rejected():
    """Roles in Australia or UK must not match India filter."""
    assert not match_job_location("Sydney, Australia", ["India"])
    assert not match_job_location("London, UK", ["India"])
    assert not match_job_location("Berlin, Germany", ["India"])


def test_empty_location_filters():
    """If user specifies no locations or job has missing location, do not drop."""
    assert match_job_location("Tokyo, Japan", [])
    assert match_job_location("", ["India"])
    assert match_job_location(None, ["India"])

