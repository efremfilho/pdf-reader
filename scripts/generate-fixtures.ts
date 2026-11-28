import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from 'pdf-lib';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '../fixtures/synthetic');

const PAGE_W = 595.28; // A4 width in pt
const PAGE_H = 841.89; // A4 height in pt
const MARGIN_X = 48;
const MARGIN_TOP = 64;

interface Fonts {
  regular: PDFFont;
  bold: PDFFont;
  italic: PDFFont;
}

async function createBaseDoc(): Promise<{ doc: PDFDocument; fonts: Fonts }> {
  const doc = await PDFDocument.create();
  doc.setProducer('pdf-reader synthetic fixture generator');
  doc.setCreationDate(new Date('2026-11-27T00:00:00Z'));
  doc.setModificationDate(new Date('2026-11-27T00:00:00Z'));
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  return { doc, fonts: { regular, bold, italic } };
}

function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const explicitLine of text.split('\n')) {
    const words = explicitLine.split(/\s+/).filter(Boolean);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
        current = candidate;
      } else {
        if (current) lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawHeaderFooter(
  page: PDFPage,
  fonts: Fonts,
  header: string,
  footer: string,
  sideStamp?: string,
) {
  page.drawText(header, {
    x: MARGIN_X,
    y: PAGE_H - 32,
    size: 8.5,
    font: fonts.italic,
    color: rgb(0.35, 0.35, 0.35),
  });
  page.drawLine({
    start: { x: MARGIN_X, y: PAGE_H - 38 },
    end: { x: PAGE_W - MARGIN_X, y: PAGE_H - 38 },
    thickness: 0.5,
    color: rgb(0.75, 0.75, 0.75),
  });
  page.drawLine({
    start: { x: MARGIN_X, y: 40 },
    end: { x: PAGE_W - MARGIN_X, y: 40 },
    thickness: 0.5,
    color: rgb(0.75, 0.75, 0.75),
  });
  page.drawText(footer, {
    x: MARGIN_X,
    y: 26,
    size: 8.5,
    font: fonts.regular,
    color: rgb(0.35, 0.35, 0.35),
  });
  if (sideStamp) {
    page.drawText(sideStamp, {
      x: 20,
      y: 220,
      size: 9,
      font: fonts.regular,
      color: rgb(0.45, 0.45, 0.45),
      rotate: degrees(90),
    });
  }
}

function drawParagraph(
  page: PDFPage,
  text: string,
  x: number,
  y: number,
  width: number,
  font: PDFFont,
  size: number,
  lineHeight = size * 1.38,
): number {
  const lines = wrapText(text, font, size, width);
  let cursor = y;
  for (const line of lines) {
    page.drawText(line, {
      x,
      y: cursor,
      size,
      font,
      color: rgb(0.1, 0.1, 0.1),
    });
    cursor -= lineHeight;
  }
  return cursor;
}

function drawTable(
  page: PDFPage,
  fonts: Fonts,
  x: number,
  topY: number,
  colWidths: number[],
  rows: string[][],
  caption: string,
): number {
  const rowH = 20;
  const totalW = colWidths.reduce((a, b) => a + b, 0);
  let y = topY;

  for (let r = 0; r < rows.length; r++) {
    const row = rows[r]!;
    if (r === 0) {
      page.drawRectangle({
        x,
        y: y - rowH,
        width: totalW,
        height: rowH,
        color: rgb(0.92, 0.94, 0.97),
      });
    }
    let cx = x;
    for (let c = 0; c < row.length; c++) {
      const cw = colWidths[c]!;
      page.drawRectangle({
        x: cx,
        y: y - rowH,
        width: cw,
        height: rowH,
        borderColor: rgb(0.5, 0.5, 0.5),
        borderWidth: 0.6,
      });
      page.drawText(row[c]!, {
        x: cx + 6,
        y: y - 14,
        size: 8.5,
        font: r === 0 ? fonts.bold : fonts.regular,
        color: rgb(0.1, 0.1, 0.1),
      });
      cx += cw;
    }
    y -= rowH;
  }

  y -= 13;
  y = drawParagraph(page, caption, x, y, totalW, fonts.italic, 8.5, 11.5);
  return y - 8;
}

function drawBarChartFigure(
  page: PDFPage,
  fonts: Fonts,
  x: number,
  topY: number,
  width: number,
  height: number,
  bars: Array<{ label: string; value: number }>,
  caption: string,
): number {
  const bottomY = topY - height;
  page.drawRectangle({
    x,
    y: bottomY,
    width,
    height,
    color: rgb(0.97, 0.98, 0.99),
    borderColor: rgb(0.55, 0.6, 0.68),
    borderWidth: 0.8,
  });

  const padX = 24;
  const padBottom = 26;
  const plotW = width - padX * 2;
  const plotH = height - padBottom - 20;
  const maxVal = Math.max(...bars.map((b) => b.value), 1);
  const slotW = plotW / bars.length;

  page.drawLine({
    start: { x: x + padX, y: bottomY + padBottom },
    end: { x: x + width - padX, y: bottomY + padBottom },
    thickness: 0.8,
    color: rgb(0.3, 0.3, 0.3),
  });

  bars.forEach((bar, i) => {
    const barW = Math.min(28, slotW * 0.55);
    const barH = (bar.value / maxVal) * plotH;
    const bx = x + padX + i * slotW + (slotW - barW) / 2;
    const by = bottomY + padBottom;
    page.drawRectangle({
      x: bx,
      y: by,
      width: barW,
      height: barH,
      color: i % 2 === 0 ? rgb(0.22, 0.45, 0.78) : rgb(0.18, 0.62, 0.52),
    });
    page.drawText(bar.label, {
      x: bx - 2,
      y: bottomY + 10,
      size: 7.5,
      font: fonts.regular,
      color: rgb(0.2, 0.2, 0.2),
    });
  });

  let y = bottomY - 13;
  y = drawParagraph(page, caption, x, y, width, fonts.italic, 8.5, 11.5);
  return y - 8;
}

function drawFootnote(page: PDFPage, fonts: Fonts, text: string, x = MARGIN_X, width = PAGE_W - MARGIN_X * 2) {
  page.drawLine({
    start: { x, y: 74 },
    end: { x: x + 130, y: 74 },
    thickness: 0.5,
    color: rgb(0.4, 0.4, 0.4),
  });
  drawParagraph(page, text, x, 62, width, fonts.regular, 8, 10.5);
}

async function generateEn1Col(): Promise<Uint8Array> {
  const { doc, fonts } = await createBaseDoc();
  const contentW = PAGE_W - MARGIN_X * 2;

  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p1, fonts, 'Journal of Local Browser AI — Vol. 4 (2026)', 'Page 1 of 2');
  let y = PAGE_H - MARGIN_TOP;
  y = drawParagraph(p1, 'Client-Side Document Understanding Without Cloud Servers', MARGIN_X, y, contentW, fonts.bold, 18, 23);
  y -= 8;
  y = drawParagraph(
    p1,
    '1. Introduction',
    MARGIN_X,
    y,
    contentW,
    fonts.bold,
    13,
    18,
  );
  y -= 4;
  y = drawParagraph(
    p1,
    'Modern browsers can execute neural layout detectors and speech synthesis entirely on the user device. Keeping every byte in memory protects confidential documents while delivering responsive reading experiences. See https://example.org/local-ai for technical notes [1].',
    MARGIN_X,
    y,
    contentW,
    fonts.regular,
    10.5,
  );
  y -= 10;
  y = drawParagraph(p1, '1.1 Design Goals', MARGIN_X, y, contentW, fonts.bold, 11.5, 16);
  y -= 4;
  y = drawParagraph(
    p1,
    '- Preserve reading order across headers, paragraphs, lists, and figures.\n- Synchronize sentence and word highlights with real-time neural audio.\n- Export clean Markdown and mono MP3 audio without external servers.',
    MARGIN_X + 12,
    y,
    contentW - 12,
    fonts.regular,
    10,
  );
  y -= 14;
  y = drawTable(
    p1,
    fonts,
    MARGIN_X,
    y,
    [170, 110, 110, 109],
    [
      ['Runtime', 'Precision', 'First Audio (s)', 'RTF'],
      ['WebGPU (Desktop)', 'fp16', '2.1', '0.18'],
      ['WASM SIMD (Fallback)', 'q8/fp32', '6.4', '0.72'],
    ],
    'Table 1: Representative local synthesis metrics across browser execution providers.',
  );
  y -= 10;
  drawBarChartFigure(
    p1,
    fonts,
    MARGIN_X,
    y,
    contentW,
    125,
    [
      { label: 'WebGPU', value: 88 },
      { label: 'WASM-MT', value: 52 },
      { label: 'WASM-1T', value: 24 },
    ],
    'Figure 1: Relative throughput across WebGPU and WebAssembly backends (higher is faster).',
  );
  drawFootnote(p1, fonts, '1. All measurements were collected offline with cached weights in Chromium.');

  const p2 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p2, fonts, 'Journal of Local Browser AI — Vol. 4 (2026)', 'Page 2 of 2');
  y = PAGE_H - MARGIN_TOP;
  y = drawParagraph(p2, '2. Conclusion', MARGIN_X, y, contentW, fonts.bold, 13, 18);
  y -= 4;
  drawParagraph(
    p2,
    'Combining geometric PDF text extraction with ONNX layout detection yields structured documents suitable for natural speech synthesis and clean Markdown export. Future extensions can reuse the exact same worker pipeline inside a browser side panel.',
    MARGIN_X,
    y,
    contentW,
    fonts.regular,
    10.5,
  );

  return doc.save();
}

async function generateEn2Col(): Promise<Uint8Array> {
  const { doc, fonts } = await createBaseDoc();
  const fullW = PAGE_W - MARGIN_X * 2;
  const gutter = 20;
  const colW = (fullW - gutter) / 2;
  const leftX = MARGIN_X;
  const rightX = MARGIN_X + colW + gutter;
  const stamp = 'arXiv:2611.04201v1 [cs.CL] 27 Nov 2026';

  // Page 1
  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p1, fonts, 'Proceedings of Browser ML Systems — 2026', 'Page 1 of 3', stamp);
  let y = PAGE_H - MARGIN_TOP;
  y = drawParagraph(
    p1,
    'Neural Reading Order and Synchronized Voice for Multi-Column PDFs',
    MARGIN_X,
    y,
    fullW,
    fonts.bold,
    17,
    21,
  );
  y -= 6;
  y = drawParagraph(
    p1,
    'Abstract. Two-column academic articles break naive line-by-line extractors. We evaluate an in-browser layout pipeline combining RT-DETRv2 region detection with recursive XY-cut ordering and neural text-to-speech.',
    MARGIN_X,
    y,
    fullW,
    fonts.italic,
    9.5,
    13,
  );
  y -= 14;
  const colsTop = y;

  // Left column page 1
  let ly = colsTop;
  ly = drawParagraph(p1, '1. Introduction', leftX, ly, colW, fonts.bold, 12, 16);
  ly -= 4;
  ly = drawParagraph(
    p1,
    'Reading dense scientific papers becomes far easier when listeners hear natural prosody synchronized with word highlights. Earlier browser tools relied on remote APIs, exposing private manuscripts to third-party servers [1, 2].',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );
  ly -= 8;
  ly = drawParagraph(
    p1,
    'In contrast, our architec-\ntural design keeps the PDF bytes, extracted blocks, and synthesized audio strictly in transient browser memory. Abbreviations such as e.g. models, Fig. 1, and Smith et al. must never cause premature sentence breaks.',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );
  ly -= 10;
  ly = drawParagraph(p1, '2. Layout Pipeline', leftX, ly, colW, fonts.bold, 12, 16);
  ly -= 4;
  drawParagraph(
    p1,
    'Each page is rendered once and inspected by the layout detector. Text items from the PDF layer are matched to bounding boxes, then ordered with recursive XY-cut. This paragraph intentionally continues at the top of the right column so cross-column merging can be',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );

  // Right column page 1
  let ry = colsTop;
  ry = drawParagraph(
    p1,
    'verified accurately on multi-column articles without duplicating words or reordering lines.',
    rightX,
    ry,
    colW,
    fonts.regular,
    9.5,
  );
  ry -= 10;
  ry = drawParagraph(p1, '2.1 Visual Elements', rightX, ry, colW, fonts.bold, 11, 15);
  ry -= 4;
  ry = drawTable(
    p1,
    fonts,
    rightX,
    ry,
    [78, 72, 90],
    [
      ['Stage', 'Backend', 'Latency'],
      ['Layout', 'WebGPU', '140 ms'],
      ['TTS', 'WebGPU', '320 ms'],
    ],
    'Table 1: Per-stage target latencies on desktop WebGPU.',
  );
  ry -= 6;
  drawBarChartFigure(
    p1,
    fonts,
    rightX,
    ry,
    colW,
    105,
    [
      { label: 'P1', value: 45 },
      { label: 'P2', value: 82 },
      { label: 'P3', value: 64 },
    ],
    'Figure 1: Throughput across three document profiles.',
  );
  drawFootnote(p1, fonts, '1. Reference specification available at https://example.org/reader-spec.');

  // Page 2
  const p2 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p2, fonts, 'Proceedings of Browser ML Systems — 2026', 'Page 2 of 3', stamp);
  ly = PAGE_H - MARGIN_TOP;
  ly = drawParagraph(p2, '3. Speech Synchronization', leftX, ly, colW, fonts.bold, 12, 16);
  ly -= 4;
  drawParagraph(
    p2,
    'Synthesizing one sentence per audio clip ensures exact sentence boundaries while allowing instant playback rate updates from 0.5x to 4.0x without re-running the neural network. Word timings use model durations when available and weighted character estimates otherwise.',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );

  ry = PAGE_H - MARGIN_TOP;
  ry = drawParagraph(p2, '4. Privacy Guarantees', rightX, ry, colW, fonts.bold, 12, 16);
  ry -= 4;
  drawParagraph(
    p2,
    'No document content is ever written to IndexedDB, localStorage, OPFS, or Cache Storage. Closing the document immediately releases memory buffers and revokes every object URL created during playback.',
    rightX,
    ry,
    colW,
    fonts.regular,
    9.5,
  );

  // Page 3
  const p3 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p3, fonts, 'Proceedings of Browser ML Systems — 2026', 'Page 3 of 3', stamp);
  ly = PAGE_H - MARGIN_TOP;
  ly = drawParagraph(p3, '5. Future Extension Architecture', leftX, ly, colW, fonts.bold, 12, 16);
  ly -= 4;
  drawParagraph(
    p3,
    'Separating the DOM-free core from the React interface lets the same analysis and synthesis workers move cleanly into a Chrome Manifest V3 offscreen document while rendering the reader inside a 360-pixel side panel.',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );
  ry = PAGE_H - MARGIN_TOP;
  ry = drawParagraph(p3, '6. Summary', rightX, ry, colW, fonts.bold, 12, 16);
  ry -= 4;
  drawParagraph(
    p3,
    'Page three confirms that repeating headers, page numbers, and rotated margin stamps remain excluded across the entire multi-page span.',
    rightX,
    ry,
    colW,
    fonts.regular,
    9.5,
  );

  return doc.save();
}

async function generateEn3Col(): Promise<Uint8Array> {
  const { doc, fonts } = await createBaseDoc();
  const fullW = PAGE_W - MARGIN_X * 2;
  const gutter = 14;
  const colW = (fullW - gutter * 2) / 3;
  const xs = [MARGIN_X, MARGIN_X + colW + gutter, MARGIN_X + (colW + gutter) * 2];

  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p1, fonts, 'Three-Column Technical Bulletin — Issue 12', 'Page 1 of 2');
  let y = PAGE_H - MARGIN_TOP;
  y = drawParagraph(p1, 'Three-Column Layout Verification Report', MARGIN_X, y, fullW, fonts.bold, 16, 20);
  y -= 10;

  let cy = y;
  cy = drawParagraph(p1, '1. Column One', xs[0]!, cy, colW, fonts.bold, 11, 14);
  cy -= 4;
  drawParagraph(
    p1,
    'Alpha first column begins here. Recursive XY-cut must read all sentences inside column one from top to bottom before moving to column two. This ensures newsletters and magazines remain coherent when read aloud.',
    xs[0]!,
    cy,
    colW,
    fonts.regular,
    9,
  );

  cy = y;
  cy = drawParagraph(p1, '2. Column Two', xs[1]!, cy, colW, fonts.bold, 11, 14);
  cy -= 4;
  cy = drawParagraph(
    p1,
    'Beta second column comes strictly after column one. It holds mid-page body text and a compact visual figure right below.',
    xs[1]!,
    cy,
    colW,
    fonts.regular,
    9,
  );
  cy -= 8;
  drawBarChartFigure(
    p1,
    fonts,
    xs[1]!,
    cy,
    colW,
    90,
    [
      { label: 'C1', value: 40 },
      { label: 'C2', value: 75 },
      { label: 'C3', value: 55 },
    ],
    'Figure 1: Column density metrics.',
  );

  cy = y;
  cy = drawParagraph(p1, '3. Column Three', xs[2]!, cy, colW, fonts.bold, 11, 14);
  cy -= 4;
  cy = drawParagraph(
    p1,
    'Gamma third column finishes page one. Below this paragraph sits a compact table summarizing column counts.',
    xs[2]!,
    cy,
    colW,
    fonts.regular,
    9,
  );
  cy -= 8;
  drawTable(
    p1,
    fonts,
    xs[2]!,
    cy,
    [76, 80],
    [
      ['Column', 'Order'],
      ['Left', 'First'],
      ['Center', 'Second'],
      ['Right', 'Third'],
    ],
    'Table 1: Expected order.',
  );
  drawFootnote(p1, fonts, '1. Three-column synthetic benchmark fixture.');

  const p2 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p2, fonts, 'Three-Column Technical Bulletin — Issue 12', 'Page 2 of 2');
  y = PAGE_H - MARGIN_TOP;
  drawParagraph(p2, '4. Page Two Left Column. Reading resumes in column one of page two.', xs[0]!, y, colW, fonts.regular, 9);
  drawParagraph(p2, '5. Page Two Center Column. Middle column follows immediately.', xs[1]!, y, colW, fonts.regular, 9);
  drawParagraph(p2, '6. Page Two Right Column. Final column concludes the bulletin.', xs[2]!, y, colW, fonts.regular, 9);

  return doc.save();
}

async function generatePt2Col(): Promise<Uint8Array> {
  const { doc, fonts } = await createBaseDoc();
  const fullW = PAGE_W - MARGIN_X * 2;
  const gutter = 20;
  const colW = (fullW - gutter) / 2;
  const leftX = MARGIN_X;
  const rightX = MARGIN_X + colW + gutter;

  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p1, fonts, 'Revista Brasileira de IA no Navegador — 2026', 'Página 1 de 3');
  let y = PAGE_H - MARGIN_TOP;
  y = drawParagraph(
    p1,
    'Leitura Neural de Documentos PDF Diretamente no Navegador',
    MARGIN_X,
    y,
    fullW,
    fonts.bold,
    17,
    21,
  );
  y -= 6;
  y = drawParagraph(
    p1,
    'Resumo. Este artigo demonstra uma arquitetura aberta para análise de layout em múltiplas colunas e síntese de voz em português, operando cem por cento localmente sem envio de dados.',
    MARGIN_X,
    y,
    fullW,
    fonts.italic,
    9.5,
    13,
  );
  y -= 14;
  const colsTop = y;

  let ly = colsTop;
  ly = drawParagraph(p1, '1. Introdução', leftX, ly, colW, fonts.bold, 12, 16);
  ly -= 4;
  ly = drawParagraph(
    p1,
    'Ouvir um texto enquanto se acompanha o destaque palavra por palavra melhora a compreensão e o foco em leituras longas. Ferramentas tradicionais dependem de servidores remotos, o que compromete a privacidade de relatórios técnicos [1].',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );
  ly -= 8;
  ly = drawParagraph(
    p1,
    'Em nossa abordagem, todo o proces-\nsamento ocorre em Web Workers. Abreviações comuns, p. ex. Fig. 1 e Silva et al., são preservadas na mesma frase para evitar pausas artificiais durante a narração.',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );
  ly -= 10;
  ly = drawParagraph(p1, '2. Arquitetura Local', leftX, ly, colW, fonts.bold, 12, 16);
  ly -= 4;
  drawParagraph(
    p1,
    'A extração de texto preserva coordenadas exatas enquanto o detector de layout identifica títulos, seções, tabelas e figuras. Este parágrafo continua no topo da segunda coluna para validar a união de blocos',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );

  let ry = colsTop;
  ry = drawParagraph(
    p1,
    'partidos entre colunas sem perda de acentuação ou inversão na ordem de leitura.',
    rightX,
    ry,
    colW,
    fonts.regular,
    9.5,
  );
  ry -= 10;
  ry = drawParagraph(p1, '2.1 Resultados Iniciais', rightX, ry, colW, fonts.bold, 11, 15);
  ry -= 4;
  ry = drawTable(
    p1,
    fonts,
    rightX,
    ry,
    [82, 74, 84],
    [
      ['Etapa', 'Motor', 'Tempo'],
      ['Layout', 'WebGPU', '150 ms'],
      ['Voz PT-BR', 'WebGPU', '340 ms'],
    ],
    'Tabela 1: Medições iniciais de latência no navegador.',
  );
  ry -= 6;
  drawBarChartFigure(
    p1,
    fonts,
    rightX,
    ry,
    colW,
    105,
    [
      { label: 'GPU', value: 90 },
      { label: 'WASM', value: 38 },
    ],
    'Figura 1: Comparação de velocidade entre WebGPU e WASM.',
  );
  drawFootnote(p1, fonts, '1. Nenhum byte do documento sai do computador do usuário.');

  const p2 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p2, fonts, 'Revista Brasileira de IA no Navegador — 2026', 'Página 2 de 3');
  ly = PAGE_H - MARGIN_TOP;
  ly = drawParagraph(p2, '3. Sincronia de Áudio e Texto', leftX, ly, colW, fonts.bold, 12, 16);
  ly -= 4;
  drawParagraph(
    p2,
    'Cada frase gera um trecho de áudio independente, garantindo destaque preciso e mudança instantânea de velocidade entre 0.5x e 4x sem reiniciar a fala.',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );
  ry = PAGE_H - MARGIN_TOP;
  ry = drawParagraph(p2, '4. Exportação em Markdown e MP3', rightX, ry, colW, fonts.bold, 12, 16);
  ry -= 4;
  drawParagraph(
    p2,
    'O mesmo modelo estruturado alimenta a leitura em voz alta, a cópia em Markdown limpo e a exportação em áudio MP3 mono codificado em fluxo.',
    rightX,
    ry,
    colW,
    fonts.regular,
    9.5,
  );

  const p3 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p3, fonts, 'Revista Brasileira de IA no Navegador — 2026', 'Página 3 de 3');
  ly = PAGE_H - MARGIN_TOP;
  drawParagraph(
    p3,
    '5. Conclusão. A terceira página confirma que cabeçalhos e rodapés repetidos são descartados de forma consistente em documentos em português.',
    leftX,
    ly,
    colW,
    fonts.regular,
    9.5,
  );

  return doc.save();
}

async function generatePt1Col(): Promise<Uint8Array> {
  const { doc, fonts } = await createBaseDoc();
  const contentW = PAGE_W - MARGIN_X * 2;

  const p1 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p1, fonts, 'Guia Técnico de Leitura Acessível — 2026', 'Página 1 de 2');
  let y = PAGE_H - MARGIN_TOP;
  y = drawParagraph(p1, 'Manual de Leitura Local com Voz Neural em Português', MARGIN_X, y, contentW, fonts.bold, 17, 22);
  y -= 8;
  y = drawParagraph(p1, '1. Visão Geral', MARGIN_X, y, contentW, fonts.bold, 13, 17);
  y -= 4;
  y = drawParagraph(
    p1,
    'Este documento de coluna única testa acentuação completa do português brasileiro: ação, coração, órgão, síntese, rápido, página e público. Também inclui uma lista, uma tabela e uma figura com legenda.',
    MARGIN_X,
    y,
    contentW,
    fonts.regular,
    10.5,
  );
  y -= 10;
  y = drawParagraph(
    p1,
    '- Execução integral no navegador com WebGPU e reserva em WASM.\n- Memória limpa ao fechar o documento.\n- Compatível com painel lateral de 360 pixels.',
    MARGIN_X + 12,
    y,
    contentW - 12,
    fonts.regular,
    10,
  );
  y -= 12;
  y = drawTable(
    p1,
    fonts,
    MARGIN_X,
    y,
    [180, 150, 169],
    [
      ['Recurso', 'Status', 'Observação'],
      ['Voz em português', 'Ativo', 'Supertonic 3 (ONNX)'],
      ['Exportação MP3', 'Ativo', 'Codificação em fluxo'],
    ],
    'Tabela 1: Recursos principais validados no fluxo em português.',
  );
  y -= 10;
  drawBarChartFigure(
    p1,
    fonts,
    MARGIN_X,
    y,
    contentW,
    115,
    [
      { label: 'PT-BR', value: 85 },
      { label: 'EN-US', value: 92 },
    ],
    'Figura 1: Qualidade percebida em português e inglês.',
  );
  drawFootnote(p1, fonts, '1. Gerado automaticamente pelo script de testes sintéticos.');

  const p2 = doc.addPage([PAGE_W, PAGE_H]);
  drawHeaderFooter(p2, fonts, 'Guia Técnico de Leitura Acessível — 2026', 'Página 2 de 2');
  y = PAGE_H - MARGIN_TOP;
  drawParagraph(
    p2,
    '2. Encerramento. A segunda página garante que a transição entre páginas preserve o fluxo contínuo da leitura.',
    MARGIN_X,
    y,
    contentW,
    fonts.regular,
    10.5,
  );

  return doc.save();
}

async function generateScannedOnly(): Promise<Uint8Array> {
  const { doc } = await createBaseDoc();
  const page = doc.addPage([PAGE_W, PAGE_H]);
  // Pure vector/raster drawing with zero PDF text layer operators.
  page.drawRectangle({
    x: 60,
    y: 120,
    width: PAGE_W - 120,
    height: PAGE_H - 240,
    color: rgb(0.95, 0.95, 0.94),
    borderColor: rgb(0.3, 0.3, 0.3),
    borderWidth: 1,
  });
  for (let i = 0; i < 12; i++) {
    page.drawRectangle({
      x: 90,
      y: PAGE_H - 180 - i * 36,
      width: 340 + ((i * 37) % 80),
      height: 10,
      color: rgb(0.25, 0.25, 0.25),
    });
  }
  return doc.save();
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const files: Array<[string, () => Promise<Uint8Array>]> = [
    ['synthetic-en-1col.pdf', generateEn1Col],
    ['synthetic-en-2col.pdf', generateEn2Col],
    ['synthetic-en-3col.pdf', generateEn3Col],
    ['synthetic-pt-1col.pdf', generatePt1Col],
    ['synthetic-pt-2col.pdf', generatePt2Col],
    ['synthetic-scanned.pdf', generateScannedOnly],
  ];

  for (const [name, gen] of files) {
    const bytes = await gen();
    const fullPath = path.join(OUT_DIR, name);
    fs.writeFileSync(fullPath, bytes);
    console.log(`Generated ${name} (${(bytes.byteLength / 1024).toFixed(1)} KB)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
