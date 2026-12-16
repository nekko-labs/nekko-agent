/** What reading an attached PDF (`attachment:inspect`), or a scan or photo with OCR (`ocr:read`), gives. Never its contents. */
export type AttachmentInspection =
  | { state: 'text' | 'scan'; pages: number }
  | { state: 'unreadable'; reason: string };

/** The optional model that reads text in scans and photos (`ocr:status`). */
export interface OcrStatus {
  installed: boolean;
  installing: boolean;
  /** 0 to 1, of the model's download. */
  progress: number;
  /** The download's size. */
  bytes: number;
  /** The llama.cpp engine it runs on is being installed first. */
  engine?: boolean;
  /** The user cancelled or removed it, so it installs again only when they ask. */
  held?: boolean;
  error?: string;
}
