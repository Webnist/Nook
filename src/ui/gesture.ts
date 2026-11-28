export class SwipeGesture {
  private sum = 0;
  private last = -Infinity;
  private fired = false;
  feed(x: number, y: number, time: number, threshold: number, blocked = false): -1 | 0 | 1 {
    if (time - this.last > 220) { this.sum = 0; this.fired = false; }
    this.last = time;
    if (blocked || Math.abs(x) < Math.abs(y) * 1.5) { this.sum = 0; this.fired = true; return 0; }
    if (this.fired) return 0;
    if (Math.sign(this.sum) !== Math.sign(x)) this.sum = 0;
    this.sum += x;
    if (Math.abs(this.sum) < threshold) return 0;
    this.fired = true;
    return this.sum > 0 ? 1 : -1;
  }
}
export function gestureBlocked(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return true;
  if (target.closest('input, textarea, select, [contenteditable="true"], dialog, [data-no-swipe]')) return true;
  for (let e: Element | null = target; e; e = e.parentElement) {
    const overflow = getComputedStyle(e).overflowX;
    if (e.scrollWidth > e.clientWidth + 1 && ['auto', 'scroll'].includes(overflow)) return true;
  }
  return false;
}
