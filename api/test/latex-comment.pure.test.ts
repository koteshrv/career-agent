import { describe, expect, it } from 'vitest';
import { latexProblem } from '../src/saas/latex';

describe('latexProblem package names', () => {
  const doc = (pkg: string) => `\\documentclass{article}\n\\usepackage{${pkg}}\n\\begin{document}x\\end{document}`;
  it('rejects a comment or newline inside the braces', () => {
    expect(latexProblem(doc('shell%\nesc'))).toMatch(/not allowed/);
  });
  it('still accepts a normal package', () => {
    expect(latexProblem(doc('geometry'))).toBeNull();
  });
});
