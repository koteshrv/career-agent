import test from "node:test";
import assert from "node:assert/strict";
import jobnet, { normalizeJob } from "../../sources/providers/jobnet.mjs";

test("jobnet: normalizeJob maps Danish STAR BFF ad to Job", () => {
  const ad = {
    jobAdId: "5820194",
    title: "Software Engineer",
    hiringOrgName: "Novo Nordisk",
    postalDistrictName: "Bagsværd",
    country: "Denmark",
    publicationDate: "2026-11-12T14:00:00Z",
    jobAdUrl: "https://novonordisk.com/jobs/5820194",
  };

  const job = normalizeJob(ad, "Acme");
  assert.equal(job.title, "Software Engineer");
  assert.equal(job.company, "Novo Nordisk");
  assert.equal(job.location, "Bagsværd, Denmark");
  assert.equal(job.url, "https://novonordisk.com/jobs/5820194");
  assert.ok(Number.isFinite(job.postedAt));
});

test("jobnet: returns empty array on empty jobAds", async () => {
  const ctx = {
    fetchJson: async () => ({ jobAds: [] }),
  };
  const jobs = await jobnet.fetch({ name: "Jobnet" }, ctx);
  assert.deepEqual(jobs, []);
});
