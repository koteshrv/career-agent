import test from "node:test";
import assert from "node:assert/strict";
import jobtech, { normalizeJob } from "../../sources/providers/jobtech.mjs";

test("jobtech: normalizeJob maps Swedish JobStream item to Job", () => {
  const item = {
    id: "31591758",
    headline: "Systemutvecklare Python / Go",
    publication_date: "2026-11-13T08:30:00",
    employer: { workplace: "Spotify AB", name: "Spotify Sweden AB" },
    workplace_address: { municipality: "Stockholm", region: "Stockholms län" },
    webpage_url: "https://arbetsformedlingen.se/platsbanken/annonser/31591758",
  };

  const job = normalizeJob(item, "Sverige");
  assert.equal(job.title, "Systemutvecklare Python / Go");
  assert.equal(job.company, "Spotify AB");
  assert.equal(job.location, "Stockholm, Stockholms län, Sweden");
  assert.equal(job.url, "https://arbetsformedlingen.se/platsbanken/annonser/31591758");
  assert.ok(Number.isFinite(job.postedAt));
});

test("jobtech: drops removed items", () => {
  const item = { id: "999", headline: "Old Job", removed: true };
  assert.equal(normalizeJob(item, "Acme"), null);
});
