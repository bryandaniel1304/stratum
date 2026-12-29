import { useEffect, useRef } from 'react';
import { importChainCsv, importWorkspace, registerPicker } from './actions';

/** Hidden inputs behind every "Import…" command, so the palette and menus share one picker. */
export function FilePickers() {
  const json = useRef<HTMLInputElement>(null);
  const csv = useRef<HTMLInputElement>(null);
  useEffect(() => {
    registerPicker('json', () => json.current?.click());
    registerPicker('csv', () => csv.current?.click());
    return () => {
      registerPicker('json', null);
      registerPicker('csv', null);
    };
  }, []);
  return (
    <>
      <input
        ref={json}
        type="file"
        accept="application/json,.json"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void f.text().then((t) => importWorkspace(t, f.name));
        }}
      />
      <input
        ref={csv}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void f.text().then((t) => importChainCsv(t, f.name));
        }}
      />
    </>
  );
}
