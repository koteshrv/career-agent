import test from "node:test";
import assert from "node:assert/strict";
import werkenvoornederland, { normalizeJob } from "../../sources/providers/werkenvoornederland.mjs";

test("werkenvoornederland: normalizeJob parses sitemap URL slug and agency", () => {
  const loc = "https://www.werkenvoornederland.nl/vacatures/senior-data-analist-RWS-2026-4412";
  const lastmod = "2026-11-13T12:00:00Z";

  const job = normalizeJob(loc, lastmod, "Rijksoverheid");
  assert.equal(job.title, "Senior Data Analist");
  assert.equal(job.company, "RWS (Rijksoverheid)");
  assert.equal(job.location, "Netherlands");
  assert.equal(job.url, loc);
  assert.ok(Number.isFinite(job.postedAt));
});

test("werkenvoornederland: returns empty array on empty sitemap", async () => {
  const ctx = {
    fetchText: async () => "<urlset></urlset>",
  };
  const jobs = await werkenvoornederland.fetch({ name: "Werken voor Nederland" }, ctx);
  assert.deepEqual(jobs, []);
});
