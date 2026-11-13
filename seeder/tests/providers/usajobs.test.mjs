import test from "node:test";
import assert from "node:assert/strict";
import usajobs, { normalizeJob } from "../../sources/providers/usajobs.mjs";

test("usajobs: normalizeJob maps federal descriptor to Job", () => {
  const item = {
    MatchedObjectId: "12345",
    MatchedObjectDescriptor: {
      PositionTitle: "IT Specialist (INFOSEC)",
      PositionURI: "https://www.usajobs.gov:443/job/12345",
      OrganizationName: "Department of the Navy",
      PositionLocation: [{ LocationName: "San Diego, California" }],
      PositionStartDate: "2026-11-10T00:00:00.0000",
    },
  };

  const job = normalizeJob(item, "Acme");
  assert.equal(job.title, "IT Specialist (INFOSEC)");
  assert.equal(job.company, "Department of the Navy");
  assert.equal(job.location, "San Diego, California");
  assert.equal(job.url, "https://www.usajobs.gov/job/12345");
  assert.ok(Number.isFinite(job.postedAt));
});

test("usajobs: skips when API key missing without throwing", async () => {
  const oldKey = process.env.USAJOBS_API_KEY;
  delete process.env.USAJOBS_API_KEY;
  try {
    const jobs = await usajobs.fetch({ name: "USAJOBS" }, {});
    assert.deepEqual(jobs, []);
  } finally {
    if (oldKey) process.env.USAJOBS_API_KEY = oldKey;
  }
});
