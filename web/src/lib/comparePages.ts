/** /compare/<slug> pages. One list drives the route, the static HTML and the sitemap (scripts/build-content.mjs).
 * Competitor facts are limited to what each product's own public site states (checked 13 November 2026); phrase them as
 * "says" or "describes". No prices. Where CareerAgent is weaker, say so. */
export interface ComparePage {
  slug: string;
  name: string;
  /** One sentence on what the other product is, in its own terms. */
  what: string;
  source: { label: string; href: string };
  /** What the other product does well, from its own site. */
  theirs: string[];
  /** What CareerAgent does differently. */
  ours: string[];
  /** Where CareerAgent is weaker. */
  weaker: string[];
  /** Who might prefer which. */
  choose: { them: string; us: string };
}

export const COMPARE_CHECKED = '13 November 2026';

export const COMPARE_PAGES: ComparePage[] = [
  {
    slug: 'teal',
    name: 'Teal',
    what: 'Teal describes itself as a job search platform: a resume builder, a job tracker and a Chrome extension that saves listings into the tracker.',
    source: { label: 'tealhq.com', href: 'https://www.tealhq.com/' },
    theirs: [
      'Teal says its extension saves listings from more than 40 job boards into the tracker in one click.',
      'The tracker groups jobs by stage, and Teal says contacts can be saved from LinkedIn and each job can carry a follow-up date.',
      'Teal offers a resume builder with a free tier, and a paid tier that shows more keyword matches per job.',
      'It has been around longer and publishes a large library of job search guides.',
    ],
    ours: [
      'CareerAgent is the search itself: it collects open jobs from employers’ own career sites, so the list is not built from what you saved from other boards.',
      'Each job gets a score against your resume that shows the skills you bring and the ones the job still wants.',
      'The extension fills application forms from your profile and stops before Submit. Teal says its extension does not fill applications.',
    ],
    weaker: [
      'CareerAgent is in beta. Teal has a longer track record and more users.',
      'Our index covers jobs posted on company career sites and the hiring systems they use. A job that exists only on a job board may not be here, and Teal’s extension can save a job from a board we do not read.',
      'Teal publishes a lot more career-advice content than we do.',
    ],
    choose: {
      them: 'You mostly find jobs on boards and want one place to save them, build a resume and track follow-ups.',
      us: 'You want to search employers’ own postings, see how each one matches your resume, and have forms filled for you to review.',
    },
  },
  {
    slug: 'huntr',
    name: 'Huntr',
    what: 'Huntr describes itself as a job tracker with an AI resume builder, a resume tailoring tool and a Chrome extension for saving jobs and autofilling forms.',
    source: { label: 'huntr.co', href: 'https://huntr.co/' },
    theirs: [
      'Huntr says its Job Clipper saves jobs from thousands of sites in one click, and that its extension autofills application forms.',
      'It has a contact tracker for recruiters and hiring managers and an interview tracker with private notes.',
      'It offers an AI resume builder, a resume checker and AI resume review, and says it can generate cover letters.',
      'Huntr lists products for bootcamps, university career centers and career coaches. We have nothing comparable.',
    ],
    ours: [
      'CareerAgent includes the job search: open roles taken from employers’ own career sites, filtered by country, city, work mode and experience, with no account needed to search.',
      'Scores show matched and missing skills for each job against your resume.',
      'The extension fills forms and stops there. Nothing is submitted in your name without you pressing Submit.',
    ],
    weaker: [
      'CareerAgent is in beta, with a smaller user base than Huntr.',
      'Huntr’s tracker has a longer feature list: a contact tracker, an interview map view and tools for coaches and schools.',
      'Huntr’s clipper saves a job from any site. We index jobs from company career sites, so a job from elsewhere has to be saved through our extension.',
      'We do not serve organizations, coaches or career centers.',
    ],
    choose: {
      them: 'You already have a list of jobs from many places and want a detailed tracker with contacts and interview notes, or you are a coach or a school.',
      us: 'You want the search, the match scores and the form autofill in one place.',
    },
  },
  {
    slug: 'simplify',
    name: 'Simplify',
    what: 'Simplify describes itself as an AI job-search assistant with job matching, resume tailoring, an application autofill extension and a tracker.',
    source: { label: 'simplify.jobs', href: 'https://simplify.jobs/' },
    theirs: [
      'Simplify says its Copilot extension autofills applications on more than 100,000 company career sites.',
      'It says it matches you to roles from millions of openings, and tailors your resume to a job description.',
      'It has hand-curated lists of new-grad roles, internships and startup openings, and says its talent agent can introduce candidates to hiring teams.',
    ],
    ours: [
      'Every posting links to the employer’s own site with when we last saw it, and closed roles leave the feed.',
      'Scores come from a documented formula (see the methodology page), plus an AI review you ask for on a single job.',
      'Salary in LPA, notice period and work authorization are handled the way Indian and global forms ask for them.',
    ],
    weaker: [
      'Simplify’s autofill reach is much larger than ours: we name Greenhouse, Lever, Ashby, Workday, Keka and PeopleStrong, and fill other forms on request.',
      'Simplify has curated early-career lists and recruiter introductions. We have neither.',
      'CareerAgent is in beta and far newer.',
    ],
    choose: {
      them: 'You are early in your career, want curated lists, or apply mostly on sites where its autofill is already proven.',
      us: 'You want to search employers’ postings directly and see why a job does or does not match your resume.',
    },
  },
  {
    slug: 'career-ops',
    name: 'career-ops',
    what: 'career-ops is an MIT-licensed, open-source command-line agent. It runs locally inside AI coding CLIs, so you bring your own AI engine.',
    source: { label: 'github.com', href: 'https://github.com/career-ops-hq/career-ops' },
    theirs: [
      'It is free software under the MIT license, and free to use apart from the cost of your own AI engine.',
      'It scores each job from 1 to 5 with a holistic model assessment, and scans more than 150 sources.',
      'It tailors CVs and drafts answers for Greenhouse, Ashby and Lever applications, and includes a terminal tracker written in Go.',
      'It also ships an experimental local web UI (`npm run ui`, opt-in, running on your machine), and has a waitlist for a hosted web version.',
      'It runs on your machine, so your data stays with you and you can change anything in it.',
    ],
    ours: [
      'CareerAgent is a hosted website and browser extension: nothing to install in a terminal and no AI coding tool needed.',
      'The job index is already collected from employers’ career sites, so searching is instant and needs no account.',
      'The score is a deterministic formula across the whole index, with an AI review as a separate step on a single job.',
      'The code is also open source (AGPL-3.0, extension MIT), so you can run your own copy with Docker and your own AI key.',
    ],
    weaker: [
      'You edit and run career-ops yourself. On the hosted CareerAgent you use it as it is and read how it scores on the methodology page; to change it you run your own copy.',
      'It runs locally. The hosted CareerAgent stores your profile in your account if you sign in; a copy you run yourself keeps it on your machine.',
      'Its scoring, sources and prompts are plain files you edit. In CareerAgent they are code you change in your own copy, not settings.',
      'Its AI cost is whatever your own AI engine charges. CareerAgent’s AI actions use credits.',
      'It is aimed at people comfortable with a terminal. If you are, it may fit you better.',
    ],
    choose: {
      them: 'You are comfortable with a command line and AI coding tools, and you want to own the code and the data.',
      us: 'You want a website, a search you can use today and an extension, without setting anything up.',
    },
  },
];

export const findCompare = (slug: string | undefined) => COMPARE_PAGES.find((p) => p.slug === slug);

export const compareMeta = (p: ComparePage) => ({
  title: `CareerAgent vs ${p.name} | CareerAgent`,
  description: `A plain comparison of CareerAgent and ${p.name}: what each does, how they differ, and where CareerAgent is weaker.`,
});
