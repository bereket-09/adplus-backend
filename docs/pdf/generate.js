#!/usr/bin/env node
/**
 * AdRewards docs → PDF generator
 * --------------------------------
 * Converts Markdown docs (with ```mermaid diagrams) into polished, branded PDFs:
 *   • Mermaid blocks are rendered to real vector SVG (via headless Chromium)
 *   • A styled cover page + auto table of contents are generated
 *   • Page numbers + running header in the footer/header
 *
 * Usage:
 *   node generate.js                         # builds the default doc set
 *   node generate.js ../KAFKA_DESIGN.md      # build specific file(s)
 *   node generate.js ../a.md ../b.md --out out
 *
 * Options:
 *   --out <dir>     output directory (default: ./out)
 *   --theme <css>   override theme css path (default: ./theme.css)
 *   --no-toc        skip the table of contents page
 */

'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const MarkdownIt = require('markdown-it');
const anchor = require('markdown-it-anchor');
const puppeteer = require('puppeteer');

// ── CLI parsing ──────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opts = { out: 'out', theme: path.join(__dirname, 'theme.css'), toc: true, files: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--out') opts.out = argv[++i];
  else if (a === '--theme') opts.theme = argv[++i];
  else if (a === '--no-toc') opts.toc = false;
  else opts.files.push(a);
}

// Default doc set (relative to this script → ../<doc>.md)
if (opts.files.length === 0) {
  opts.files = [
    path.join(__dirname, '..', 'PLATFORM_OVERVIEW.md'),
    path.join(__dirname, '..', 'ARCHITECTURE.md'),
    path.join(__dirname, '..', 'KAFKA_DESIGN.md'),
  ];
}

const OUT_DIR = path.resolve(opts.out);
fs.mkdirSync(OUT_DIR, { recursive: true });

// ── Metadata per known doc (cover eyebrow + subtitle) ────────────────────────
const DOC_META = {
  PLATFORM_OVERVIEW: {
    eyebrow: 'Platform & Integration Overview',
    subtitle: 'A rewarded-advertising platform that pays real value to subscribers and gives advertisers measurable, fraud-protected reach.',
    audience: 'Partners & Advertisers',
  },
  KAFKA_DESIGN: {
    eyebrow: 'Technical Architecture',
    subtitle: 'Event-streaming design for the charging, reward and audit pipeline — deployment topologies from a single VM to Kubernetes.',
    audience: 'Engineering',
  },
  ARCHITECTURE: {
    eyebrow: 'Platform Technical Reference',
    subtitle: 'The complete engineering reference for the AdRewards platform — architecture, modules, data model, event flow, integration specifications, security, and deployment.',
    audience: 'Engineering & Integration',
  },
};

// ── Markdown → HTML ──────────────────────────────────────────────────────────
function slugify(s) {
  return String(s).trim().toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

const md = new MarkdownIt({ html: true, linkify: true, typographer: true });
md.use(anchor, { slugify, permalink: false });

// Emit ```mermaid fences as <pre class="mermaid"> so mermaid.run() finds them.
const defaultFence = md.renderer.rules.fence.bind(md.renderer.rules);
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const info = (token.info || '').trim().toLowerCase();
  if (info === 'mermaid') {
    return `<pre class="mermaid">${md.utils.escapeHtml(token.content)}</pre>\n`;
  }
  return defaultFence(tokens, idx, options, env, self);
};

// Collect H1/H2 headings for a table of contents.
function collectToc(tokens) {
  const items = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'heading_open' && (t.tag === 'h1' || t.tag === 'h2')) {
      const inline = tokens[i + 1];
      const text = inline && inline.content ? inline.content : '';
      items.push({ level: t.tag === 'h1' ? 2 : 3, text, slug: slugify(text) });
    }
  }
  return items;
}

function renderTocHtml(items) {
  if (!items.length) return '';
  const lis = items.map((it) => {
    const cls = it.level === 3 ? ' class="lvl-3"' : '';
    return `<li><a href="#${it.slug}"${cls}><span class="toc-title">${md.utils.escapeHtml(it.text)}</span></a></li>`;
  }).join('\n');
  return `<section class="toc"><h2>Contents</h2><ol>${lis}</ol></section>`;
}

function firstH1(markdown) {
  const m = markdown.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : 'Document';
}

function buildHtml({ title, meta, contentHtml, tocHtml, css }) {
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<style>${css}</style>
</head>
<body>
  <section class="cover">
    <div class="cover-top">
      <div class="cover-logo">A</div>
      <div class="cover-brand">AdRewards<small>${meta.audience || 'Documentation'}</small></div>
    </div>
    <div class="cover-main">
      <span class="cover-eyebrow">${meta.eyebrow || 'Documentation'}</span>
      <h1 class="cover-title">${md.utils.escapeHtml(title)}</h1>
      <p class="cover-subtitle">${meta.subtitle || ''}</p>
    </div>
    <div class="cover-meta">
      <div><span>Document</span><strong>${meta.eyebrow || 'Overview'}</strong></div>
      <div><span>Audience</span><strong>${meta.audience || '—'}</strong></div>
      <div><span>Generated</span><strong>${today}</strong></div>
      <div><span>Status</span><strong>Confidential</strong></div>
    </div>
  </section>
  ${tocHtml}
  <section class="content">${contentHtml}</section>
</body>
</html>`;
}

// ── Mermaid runtime (bundled — no network needed) ────────────────────────────
function loadMermaidScript() {
  const candidates = [
    path.join(__dirname, 'node_modules', 'mermaid', 'dist', 'mermaid.min.js'),
    require.resolve('mermaid/dist/mermaid.min.js'),
  ];
  for (const c of candidates) {
    try { if (fs.existsSync(c)) return fs.readFileSync(c, 'utf8'); } catch { /* keep trying */ }
  }
  throw new Error('Could not locate mermaid.min.js — run `npm install` in docs/pdf first.');
}

async function renderPdf(browser, { htmlPath, pdfPath, title }, mermaidScript) {
  const page = await browser.newPage();
  await page.goto('file://' + htmlPath, { waitUntil: 'networkidle0' });

  // Inject + run mermaid, converting every <pre class="mermaid"> to SVG.
  await page.addScriptTag({ content: mermaidScript });
  await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    window.mermaid.initialize({
      startOnLoad: false,
      theme: 'base',
      securityLevel: 'loose',
      fontFamily: 'Inter, system-ui, sans-serif',
      themeVariables: {
        primaryColor: '#fff4ec',
        primaryBorderColor: '#ff6d00',
        primaryTextColor: '#1a1f2b',
        lineColor: '#c2560a',
        secondaryColor: '#f9fafb',
        tertiaryColor: '#ffffff',
        fontSize: '14px',
      },
    });
    // suppressErrors keeps one malformed diagram from aborting the whole render.
    // eslint-disable-next-line no-undef
    await window.mermaid.run({ querySelector: '.mermaid', suppressErrors: true });
  });

  // Give layout a beat to settle after SVG injection.
  await new Promise((r) => setTimeout(r, 350));

  await page.pdf({
    path: pdfPath,
    format: 'A4',
    printBackground: true,
    displayHeaderFooter: true,
    margin: { top: '18mm', bottom: '20mm', left: '18mm', right: '18mm' },
    headerTemplate: `<div style="width:100%;font-size:7px;color:#b0b6c0;padding:0 18mm;font-family:Inter,Arial,sans-serif;display:flex;justify-content:space-between;">
        <span>AdRewards</span><span>${title.replace(/</g, '')}</span>
      </div>`,
    footerTemplate: `<div style="width:100%;font-size:7px;color:#b0b6c0;padding:0 18mm;font-family:Inter,Arial,sans-serif;display:flex;justify-content:space-between;">
        <span>Confidential — for evaluation purposes</span>
        <span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
      </div>`,
  });

  await page.close();
}

// ── Main ─────────────────────────────────────────────────────────────────────
(async () => {
  const css = fs.readFileSync(opts.theme, 'utf8');
  const mermaidScript = loadMermaidScript();

  console.log('AdRewards docs → PDF');
  console.log('────────────────────');

  const browser = await puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    for (const file of opts.files) {
      const abs = path.resolve(file);
      if (!fs.existsSync(abs)) { console.warn(`  ⚠ skip (not found): ${file}`); continue; }

      const base = path.basename(abs, path.extname(abs));
      const markdown = fs.readFileSync(abs, 'utf8');
      const title = firstH1(markdown);
      const meta = DOC_META[base] || { eyebrow: 'Documentation', subtitle: '', audience: '—' };

      const env = {};
      const tokens = md.parse(markdown, env);
      const contentHtml = md.renderer.render(tokens, md.options, env);
      const tocHtml = opts.toc ? renderTocHtml(collectToc(tokens)) : '';

      const html = buildHtml({ title, meta, contentHtml, tocHtml, css });

      // Write HTML next to the PDF (also useful on its own / for debugging).
      const htmlPath = path.join(OUT_DIR, `${base}.html`);
      const pdfPath = path.join(OUT_DIR, `${base}.pdf`);
      fs.writeFileSync(htmlPath, html, 'utf8');

      process.stdout.write(`  • ${base} … `);
      await renderPdf(browser, { htmlPath, pdfPath, title }, mermaidScript);
      const kb = Math.round(fs.statSync(pdfPath).size / 1024);
      console.log(`done → ${path.relative(process.cwd(), pdfPath)} (${kb} KB)`);
    }
  } finally {
    await browser.close();
  }

  console.log('────────────────────');
  console.log(`Output: ${OUT_DIR}`);
})().catch((err) => {
  console.error('\n✗ PDF generation failed:', err.message);
  process.exit(1);
});
