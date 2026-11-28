/**
 * Source abstraction for PDF documents so the core pipeline stays decoupled
 * from browser File inputs (today) and Chrome Extension active-tab PDFs (later).
 */
export interface DocumentSource {
  readonly id: string;
  readonly name: string;
  readonly byteLength?: number;
  readBytes(): Promise<Uint8Array>;
}

export class FileDocumentSource implements DocumentSource {
  readonly id: string;
  readonly name: string;
  readonly byteLength: number;
  private readonly file: File;

  constructor(file: File, id?: string) {
    this.file = file;
    this.name = file.name;
    this.byteLength = file.size;
    this.id = id ?? `${file.name}:${file.size}:${file.lastModified}`;
  }

  async readBytes(): Promise<Uint8Array> {
    const buffer = await this.file.arrayBuffer();
    return new Uint8Array(buffer);
  }
}

export class BufferDocumentSource implements DocumentSource {
  readonly id: string;
  readonly name: string;
  readonly byteLength: number;
  private readonly bytes: Uint8Array;

  constructor(name: string, bytes: Uint8Array, id?: string) {
    this.name = name;
    this.bytes = bytes;
    this.byteLength = bytes.byteLength;
    this.id = id ?? `${name}:${bytes.byteLength}`;
  }

  async readBytes(): Promise<Uint8Array> {
    return this.bytes;
  }
}
