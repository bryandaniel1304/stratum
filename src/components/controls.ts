/** Shared value stepping for dials and faders. */
export function snapValue(v: number, step: number, min: number, max: number): number {
  const s = Math.round((v - min) / step) * step + min;
  return Math.min(max, Math.max(min, Number(s.toFixed(10))));
}

export interface StepKeys {
  value: number;
  min: number;
  max: number;
  step: number;
  fine: number;
  defaultValue: number;
}

/** Keyboard model shared by every slider: arrows, Page keys ×10, Home/End, Shift for fine, Backspace resets. */
export function keyStep(e: React.KeyboardEvent, k: StepKeys): number | null {
  const unit = e.shiftKey ? k.fine : k.step;
  switch (e.key) {
    case 'ArrowUp':
    case 'ArrowRight':
      return k.value + unit;
    case 'ArrowDown':
    case 'ArrowLeft':
      return k.value - unit;
    case 'PageUp':
      return k.value + unit * 10;
    case 'PageDown':
      return k.value - unit * 10;
    case 'Home':
      return k.min;
    case 'End':
      return k.max;
    case 'Backspace':
    case 'Delete':
      return k.defaultValue;
    default:
      return null;
  }
}
