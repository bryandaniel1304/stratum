/** Transient notices (event fired, run finished, import failed). */
import { create } from 'zustand';

export type ToastTone = 'neutral' | 'positive' | 'negative' | 'warning';

export interface Toast {
  id: number;
  message: string;
  tone: ToastTone;
}

interface ToastState {
  toasts: Toast[];
  push: (message: string, tone?: ToastTone) => void;
  dismiss: (id: number) => void;
}

let seq = 0;

export const useToasts = create<ToastState>()((set, get) => ({
  toasts: [],
  push: (message, tone = 'neutral') => {
    seq += 1;
    const id = seq;
    // Collapse repeats of the same message.
    const rest = get().toasts.filter((t) => t.message !== message);
    set({ toasts: [...rest, { id, message, tone }].slice(-4) });
    setTimeout(() => get().dismiss(id), tone === 'negative' ? 7000 : 4200);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export function toast(message: string, tone: ToastTone = 'neutral'): void {
  useToasts.getState().push(message, tone);
}
