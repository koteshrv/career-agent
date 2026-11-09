---
title: "Your pipeline: tracking applications and follow-ups"
description: How the application tracker works, how it is kept in your account so it is the same on every device, and how to download a copy.
date: 2026-10-19
order: 6
---

The [Pipeline](/pipeline) keeps every job you are pursuing in one place, from saved to offer.

## Adding jobs

- Press **I applied** on any posting in CareerAgent. It goes into your pipeline as Applied, with a follow-up reminder three days later.
- With the [browser extension](/help/browser-extension), save jobs from LinkedIn, Naukri and other sites, and have applications added automatically when an employer confirms you applied.

Each job moves through **Saved**, **Applied**, **Interviewing**, **Offer** and **Archived**. The pipeline has three views: **Board**, **Follow-ups** and **Stats**.

## Follow-up reminders

Applied and Interviewing jobs get a follow-up date. The Follow-ups view groups them into overdue, due soon and upcoming, and a small number on the Pipeline tab shows how many need attention. You can mark one as followed up, snooze it for 3 or 7 days, or copy a ready-written follow-up email.

Reminders show inside CareerAgent and the extension only. We do not send follow-up reminders by email or notification.

## Where your pipeline is stored

Your pipeline is kept **in your CareerAgent account**, so you need to [sign in](/signin) to use it. That means:

- it is the same on every computer, phone and browser you sign in on, and a change on one shows on the others when you return to them;
- your notes and contact details are encrypted on our servers, and we never sell any of it;
- clearing your browser's site data does not touch it;
- deleting your account deletes it.

If you used the pipeline before it moved into accounts, the first time you sign in CareerAgent moves what this browser held into your account and then deletes it from the browser. Where your account already has a posting, your account's version is kept.

The [browser extension](/help/browser-extension) still keeps its own copy for now. Jobs you save with it go into your account the next time you open CareerAgent in the same browser, and changes made on the site go back to the extension. You can also press **Sync now** in [Settings](/settings).

## Importing and exporting your pipeline

You can export or import your applications at any time from the Pipeline page.

### Logging replies

Press the reply icon on a card to log a response by hand: interview invite, online assessment, rejection, offer or other, with a date and optional notes. Nothing is sent anywhere and no credits are used. The latest reply shows under the card and every reply is kept in a log inside the dialog.

Logging moves the stage forward only: interview invite or assessment goes to Interviewing, offer to Offer, rejection to Archived, and Other leaves it where it is. A card already in a later stage is never moved back. Replies are included in the JSON export (and restored on JSON import), not in CSV or Excel.

### Exporting

Press **Export** on the [Pipeline](/pipeline) page to download your applications in one of three formats:

- **CSV**: RFC 4180 compliant with a UTF-8 BOM so Excel opens non-ASCII characters correctly, and formula injection neutralised.
- **Excel (.xlsx)**: A native spreadsheet file with formatted headers and columns, generated on demand.
- **JSON**: A full backup containing every field stored for each application, suitable for lossless re-import.

Columns include company, job title, stage, applied date, posting URL, location, salary, notes, match score (if evaluated), and last updated date.

### Importing

Press **Import** to bring in applications from a CSV, Excel (.xlsx), or JSON file (up to 5 MB and 2,000 rows at a time).

- **Automatic format detection**: CareerAgent recognizes exports from our own app, Teal, Huntr, Simplify, and generic spreadsheets.
- **Column mapping preview**: Fields are guessed automatically and can be customized before importing.
- **Duplicate prevention**: Rows are deduplicated on normalized company, title, and posting URL against existing applications so existing items are never overwritten.
- **Stage mapping**: Stage names from other tools (such as Wishlist, Phone Screen, or Offer Received) are mapped to CareerAgent's stages.

