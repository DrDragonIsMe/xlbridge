/**
 * 类型声明补充
 * 为没有内置类型定义的模块提供声明
 */

declare module 'pdf-parse' {
  interface PDFParseResult {
    text: string;
    numpages: number;
    info: Record<string, unknown>;
  }
  function pdfParse(dataBuffer: Buffer): Promise<PDFParseResult>;
  export = pdfParse;
}

declare module 'glob' {
  export function glob(pattern: string, options?: Record<string, unknown>): Promise<string[]>;
}

declare module 'qrcode-terminal' {
  interface QRCodeOptions {
    small?: boolean;
  }
  function generate(input: string, options?: QRCodeOptions): void;
  export { generate };
}
