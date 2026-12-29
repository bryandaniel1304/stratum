import { useRef, type ReactNode } from 'react';

/** A button that opens the file picker and hands back the chosen file's text. */
export function FileButton({ accept, onText, children, className = 'btn' }: { accept: string; onText: (text: string, name: string) => void; children: ReactNode; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={className} onClick={() => input.current?.click()}>
        {children}
      </button>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          void f.text().then((t) => onText(t, f.name));
        }}
      />
    </>
  );
}
