import test from "node:test";
import assert from "node:assert/strict";
import kalibrr, { normalizeJob } from "../../sources/providers/kalibrr.mjs";

test("kalibrr: normalizeJob maps search hit to Job with real employer", () => {
  const j = {
    id: 102938,
    name: "Lead Backend Developer",
    slug: "lead-backend-developer-102",
    company_info: { name: "FinTech SEA", code: "fintech-sea" },
    google_location: { address_components: { city: "Manila", country: "Philippines" } },
    activated_at: "2026-11-11T09:00:00Z",
  };

  const job = normalizeJob(j, "Acme");
  assert.equal(job.title, "Lead Backend Developer");
  assert.equal(job.company, "FinTech SEA");
  assert.equal(job.location, "Manila, Philippines");
  assert.equal(job.url, "https://www.kalibrr.com/c/fintech-sea/jobs/102938/lead-backend-developer-102");
  assert.ok(Number.isFinite(job.postedAt));
});

test("kalibrr: returns empty array on empty jobs array", async () => {
  const ctx = {
    fetchJson: async () => ({ jobs: [] }),
  };
  const jobs = await kalibrr.fetch({ name: "Kalibrr" }, ctx);
  assert.deepEqual(jobs, []);
});
