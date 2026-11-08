import { describe, expect, it, vi } from "vitest";

vi.mock("../src/redis", () => ({
  redis: {
    on: vi.fn(),
    get: vi.fn().mockResolvedValue(null),
    set: vi.fn().mockResolvedValue("OK"),
    del: vi.fn().mockResolvedValue(1),
    incr: vi.fn().mockResolvedValue(1),
    zremrangebyscore: vi.fn().mockResolvedValue(0),
    zcard: vi.fn().mockResolvedValue(0),
    zadd: vi.fn().mockResolvedValue(1),
    expire: vi.fn().mockResolvedValue(1),
    pipeline: vi.fn().mockReturnValue({ get: vi.fn().mockReturnThis(), ttl: vi.fn().mockReturnThis(), exec: vi.fn().mockResolvedValue(null) }),
  },
}));

import { exactRankKey, exactSnapKey, EXACT_SNAP_DEPTH, compareCandidates, type CandidateRankItem } from "../src/saas/matching";
import { normalizeProfile, type Profile } from "../src/saas/profile";
import { matchScore } from "../src/saas/matchscore";
import { diversify } from "../src/saas/diversify";

describe("exact ranking snapshot and keys", () => {
  const baseProfile: Profile = {
    skills: ["Rust", "Postgres", "TypeScript"],
    target_roles: ["Backend Engineer"],
    locations: ["Remote"],
    excludes: [],
    min_score: 60,
    digest_enabled: false,
    digest_frequency: "weekly",
  };

  it("generates distinct exact rank keys for different filters", () => {
    const k1 = exactRankKey(baseProfile, {});
    const k2 = exactRankKey(baseProfile, { country: "IN" });
    const k3 = exactRankKey(baseProfile, { workplace_type: "remote" });

    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
    expect(k2).not.toBe(k3);
  });

  it("generates distinct exact rank keys when profile changes", () => {
    const pModified: Profile = {
      ...baseProfile,
      skills: ["Rust", "Postgres", "TypeScript", "Go"],
    };
    const k1 = exactRankKey(baseProfile, {});
    const k2 = exactRankKey(pModified, {});
    expect(k1).not.toBe(k2);
  });

  it("invalidates snapKey when candidate version counter is incremented", () => {
    const keyV0 = exactSnapKey("user-123", "0", baseProfile, {});
    const keyV1 = exactSnapKey("user-123", "1", baseProfile, {});
    expect(keyV0).not.toBe(keyV1);
    expect(keyV0).toContain("exact:snap:user-123:0:");
    expect(keyV1).toContain("exact:snap:user-123:1:");
  });

  it("invalidates snapKey when jobsChangedMarker changes (~1 h freshness window)", () => {
    const marker1 = "2026-11-08T19";
    const marker2 = "2026-11-08T20";
    const k1 = exactRankKey(baseProfile, {}, marker1);
    const k2 = exactRankKey(baseProfile, {}, marker2);
    expect(k1).not.toBe(k2);

    const s1 = exactSnapKey("user-123", "0", baseProfile, {}, marker1);
    const s2 = exactSnapKey("user-123", "0", baseProfile, {}, marker2);
    expect(s1).not.toBe(s2);
    expect(s1).toContain("2026-11-08T19");
    expect(s2).toContain("2026-11-08T20");
  });

  it("orders candidates strictly deterministically with compareCandidates", () => {
    const c1: CandidateRankItem = { id: "a", gk: "g1", company: "Co1", similarity: 0.8, match: 80, score: null, shownScore: 80, posted_at: 1000 };
    const c2: CandidateRankItem = { id: "b", gk: "g2", company: "Co2", similarity: 0.8, match: 70, score: null, shownScore: 70, posted_at: 1000 };
    const c3: CandidateRankItem = { id: "c", gk: "g3", company: "Co3", similarity: 0.9, match: 80, score: null, shownScore: 80, posted_at: 1000 };
    const c4: CandidateRankItem = { id: "d", gk: "g4", company: "Co4", similarity: 0.8, match: 80, score: null, shownScore: 80, posted_at: 2000 };
    const c5: CandidateRankItem = { id: "e", gk: "g5", company: "Co5", similarity: 0.8, match: 80, score: null, shownScore: 80, posted_at: 1000 };

    // Higher shownScore comes first
    expect(compareCandidates(c1, c2)).toBeLessThan(0);
    expect(compareCandidates(c2, c1)).toBeGreaterThan(0);

    // Same shownScore, higher similarity comes first
    expect(compareCandidates(c3, c1)).toBeLessThan(0);

    // Same shownScore and similarity, newer posted_at comes first
    expect(compareCandidates(c4, c1)).toBeLessThan(0);

    // Same shownScore, similarity, posted_at: tie-breaker is lexical id
    expect(compareCandidates(c1, c5)).toBeLessThan(0); // "a" < "e"
  });

  it("bounded streaming with bestByGroup and periodic trim achieves 100% equality vs in-memory reference", () => {
    const totalJobs = 5000;
    const profile = normalizeProfile({
      ...baseProfile,
      total_yoe: 4,
    });

    const dataset = Array.from({ length: totalJobs }, (_, i) => {
      const skills = i % 2 === 0 ? ["Rust", "Postgres"] : i % 3 === 0 ? ["TypeScript"] : ["Java"];
      const title = i % 4 === 0 ? "Backend Engineer" : "Staff Systems Engineer";
      const similarity = 0.5 + (i % 500) / 1000;
      return {
        id: `job-${String(i).padStart(5, "0")}`,
        company: `Company-${i % 100}`,
        gk: `group-${i % 2500}`,
        title,
        skills,
        yoe_min: 2,
        yoe_max: 6,
        seniority: "mid",
        similarity,
        posted_at: 100000 + (i % 1000),
      };
    });

    // 1. Reference: Full in-memory sort then dedupe by group then filter above min then diversify
    const scored = dataset.map((j) => {
      const res = matchScore(profile, { title: j.title, skills: j.skills, yoe_min: j.yoe_min, yoe_max: j.yoe_max, seniority: j.seniority }, j.similarity);
      return {
        id: j.id,
        gk: j.gk,
        company: j.company,
        match: res.match,
        similarity: j.similarity,
        score: null,
        shownScore: res.match,
        posted_at: j.posted_at,
      };
    });

    scored.sort(compareCandidates);
    const seenGroups = new Set<string>();
    const deduped = scored.filter((c) => !seenGroups.has(c.gk) && seenGroups.add(c.gk));
    const aboveMin = deduped.filter((c) => c.shownScore >= 60);
    const referenceRanked = diversify(aboveMin, EXACT_SNAP_DEPTH, 5);
    const referenceIds = referenceRanked.map((c) => c.id);

    // 2. Streaming simulation: 500 rows per batch, immediate above-min filter, bestByGroup map, and periodic trim
    const bestByGroup = new Map<string, CandidateRankItem>();
    const batchSize = 500;
    for (let b = 0; b < dataset.length; b += batchSize) {
      const batch = dataset.slice(b, b + batchSize);
      for (const j of batch) {
        const res = matchScore(profile, { title: j.title, skills: j.skills, yoe_min: j.yoe_min, yoe_max: j.yoe_max, seniority: j.seniority }, j.similarity);
        if (res.match < 60) continue;
        const cand: CandidateRankItem = {
          id: j.id,
          gk: j.gk,
          company: j.company,
          similarity: j.similarity,
          match: res.match,
          score: null,
          shownScore: res.match,
          posted_at: j.posted_at,
        };
        const existing = bestByGroup.get(cand.gk);
        if (!existing || compareCandidates(cand, existing) < 0) {
          bestByGroup.set(cand.gk, cand);
        }
      }

      // If buffer grows too large, trim keeping top candidates with diversify headroom
      if (bestByGroup.size > 2000) {
        const sorted = Array.from(bestByGroup.values()).sort(compareCandidates);
        const trimmed = diversify(sorted, EXACT_SNAP_DEPTH + 1000, 10);
        bestByGroup.clear();
        for (const c of trimmed) bestByGroup.set(c.gk, c);
      }
    }

    const streamed = Array.from(bestByGroup.values());
    streamed.sort(compareCandidates);
    const streamRanked = diversify(streamed, EXACT_SNAP_DEPTH, 5);
    const streamIds = streamRanked.map((c) => c.id);

    // 3. Verify exact 100% equality
    expect(streamIds.length).toBe(referenceIds.length);
    expect(streamIds).toEqual(referenceIds);

    const exactTop200 = referenceIds.slice(0, 200);
    const exactTop1000 = referenceIds.slice(0, 1000);
    const streamTop200 = streamIds.slice(0, 200);
    const streamTop1000 = streamIds.slice(0, 1000);

    expect(streamTop200).toEqual(exactTop200);
    expect(streamTop1000).toEqual(exactTop1000);
  });
});
