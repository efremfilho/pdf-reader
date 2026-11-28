import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { HeuristicLayout } from '../../src/core/layout/heuristic-layout.ts';
import { assembleDocument } from '../../src/core/layout/pipeline.ts';
import { docToMarkdown } from '../../src/core/markdown.ts';
import type { PageExtract, PdfTextItem } from '../../src/core/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.resolve(__dirname, '../../fixtures/synthetic');

interface PdfTextContentItem {
  str: string;
  transform: number[];
  width: number;
  height: number;
  fontName: string;
  hasEOL: boolean;
}

async function extractPagesInNode(filename: string): Promise<PageExtract[]> {
  const bytes = new Uint8Array(fs.readFileSync(path.join(FIXTURES_DIR, filename)));
  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    useSystemFonts: true,
    disableFontFace: true,
  });
  const pdf = await loadingTask.promise;
  const pages: PageExtract[] = [];

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const vp = page.getViewport({ scale: 1.0 });
    const tc = await page.getTextContent();
    const textItems: PdfTextItem[] = [];

    for (const raw of tc.items as unknown as PdfTextContentItem[]) {
      if (typeof raw.str !== 'string' || !raw.str.trim() || !Array.isArray(raw.transform)) continue;
      const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = raw.transform;
      const fontSize = Math.hypot(c, d) || Math.hypot(a, b) || Math.abs(raw.height) || 10;
      const isVertical = Math.abs(b) > Math.abs(a) * 1.5;
      const ptTopY = vp.height - f;

      let x0: number;
      let y0: number;
      let x1: number;
      let y1: number;

      if (isVertical) {
        const span = Math.abs(raw.width) || fontSize * raw.str.length * 0.5;
        x0 = Math.max(0, e - fontSize);
        x1 = Math.min(vp.width, e + fontSize * 0.3);
        y0 = Math.max(0, ptTopY - span);
        y1 = Math.min(vp.height, ptTopY);
      } else {
        const w = Math.abs(raw.width) || fontSize * raw.str.length * 0.5;
        const h = Math.abs(raw.height) || fontSize;
        x0 = Math.max(0, e);
        x1 = Math.min(vp.width, e + w);
        y0 = Math.max(0, ptTopY - h);
        y1 = Math.min(vp.height, ptTopY + h * 0.2);
      }

      const styleEntry = tc.styles?.[raw.fontName];
      const fontName = styleEntry?.fontFamily
        ? `${raw.fontName} ${styleEntry.fontFamily}`
        : raw.fontName;

      textItems.push({
        text: raw.str,
        bbox: { x0, y0, x1, y1 },
        fontName,
        fontSize,
        isVertical,
        hasEOL: raw.hasEOL,
      });
    }

    pages.push({
      pageIndex: p - 1,
      width: vp.width,
      height: vp.height,
      textItems,
      renderScale: 1,
      imageWidth: Math.round(vp.width),
      imageHeight: Math.round(vp.height),
    });
    page.cleanup();
  }

  await pdf.cleanup();
  await loadingTask.destroy();
  return pages;
}

async function runHeuristicPipeline(filename: string) {
  const pages = await extractPagesInNode(filename);
  const analyzer = new HeuristicLayout();
  const regionsPerPage = [];
  for (const page of pages) {
    regionsPerPage.push(await analyzer.analyzePage(page, pages));
  }
  const doc = await assembleDocument(pages, regionsPerPage, pages.length, 'heuristic');
  return { doc, markdown: docToMarkdown(doc) };
}

describe('document pipeline + Markdown snapshots (synthetic fixtures)', () => {
  it('handles 1-column English PDF cleanly', async () => {
    const { doc, markdown } = await runHeuristicPipeline('synthetic-en-1col.pdf');
    expect(doc.isScanned).toBe(false);
    expect(doc.language).toBe('en');
    expect(markdown).not.toContain('Journal of Local Browser AI');
    expect(markdown).not.toContain('Page 1 of 2');
    expect(markdown).toContain('# Client-Side Document Understanding Without Cloud Servers');
    expect(markdown).toContain('| Runtime | Precision | First Audio (s) | RTF |');
    expect(markdown).toMatchSnapshot();
  });

  it('orders 2-column English article across 3 pages, drops headers/footers/arXiv, merges columns, dehyphenates', async () => {
    const { doc, markdown } = await runHeuristicPipeline('synthetic-en-2col.pdf');
    expect(doc.isScanned).toBe(false);
    expect(doc.language).toBe('en');

    // No running headers, footers, or rotated arXiv margin stamp.
    expect(markdown).not.toContain('Proceedings of Browser ML Systems');
    expect(markdown).not.toContain('Page 1 of 3');
    expect(markdown).not.toContain('Page 2 of 3');
    expect(markdown).not.toContain('Page 3 of 3');
    expect(markdown).not.toContain('arXiv:2611.04201v1');

    // Dehyphenation + cross-column paragraph merge.
    expect(markdown).toContain('our architectural design');
    expect(markdown).toContain('cross-column merging can be verified accurately');

    // Strict reading order across all 3 pages.
    const order = [
      '# Neural Reading Order',
      '## 1. Introduction',
      '## 2. Layout Pipeline',
      '### 2.1 Visual Elements',
      '| Stage | Backend | Latency |',
      '## 3. Speech Synchronization',
      '## 4. Privacy Guarantees',
      '## 5. Future Extension Architecture',
      '## 6. Summary',
      '## Footnotes',
    ];
    let lastPos = -1;
    for (const marker of order) {
      const idx = markdown.indexOf(marker);
      expect(idx, `Expected marker "${marker}" in Markdown`).toBeGreaterThan(lastPos);
      lastPos = idx;
    }

    expect(markdown).toMatchSnapshot();
  });

  it('orders 3-column English PDF cleanly across columns and pages', async () => {
    const { doc, markdown } = await runHeuristicPipeline('synthetic-en-3col.pdf');
    expect(doc.isScanned).toBe(false);
    expect(markdown).not.toContain('Three-Column Technical Bulletin');
    expect(markdown).not.toContain('Page 1 of 2');
    expect(markdown).not.toContain('Page 2 of 2');

    const order = [
      '# Three-Column Layout Verification Report',
      '## 1. Column One',
      'Alpha first column',
      '## 2. Column Two',
      'Beta second column',
      '## 3. Column Three',
      'Gamma third column',
      '| Column | Order |',
      '4. Page Two Left Column',
      '5. Page Two Center Column',
      '6. Page Two Right Column',
      '## Footnotes',
    ];
    let lastPos = -1;
    for (const marker of order) {
      const idx = markdown.indexOf(marker);
      expect(idx, `Expected marker "${marker}" in 3-col Markdown`).toBeGreaterThan(lastPos);
      lastPos = idx;
    }

    expect(markdown).toMatchSnapshot();
  });

  it('handles 1-column Portuguese PDF with full accents', async () => {
    const { doc, markdown } = await runHeuristicPipeline('synthetic-pt-1col.pdf');
    expect(doc.isScanned).toBe(false);
    expect(doc.language).toBe('pt');
    expect(markdown).not.toContain('Guia Técnico de Leitura Acessível');
    expect(markdown).not.toContain('Página 1 de 2');
    expect(markdown).toContain('ação, coração, órgão, síntese');
    expect(markdown).toContain('## Notas de rodapé');
    expect(markdown).toMatchSnapshot();
  });

  it('orders 2-column Portuguese article across 3 pages and merges split paragraphs', async () => {
    const { doc, markdown } = await runHeuristicPipeline('synthetic-pt-2col.pdf');
    expect(doc.isScanned).toBe(false);
    expect(doc.language).toBe('pt');
    expect(markdown).not.toContain('Revista Brasileira de IA no Navegador');
    expect(markdown).not.toContain('Página 1 de 3');
    expect(markdown).toContain('todo o processamento ocorre em Web Workers');
    expect(markdown).toContain('união de blocos partidos entre colunas');
    expect(markdown).toContain('| Etapa | Motor | Tempo |');
    expect(markdown).toContain('## Notas de rodapé');
    expect(markdown).toMatchSnapshot();
  });

  it('detects scanned/image-only PDF with no text layer', async () => {
    const { doc } = await runHeuristicPipeline('synthetic-scanned.pdf');
    expect(doc.isScanned).toBe(true);
    expect(doc.blocks).toHaveLength(0);
  });
});
