declare module 'phonemize/en-g2p' {
  export type EnglishDialect = 'en-US' | 'en-GB';
  export class EnglishG2P {
    constructor(options?: {
      disableDict?: boolean;
      dialect?: EnglishDialect;
      enablePrincipled?: boolean;
    });
    preProcess(text: string): string;
    tagWord(word: string, context?: { prev?: string; next?: string }): { pos: string; confidence: number };
    predict(word: string, language?: string, pos?: string): string | null;
    addPronunciation(word: string, pronunciation: string): void;
  }
  export default EnglishG2P;
}
