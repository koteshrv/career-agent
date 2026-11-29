import { describe, expect, it } from "vitest";
import { attachSignals, listingSignals } from "../src/saas/listing-signals";

describe("listingSignals pure unit tests", () => {
  const baseNow = new Date("2026-11-09T12:00:00.000Z");
  const DAY_MS = 24 * 60 * 60 * 1000;

  describe("signal: old", () => {
    it("fires when posted strictly more than 60 days ago", () => {
      // 60 days + 1 millisecond
      const postedAt = new Date(baseNow.getTime() - (60 * DAY_MS + 1));
      const signals = listingSignals({ posted_at: postedAt.toISOString(), status: "active" }, baseNow);
      expect(signals).toEqual([{ code: "old", text: "Posted over 60 days ago" }]);
    });

    it("fires when 90 days ago", () => {
      const postedAt = new Date(baseNow.getTime() - 90 * DAY_MS);
      const signals = listingSignals({ posted_at: postedAt.toISOString(), status: "active" }, baseNow);
      expect(signals.some((s) => s.code === "old")).toBe(true);
    });

    it("does NOT fire at exact 60-day boundary", () => {
      // Exactly 60 days
      const postedAt = new Date(baseNow.getTime() - 60 * DAY_MS);
      const signals = listingSignals({ posted_at: postedAt.toISOString(), status: "active" }, baseNow);
      expect(signals.some((s) => s.code === "old")).toBe(false);
    });

    it("does NOT fire when 59 days ago", () => {
      const postedAt = new Date(baseNow.getTime() - 59 * DAY_MS);
      const signals = listingSignals({ posted_at: postedAt.toISOString(), status: "active" }, baseNow);
      expect(signals.some((s) => s.code === "old")).toBe(false);
    });

    it("does NOT fire for fresh posting today or in future", () => {
      const today = listingSignals({ posted_at: baseNow.toISOString(), status: "active" }, baseNow);
      expect(today).toEqual([]);

      const future = listingSignals(
        { posted_at: new Date(baseNow.getTime() + 5 * DAY_MS).toISOString(), status: "active" },
        baseNow
      );
      expect(future).toEqual([]);
    });

    it("falls back to first_seen_at or created_at if posted_at is missing", () => {
      const oldDate = new Date(baseNow.getTime() - 75 * DAY_MS);
      const viaFirstSeen = listingSignals({ first_seen_at: oldDate, status: "active" }, baseNow);
      expect(viaFirstSeen).toEqual([{ code: "old", text: "Posted over 60 days ago" }]);

      const viaCreated = listingSignals({ created_at: oldDate.getTime(), status: "active" }, baseNow);
      expect(viaCreated).toEqual([{ code: "old", text: "Posted over 60 days ago" }]);
    });

    it("does NOT fire if date is invalid or missing", () => {
      expect(listingSignals({ posted_at: "invalid-date", status: "active" }, baseNow)).toEqual([]);
      expect(listingSignals({ status: "active" }, baseNow)).toEqual([]);
    });

    it("does NOT fire for old postings that are closed or expired", () => {
      const oldDate = new Date(baseNow.getTime() - 90 * DAY_MS);
      const expiredJob = listingSignals({ posted_at: oldDate, status: "expired" }, baseNow);
      expect(expiredJob.some((s) => s.code === "old")).toBe(false);
      expect(expiredJob.some((s) => s.code === "closed")).toBe(true);

      const closedJob = listingSignals({ posted_at: oldDate, status: "closed" }, baseNow);
      expect(closedJob.some((s) => s.code === "old")).toBe(false);
      expect(closedJob.some((s) => s.code === "closed")).toBe(true);
    });
  });

  describe("signal: wide_pay_range", () => {
    it("fires when max > 3 * min", () => {
      // 100k to 300,001 (strictly > 3x)
      const signals = listingSignals({ salary_min: 100000, salary_max: 300001 });
      expect(signals).toEqual([{ code: "wide_pay_range", text: "Wide salary range (>3x spread)" }]);
    });

    it("fires with 4x spread", () => {
      const signals = listingSignals({
        structured_metadata: { salary_min: 50000, salary_max: 200000 },
      });
      expect(signals).toEqual([{ code: "wide_pay_range", text: "Wide salary range (>3x spread)" }]);
    });

    it("does NOT fire at exact 3x boundary", () => {
      const signals = listingSignals({ salary_min: 100000, salary_max: 300000 });
      expect(signals.some((s) => s.code === "wide_pay_range")).toBe(false);
    });

    it("does NOT fire when spread < 3x", () => {
      const signals = listingSignals({ salary_min: 100000, salary_max: 250000 });
      expect(signals.some((s) => s.code === "wide_pay_range")).toBe(false);
    });

    it("works with meta alias and string numeric inputs", () => {
      const signals = listingSignals({
        meta: { salary_min: "100000", salary_max: "350000" },
      });
      expect(signals).toEqual([{ code: "wide_pay_range", text: "Wide salary range (>3x spread)" }]);
    });

    it("does NOT fire when min is zero, negative, or invalid", () => {
      expect(listingSignals({ salary_min: 0, salary_max: 100000 })).toEqual([]);
      expect(listingSignals({ salary_min: -100, salary_max: 100000 })).toEqual([]);
      expect(listingSignals({ salary_min: "none", salary_max: 100000 })).toEqual([]);
      expect(listingSignals({ salary_min: 100000, salary_max: null })).toEqual([]);
    });

    it("does NOT fire when max <= min", () => {
      expect(listingSignals({ salary_min: 100000, salary_max: 80000 })).toEqual([]);
      expect(listingSignals({ salary_min: 100000, salary_max: 100000 })).toEqual([]);
    });
  });

  describe("signal: closed", () => {
    it("fires when status is expired", () => {
      const signals = listingSignals({ status: "expired" });
      expect(signals).toEqual([{ code: "closed", text: "Listing is closed" }]);
    });

    it("fires when status is closed", () => {
      const signals = listingSignals({ status: "closed" });
      expect(signals).toEqual([{ code: "closed", text: "Listing is closed" }]);
    });

    it("fires when status is archived", () => {
      const signals = listingSignals({ status: "archived" });
      expect(signals).toEqual([{ code: "closed", text: "Listing is closed" }]);
    });

    it("fires when is_expired is true", () => {
      expect(listingSignals({ is_expired: true })).toEqual([{ code: "closed", text: "Listing is closed" }]);
      expect(listingSignals({ structured_metadata: { is_expired: true } })).toEqual([
        { code: "closed", text: "Listing is closed" },
      ]);
      expect(listingSignals({ meta: { is_expired: true } })).toEqual([
        { code: "closed", text: "Listing is closed" },
      ]);
    });

    it("fires when hidden_reason is board_down", () => {
      const signals = listingSignals({ hidden_reason: "board_down" });
      expect(signals).toEqual([{ code: "closed", text: "Listing is closed" }]);
    });

    it("does NOT fire for normal active listing", () => {
      expect(listingSignals({ status: "active" })).toEqual([]);
      expect(listingSignals({})).toEqual([]);
    });
  });

  describe("signal: reposted", () => {
    it("fires when repost_count or dup_count is >= 3", () => {
      expect(listingSignals({ repost_count: 3 })).toEqual([{ code: "reposted", text: "Reposted 3+ times" }]);
      expect(listingSignals({ dup_count: 5 })).toEqual([{ code: "reposted", text: "Reposted 3+ times" }]);
      expect(listingSignals({ structured_metadata: { dup_count: 4 } })).toEqual([
        { code: "reposted", text: "Reposted 3+ times" },
      ]);
    });

    it("does NOT fire at count 2 boundary or lower", () => {
      expect(listingSignals({ repost_count: 2 })).toEqual([]);
      expect(listingSignals({ dup_count: 1 })).toEqual([]);
      expect(listingSignals({ repost_count: 0 })).toEqual([]);
    });

    it("does NOT fire when repost count is absent", () => {
      expect(listingSignals({ company: "Acme", title: "Engineer" })).toEqual([]);
    });
  });

  describe("combinations & edge cases", () => {
    it("fires multiple signals for active old job with wide pay range", () => {
      const postedAt = new Date(baseNow.getTime() - 70 * DAY_MS);
      const signals = listingSignals(
        {
          status: "active",
          posted_at: postedAt,
          salary_min: 50000,
          salary_max: 250000,
          repost_count: 3,
        },
        baseNow
      );
      expect(signals).toEqual([
        { code: "old", text: "Posted over 60 days ago" },
        { code: "wide_pay_range", text: "Wide salary range (>3x spread)" },
        { code: "reposted", text: "Reposted 3+ times" },
      ]);
    });

    it("handles null / undefined / empty input safely", () => {
      expect(listingSignals(null)).toEqual([]);
      expect(listingSignals(undefined)).toEqual([]);
      expect(listingSignals({})).toEqual([]);
    });
  });

  describe("attachSignals helper", () => {
    it("attaches signals when present", () => {
      const postedAt = new Date(baseNow.getTime() - 80 * DAY_MS);
      const job = { id: "123", title: "Dev", posted_at: postedAt };
      const result = attachSignals(job, baseNow);
      expect(result).toHaveProperty("signals");
      expect(result.signals).toEqual([{ code: "old", text: "Posted over 60 days ago" }]);
    });

    it("omits signals property completely when empty", () => {
      const job = { id: "123", title: "Dev", posted_at: baseNow };
      const result = attachSignals(job, baseNow);
      expect(result).not.toHaveProperty("signals");
      expect(Object.keys(result)).toEqual(["id", "title", "posted_at"]);
    });

    it("removes empty signals property if it previously existed", () => {
      const job = { id: "123", title: "Dev", posted_at: baseNow, signals: [] };
      const result = attachSignals(job, baseNow);
      expect(result).not.toHaveProperty("signals");
    });
  });
});
