/**
 * The Typst sources the resume renderer (src/saas/resume.ts) compiles. Both are static: no user text is ever written
 * into them. Everything variable comes from data.json (`json("data.json")`), so user text is shown as text and is
 * never parsed as Typst markup. Kept apart from resume.ts (no DB/Redis imports) so scripts/template-thumbs.ts can
 * use them on their own.
 *
 * Fonts: the ones Typst embeds (Libertinus Serif, New Computer Modern, DejaVu Sans Mono) plus Liberation Sans/Serif
 * from FONT_PATH (the API image's font-liberation). Nothing else exists there; a missing family falls back silently.
 */

export const TEMPLATES = [
  'classic', 'modern', 'compact', 'india', 'jake', 'harvard', 'executive', 'minimal',
  'awesome', 'moderncv', 'sidebar', 'elegant',
] as const;
export type Template = (typeof TEMPLATES)[number];

/**
 * The first eight looks: one source, every one a single column with standard headings, real text and the contact
 * line as text (ATS-friendly).
 */
export const TEMPLATE = String.raw`#let d = json("data.json")
#let sans = ("Liberation Sans", "DejaVu Sans", "Libertinus Serif")
#let S = (
  classic: (font: "Libertinus Serif", size: 10.5pt, margin: (x: 1.8cm, y: 1.5cm), name: 17pt, align: center, rule: false, upper: true, gap: 0.9em),
  modern: (font: sans, size: 10pt, margin: (x: 2cm, y: 1.6cm), name: 20pt, align: left, rule: true, upper: false, gap: 0.8em),
  compact: (font: "Libertinus Serif", size: 9.5pt, margin: (x: 1.3cm, y: 1.1cm), name: 15pt, align: center, rule: true, upper: true, gap: 0.45em),
  india: (font: sans, size: 10pt, margin: (x: 1.7cm, y: 1.4cm), name: 17pt, align: center, rule: true, upper: true, gap: 0.75em),
  jake: (font: "Libertinus Serif", size: 10.5pt, margin: (x: 1.5cm, y: 1.2cm), name: 22pt, align: center, rule: true, upper: true, gap: 0.6em),
  harvard: (font: "Libertinus Serif", size: 11pt, margin: (x: 2.2cm, y: 1.8cm), name: 16pt, align: center, rule: true, upper: false, gap: 0.9em),
  executive: (font: sans, size: 10.5pt, margin: (x: 2cm, y: 1.8cm), name: 24pt, align: left, rule: true, upper: true, gap: 1em),
  minimal: (font: sans, size: 10pt, margin: (x: 2.3cm, y: 2cm), name: 18pt, align: left, rule: false, upper: false, gap: 0.85em),
).at(d.template)
#let H = if d.template == "india" {
  (summary: "Profile Summary", skills: "Key Skills", experience: "Work Experience", education: "Education", details: "Personal Details")
} else {
  (summary: "Summary", skills: "Skills", experience: "Experience", education: "Education", details: "Personal Details")
}
#let line-of(..parts) = parts.pos().filter(p => p != "").join(", ")
#set document(title: if d.name == "" { "Resume" } else { d.name }, author: d.name)
#set page(paper: d.paper, margin: S.margin)
#set text(font: S.font, size: S.size, lang: "en", hyphenate: false)
#set par(leading: 0.55em, spacing: if d.template == "compact" { 0.55em } else { 0.75em })
#set list(indent: 0.4em, body-indent: 0.5em, spacing: if d.template == "compact" { 0.3em } else { 0.45em })
#show heading: it => block(above: if d.template == "compact" { 0.8em } else { 1.15em }, below: 0.55em, {
  let title = text(size: S.size + 1pt, weight: "bold", if S.upper { upper(it.body) } else { it.body })
  if S.rule { stack(spacing: 0.3em, title, line(length: 100%, stroke: 0.5pt)) } else { title }
})

#align(S.align, {
  if d.name != "" { text(size: S.name, weight: "bold", d.name); linebreak() }
  if d.headline != "" { d.headline; linebreak() }
  if d.contact.len() > 0 { d.contact.join("  |  ") }
})

#let part = (
  summary: { if d.summary != "" { heading(H.summary); par(d.summary) } },
  skills: { if d.skills.len() > 0 { heading(H.skills); par(d.skills.join(", ")) } },
  experience: {
    if d.experience.len() > 0 {
      heading(H.experience)
      for e in d.experience {
        block(below: S.gap, {
          text(weight: "bold", line-of(e.title, e.company))
          h(1fr)
          (e.start, e.end).filter(x => x != "").join(" – ")
          if e.location != "" { linebreak(); emph(e.location) }
          if e.bullets.len() > 0 { list(..e.bullets) }
        })
      }
    }
  },
  education: {
    if d.education.len() > 0 {
      heading(H.education)
      for e in d.education {
        block(below: S.gap, {
          text(weight: "bold", e.institution)
          h(1fr)
          e.year
          let detail = line-of(e.degree, e.field)
          if detail != none and detail != "" { linebreak(); detail }
        })
      }
    }
  },
  sections: { for x in d.sections { heading(x.title); list(..x.items) } },
  details: { if d.details.len() > 0 { heading(H.details); list(..d.details) } },
)
#let order = if d.template == "india" {
  ("summary", "skills", "experience", "education", "sections", "details")
} else {
  ("summary", "skills", "experience", "sections", "education", "details")
}
#for k in order { part.at(k) }
`;

/**
 * Four looks with their own layout (original Typst, ideas from well-known Overleaf styles):
 *   awesome   sans, accent name and headings with a hairline to the margin, title and company on one line, dates right
 *   moderncv  serif (Computer Modern), a left column for dates and labels, a coloured bar before each heading
 *   sidebar   two columns: a tinted left column (contact, skills, education, details) beside the main one
 *             (summary, experience, sections); the grid row breaks across pages, the tint is on every page
 *   elegant   Libertinus Serif, centred small-caps name, small-caps headings over a thin accent rule, roomy spacing
 * One accent colour each, dark enough to read in greyscale.
 */
export const LOOKS = String.raw`#let d = json("data.json")
#let t = d.template
#let sans = ("Liberation Sans", "Libertinus Serif")
#let L = (
  awesome: (font: sans, size: 9.5pt, accent: rgb("#b03a2e"), margin: (x: 1.6cm, y: 1.4cm)),
  moderncv: (font: "New Computer Modern", size: 10pt, accent: rgb("#2f5f98"), margin: (x: 1.6cm, y: 1.4cm)),
  sidebar: (font: sans, size: 9pt, accent: rgb("#1d6670"), margin: (left: 1cm, right: 1.3cm, y: 1.2cm)),
  elegant: (font: "Libertinus Serif", size: 10.5pt, accent: rgb("#7a5230"), margin: (x: 2.2cm, y: 1.7cm)),
).at(t)
#let A = L.accent
#let ink = luma(25)
#let muted = luma(90)
#let H = (contact: "Contact", summary: "Summary", skills: "Skills", experience: "Experience", education: "Education", details: "Personal Details")
// Joins the non-empty strings; "" when there are none (never none, so it is always valid text).
#let join(xs, sep) = { let ys = xs.filter(x => x != ""); if ys.len() > 0 { ys.join(sep) } else { "" } }
#let dates(e) = join((e.start, e.end), " – ")
#let SW = 6.3cm
#let DC = 2.8cm
#let DG = 0.45cm

#set document(title: if d.name == "" { "Resume" } else { d.name }, author: d.name)
#set page(paper: d.paper, margin: L.margin,
  background: if t == "sidebar" { place(top + left, rect(width: SW, height: 100%, fill: A.lighten(91%))) })
#set text(font: L.font, size: L.size, fill: ink, lang: "en", hyphenate: false)
#set par(leading: if t == "elegant" { 0.68em } else { 0.58em }, spacing: if t == "elegant" { 0.9em } else { 0.75em })
#set list(indent: 0.15em, body-indent: 0.5em, spacing: if t == "elegant" { 0.6em } else { 0.45em },
  marker: text(fill: A, if t == "elegant" { "–" } else { "•" }))

#show heading: it => if t == "awesome" {
  block(above: 1.25em, below: 0.7em, sticky: true, {
    text(size: 12.5pt, weight: "bold", fill: A, it.body)
    h(0.6em)
    box(width: 1fr, line(start: (0pt, -0.3em), length: 100%, stroke: 0.6pt + luma(170)))
  })
} else if t == "moderncv" {
  block(above: 1.3em, below: 0.7em, sticky: true, grid(columns: (DC, 1fr), column-gutter: DG, align: horizon,
    rect(width: 100%, height: 0.32em, fill: A.lighten(30%), stroke: none),
    text(size: 13pt, fill: A, it.body)))
} else if t == "sidebar" {
  block(above: 1.3em, below: 0.6em, sticky: true, stack(spacing: 0.35em,
    text(size: 9.5pt, weight: "bold", tracking: 0.09em, fill: A, upper(it.body)),
    line(length: 100%, stroke: 0.7pt + A)))
} else {
  block(above: 1.45em, below: 0.75em, sticky: true, stack(spacing: 0.42em,
    text(size: 12.5pt, tracking: 0.08em, fill: A, smallcaps(it.body)),
    line(length: 100%, stroke: 0.4pt + A)))
}

// moderncv: a label (dates, year) in the left column, the body on the right.
#let row(l, r) = grid(columns: (DC, 1fr), column-gutter: DG,
  align(right, text(size: 0.88em, fill: muted, l)), r)

// ---- header
#let header = if t == "awesome" {
  align(center, {
    if d.name != "" {
      let ws = d.name.split(" ")
      block(below: 0.55em, {
        if ws.len() > 1 { text(size: 26pt, fill: luma(105), ws.slice(0, -1).join(" ") + " ") }
        text(size: 26pt, weight: "bold", fill: ink, ws.last())
      })
    }
    if d.headline != "" { block(below: 0.6em, text(size: 9pt, tracking: 0.12em, fill: A, upper(d.headline))) }
    if d.contact.len() > 0 { text(size: 8.5pt, fill: muted, d.contact.join(text(fill: luma(165), "   |   "))) }
  })
  v(0.3em)
} else if t == "moderncv" {
  grid(columns: (1fr, auto), column-gutter: 1.2em,
    {
      if d.name != "" { block(below: 0.5em, text(size: 28pt, fill: luma(55), d.name)) }
      if d.headline != "" { text(size: 13pt, style: "italic", fill: muted, d.headline) }
    },
    align(right + bottom, text(size: 8.8pt, fill: muted, d.contact.join(linebreak()))))
} else if t == "sidebar" {
  if d.name != "" { block(below: 0.5em, text(size: 24pt, weight: "bold", fill: ink, d.name)) }
  if d.headline != "" { block(below: 0.4em, text(size: 11pt, fill: A, d.headline)) }
} else {
  align(center, {
    if d.name != "" { block(below: 0.6em, text(size: 23pt, tracking: 0.05em, smallcaps(d.name))) }
    if d.headline != "" { block(below: 0.6em, text(size: 11.5pt, style: "italic", fill: A, d.headline)) }
    if d.contact.len() > 0 { text(size: 9pt, fill: muted, d.contact.join(text(fill: A, "  ·  "))) }
  })
  v(0.2em)
}

// ---- one experience entry
#let job(e) = if t == "awesome" {
  block(below: 0.95em, {
    block(sticky: true, below: 0.55em, {
      if e.title != "" { text(weight: "bold", e.title) } else { text(weight: "bold", e.company) }
      if e.title != "" and e.company != "" { text(fill: luma(160), "  ·  "); text(fill: muted, e.company) }
      h(1fr)
      text(size: 0.92em, style: "italic", fill: A, dates(e))
      if e.location != "" { linebreak(); text(size: 0.86em, fill: luma(115), e.location) }
    })
    if e.bullets.len() > 0 { list(..e.bullets) }
  })
} else if t == "moderncv" {
  block(below: 0.9em, row(dates(e), {
    let bits = ()
    if e.title != "" { bits.push(strong(e.title)) }
    if e.company != "" { bits.push(if e.title != "" { emph(e.company) } else { strong(e.company) }) }
    if e.location != "" { bits.push(e.location) }
    bits.join(", ")
    if e.bullets.len() > 0 { list(..e.bullets) }
  }))
} else if t == "sidebar" {
  block(below: 1em, {
    block(sticky: true, below: 0.55em, {
      text(size: 10.5pt, weight: "bold", if e.title != "" { e.title } else { e.company })
      if e.title != "" and e.company != "" { linebreak(); text(fill: A, weight: "bold", e.company) }
      let meta = join((dates(e), e.location), "  ·  ")
      if meta != "" { linebreak(); text(size: 0.9em, fill: muted, meta) }
    })
    if e.bullets.len() > 0 { list(..e.bullets) }
  })
} else {
  block(below: 1.05em, {
    block(sticky: true, below: 0.65em, {
      text(weight: 600, if e.title != "" { e.title } else { e.company })
      h(1fr)
      text(style: "italic", fill: muted, dates(e))
      let sub = if e.title != "" { e.company } else { "" }
      if sub != "" or e.location != "" { linebreak(); emph(sub); h(1fr); text(size: 0.92em, fill: muted, e.location) }
    })
    if e.bullets.len() > 0 { list(..e.bullets) }
  })
}

// ---- one education entry
#let school(e) = if t == "awesome" {
  block(below: 0.8em, {
    text(weight: "bold", e.institution)
    h(1fr)
    text(size: 0.92em, style: "italic", fill: A, e.year)
    let detail = join((e.degree, e.field), ", ")
    if detail != "" { linebreak(); text(fill: muted, detail) }
  })
} else if t == "moderncv" {
  let detail = join((e.degree, e.field), ", ")
  block(below: 0.7em, row(e.year, if detail != "" { strong(detail); ", "; emph(e.institution) } else { strong(e.institution) }))
} else if t == "sidebar" {
  block(below: 0.8em, {
    text(weight: "bold", e.institution)
    let detail = join((e.degree, e.field), ", ")
    if detail != "" { linebreak(); detail }
    if e.year != "" { linebreak(); text(fill: muted, e.year) }
  })
} else {
  block(below: 0.85em, {
    text(weight: 600, e.institution)
    h(1fr)
    text(style: "italic", fill: muted, e.year)
    let detail = join((e.degree, e.field), ", ")
    if detail != "" { linebreak(); emph(detail) }
  })
}

#let skills = if t == "sidebar" {
  d.skills.map(s => box(inset: (x: 4pt, y: 2.5pt), radius: 2pt, fill: white, stroke: 0.5pt + A.lighten(45%), text(size: 8pt, s))).join(" ")
} else if t == "moderncv" {
  row("", d.skills.join(", "))
} else {
  par(d.skills.join(text(fill: A, "\u{a0}\u{a0}·  ")))
}

#let details = if t == "moderncv" {
  for x in d.details {
    let i = x.position(": ")
    if i != none and i > 0 and i < 40 { row(x.slice(0, i), x.slice(i + 2)) } else { row("", x) }
  }
} else if t == "sidebar" {
  d.details.join(linebreak())
} else {
  list(..d.details)
}

#let part = (
  summary: { if d.summary != "" { heading(H.summary); if t == "moderncv" { row("", d.summary) } else { par(d.summary) } } },
  skills: { if d.skills.len() > 0 { heading(H.skills); skills } },
  experience: { if d.experience.len() > 0 { heading(H.experience); for e in d.experience { job(e) } } },
  education: { if d.education.len() > 0 { heading(H.education); for e in d.education { school(e) } } },
  sections: { for x in d.sections { heading(x.title); if t == "moderncv" { row("", list(..x.items)) } else { list(..x.items) } } },
  details: { if d.details.len() > 0 { heading(H.details); details } },
)

#if t == "sidebar" {
  let side = {
    if d.contact.len() > 0 {
      heading(H.contact)
      text(size: 8.5pt, d.contact.join(linebreak()))
    }
    part.skills
    part.education
    part.details
  }
  let main = { header; part.summary; part.experience; part.sections }
  grid(columns: (SW - 1cm - 0.6cm, 1fr), column-gutter: 1.4cm, side, main)
} else {
  header
  for k in ("summary", "skills", "experience", "sections", "education", "details") { part.at(k) }
}
`;

const OWN_LAYOUT: readonly Template[] = ['awesome', 'moderncv', 'sidebar', 'elegant'];
/** The source for one template id. */
export const typstSource = (template: Template) => (OWN_LAYOUT.includes(template) ? LOOKS : TEMPLATE);
