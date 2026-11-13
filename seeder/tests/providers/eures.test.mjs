import test from "node:test";
import assert from "node:assert/strict";
import eures, { normalizeJob } from "../../sources/providers/eures.mjs";

test("eures: normalizeJob maps vacancy item to Job", () => {
  const jv = {
    id: "EURES-999",
    title: "Cloud Architect",
    creationDate: 1762800000000,
    employer: { name: "EuroCorp B.V." },
    locationMap: { NL: ["NL01"] },
  };

  const job = normalizeJob(jv, "EU Employer");
  assert.equal(job.title, "Cloud Architect");
  assert.equal(job.company, "EuroCorp B.V.");
  assert.equal(job.location, "NL");
  assert.equal(job.url, "https://europa.eu/eures/portal/jv-se/jv-details/EURES-999?lang=en");
  assert.equal(job.postedAt, 1762800000000);
});

test("eures: returns empty array on empty jvs envelope", async () => {
  const ctx = {
    fetchJson: async () => ({ jvs: [] }),
  };
  const jobs = await eures.fetch({ name: "EURES" }, ctx);
  assert.deepEqual(jobs, []);
});
