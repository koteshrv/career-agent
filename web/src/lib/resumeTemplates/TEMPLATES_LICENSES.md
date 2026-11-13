# Resume template licenses

Every `.tex` here is single column, selectable text (glyphtounicode), loads only packages the API's `latexProblem()`
accepts (checked), and compiles with the API's TeX Live image (see AGENTS.md). Content is sample text.

| File | Name | Source | License | Author |
|---|---|---|---|---|
| `jake.tex` | Jake's resume | https://github.com/jakegut/resume (LICENSE verified: MIT, 2020) | MIT | Jake Gutierrez, based on https://github.com/sb2nov/resume (MIT) by Sourabh Bajaj. Body replaced with sample text, preamble unchanged. Attribution is in the file header. |
| `plain.tex` | Plain | written for CareerAgent | MIT | CareerAgent |
| `classic.tex` | Classic serif | written for CareerAgent | MIT | CareerAgent |

## Considered and not shipped
- moderncv (LPPL 1.3c, redistributable): uses `\cventry`, not `\item`, so tailoring finds no bullets.
- AltaCV: no LICENSE file in the repository (only an LPPL mention in the class file), two columns, needs fontawesome and tikz.
- Awesome-CV (needs XeLaTeX and bundled fonts) and Deedy-Resume (XeLaTeX, two columns): the API compiles with pdflatex only.
