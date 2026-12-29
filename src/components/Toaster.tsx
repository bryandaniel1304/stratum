import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { useToasts, type ToastTone } from '../store/toasts';

const TONE: Record<ToastTone, string> = { neutral: 'var(--cyan)', positive: 'var(--emerald)', negative: 'var(--crimson)', warning: 'var(--amber)' };

export function Toaster() {
  const toasts = useToasts((s) => s.toasts);
  const dismiss = useToasts((s) => s.dismiss);
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-[84px] z-50 flex w-[min(380px,calc(100vw-32px))] flex-col gap-2 max-md:bottom-20">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, y: 12, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, transition: { duration: 0.14 } }}
            transition={{ type: 'spring', stiffness: 420, damping: 34 }}
            className="glass pointer-events-auto flex items-start gap-2.5 rounded-[10px] px-3 py-2.5"
            role={t.tone === 'negative' ? 'alert' : 'status'}
          >
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: TONE[t.tone] }} />
            <span className="min-w-0 flex-1 text-[13px] leading-5 text-ink">{t.message}</span>
            <button type="button" aria-label="Dismiss" className="btn btn-ghost icon-btn -my-1 -mr-1.5 h-7 w-7" onClick={() => dismiss(t.id)}>
              <X size={14} />
            </button>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
