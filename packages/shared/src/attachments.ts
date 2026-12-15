/** What reading an attached PDF gives (`attachment:inspect`). Never its contents. */
export type AttachmentInspection =
  | { state: 'text' | 'scan'; pages: number }
  | { state: 'unreadable'; reason: string };
