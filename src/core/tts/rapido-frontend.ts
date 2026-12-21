/**
 * Pure TypeScript Brazilian Portuguese (`pt-BR`) text frontend for Rápido TTS
 * (`edwixx/rapido-tts` / `OpenVoiceOS-Model-Exports/rapido-pt_br-edwixx-graphemes`, Apache-2.0, 48 kHz).
 *
 * Converts raw written Portuguese (numbers, R$, dates, times, percentages,
 * ordinals, Roman numerals, units, abbreviations, and common tech loanwords)
 * directly into Rápido's 50-character grapheme alphabet and computes word/frame
 * layouts for both ONNX inference and native per-word timestamps.
 */

import type { WordTiming } from './types.ts';

export const RAPIDO_LETTERS = 'abcdefghijklmnopqrstuvwxyzáàâãçéêíóôõúü';
export const RAPIDO_PUNCT = ".,?!;:-'";
export const RAPIDO_VOCAB_LIST: readonly string[] = [
  '<pad>',
  '<unk>',
  ' ',
  ...Array.from(RAPIDO_LETTERS),
  ...Array.from(RAPIDO_PUNCT),
];

export const RAPIDO_DEFAULT_VOCAB: Readonly<Record<string, number>> = Object.fromEntries(
  RAPIDO_VOCAB_LIST.map((ch, idx) => [ch, idx]),
);

const BOUNDARY_CHARS = new Set([' ', '.', '?', '!', ',', ':', ';']);
const MAX_WORD_FRAMES = 250;

const UNITS_0_19 = [
  'zero',
  'um',
  'dois',
  'três',
  'quatro',
  'cinco',
  'seis',
  'sete',
  'oito',
  'nove',
  'dez',
  'onze',
  'doze',
  'treze',
  'quatorze',
  'quinze',
  'dezesseis',
  'dezessete',
  'dezoito',
  'dezenove',
];

const TENS = [
  '',
  '',
  'vinte',
  'trinta',
  'quarenta',
  'cinquenta',
  'sessenta',
  'setenta',
  'oitenta',
  'noventa',
];

const HUNDREDS = [
  '',
  'cento',
  'duzentos',
  'trezentos',
  'quatrocentos',
  'quinhentos',
  'seiscentos',
  'setecentos',
  'oitocentos',
  'novecentos',
];

const ORDINAL_UNITS = [
  '',
  'primeiro',
  'segundo',
  'terceiro',
  'quarto',
  'quinto',
  'sexto',
  'sétimo',
  'oitavo',
  'nono',
];

const ORDINAL_TENS = [
  '',
  'décimo',
  'vigésimo',
  'trigésimo',
  'quadragésimo',
  'quinquagésimo',
  'sexagésimo',
  'septuagésimo',
  'octogésimo',
  'nonagésimo',
];

const MONTHS = [
  'janeiro',
  'fevereiro',
  'março',
  'abril',
  'maio',
  'junho',
  'julho',
  'agosto',
  'setembro',
  'outubro',
  'novembro',
  'dezembro',
];

const ABBREV: Readonly<Record<string, string>> = {
  'sr.': 'senhor',
  'sra.': 'senhora',
  'srta.': 'senhorita',
  'dr.': 'doutor',
  'dra.': 'doutora',
  'prof.': 'professor',
  'profa.': 'professora',
  'sto.': 'santo',
  'sta.': 'santa',
  'av.': 'avenida',
  'r.': 'rua',
  'etc.': 'etcétera',
  'ex.': 'exemplo',
  'obs.': 'observação',
  'pág.': 'página',
  'p.': 'página',
  'tel.': 'telefone',
  'n.º': 'número',
  'nº': 'número',
  'n°': 'número',
  'no.': 'número',
  'vs.': 'versus',
  'aprox.': 'aproximadamente',
};

const UNIT_WORDS: Readonly<Record<string, string>> = {
  'km/h': 'quilômetros por hora',
  km: 'quilômetros',
  kg: 'quilos',
  mm: 'milímetros',
  cm: 'centímetros',
  ml: 'mililitros',
  min: 'minutos',
  gb: 'gigabytes',
  mb: 'megabytes',
  '°c': 'graus celsius',
  '°': 'graus',
  g: 'gramas',
  m: 'metros',
  l: 'litros',
  s: 'segundos',
  h: 'horas',
};

/**
 * Common English / tech loanwords frequently found in Brazilian journalism and papers,
 * mapped to natural Brazilian Portuguese phonetic spellings so grapheme-based Rápido
 * pronounces them the way a Brazilian speaker actually says them.
 */
const PT_LOANWORDS: Readonly<Record<string, string>> = {
  software: 'sóftuer',
  softwares: 'sóftuers',
  hardware: 'rárduer',
  nvidia: 'enevídia',
  startup: 'istartãpi',
  startups: 'istartãpis',
  pdf: 'pê dê éfe',
  pdfs: 'pê dê éfes',
  ia: 'i á',
  ai: 'ei ái',
  online: 'onláine',
  offline: 'ofláine',
  site: 'sáite',
  sites: 'sáites',
  website: 'uébisáite',
  download: 'daunlôudi',
  downloads: 'daunlôudis',
  upload: 'âplôudi',
  email: 'imêiu',
  'e-mail': 'imêiu',
  emails: 'imêius',
  smartphone: 'ismartifône',
  smartphones: 'ismartifônes',
  web: 'uébi',
  app: 'épi',
  apps: 'épis',
  streaming: 'istríming',
  browser: 'bráuzer',
  cloud: 'cláudi',
  chat: 'chéti',
  chip: 'chípi',
  chips: 'chípis',
  podcast: 'podiquésti',
  design: 'dizáine',
  marketing: 'márquetim',
  feedback: 'fidibéqui',
  ranking: 'rânquim',
  status: 'istátus',
  'c-level': 'cê lével',
  whatsapp: 'uátisápi',
  google: 'gúgou',
  apple: 'épou',
  microsoft: 'maicrossófiti',
  openai: 'ôupen ei ái',
  llm: 'éle éle ême',
  gpu: 'gê pê u',
  cpu: 'cê pê u',
  webgpu: 'uébi gê pê u',
  wasm: 'uázem',
  onnx: 'ôenex',
  markdown: 'márquidaun',
  mp3: 'ême pê três',
  wav: 'uéivi',
  layout: 'leiáuti',
  player: 'plêier',
  buffer: 'bâfer',
};

const FEM_NOUNS = new Set([
  'pessoa', 'pessoas', 'hora', 'horas', 'criança', 'crianças', 'vez', 'vezes',
  'semana', 'semanas', 'mulher', 'mulheres', 'cidade', 'cidades', 'casa', 'casas',
  'vaga', 'vagas', 'família', 'famílias', 'empresa', 'empresas', 'escola', 'escolas',
  'página', 'páginas', 'moeda', 'moedas', 'unidade', 'unidades', 'tonelada', 'toneladas',
  'noite', 'noites', 'mãe', 'mães', 'filha', 'filhas', 'aluna', 'alunas', 'frase', 'frases',
  'década', 'décadas', 'tabela', 'tabelas', 'figura', 'figuras', 'seção', 'seções',
  'parte', 'partes', 'linha', 'linhas', 'palavra', 'palavras', 'questão', 'questões',
  'região', 'regiões', 'nação', 'nações', 'edição', 'edições', 'medalha', 'medalhas',
  'cópia', 'cópias', 'máquina', 'máquinas', 'fábrica', 'fábricas',
]);

const MASC_A = new Set([
  'dia', 'dias', 'mapa', 'mapas', 'problema', 'problemas', 'sistema', 'sistemas',
  'programa', 'programas', 'tema', 'temas', 'clima', 'planeta', 'planetas',
  'idioma', 'idiomas', 'poema', 'poemas', 'cinema', 'cinemas', 'atleta', 'atletas',
  'jornalista', 'artista', 'artistas', 'turista', 'turistas',
]);

const ROMAN_VAL: Readonly<Record<string, number>> = {
  I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000,
};

const ROMAN_CTX_RE =
  /\b(século|séculos|capítulo|capítulos|volume|tomo|parte|ato|livro|papa|rei|rainha|dom|dona|pio|joão|pedro|luís|henrique|elizabeth|guerra mundial|bienal|edição|congresso|fórum)\s+([IVXLCDM]{1,7})\b/gi;

const ROMAN_ORDINAL_CTX = new Set([
  'papa', 'rei', 'rainha', 'dom', 'dona', 'pio', 'joão', 'pedro', 'luís', 'henrique', 'elizabeth',
]);

export function ptCardinalToWords(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n);
  const int = Math.floor(n);
  if (int < 20) return UNITS_0_19[int]!;
  if (int < 100) {
    const t = Math.floor(int / 10);
    const u = int % 10;
    return u === 0 ? TENS[t]! : `${TENS[t]} e ${UNITS_0_19[u]}`;
  }
  if (int === 100) return 'cem';
  if (int < 1000) {
    const h = Math.floor(int / 100);
    const rem = int % 100;
    return rem === 0 ? HUNDREDS[h]! : `${HUNDREDS[h]} e ${ptCardinalToWords(rem)}`;
  }
  if (int < 1_000_000) {
    const k = Math.floor(int / 1000);
    const rem = int % 1000;
    const prefix = k === 1 ? 'mil' : `${ptCardinalToWords(k)} mil`;
    if (rem === 0) return prefix;
    const sep = rem < 100 || rem % 100 === 0 ? ' e ' : ' ';
    return `${prefix}${sep}${ptCardinalToWords(rem)}`;
  }
  if (int < 1_000_000_000) {
    const m = Math.floor(int / 1_000_000);
    const rem = int % 1_000_000;
    const prefix = m === 1 ? 'um milhão' : `${ptCardinalToWords(m)} milhões`;
    if (rem === 0) return prefix;
    const sep = rem < 100 || rem % 1000 === 0 ? ' e ' : ' ';
    return `${prefix}${sep}${ptCardinalToWords(rem)}`;
  }
  return String(int)
    .split('')
    .map((d) => UNITS_0_19[Number(d)] ?? d)
    .join(' ');
}

export function ptOrdinalToWords(n: number, feminine = false): string {
  if (!Number.isFinite(n) || n <= 0 || n >= 100) {
    return ptCardinalToWords(n);
  }
  const t = Math.floor(n / 10);
  const u = n % 10;
  const parts: string[] = [];
  if (t > 0 && ORDINAL_TENS[t]) parts.push(ORDINAL_TENS[t]!);
  if (u > 0 && ORDINAL_UNITS[u]) parts.push(ORDINAL_UNITS[u]!);
  const raw = parts.join(' ');
  if (!feminine) return raw;
  return raw
    .split(' ')
    .map((w) => (w.endsWith('o') ? `${w.slice(0, -1)}a` : w))
    .join(' ');
}

function toFeminineCardinal(words: string): string {
  return words
    .split(' ')
    .map((w) => {
      if (w === 'um') return 'uma';
      if (w === 'dois') return 'duas';
      if (w === 'quinhentos') return 'quinhentas';
      if (w.endsWith('entos')) return `${w.slice(0, -1)}as`.replace(/osas$/, 'as');
      return w;
    })
    .join(' ');
}

function isFeminineNoun(word: string): boolean {
  const w = word.toLowerCase().replace(/[.,;:!?]+$/g, '');
  if (MASC_A.has(w)) return false;
  if (FEM_NOUNS.has(w)) return true;
  return w.length > 3 && (w.endsWith('as') || w.endsWith('a')) && !w.endsWith('ma');
}

function parseBrNumber(raw: string): { isFloat: boolean; value: number; wholeStr: string; fracStr: string } {
  let s = raw.trim().replace(/[.,]+$/, '');
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
    s = s.replace(/\./g, '');
  }
  if (s.includes(',')) {
    const [w, f] = s.split(',');
    return {
      isFloat: true,
      value: Number(`${w}.${f}`),
      wholeStr: w ?? '0',
      fracStr: f ?? '0',
    };
  }
  return {
    isFloat: false,
    value: Number(s),
    wholeStr: s,
    fracStr: '',
  };
}

function numberToSpoken(raw: string): string {
  const digitsOnly = raw.replace(/\D/g, '');
  if (digitsOnly.length >= 10 && !raw.includes(',') && !raw.includes('.')) {
    return digitsOnly
      .split('')
      .map((d) => UNITS_0_19[Number(d)] ?? d)
      .join(' ');
  }
  const parsed = parseBrNumber(raw);
  if (parsed.isFloat) {
    const whole = ptCardinalToWords(Number(parsed.wholeStr));
    const frac =
      parsed.fracStr.startsWith('0') || parsed.fracStr.length > 2
        ? parsed.fracStr
            .split('')
            .map((d) => UNITS_0_19[Number(d)] ?? d)
            .join(' ')
        : ptCardinalToWords(Number(parsed.fracStr));
    return `${whole} vírgula ${frac}`;
  }
  return ptCardinalToWords(parsed.value);
}

function romanToInt(r: string): number {
  let total = 0;
  let prev = 0;
  for (let i = r.length - 1; i >= 0; i--) {
    const v = ROMAN_VAL[r[i]!.toUpperCase()] ?? 0;
    total = v < prev ? total - v : total + v;
    if (v > prev) prev = v;
  }
  return total;
}

/**
 * Normalizes written Brazilian Portuguese into Rápido's clean lowercase grapheme alphabet.
 */
export function normalizePtBrForRapido(input: string): string {
  let t = ` ${input
    .replace(/[\u2018\u2019´`]/g, "'")
    .replace(/[\u201C\u201D„«»]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/…/g, '...')
    .replace(/\u00a0/g, ' ')} `;

  // Phone numbers
  t = t.replace(
    /\((\d{2})\)\s*(\d{4,5})[-\s]?(\d{4})/g,
    (_, ddd: string, a: string, b: string) =>
      ` ${numberToSpoken(ddd)}, ${a.split('').map((c) => UNITS_0_19[Number(c)]).join(' ')}, ${b.split('').map((c) => UNITS_0_19[Number(c)]).join(' ')} `,
  );

  // Roman numerals with context
  t = t.replace(ROMAN_CTX_RE, (_, ctx: string, rom: string) => {
    const n = romanToInt(rom);
    if (n <= 0) return `${ctx} ${rom}`;
    if (ROMAN_ORDINAL_CTX.has(ctx.toLowerCase()) && n <= 10) {
      return `${ctx} ${ptOrdinalToWords(n)}`;
    }
    return `${ctx} ${ptCardinalToWords(n)}`;
  });

  // Brazilian currency: R$ 1.299,90
  t = t.replace(
    /R\$\s*(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)/g,
    (_, numStr: string) => {
      const parsed = parseBrNumber(numStr);
      const reais = Math.floor(parsed.value);
      const cents = parsed.isFloat ? Math.round((parsed.value - reais) * 100) : 0;
      const parts: string[] = [];
      if (reais > 0) {
        const de = reais >= 1_000_000 && reais % 1_000_000 === 0 ? ' de' : '';
        parts.push(`${ptCardinalToWords(reais)}${de} ${reais === 1 ? 'real' : 'reais'}`);
      }
      if (cents > 0) {
        parts.push(`${ptCardinalToWords(cents)} ${cents === 1 ? 'centavo' : 'centavos'}`);
      }
      return ` ${parts.length > 0 ? parts.join(' e ') : 'zero reais'} `;
    },
  );

  // Percentages
  t = t.replace(
    /(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)\s*%/g,
    (_, numStr: string) => ` ${numberToSpoken(numStr)} por cento `,
  );

  // Dates: 05/11/2026
  t = t.replace(
    /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g,
    (full, dStr: string, mStr: string, yStr?: string) => {
      const d = Number(dStr);
      const mo = Number(mStr);
      if (d < 1 || d > 31 || mo < 1 || mo > 12) return full;
      const day = d === 1 ? 'primeiro' : ptCardinalToWords(d);
      let out = ` ${day} de ${MONTHS[mo - 1]}`;
      if (yStr) {
        let y = Number(yStr);
        if (yStr.length === 2) y += y < 50 ? 2000 : 1900;
        out += ` de ${ptCardinalToWords(y)}`;
      }
      return `${out} `;
    },
  );

  // Times: 14h30, 14:30, 9h
  t = t.replace(
    /\b(\d{1,2})(?::|h)(\d{2})\b(?:min)?/gi,
    (full, hStr: string, mStr: string) => {
      const h = Number(hStr);
      const mi = Number(mStr);
      if (h > 24 || mi > 59) return full;
      const hs = `${toFeminineCardinal(ptCardinalToWords(h))} ${h === 1 ? 'hora' : 'horas'}`;
      if (mi === 0) return ` ${hs} `;
      const ms = mi === 1 || mi === 2 ? toFeminineCardinal(ptCardinalToWords(mi)) : ptCardinalToWords(mi);
      return ` ${hs} e ${ms} ${mi === 1 ? 'minuto' : 'minutos'} `;
    },
  );
  t = t.replace(/\b(\d{1,2})h\b/gi, (full, hStr: string) => {
    const h = Number(hStr);
    if (h > 24) return full;
    return ` ${toFeminineCardinal(ptCardinalToWords(h))} ${h === 1 ? 'hora' : 'horas'} `;
  });

  // Abbreviations
  t = t.replace(
    /(?<![\w.])(aprox\.|profa\.|prof\.|srta\.|pág\.|obs\.|etc\.|tel\.|sra\.|dra\.|sto\.|sta\.|n\.º|vs\.|sr\.|dr\.|av\.|ex\.|no\.|nº|n°|r\.|p\.)(?=\s)/gi,
    (m) => ABBREV[m.toLowerCase()] ?? m,
  );

  // Units after numbers
  t = t.replace(
    /(\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?)\s*(km\/h|km|kg|mm|cm|ml|min|gb|mb|°\s*c|°|g|m|l|s|h)\b/gi,
    (_, numStr: string, unit: string) => {
      const key = unit.toLowerCase().replace(/\s+/g, '');
      return `${numStr} ${UNIT_WORDS[key] ?? unit}`;
    },
  );

  // Ordinals: 1º, 2ª
  t = t.replace(/(\d+)\s*[º°]/g, (_, nStr: string) => ` ${ptOrdinalToWords(Number(nStr), false)} `);
  t = t.replace(/(\d+)\s*ª/g, (_, nStr: string) => ` ${ptOrdinalToWords(Number(nStr), true)} `);

  // Feminine agreement for cardinals before feminine nouns
  t = t.replace(
    /(?<![\d.,])(\d{1,3}(?:\.\d{3})+|\d+)\s+([A-Za-zÀ-ÖØ-öø-ÿ]+)/g,
    (full, numStr: string, noun: string) => {
      if (numStr.includes(',')) return full;
      const parsed = parseBrNumber(numStr);
      let words = ptCardinalToWords(parsed.value);
      if (isFeminineNoun(noun)) {
        words = toFeminineCardinal(words);
      }
      return ` ${words} ${noun}`;
    },
  );

  // Remaining numbers
  t = t.replace(/\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?/g, (m) => ` ${numberToSpoken(m)} `);

  // Symbols
  t = t
    .replace(/&/g, ' e ')
    .replace(/@/g, ' arroba ')
    .replace(/\+/g, ' mais ')
    .replace(/=/g, ' igual a ');

  // Loanword respellings (whole words only, case-insensitive)
  t = t.replace(/\b([A-Za-zÀ-ÖØ-öø-ÿ]+(?:-[A-Za-zÀ-ÖØ-öø-ÿ]+)?)\b/g, (word) => {
    const key = word.toLowerCase();
    return PT_LOANWORDS[key] ?? word;
  });

  // Restrict to Rápido's 50-char alphabet
  const lower = t.toLowerCase().normalize('NFC');
  let filtered = '';
  for (const ch of lower) {
    if (RAPIDO_LETTERS.includes(ch) || RAPIDO_PUNCT.includes(ch) || ch === ' ') {
      filtered += ch;
    } else if ('"()[]{}|/\\'.includes(ch)) {
      filtered += ' ';
    } else {
      const base = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
      filtered += base && Array.from(base).every((c) => RAPIDO_LETTERS.includes(c)) ? base : ' ';
    }
  }

  return filtered
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,?!;:])/g, '$1')
    .replace(/([.,?!;:])\1+/g, '$1')
    .replace(/\.\./g, '.')
    .replace(/^[\s\-']+|[\s\-']+$/g, '');
}

/**
 * Splits normalized Brazilian Portuguese text into clause-sized chunks (<= `maxChars`)
 * so synthesis latency stays snappy and memory usage stays bounded on mobile devices.
 */
export function chunkNormalizedRapidoText(normalized: string, maxChars = 175): string[] {
  const clean = normalized.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks: string[] = [];
  let rem = clean;

  while (rem.length > maxChars) {
    const slice = rem.slice(0, maxChars);
    let splitAt = -1;
    for (const sep of ['. ', '! ', '? ', '; ', ': ', ', ', ' - ', ' ']) {
      const idx = slice.lastIndexOf(sep);
      if (idx >= Math.floor(maxChars * 0.45)) {
        splitAt = idx + sep.length;
        break;
      }
    }
    if (splitAt <= 0) splitAt = maxChars;
    const part = rem.slice(0, splitAt).trim();
    if (part) chunks.push(part);
    rem = rem.slice(splitAt).trim();
  }
  if (rem) chunks.push(rem);
  return chunks;
}

export interface RapidoWordLayout {
  tokenIds: number[];
  word: BigInt64Array;
  wordStart: BigInt64Array;
  words: string[];
}

/**
 * Mirrors `phoonnx/engines/rapido.py`'s `word_layout()` exactly and extracts
 * each word's surface text so per-word frame counts map straight into `WordTiming[]`.
 */
export function buildRapidoWordLayout(
  normalizedChunk: string,
  vocab: Readonly<Record<string, number>> = RAPIDO_DEFAULT_VOCAB,
): RapidoWordLayout {
  const chars = Array.from(normalizedChunk);
  const tokenIds = chars.map((ch) => vocab[ch] ?? 1);
  const boundaryIds = new Set<number>();
  for (const ch of BOUNDARY_CHARS) {
    const id = vocab[ch];
    if (id !== undefined) boundaryIds.add(id);
  }

  const L = tokenIds.length;
  const word = new BigInt64Array(L);
  const wordStart = new BigInt64Array(L);
  const firstOfWord: number[] = [];
  const wordBuffers: string[] = [];

  let curWord = -1;
  for (let i = 0; i < L; i++) {
    const id = tokenIds[i]!;
    const isB = boundaryIds.has(id);
    const prevB = i === 0 ? true : boundaryIds.has(tokenIds[i - 1]!);
    if (!isB && prevB) {
      curWord++;
      firstOfWord.push(i);
      wordBuffers.push('');
    }
    if (firstOfWord.length === 0) {
      firstOfWord.push(0);
      wordBuffers.push('');
      curWord = 0;
    }
    const wIdx = Math.max(0, curWord);
    word[i] = BigInt(wIdx);
    wordStart[i] = BigInt(firstOfWord[wIdx]!);
    if (!isB) {
      wordBuffers[wIdx] = `${wordBuffers[wIdx]!}${chars[i]!}`;
    }
  }

  return { tokenIds, word, wordStart, words: wordBuffers };
}

/**
 * Computes whole frame counts per word (1 frame = 1920 samples = 40 ms at 48 kHz)
 * and builds the aligner's `frame_word` / `frame_pos` tensors plus native `WordTiming[]`.
 */
export function buildRapidoFrameLayout(
  durations: ArrayLike<number>,
  layout: RapidoWordLayout,
  hopLength = 1920,
  sampleRate = 48_000,
  timeOffsetSec = 0,
): {
  frameWord: BigInt64Array;
  framePos: Float32Array;
  totalFrames: number;
  wordTimings: WordTiming[];
} {
  const numWords = Math.max(1, layout.words.length);
  const totals = new Float32Array(numWords);
  for (let i = 0; i < layout.word.length; i++) {
    const wIdx = Number(layout.word[i]!);
    const d = Number(durations[i] ?? 0);
    if (Number.isFinite(d) && d > 0) {
      totals[wIdx] = (totals[wIdx] ?? 0) + d;
    }
  }

  const counts = new Int32Array(numWords);
  let totalFrames = 0;
  for (let w = 0; w < numWords; w++) {
    const c = Math.max(1, Math.min(MAX_WORD_FRAMES, Math.round(totals[w]!)));
    counts[w] = c;
    totalFrames += c;
  }

  const frameWord = new BigInt64Array(totalFrames);
  const framePos = new Float32Array(totalFrames);
  const wordTimings: WordTiming[] = [];
  const secPerFrame = hopLength / sampleRate;

  let frameCursor = 0;
  for (let w = 0; w < numWords; w++) {
    const c = counts[w]!;
    const startSec = timeOffsetSec + frameCursor * secPerFrame;
    const endSec = timeOffsetSec + (frameCursor + c) * secPerFrame;
    const wordText = layout.words[w]?.trim() ?? '';
    if (wordText) {
      wordTimings.push({
        word: wordText,
        startSec,
        endSec: Math.max(startSec + 0.02, endSec),
      });
    }
    for (let k = 0; k < c; k++) {
      frameWord[frameCursor] = BigInt(w);
      framePos[frameCursor] = k / c;
      frameCursor++;
    }
  }

  return { frameWord, framePos, totalFrames, wordTimings };
}
