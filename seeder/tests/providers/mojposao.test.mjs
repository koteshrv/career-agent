import test from "node:test";
import assert from "node:assert/strict";
import mojposao, { normalizeJob } from "../../sources/providers/mojposao.mjs";

test("mojposao: normalizeJob maps subjob to Job with real employer", () => {
  const j = {
    id: "abc-123-uuid",
    title: "Senior DevOps Engineer (m/ž)",
    slug: "senior-devops-engineer-m-z",
    location: "Zagreb",
    publishedAt: "2026-11-12T11:00:00Z",
    organization: { name: "Infobip d.o.o." },
  };

  const job = normalizeJob(j, null, "Acme");
  assert.equal(job.title, "Senior DevOps Engineer (m/ž)");
  assert.equal(job.company, "Infobip d.o.o.");
  assert.equal(job.location, "Zagreb");
  assert.equal(job.url, "https://mojposao.hr/posao/abc-123-uuid/senior-devops-engineer-m-z");
  assert.ok(Number.isFinite(job.postedAt));
});

test("mojposao: returns empty array on empty items", async () => {
  const ctx = {
    fetchJson: async () => ({ items: [] }),
  };
  const jobs = await mojposao.fetch({ name: "MojPosao" }, ctx);
  assert.deepEqual(jobs, []);
});
