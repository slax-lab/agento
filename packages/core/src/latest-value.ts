// Coalesce bursts without delaying indefinitely under a continuous stream.
// State remains immediate in the hub; only expensive native UI serialization
// waits for the next short publication window.
export class LatestValue<T> {
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: { value: T };
  constructor(private publish: (value: T) => void, private delay = 80) {}
  push(value: T) {
    this.pending = { value };
    this.timer ??= setTimeout(() => this.flush(), this.delay);
  }
  flush() {
    clearTimeout(this.timer); this.timer = undefined;
    const next = this.pending; this.pending = undefined;
    if (next) this.publish(next.value);
  }
}
