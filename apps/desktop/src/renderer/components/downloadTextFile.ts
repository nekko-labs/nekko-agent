/** Save a copy from the original text, not from the rendered preview. */
export function downloadTextFile(path: string, content: string): void {
  const name = path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
  const type = /\.svg$/i.test(path) ? 'image/svg+xml' : 'text/plain;charset=utf-8';
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
