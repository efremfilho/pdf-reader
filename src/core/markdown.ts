/**
 * Converts the unified `Doc` model into clean GitHub-Flavored Markdown.
 *
 * Rules:
 * - Title -> `#`, Section headers -> `##`..`####`
 * - Paragraphs, grouped lists, fenced code blocks, math formulas
 * - Tables -> GFM table when grid reconstruction succeeded; otherwise caption + summary
 * - Figures -> blockquote with caption and optional "AI Summary" / "Resumo por IA" line
 * - Footnotes -> placed strictly at the end of the document
 * - Page headers and page footers never appear
 */

import type { Block, Doc } from './types.ts';

function escapeCell(cell: string): string {
  return cell.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

function formatGfmTable(rows: string[][]): string {
  const colCount = Math.max(...rows.map((r) => r.length));
  if (colCount < 2 || rows.length < 2) return '';

  const normalizeRow = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.map(escapeCell).join(' | ')} |`;
  };

  const header = normalizeRow(rows[0]!);
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const body = rows.slice(1).map(normalizeRow);
  return [header, sep, ...body].join('\n');
}

function summaryPrefix(lang: Doc['language']): string {
  return lang === 'pt' ? 'Resumo por IA' : 'AI Summary';
}

function renderTableBlock(block: Block, lang: Doc['language']): string {
  const parts: string[] = [];
  if (block.tableRows && block.tableRows.length >= 2 && block.tableRows[0]!.length >= 2) {
    if (block.caption) {
      parts.push(`*${block.caption.trim()}*`);
    }
    parts.push(formatGfmTable(block.tableRows));
    if (block.summary) {
      parts.push(`> **${summaryPrefix(lang)}:** ${block.summary.trim()}`);
    }
  } else {
    const label = block.caption?.trim() || (lang === 'pt' ? 'Tabela' : 'Table');
    const lines = [`> **${label}**`];
    if (block.summary) {
      lines.push(`> **${summaryPrefix(lang)}:** ${block.summary.trim()}`);
    }
    parts.push(lines.join('\n'));
  }
  return parts.join('\n\n');
}

function renderFigureBlock(block: Block, lang: Doc['language']): string {
  const fallbackLabel = lang === 'pt' ? 'Figura' : 'Figure';
  const caption = block.caption?.trim() || block.text.trim() || fallbackLabel;
  const lines = [`> ${caption}`];
  if (block.summary) {
    lines.push(`> **${summaryPrefix(lang)}:** ${block.summary.trim()}`);
  }
  return lines.join('\n');
}

export function docToMarkdown(doc: Doc): string {
  const sections: string[] = [];
  const footnotes: Block[] = [];
  let listBuffer: string[] = [];

  const flushList = () => {
    if (listBuffer.length > 0) {
      sections.push(listBuffer.join('\n'));
      listBuffer = [];
    }
  };

  for (const block of doc.blocks) {
    if (block.type === 'footnote') {
      footnotes.push(block);
      continue;
    }

    if (block.type === 'list_item') {
      const cleaned = block.text.replace(/^[-•*▪◦‣]\s+/, '').trim();
      if (cleaned) listBuffer.push(`- ${cleaned}`);
      continue;
    }

    flushList();

    switch (block.type) {
      case 'title': {
        const text = block.text.trim();
        if (text) sections.push(`# ${text}`);
        break;
      }
      case 'heading': {
        const level = Math.max(2, Math.min(4, block.level ?? 2));
        const text = block.text.trim();
        if (text) sections.push(`${'#'.repeat(level)} ${text}`);
        break;
      }
      case 'paragraph': {
        const text = block.text.trim();
        if (text) sections.push(text);
        break;
      }
      case 'code': {
        const text = block.text.trim();
        if (text) sections.push(`\`\`\`\n${text}\n\`\`\``);
        break;
      }
      case 'formula': {
        const text = block.text.trim();
        if (text) sections.push(`$$\n${text}\n$$`);
        break;
      }
      case 'table': {
        const md = renderTableBlock(block, doc.language);
        if (md) sections.push(md);
        break;
      }
      case 'figure': {
        const md = renderFigureBlock(block, doc.language);
        if (md) sections.push(md);
        break;
      }
    }
  }

  flushList();

  if (footnotes.length > 0) {
    const heading = doc.language === 'pt' ? 'Notas de rodapé' : 'Footnotes';
    const noteLines = footnotes.map((fn, idx) => {
      const text = fn.text.trim();
      const numbered = /^(\d+)[.)]\s+(.*)$/.exec(text);
      if (numbered) {
        return `[^${numbered[1]}]: ${numbered[2]!.trim()}`;
      }
      return `[^${idx + 1}]: ${text}`;
    });
    sections.push(`---\n\n## ${heading}\n\n${noteLines.join('\n')}`);
  }

  return sections.join('\n\n').trim() + (sections.length > 0 ? '\n' : '');
}
