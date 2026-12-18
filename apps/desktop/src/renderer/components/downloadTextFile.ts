/** Save a copy from the original text, not from the rendered preview. */
export function downloadTextFile(path: string, content: string): void {
  const type = /\.svg$/i.test(path) ? 'image/svg+xml' : 'text/plain;charset=utf-8';
  downloadBlob(path, new Blob([content], { type }));
}

export function pdfBlob(base64: string): Blob {
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  return new Blob([bytes], { type: 'application/pdf' });
}

export function downloadBlob(path: string, blob: Blob): void {
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
