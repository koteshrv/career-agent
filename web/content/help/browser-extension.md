---
title: "The browser extension: install, autofill and what it never does"
description: How to install the CareerAgent extension in Chrome, which application forms it fills, how it saves jobs from LinkedIn and Naukri, and the things it will never do for you.
date: 2026-10-18
order: 5
---

The CareerAgent extension fills job application forms from your profile, saves jobs you find elsewhere, and keeps your profile and pipeline in step with this website. It is free and [open source](https://github.com/koteshrv/career-agent-extension).

## Installing it

The extension works in **Google Chrome**. A Chrome Web Store listing is coming soon; until then, install it from GitHub:

1. Download the latest zip file from the [releases page](https://github.com/koteshrv/career-agent-extension/releases/latest) and extract it to a folder you will keep.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the extracted folder.
4. Come back to CareerAgent. The header should say **Extension connected**. If it does not, open [Settings](/settings) and press **Check connection**.

## Filling application forms

Open a job application and the extension fills what it can from your profile: name, email, phone, location, LinkedIn, GitHub and portfolio links, current and expected CTC, notice period, experience, and work authorisation. It also attaches the PDF resume you marked for uploads, and reuses answers you gave to the same questions on earlier applications.

- **Filled automatically** on Greenhouse, Lever, Ashby and Workday application pages.
- **On other career sites**, including many Indian employers' sites, open the extension and press fill, or use the shortcut **Alt+Shift+F**.

Always read the form before you submit. Fields matched with AI help are marked for you to check.

A few things it deliberately leaves to you:

- **Work authorisation and sponsorship** questions stay empty until you set your status yourself.
- **Consent boxes** are never ticked for you.
- **Equal-opportunity questions** (gender, disability and similar) are only answered with the choice you saved yourself, never guessed.

## What it never does

- **It never submits an application.** It never presses Submit or Apply. You review the form and you submit it.
- **It never signs in for you.** It skips password fields and never logs in to LinkedIn, Naukri or any employer site.
- **It never browses on your behalf.** Nothing is clicked, scrolled, paged or fetched in the background on job sites, and it does not automate your logged-in sessions.

## Saving jobs from LinkedIn and Naukri

On a LinkedIn or Naukri job page, the extension adds a **Save to CareerAgent** button. It saves the job to your pipeline as Saved. On other job pages, such as Indeed, open the extension and use **Save to pipeline** when it recognises a job.

When an employer's site confirms that your application went through, the extension adds the job to your pipeline as Applied, with a follow-up reminder. You can turn this off in the extension's settings.

## AI help in forms

Connecting the extension to your CareerAgent account is coming soon. Once connected, it can ask the AI which profile field an unusual question wants, and draft an answer to an open question for you to edit. Only the form's question labels and options are sent to work out which field is which, never your profile values. Answering a question uses one of your monthly [AI answers](/help/ai-credits); working out an unusual field uses one only when the AI has to be asked, and the usual fields never do. Without a connection, autofill still works from your profile, without AI.

## What it stores

Your profile, pipeline, resumes and saved answers are stored inside the extension on your computer. It does not send your pipeline to our servers. An optional setting to share anonymous statistics with the community index is off unless you turn it on.
