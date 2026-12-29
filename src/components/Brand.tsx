/** Wordmark: two vol-smile contours over a baseline, the instrument's subject drawn as a mark. */
export function BrandMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <path d="M2.5 9.5c2.8-3.6 5.6-5.2 8.5-5.2s5.7 1.6 8.5 5.2" stroke="var(--cyan)" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M2.5 15c2.8-3.3 5.6-4.7 8.5-4.7s5.7 1.4 8.5 4.7" stroke="var(--amber)" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M2.5 19h17" stroke="var(--ink-3)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

export function Brand() {
  return (
    <div className="flex items-center gap-2">
      <BrandMark />
      <span className="text-[15px] font-semibold tracking-[-0.01em] text-ink max-lg:hidden">Stratum</span>
    </div>
  );
}
