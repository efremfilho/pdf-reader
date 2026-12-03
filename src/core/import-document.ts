import type { OfficeContentNode } from '@jose.espana/docstream';
import { detectLanguage, splitSentences } from './text-utils.ts';
import type { Block, Doc } from './types.ts';

const textFormats = ['txt', 'md', 'markdown', 'html', 'htm'];
const officeFormats = ['doc', 'docx', 'odt', 'rtf', 'xls', 'xlsx', 'ods', 'ppt', 'pptx', 'odp'];
export const acceptedDocuments = ['pdf', ...textFormats, ...officeFormats].map(ext => '.' + ext).join(',');

export function documentExtension(name: string): string {
  return /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
}

export function supportsDocument(name: string): boolean {
  const ext = documentExtension(name);
  return ext === 'pdf' || textFormats.includes(ext) || officeFormats.includes(ext);
}

interface TextBlock {
  type: Block['type'];
  text: string;
  pageIndex?: number;
  level?: number;
}

function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes.includes(0)) throw new Error('Arquivo de texto binário ou com codificação desconhecida.');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

function htmlBlocks(html: string): TextBlock[] {
  // Template contents remain inert. Only extracted text enters the reader.
  const template = document.createElement('template');
  template.innerHTML = html;
  const blocks: TextBlock[] = [];
  let inline = '';
  const flush = (type: Block['type'] = 'paragraph', level?: number) => {
    if (inline.trim()) blocks.push({ type, text: inline.trim(), level });
    inline = '';
  };
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      inline += node.textContent;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.localName;
    if (['script', 'style', 'template', 'iframe', 'title', 'head', 'noscript', 'svg'].includes(tag)) return;
    if (tag === 'br') { inline += '\n'; return; }
    if (tag === 'img') { inline += el.getAttribute('alt') ?? ''; return; }
    if (tag === 'td' || tag === 'th') inline += ' ';
    const heading = /^h[1-6]$/.test(tag);
    const container = heading || ['article', 'section', 'blockquote', 'div', 'p', 'li', 'tr', 'pre'].includes(tag);
    if (container) flush();
    for (const child of el.childNodes) walk(child);
    if (container) {
      const type = heading ? (tag === 'h1' ? 'title' : 'heading') : tag === 'li' ? 'list_item' : tag === 'pre' ? 'code' : 'paragraph';
      flush(type, heading ? Number(tag[1]) : undefined);
    }
  };
  for (const child of template.content.childNodes) walk(child);
  flush();
  return blocks;
}

function officeContent(bytes: Uint8Array, signal: AbortSignal): Promise<OfficeContentNode[]> {
  signal.throwIfAborted();
  const base = new URL(import.meta.env.BASE_URL, document.baseURI);
  const worker = new Worker(new URL('office-reader.js', base));
  let abort: () => void;
  return new Promise<OfficeContentNode[]>((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = event => reject(new Error(event.message));
    worker.onmessageerror = () => reject(new Error('Resposta inválida do importador.'));
    worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.content);
    // Preserve the caller's bytes for local session recovery.
    const copy = bytes.slice().buffer;
    worker.postMessage({ bytes: copy }, [copy]);
  }).finally(() => {
    signal.removeEventListener('abort', abort);
    worker.terminate();
  });
}

function officeBlocks(content: OfficeContentNode[]): TextBlock[] {
  const blocks: TextBlock[] = [];
  let pageIndex = 0;
  let sections = 0;
  const walk = (node: OfficeContentNode) => {
    if (node.type === 'header' || node.type === 'footer') return;
    if (node.type === 'page' || node.type === 'slide' || node.type === 'sheet') pageIndex = sections++;
    if (node.type === 'row') {
      const text = (node.children ?? []).map(cell => cell.text).filter(Boolean).join(' · ');
      blocks.push({ type: 'paragraph', text: text || node.text || '', pageIndex });
    } else if (node.children?.length && ['table', 'sheet', 'slide', 'page', 'drawing'].includes(node.type)) {
      node.children.forEach(walk);
    } else if (node.text) {
      const level = node.metadata && 'level' in node.metadata ? Number(node.metadata.level) : undefined;
      const type = node.type === 'heading' ? (level === 1 ? 'title' : 'heading') : node.type === 'list' ? 'list_item' : node.type === 'note' ? 'footnote' : 'paragraph';
      blocks.push({ type, text: node.text, pageIndex, level });
    } else {
      node.children?.forEach(walk);
    }
  };
  content.forEach(walk);
  return blocks;
}

export async function importTextDocument(name: string, bytes: Uint8Array, signal: AbortSignal): Promise<Doc> {
  const ext = documentExtension(name);
  let source: TextBlock[];
  if (officeFormats.includes(ext)) {
    source = officeBlocks(await officeContent(bytes, signal));
  } else {
    const text = decodeText(bytes);
    if (ext === 'md' || ext === 'markdown') {
      const { marked } = await import('marked');
      source = htmlBlocks(await marked.parse(text));
    } else if (ext === 'html' || ext === 'htm') {
      source = htmlBlocks(text);
    } else if (ext === 'txt') {
      source = text.split(/\r\n?|\n/).map(line => ({ type: 'paragraph', text: line }));
    } else {
      throw new Error('Formato de documento desconhecido.');
    }
  }
  signal.throwIfAborted();
  source = source.filter(block => block.text.trim());
  if (!source.length) throw new Error('O documento está vazio ou não contém texto legível.');
  const language = detectLanguage(source.slice(0, 100).map(block => block.text).join('\n'));
  const blocks = source.map((block, i): Block => {
    const id = 'text-' + i;
    return {
      ...block, id, pageIndex: block.pageIndex ?? 0, bbox: { x0: 0, x1: 0, y0: 0, y1: 0 },
      sentences: splitSentences(block.text, language, id),
    };
  });
  const pageCount = blocks[blocks.length - 1]!.pageIndex + 1;
  return { language, blocks, pageCount, processedPages: pageCount, pagesDebug: [], analyzerUsed: 'native', isScanned: false };
}
