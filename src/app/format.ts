const whole = new Intl.NumberFormat("en", { maximumFractionDigits: 0 });

export const count = (n: number) => whole.format(n);

/** Three digits, but never finer than the clock that measured it. */
export function time(ms: number, clockStepMs: number): string {
  if (ms < clockStepMs) return `under ${clockStepMs} ms`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  const clock = clockStepMs > 0 ? Math.max(0, Math.ceil(-Math.log10(clockStepMs))) : 3;
  const digits = ms >= 100 ? 0 : ms >= 10 ? 1 : ms >= 1 ? 2 : 3;
  return `${ms.toFixed(Math.min(clock, digits))} ms`;
}

/** "18×", or a minimum such as "over 600×" when the faster time is only a few steps of the clock. */
export function times(before: number, after: number, clockStepMs: number): string {
  const rough = after < clockStepMs * 5;
  const ratio = before / (rough ? after + clockStepMs : after || 0.001);
  return `${rough ? "over " : ""}${ratio >= 10 ? count(ratio) : ratio.toFixed(1)}×`;
}

export function bytes(n: number): string {
  return n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${whole.format(n / 1024)} kB`;
}

export function percent(share: number): string {
  if (share === 0) return "0%";
  return share < 0.001 ? "under 0.1%" : `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%`;
}
