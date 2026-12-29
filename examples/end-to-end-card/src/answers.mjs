// Synthetic model answers used by both the Node demo (run.mjs) and the browser page.

export const TRANSIT_MARKDOWN = `# Ways to the museum

| Route | Time | Fare | Stops |
| --- | ---: | ---: | ---: |
| Tram 4 | 24 min | $2.50 | 8 |
| Bus 9 | 31 min | $2.00 | 11 |
| Ferry | 18 min | $6.25 | 2 |
| Metro B | 15 min | $3.00 | 5 |`

export const READING_JSON = [
  { Title: "The Design of Everyday Things", Pages: 368, Hours: "6.5 h" },
  { Title: "Thinking in Systems", Pages: 240, Hours: "4.2 h" },
  { Title: "A Pattern Language", Pages: 1171, Hours: "19.5 h" },
  { Title: "The Timeless Way of Building", Pages: 552, Hours: "9.0 h" },
]

export const MALFORMED_JSON = `[{"Title": "The Design of Everyday Things", "Pages": 368}, {"Title": "Thinking in Systems", "Pages":`

/** Builds a Markdown table slightly larger than maxSource (262,144 chars) to trigger too_large. */
export function makeOversizeMarkdown(maxSource = 262_144) {
  const header = "| Route | Time | Fare |\n| --- | ---: | ---: |\n"
  const row = "| Regional Express Line 400 | 42 min | $8.50 |\n"
  const count = Math.ceil((maxSource + 512) / row.length)
  return header + row.repeat(count)
}
