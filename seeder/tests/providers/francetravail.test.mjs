import test from "node:test";
import assert from "node:assert/strict";
import francetravail, { normalizeJob } from "../../sources/providers/francetravail.mjs";

test("francetravail: normalizeJob maps offer to Job", () => {
  const o = {
    id: "185XYZ",
    intitule: "Développeur Full Stack",
    entreprise: { nom: "SNCF Connect" },
    lieuTravail: { libelle: "75 - Paris" },
    dateCreation: "2026-11-12T10:00:00Z",
    origineOffre: { urlOrigine: "https://candidat.francetravail.fr/offres/recherche/detail/185XYZ" },
  };

  const job = normalizeJob(o, "Acme");
  assert.equal(job.title, "Développeur Full Stack");
  assert.equal(job.company, "SNCF Connect");
  assert.equal(job.location, "75 - Paris");
  assert.equal(job.url, "https://candidat.francetravail.fr/offres/recherche/detail/185XYZ");
  assert.ok(Number.isFinite(job.postedAt));
});

test("francetravail: returns empty array when credentials missing", async () => {
  const oldId = process.env.FRANCETRAVAIL_CLIENT_ID;
  delete process.env.FRANCETRAVAIL_CLIENT_ID;
  try {
    const jobs = await francetravail.fetch({ name: "France Travail" }, {});
    assert.deepEqual(jobs, []);
  } finally {
    if (oldId) process.env.FRANCETRAVAIL_CLIENT_ID = oldId;
  }
});
