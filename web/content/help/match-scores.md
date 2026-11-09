---
title: How match scores work
description: The difference between deterministic match estimates, Rank everything, and AI reviews.
date: 2026-10-19
updated: 2026-11-09
order: 3
---

CareerAgent uses two distinct matching systems: fast, deterministic match estimates across the index, and in-depth AI reviews for individual postings.

## Match estimates

Every job in your search results receives an instant match estimate. This is a deterministic calculation, not an LLM reading each job description.

The estimate uses five weighted signals:

- **Skills match (50%):** Compares required and preferred skills against your profile.
- **Target title match (30%):** Matches your target job titles with the posting's title.
- **Experience level (20%):** Compares your years of experience with what the job asks for.
- **Similarity bonus:** A small adjustment based on profile embeddings.
- **Seniority penalty:** A deduction if the role's seniority is noticeably higher or lower than yours.

## Default feed vs. Rank everything

The default feed retrieves the closest ~1,000 jobs by search. For everyday searching, this gives an instant, relevant list.

**Rank everything (Plus and Pro)** evaluates every job that passes your filters (often 100,000 to 300,000 roles from our index of about 375,000 live jobs) with the same deterministic formula, and brings the best matches to the top.

- **It is not an LLM read of each job:** It uses the deterministic formula above, run across all surviving jobs in parallel.
- **Build times:** Takes from under a minute to several minutes depending on how many postings pass your filters.
- **Keep browsing:** The build runs on the server; you can continue browsing or search while it processes.
- **Limits:** Up to 3 builds per day.
- **Saved results:** Your ranked list is kept ready for about an hour.

### In our test on sample profiles

In our own test on three sample profiles, the default view's top 50 averaged ~84 and ~94 on two broad profiles versus ~99.6 and 100 for the full ranking. Because the default feed only searches the nearest 1,000 vector neighbors, broad queries can miss postings that match all your criteria. Rank everything scores the entire filtered set.

See our [methodology](/methodology) page for a detailed breakdown of the math and pipeline.

## AI review (credits)

AI review is separate from estimate ranking. When you want a deeper look at a specific role, an LLM reads the complete job posting text against your profile and resume.

An AI review costs **1 credit** and gives:

- a **score from 0 to 100**;
- a verdict: **Apply**, **Maybe** or **Skip**;
- a breakdown of what **you bring** and what **they also want**.

You can run an AI review on one job from the job page (**Evaluate**), or score several postings at once from the toolbar. Scores you ask for are saved to your account.

A score is an opinion, not a guarantee. It can miss nuances a human recruiter would notice, so always read the posting before you apply.

## How For you picks jobs

For you shows postings that match the target roles in your profile defaults, leaves out titles with words you excluded, and puts jobs in your preferred cities first. You can also pin any posting to For you with **Add to For you**.

## Match alerts

New match alerts can send a push notification to your phone or browser: see [Install and notifications](/help/install-and-notifications).
