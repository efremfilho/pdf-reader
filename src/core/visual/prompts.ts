/**
 * Pure prompt construction and spoken-summary sanitization for tables and figures.
 * Always passes extracted PDF table cells alongside the cropped image so the
 * model never hallucinates numbers.
 */

import type { VisualSummarizeInput } from './types.ts';

const MAX_CELL_TEXT_CHARS = 1600;

export function formatTableDataForPrompt(
  tableRows?: string[][],
  rawTableText?: string,
): string {
  if (tableRows && tableRows.length > 0) {
    const lines = tableRows.map((row) => row.map((c) => c.trim()).join(' | '));
    const joined = lines.join('\n');
    return joined.length > MAX_CELL_TEXT_CHARS
      ? `${joined.slice(0, MAX_CELL_TEXT_CHARS)}…`
      : joined;
  }
  if (rawTableText && rawTableText.trim()) {
    const clean = rawTableText.replace(/\s+/g, ' ').trim();
    return clean.length > MAX_CELL_TEXT_CHARS
      ? `${clean.slice(0, MAX_CELL_TEXT_CHARS)}…`
      : clean;
  }
  return '';
}

export function buildVisualSummaryPrompt(input: VisualSummarizeInput): string {
  const isPt = input.lang === 'pt';
  const kindLabel =
    input.kind === 'table'
      ? isPt
        ? 'esta tabela'
        : 'this table'
      : isPt
        ? 'esta figura ou gráfico'
        : 'this figure or chart';

  const parts: string[] = [];

  if (isPt) {
    parts.push(
      `Resuma ${kindLabel} em uma ou duas frases curtas e naturais em português do Brasil, escritas para serem ouvidas em voz alta.`,
      'Explique a principal conclusão ou comparação sem ler célula por célula e sem usar listas ou formatação Markdown.',
      'Use apenas os dados fornecidos e não invente números.',
    );
  } else {
    parts.push(
      `Summarize ${kindLabel} in one or two short, natural sentences in English, written to be spoken aloud.`,
      'Highlight the main takeaway or comparison without reading cell by cell and without lists or Markdown formatting.',
      'Use only the provided data and never invent numbers.',
    );
  }

  if (input.caption?.trim()) {
    parts.push(`${isPt ? 'Legenda' : 'Caption'}: ${input.caption.trim()}`);
  }

  if (input.kind === 'table') {
    const tableData = formatTableDataForPrompt(input.tableRows, input.rawTableText);
    if (tableData) {
      parts.push(
        `${isPt ? 'Texto extraído das células da tabela (use exatamente estes valores)' : 'Extracted table cell text (use these exact values)'}:\n${tableData}`,
      );
    }
  } else if (input.figureText?.trim()) {
    const cleanFigText = input.figureText.replace(/\s+/g, ' ').trim().slice(0, 900);
    parts.push(
      `${isPt ? 'Rótulos e textos extraídos dentro da figura (use estes dados como apoio)' : 'Labels and text extracted inside the figure (use as reference)'}:\n${cleanFigText}`,
    );
  }

  return parts.join('\n\n');
}

/**
 * Strips thinking tags, Markdown syntax, and excess verbosity so the summary
 * reads cleanly as 1–2 spoken sentences.
 */
export function cleanSpokenSummary(raw: string): string {
  let text = raw
    // Strip any model thinking tags defensively.
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/<\/?think>/gi, ' ')
    // Strip Markdown emphasis/headings/bullets before prefix cleanup.
    .replace(/[*_`#]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()
    // Strip common prefixes like "Summary:" / "Resumo por IA:"
    .replace(/^(?:(?:AI\s+)?Summary|Resumo(?:\s+por\s+IA)?)\s*:\s*/i, '')
    .trim();

  if (!text) return '';

  // Keep at most 2 concise sentences if the model rambled.
  const sentences = text.match(/[^.!?]+[.!?]+(?:\s|$)|[^.!?]+$/g);
  if (sentences && sentences.length > 2) {
    text = sentences
      .slice(0, 2)
      .map((s) => s.trim())
      .join(' ');
  }

  if (text && !/[.!?…]$/.test(text)) {
    text += '.';
  }
  return text.trim();
}
