import { describe, expect, it } from 'vitest';
import {
  dehyphenateLines,
  detectLanguage,
  mergeParagraphTexts,
  normalizeMarginSignature,
  shouldMergeParagraphs,
  splitSentences,
} from '../../src/core/text-utils.ts';

describe('text-utils', () => {
  it('normalizes repeating margin lines ignoring page numbers', () => {
    expect(normalizeMarginSignature('Page 1 of 3')).toBe(normalizeMarginSignature('Page 2 of 3'));
    expect(normalizeMarginSignature('Página 1 de 12')).toBe(
      normalizeMarginSignature('Página 11 de 12'),
    );
  });

  it('undoes end-of-line hyphenation in English and Portuguese', () => {
    expect(dehyphenateLines(['In contrast, our architec-', 'tural design works locally.'])).toBe(
      'In contrast, our architectural design works locally.',
    );
    expect(dehyphenateLines(['Todo o proces-', 'samento ocorre em Web Workers.'])).toBe(
      'Todo o processamento ocorre em Web Workers.',
    );
  });

  it('merges paragraphs split mid-sentence across columns or pages', () => {
    const a = 'This paragraph intentionally continues so cross-column merging can be';
    const b = 'verified accurately without duplicating words.';
    expect(shouldMergeParagraphs(a, b)).toBe(true);
    expect(mergeParagraphTexts(a, b)).toBe(
      'This paragraph intentionally continues so cross-column merging can be verified accurately without duplicating words.',
    );
    expect(shouldMergeParagraphs('Complete sentence.', 'Next sentence.')).toBe(false);
  });

  it('detects Portuguese vs English accurately across full multi-section documents', () => {
    expect(
      detectLanguage('Este leitor de PDF funciona inteiramente no navegador com voz em português.'),
    ).toBe('pt');
    expect(
      detectLanguage('This PDF reader runs entirely inside your browser with neural speech.'),
    ).toBe('en');

    // Portuguese thesis starting with a long English abstract should still detect Portuguese.
    const enAbstract =
      'Abstract. This paper evaluates prompting strategies for the classification of inappropriate comments in online platforms using language models and benchmark datasets. '.repeat(
        18,
      );
    const ptBody =
      'Resumo e introdução. Este trabalho apresenta uma avaliação detalhada das estratégias de engenharia de prompts para a classificação de comentários inadequados em plataformas digitais no Brasil, analisando precisão, cobertura e custo computacional em diferentes modelos. '.repeat(
        40,
      );
    expect(detectLanguage(`${enAbstract}\n${ptBody}`)).toBe('pt');
  });

  it('splits sentences while preserving academic & Portuguese abbreviations', () => {
    const en =
      'Abbreviations such as e.g. models, Fig. 1, and Smith et al. must not split sentences. Second sentence starts here.';
    const enSents = splitSentences(en, 'en', 'b0');
    expect(enSents).toHaveLength(2);
    expect(enSents[0]!.displayText).toContain('e.g. models');
    expect(enSents[0]!.displayText).toContain('Fig. 1');
    expect(enSents[0]!.displayText).toContain('Smith et al.');
    expect(enSents[0]!.words.length).toBeGreaterThan(8);

    const pt =
      'Abreviações comuns, p. ex. Fig. 1 e Silva et al., ficam na mesma frase. A segunda frase vem depois.';
    const ptSents = splitSentences(pt, 'pt', 'b1');
    expect(ptSents).toHaveLength(2);
    expect(ptSents[0]!.displayText).toContain('p. ex. Fig. 1');
    expect(ptSents[0]!.displayText).toContain('Silva et al.');
  });

  it('splits overly long multi-clause sentences into <= 200-char spoken clauses without losing words', () => {
    const giant =
      'Este estudo investiga como a abundância de vídeos gerados por automação altera a dinâmica da atenção no YouTube, comparando canais artesanais produzidos manualmente por criadores independentes, canais sistematizados com equipes editoriais dedicadas, e canais totalmente automatizados que publicam dezenas de vídeos por semana em busca de receita publicitária de curto prazo.';
    const sents = splitSentences(giant, 'pt', 'b-long');
    expect(sents.length).toBeGreaterThanOrEqual(2);
    for (const s of sents) {
      expect(s.displayText.length).toBeLessThanOrEqual(200);
      expect(s.words.length).toBeGreaterThan(3);
    }
    expect(sents.map((s) => s.displayText).join(' ')).toBe(giant);
  });
});
