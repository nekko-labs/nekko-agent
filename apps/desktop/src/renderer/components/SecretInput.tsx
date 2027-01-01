import type { ClipboardEvent, KeyboardEvent, Ref } from 'react';

/** How many lines a value has: a key file's text has several, a token one. */
export function secretLines(value: string): number {
  return value.trim().split(/\r\n|\r|\n/).length;
}

const quiet = { autoComplete: 'off', autoCorrect: 'off', autoCapitalize: 'off', spellCheck: false, 'data-1p-ignore': true, 'data-lpignore': 'true' } as const;

/**
 * A masked value. A masked field holds one line: the browser drops line breaks,
 * which ruins a pasted key file (a `.p8` or `.pem`). So a value with several
 * lines is kept as it was pasted, and the field only says how many it has.
 */
export function SecretInput({ value, onChange, onPasted, shown, label, disabled, placeholder = 'Paste or type it', inputRef }: {
  value: string;
  onChange: (value: string) => void;
  /** Several lines were pasted: they start hidden. */
  onPasted?: () => void;
  shown: boolean;
  label: string;
  disabled?: boolean;
  placeholder?: string;
  inputRef?: Ref<HTMLInputElement>;
}) {
  const lines = secretLines(value);
  // Several lines are taken here, whole, before the field can join them.
  const pasteLines = (e: ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (secretLines(text) < 2) return;
    e.preventDefault();
    onChange(text.trim());
    onPasted?.();
  };
  // Hidden lines cannot be edited one character at a time: deleting clears them.
  const clearLines = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
    e.preventDefault();
    onChange('');
  };
  if (lines > 1 && shown) {
    return (
      <textarea
        className="quiet-field min-w-0 flex-1 basis-56 resize-none font-mono text-sm"
        rows={Math.min(lines, 8)}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={label}
        disabled={disabled}
        {...quiet}
      />
    );
  }
  return (
    <input
      ref={inputRef}
      className={`quiet-field min-w-0 flex-1 basis-56 text-sm ${lines > 1 ? '' : 'font-mono'}`}
      type={shown || lines > 1 ? 'text' : 'password'}
      readOnly={lines > 1}
      value={lines > 1 ? `${lines} lines, hidden` : value}
      onChange={(e) => onChange(e.target.value)}
      onPaste={pasteLines}
      onKeyDown={lines > 1 ? clearLines : undefined}
      placeholder={placeholder}
      aria-label={label}
      disabled={disabled}
      {...quiet}
    />
  );
}
