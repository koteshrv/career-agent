export interface IllustrationJob {
  id: string;
  title: string;
  company: string;
  score: number;
  initialIdx: number; // Position in standard vector search feed (0..9)
  sortedIdx: number;  // Position in full match ranking (0..9)
  type: 'ai' | 'estimated';
  verdict?: string;
  note?: string;
}

export const ILLUSTRATION_JOBS: IllustrationJob[] = [
  // Slice 1: Standard search nearest ~1,000 vector neighbors (initialIdx 0..3)
  { id: 'j1', title: 'Senior Backend Engineer', company: 'Atlassian', score: 82, initialIdx: 0, sortedIdx: 4, type: 'estimated' },
  { id: 'j2', title: 'Full Stack Engineer', company: 'Uber', score: 76, initialIdx: 1, sortedIdx: 5, type: 'estimated' },
  { id: 'j3', title: 'Software Engineer III', company: 'Razorpay', score: 84, initialIdx: 2, sortedIdx: 3, type: 'estimated' },
  { id: 'j4', title: 'Platform SDE', company: 'Flipkart', score: 71, initialIdx: 3, sortedIdx: 6, type: 'estimated' },

  // Slice 2: Deeper pool (initialIdx 4..9), with high matches outside the 1,000 limit
  { id: 'j5', title: 'Backend Developer', company: 'Enterprise Corp', score: 64, initialIdx: 4, sortedIdx: 7, type: 'estimated' },
  { id: 'j6', title: 'Principal Platform Architect', company: 'Stripe', score: 95, initialIdx: 5, sortedIdx: 0, type: 'estimated', note: 'Outside closest 1k (#2,410)' },
  { id: 'j7', title: 'Infrastructure SDE', company: 'CloudScale', score: 58, initialIdx: 6, sortedIdx: 8, type: 'estimated' },
  { id: 'j8', title: 'Staff Systems Engineer', company: 'Google', score: 92, initialIdx: 7, sortedIdx: 1, type: 'ai', verdict: 'Strong fit', note: 'Outside closest 1k (#1,820)' },
  { id: 'j9', title: 'Lead Distributed Systems', company: 'Swiggy', score: 88, initialIdx: 8, sortedIdx: 2, type: 'estimated', note: 'Outside closest 1k (#3,150)' },
  { id: 'j10', title: 'Systems Developer', company: 'DataFlow', score: 52, initialIdx: 9, sortedIdx: 9, type: 'estimated' },
];
