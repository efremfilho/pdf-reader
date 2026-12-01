/**
 * Pure JavaScript, MIT-licensed Brazilian Portuguese (`pt-BR`) grapheme-to-phoneme
 * (G2P) converter producing IPA strictly inside Kokoro-82M's 114-token vocabulary
 * for native `pt-BR` voices (`pf_dora`, `pm_alex`, `pm_santa`).
 *
 * Zero GPL / zero eSpeak NG dependencies.
 */

import {
  KOKORO_MAX_TOKENS,
  KOKORO_VOCAB,
  type KokoroTokenizedChunk,
  type KokoroWordTokenSpan,
} from './kokoro-vocab.ts';

const PUNCT_ONLY_RE = /^[\s.,!?;:\-—–…"'()[\]{}“”‘’]+$/;
const CLAUSE_PUNCT_RE = /^[.,!?;:\u2014\u2026]+$/;
const KOKORO_PT_CHUNK_TARGET_TOKENS = 135;
const KOKORO_PT_CLAUSE_SPLIT_MIN_TOKENS = 80;
const SURFACE_PT_RE =
  /\d+(?:[.,]\d+)?%?[ºª°]?|[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-zÀ-ÖØ-öø-ÿ]+)*|[.,!?;:\u2014\u2026()"“”]/g;

const PT_UNITS = [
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

const PT_TENS = [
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

const PT_HUNDREDS = [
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

const PT_ORDINALS_M: Record<number, string> = {
  1: 'primeiro',
  2: 'segundo',
  3: 'terceiro',
  4: 'quarto',
  5: 'quinto',
  6: 'sexto',
  7: 'sétimo',
  8: 'oitavo',
  9: 'nono',
  10: 'décimo',
};

const PT_ORDINALS_F: Record<number, string> = {
  1: 'primeira',
  2: 'segunda',
  3: 'terceira',
  4: 'quarta',
  5: 'quinta',
  6: 'sexta',
  7: 'sétima',
  8: 'oitava',
  9: 'nona',
  10: 'décima',
};

export function ptNumberToWords(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n);
  const int = Math.floor(n);
  if (int < 20) return PT_UNITS[int]!;
  if (int < 100) {
    const t = Math.floor(int / 10);
    const u = int % 10;
    return u === 0 ? PT_TENS[t]! : `${PT_TENS[t]} e ${PT_UNITS[u]}`;
  }
  if (int === 100) return 'cem';
  if (int < 1000) {
    const h = Math.floor(int / 100);
    const rem = int % 100;
    return rem === 0 ? PT_HUNDREDS[h]! : `${PT_HUNDREDS[h]} e ${ptNumberToWords(rem)}`;
  }
  if (int < 1_000_000) {
    const k = Math.floor(int / 1000);
    const rem = int % 1000;
    const prefix = k === 1 ? 'mil' : `${ptNumberToWords(k)} mil`;
    if (rem === 0) return prefix;
    const sep = rem < 100 || rem % 100 === 0 ? ' e ' : ' ';
    return `${prefix}${sep}${ptNumberToWords(rem)}`;
  }
  return String(int)
    .split('')
    .map((d) => PT_UNITS[Number(d)] ?? d)
    .join(' ');
}

function expandPtSurfaceToken(surface: string): string {
  // Ordinals: 1º, 2ª, 3°
  const ordMatch = surface.match(/^(\d+)([ºª°])$/);
  if (ordMatch) {
    const num = Number(ordMatch[1]);
    const isFem = ordMatch[2] === 'ª';
    const table = isFem ? PT_ORDINALS_F : PT_ORDINALS_M;
    if (table[num]) return table[num]!;
    return ptNumberToWords(num);
  }

  // Percentages: 12%, 3,5%
  const pctMatch = surface.match(/^(\d+(?:[.,]\d+)?)%$/);
  if (pctMatch) {
    return `${expandPtSurfaceToken(pctMatch[1]!)} por cento`;
  }

  // Decimals: 2,5 or 2.5
  const decMatch = surface.match(/^(\d+)[.,](\d+)$/);
  if (decMatch) {
    const intPart = ptNumberToWords(Number(decMatch[1]));
    const fracStr = decMatch[2]!;
    const fracPart =
      fracStr.length <= 2
        ? ptNumberToWords(Number(fracStr))
        : fracStr
            .split('')
            .map((d) => PT_UNITS[Number(d)] ?? d)
            .join(' ');
    return `${intPart} vírgula ${fracPart}`;
  }

  // Plain integer
  if (/^\d+$/.test(surface)) {
    return ptNumberToWords(Number(surface));
  }

  // Common PT-BR acronyms & tech words frequently read in PDFs
  const upper = surface.toUpperCase();
  const ACRONYMS: Record<string, string> = {
    PDF: 'pê dê éfe',
    PDFS: 'pê dê éfes',
    IA: 'i á',
    UI: 'u i',
    UX: 'u xis',
    API: 'a pê i',
    URL: 'u érre éle',
    CSS: 'cê ésse ésse',
    HTML: 'agá tê ême éle',
    GPU: 'gê pê u',
    CPU: 'cê pê u',
    TI: 'tê i',
    RH: 'érre agá',
    CEO: 'cê é ó',
    KPI: 'cá pê i',
    OKR: 'ó cá érre',
  };
  if (surface === upper && ACRONYMS[upper]) {
    return ACRONYMS[upper]!;
  }

  return surface;
}

/** High-frequency PT-BR lexical overrides for irregular stress/vowels/loans. */
const PT_LEXICON: Readonly<Record<string, string>> = {
  a: 'a',
  o: 'u',
  os: 'us',
  as: 'as',
  e: 'i',
  de: 'ʤi',
  do: 'du',
  da: 'da',
  dos: 'dus',
  das: 'das',
  em: 'e\u0303j\u0303',
  no: 'nu',
  na: 'na',
  nos: 'nus',
  nas: 'nas',
  um: 'u\u0303',
  uma: 'ˈumɐ',
  uns: 'u\u0303s',
  umas: 'ˈumɐs',
  por: 'puɾ',
  para: 'ˈpaɾɐ',
  com: 'ko\u0303',
  sem: 'se\u0303j\u0303',
  que: 'ki',
  quem: 'ke\u0303j\u0303',
  não: 'nɐ\u0303w\u0303',
  nao: 'nɐ\u0303w\u0303',
  sim: 'si\u0303',
  mais: 'majs',
  mas: 'mas',
  como: 'ˈkomu',
  muito: 'ˈmu\u0303j\u0303tu',
  muitos: 'ˈmu\u0303j\u0303tus',
  muita: 'ˈmu\u0303j\u0303tɐ',
  muitas: 'ˈmu\u0303j\u0303tɐs',
  também: 'tɐ\u0303ˈbe\u0303j\u0303',
  então: 'e\u0303ˈtɐ\u0303w\u0303',
  onde: 'ˈo\u0303ʤi',
  quando: 'ˈkwɐ\u0303du',
  qual: 'kwaw',
  quais: 'kwajs',
  quatro: 'ˈkwatɾu',
  cinco: 'ˈsi\u0303ku',
  design: 'ʤiˈzajni',
  system: 'ˈsistɛ\u0303',
  branding: 'ˈbɾɛ\u0303ʤi\u0303',
  brandbook: 'bɾɛ\u0303dˈbuki',
  briefing: 'ˈbɾifi\u0303',
  webgpu: 'wɛbiʒeˈpeu',
  wasm: 'ˈwazmi',
  markdown: 'maʁkiˈdawn',
  offline: 'ɔfiˈlajni',
  online: 'o\u0303ˈlajni',
  software: 'ˈsɔftwɛɾ',
  browser: 'ˈbɾawzɛɾ',
};

const VOWELS_RE = /[aeiouáéíóúâêôãõà]/i;
const ACCENTED_RE = /[áéíóúâêô]/i;
const TILDE_RE = /[ãõ]/i;

const PRONOUNCED_U_QU_RE = /^(qu(?:a|o)|freq|conseq|seqü|tranq|eqü|lingü|cinq|ag[uü])/;

function isVowelChar(ch: string | undefined): boolean {
  return Boolean(ch && VOWELS_RE.test(ch));
}

function isConsonantChar(ch: string | undefined): boolean {
  return Boolean(ch && /[bcçdfghjklmnpqrstvwxyz]/i.test(ch));
}

/**
 * Splits a lowercase Portuguese word into rough orthographic syllables and
 * identifies the stressed syllable index.
 */
function findStressedVowelIndex(word: string): number {
  const vowelPositions: number[] = [];
  for (let i = 0; i < word.length; i++) {
    const ch = word[i]!;
    if (!isVowelChar(ch)) continue;
    // Skip silent 'u' in 'que/qui/gue/gui'
    if (
      ch === 'u' &&
      i > 0 &&
      (word[i - 1] === 'q' || word[i - 1] === 'g') &&
      (word[i + 1] === 'e' || word[i + 1] === 'i' || word[i + 1] === 'é' || word[i + 1] === 'í' || word[i + 1] === 'ê') &&
      !PRONOUNCED_U_QU_RE.test(word.slice(Math.max(0, i - 1)))
    ) {
      continue;
    }
    // Skip glide 'i'/'u' right after a strong vowel (falling diphthong: ai, ei, oi, au, eu, ou, ão, õe, ãe)
    if (
      (ch === 'i' || ch === 'u') &&
      vowelPositions.length > 0 &&
      vowelPositions[vowelPositions.length - 1] === i - 1 &&
      /[aeoáéóâêôãõ]/.test(word[i - 1]!)
    ) {
      continue;
    }
    vowelPositions.push(i);
  }

  if (vowelPositions.length === 0) return -1;
  if (vowelPositions.length === 1) return vowelPositions[0]!;

  // 1. Explicit acute/circumflex accent always wins.
  for (const pos of vowelPositions) {
    if (ACCENTED_RE.test(word[pos]!)) return pos;
  }

  // 2. Tilde nasal vowel (ã/õ) carries stress if no acute/circumflex exists.
  for (let k = vowelPositions.length - 1; k >= 0; k--) {
    if (TILDE_RE.test(word[vowelPositions[k]!]!)) return vowelPositions[k]!;
  }

  // 3. Oxítona endings: -r, -l, -z, -x, -i(s), -u(s), -im/-ins, -um/-uns
  if (/(?:[rlzx]|[iu]s?|[iu][mn]s?)$/.test(word)) {
    return vowelPositions[vowelPositions.length - 1]!;
  }

  // 4. Default Portuguese rule: paroxítona (penultimate syllable).
  return vowelPositions[Math.max(0, vowelPositions.length - 2)]!;
}

/**
 * Converts a single lowercase Brazilian Portuguese word into Kokoro-compatible
 * `pt-BR` IPA with primary stress (`ˈ`), palatalized `ti`/`di`, vocalized coda
 * `-l`, nasal vowels (`\u0303`), and natural final vowel reduction.
 */
export function ptBrWordToIpa(rawWord: string): string {
  const w = rawWord.toLowerCase().normalize('NFC').replace(/[^a-zà-öø-ÿ]/g, '');
  if (!w) return '';
  if (PT_LEXICON[w]) return PT_LEXICON[w]!;

  const stressPos = findStressedVowelIndex(w);
  // Find onset start of the stressed syllable so `ˈ` precedes the consonant onset.
  let stressMarkIdx = stressPos;
  if (stressPos > 0) {
    let k = stressPos - 1;
    while (k >= 0 && isConsonantChar(w[k])) {
      // Stop after 1 consonant or 2-letter valid onset cluster (lh, nh, ch, qu, gu, br, pr, tr, dr, cr, gr, fr, vr, bl, pl, cl, gl, fl)
      const pair = k > 0 ? w.slice(k - 1, k + 1) : '';
      if (
        k === stressPos - 1 &&
        k > 0 &&
        /^(lh|nh|ch|qu|gu|[bptdcgfv]r|[bpcgf]l)$/.test(pair)
      ) {
        stressMarkIdx = k - 1;
      } else if (k === stressPos - 1) {
        stressMarkIdx = k;
      }
      break;
    }
    if (w[stressMarkIdx] === 'h' && stressMarkIdx > 0 && /[lnc]/.test(w[stressMarkIdx - 1]!)) {
      stressMarkIdx--;
    }
  }

  let out = '';
  const n = w.length;

  for (let i = 0; i < n; i++) {
    if (i === stressMarkIdx && stressPos >= 0 && n > 1) {
      out += 'ˈ';
    }

    const ch = w[i]!;
    const prev = w[i - 1] ?? '';
    const next = w[i + 1] ?? '';
    const next2 = w[i + 2] ?? '';
    const isStressed = i === stressPos;
    const isFinalSyllable = stressPos >= 0 && i > stressPos;
    const atEnd = i === n - 1 || (i === n - 2 && next === 's');

    // Digraphs first
    if (ch === 'c' && next === 'h') {
      out += 'ʃ';
      i++;
      continue;
    }
    if (ch === 'l' && next === 'h') {
      out += 'ʎ';
      i++;
      continue;
    }
    if (ch === 'n' && next === 'h') {
      out += 'ɲ';
      i++;
      continue;
    }
    if (ch === 'r' && next === 'r') {
      out += 'ʁ';
      i++;
      continue;
    }
    if (ch === 's' && next === 's') {
      out += 's';
      i++;
      continue;
    }
    if (ch === 's' && next === 'c' && /[eiéíê]/.test(next2)) {
      out += 's';
      i++;
      continue;
    }
    if (ch === 's' && next === 'ç') {
      out += 's';
      i++;
      continue;
    }
    if (ch === 'x' && next === 'c' && /[eiéíê]/.test(next2)) {
      out += 's';
      i++;
      continue;
    }
    if (ch === 'q' && next === 'u') {
      out += 'k';
      if (/[eiéíê]/.test(next2) && !PRONOUNCED_U_QU_RE.test(w.slice(i))) {
        i++; // silent u
      } else {
        out += 'w';
        i++;
      }
      continue;
    }
    if (ch === 'g' && next === 'u' && /[eiéíê]/.test(next2)) {
      out += 'ɡ';
      i++; // silent u
      continue;
    }

    // Nasal diphthongs ão, ãe, õe
    if (ch === 'ã' && next === 'o') {
      out += 'ɐ\u0303w\u0303';
      i++;
      continue;
    }
    if (ch === 'ã' && next === 'e') {
      out += 'ɐ\u0303j\u0303';
      i++;
      continue;
    }
    if (ch === 'õ' && next === 'e') {
      out += 'o\u0303j\u0303';
      i++;
      continue;
    }

    // Nasal vowel + coda m/n (before consonant or end of word)
    if (
      /[aeiouáéíóúâêô]/.test(ch) &&
      (next === 'm' || next === 'n') &&
      (i + 2 >= n || isConsonantChar(next2)) &&
      next2 !== 'h'
    ) {
      const base = ch.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const nasalEnd = i + 2 >= n || (i + 2 === n - 1 && next2 === 's');
      if (base === 'a') {
        out += nasalEnd && isFinalSyllable && next === 'm' ? 'ɐ\u0303w\u0303' : 'ɐ\u0303';
      } else if (base === 'e') {
        out += nasalEnd ? 'e\u0303j\u0303' : 'e\u0303';
      } else if (base === 'i') {
        out += 'i\u0303';
      } else if (base === 'o') {
        out += 'o\u0303';
      } else {
        out += 'u\u0303';
      }
      i++; // consume nasal coda m/n
      continue;
    }

    // Consonants
    if (ch === 'h') continue; // silent initial h
    if (ch === 'ç') {
      out += 's';
      continue;
    }
    if (ch === 'c') {
      out += /[eiéíê]/.test(next) ? 's' : 'k';
      continue;
    }
    if (ch === 'g') {
      out += /[eiéíê]/.test(next) ? 'ʒ' : 'ɡ';
      continue;
    }
    if (ch === 'j') {
      out += 'ʒ';
      continue;
    }
    if (ch === 's') {
      if (isVowelChar(prev) && isVowelChar(next)) {
        out += 'z';
      } else if (i < n - 1 && /[bdgjlmnrvz]/.test(next)) {
        out += 'z';
      } else {
        out += 's';
      }
      continue;
    }
    if (ch === 'z') {
      out += i === n - 1 ? 's' : 'z';
      continue;
    }
    if (ch === 'r') {
      if (i === 0 || (isConsonantChar(prev) && !/[bptdcgfv]/.test(prev))) {
        out += 'ʁ';
      } else if (i === n - 1 || isConsonantChar(next)) {
        out += 'ʁ';
      } else {
        out += 'ɾ';
      }
      continue;
    }
    if (ch === 'l') {
      // Brazilian Portuguese signature: coda -l vocalizes to /w/
      out += i === n - 1 || isConsonantChar(next) ? 'w' : 'l';
      continue;
    }
    if (ch === 't') {
      // Brazilian Portuguese signature: t palatalizes to ʧ before /i/ (including final unstressed -e -> i)
      const nextIsI =
        next === 'i' ||
        next === 'í' ||
        (next === 'e' &&
          (i + 2 === n || (i + 2 === n - 1 && next2 === 's')) &&
          i + 1 !== stressPos);
      out += nextIsI ? 'ʧ' : 't';
      continue;
    }
    if (ch === 'd') {
      // Brazilian Portuguese signature: d palatalizes to ʤ before /i/ (including final unstressed -e -> i)
      const nextIsI =
        next === 'i' ||
        next === 'í' ||
        (next === 'e' &&
          (i + 2 === n || (i + 2 === n - 1 && next2 === 's')) &&
          i + 1 !== stressPos);
      out += nextIsI ? 'ʤ' : 'd';
      continue;
    }
    if (ch === 'x') {
      if (i === 0) out += 'ʃ';
      else if (prev === 'e' && i === 1 && isVowelChar(next)) out += 'z';
      else if (prev === 'e' && i === 1 && isConsonantChar(next)) out += 's';
      else if (/^(?:táx|fix|fl[eu]x|anex|comp[l]?ex|reflex|tóx|oxig|aproxim|próxim|máxim|aux)/.test(w)) {
        out += /(?:próxim|máxim|aux|aproxim)/.test(w) ? 's' : 'ks';
      } else {
        out += 'ʃ';
      }
      continue;
    }
    if (ch === 'k') {
      out += 'k';
      continue;
    }
    if (ch === 'w') {
      out += 'w';
      continue;
    }
    if (ch === 'y') {
      out += 'i';
      continue;
    }
    if (/[bfmnpvz]/.test(ch)) {
      out += ch;
      continue;
    }

    // Vowels
    if (ch === 'á' || ch === 'à') {
      out += 'a';
      continue;
    }
    if (ch === 'â') {
      out += 'ɐ';
      continue;
    }
    if (ch === 'ã') {
      out += 'ɐ\u0303';
      continue;
    }
    if (ch === 'é') {
      out += 'ɛ';
      continue;
    }
    if (ch === 'ê') {
      out += 'e';
      continue;
    }
    if (ch === 'í') {
      out += 'i';
      continue;
    }
    if (ch === 'ó') {
      out += 'ɔ';
      continue;
    }
    if (ch === 'ô') {
      out += 'o';
      continue;
    }
    if (ch === 'õ') {
      out += 'o\u0303';
      continue;
    }
    if (ch === 'ú') {
      out += 'u';
      continue;
    }

    if (ch === 'a') {
      out += atEnd && !isStressed ? 'ɐ' : 'a';
      continue;
    }
    if (ch === 'e') {
      if (atEnd && !isStressed) out += 'i';
      else if (isStressed && (next === 'l' || next === 'r') && (i + 2 >= n || isConsonantChar(next2))) {
        out += 'ɛ';
      } else out += 'e';
      continue;
    }
    if (ch === 'i') {
      out += isVowelChar(prev) && !isStressed ? 'j' : 'i';
      continue;
    }
    if (ch === 'o') {
      if (atEnd && !isStressed) out += 'u';
      else if (isStressed && (next === 'l' || next === 'r') && (i + 2 >= n || isConsonantChar(next2))) {
        out += 'ɔ';
      } else out += 'o';
      continue;
    }
    if (ch === 'u') {
      out += isVowelChar(prev) && !isStressed ? 'w' : 'u';
      continue;
    }
  }

  return out;
}

function encodeKokoroIpa(ipa: string): { ids: number[]; text: string } {
  const ids: number[] = [];
  let text = '';
  for (const ch of ipa) {
    const id = KOKORO_VOCAB[ch];
    if (id !== undefined && id !== 0) {
      ids.push(id);
      text += ch;
    }
  }
  return { ids, text };
}

/**
 * Tokenizes Brazilian Portuguese text into Kokoro chunks (<= 510 tokens) with
 * exact per-word token spans for native `durations` word timestamps.
 */
export function tokenizePtBrForKokoro(text: string): KokoroTokenizedChunk[] {
  const clean = text
    .replace(/[\u2018\u2019´`]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2013/g, '\u2014')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return [];

  const matches = clean.match(SURFACE_PT_RE) ?? [];
  if (matches.length === 0) return [];

  const chunks: KokoroTokenizedChunk[] = [];
  let curIds: number[] = [];
  let curPhonemes = '';
  let curSpans: KokoroWordTokenSpan[] = [];

  const flush = () => {
    if (curIds.length === 0) return;
    chunks.push({ tokenIds: curIds, phonemes: curPhonemes, wordSpans: curSpans });
    curIds = [];
    curPhonemes = '';
    curSpans = [];
  };

  for (const surface of matches) {
    const isPunct = PUNCT_ONLY_RE.test(surface);
    let encoded: { ids: number[]; text: string };

    if (isPunct) {
      encoded = encodeKokoroIpa(surface);
    } else {
      const expanded = expandPtSurfaceToken(surface);
      const subWords = expanded.match(/[A-Za-zÀ-ÖØ-öø-ÿ]+/g) ?? [];
      const subIds: number[] = [];
      let subText = '';
      for (const sw of subWords) {
        const ipa = ptBrWordToIpa(sw);
        const enc = encodeKokoroIpa(ipa);
        if (enc.ids.length === 0) continue;
        if (subIds.length > 0) {
          subIds.push(KOKORO_VOCAB[' ']!);
          subText += ' ';
        }
        for (const id of enc.ids) subIds.push(id);
        subText += enc.text;
      }
      encoded = { ids: subIds, text: subText };
    }

    if (encoded.ids.length === 0) continue;

    const needsSpace =
      curIds.length > 0 &&
      !isPunct &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB[' '] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['('] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['\u201c'];

    if (
      curIds.length > 0 &&
      curIds.length + (needsSpace ? 1 : 0) + encoded.ids.length > KOKORO_PT_CHUNK_TARGET_TOKENS
    ) {
      flush();
    }

    const addSpace =
      curIds.length > 0 &&
      !isPunct &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB[' '] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['('] &&
      curIds[curIds.length - 1] !== KOKORO_VOCAB['\u201c'];

    if (addSpace) {
      curIds.push(KOKORO_VOCAB[' ']!);
      curPhonemes += ' ';
    }

    const paddedStart = 1 + curIds.length;
    for (const id of encoded.ids) {
      if (curIds.length >= KOKORO_MAX_TOKENS) break;
      curIds.push(id);
    }
    curPhonemes += encoded.text.slice(0, curIds.length - (paddedStart - 1));
    const paddedEnd = 1 + curIds.length;

    if (!isPunct && paddedEnd > paddedStart) {
      curSpans.push({ word: surface, paddedStart, paddedEnd });
    }

    // Split naturally at clause punctuation (, ; : —) once past 80 tokens so long
    // journalistic sentences never exceed Kokoro q8f16's optimal stability window.
    if (isPunct && CLAUSE_PUNCT_RE.test(surface) && curIds.length >= KOKORO_PT_CLAUSE_SPLIT_MIN_TOKENS) {
      flush();
    }
  }

  flush();
  return chunks;
}
