# Docs → PDF generator

Renders the AdRewards markdown docs into polished, branded PDFs — Mermaid
diagrams are converted to real vector graphics, with a cover page, auto table of
contents, and page numbers.

## One-time setup

```bash
cd docs/pdf
npm install          # pulls markdown-it, mermaid, and puppeteer (bundles Chromium)
```

## Build

```bash
# Build the default doc set (Platform Overview + Kafka Design)
npm run build

# Build a single doc
node generate.js ../PLATFORM_OVERVIEW.md

# Build any markdown, choose an output dir
node generate.js ../KAFKA_DESIGN.md ../PLATFORM_OVERVIEW.md --out out
```

PDFs (and the intermediate HTML) land in `docs/pdf/out/`.

## Options

| Flag | Meaning |
|---|---|
| `--out <dir>` | output directory (default `./out`) |
| `--theme <css>` | override the print stylesheet (default `./theme.css`) |
| `--no-toc` | skip the table-of-contents page |

## How it works

1. `markdown-it` converts Markdown → HTML; ```mermaid fences become
   `<pre class="mermaid">` blocks.
2. A cover page + auto TOC are generated; `theme.css` styles everything for print.
3. Headless Chromium (via Puppeteer) loads the HTML, runs **Mermaid** to turn the
   diagrams into inline SVG, then exports to PDF with header/footer + page numbers.

Everything runs **offline** — Mermaid is bundled from `node_modules`, no CDN.

## Customising

- **Look & feel:** edit `theme.css` (brand color is `--brand`).
- **Cover copy:** edit the `DOC_META` map in `generate.js` to set the eyebrow,
  subtitle, and audience per document.
- **New docs:** just pass the markdown path as an argument — no config needed.
