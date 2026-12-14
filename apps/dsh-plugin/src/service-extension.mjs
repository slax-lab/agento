// Cordis wraps service method reads in a fresh caller-context proxy. Comparing
// target[key] to the installed function therefore never matches on a Service.
// Compare the actual descriptor, leaving any later owner's method alone.
export function extend(ctx, target, key, wrap) {
  ctx.effect(() => {
    let descriptor = Object.getOwnPropertyDescriptor(target, key);
    let original = target[key].bind(target);
    // Up to 0.4.61 hot updates left a dead directoryFor on the resolver.
    // Recover only this synchronous, read-only lookup, never retry mutations.
    const native = key === 'directoryFor' && descriptor?.configurable
      ? Object.getPrototypeOf(target)?.directoryFor : undefined;
    const replacement = wrap(typeof native === 'function' ? id => {
      try {
        return original(id);
      } catch (error) {
        if (!descriptor || error.message !== 'cannot get required service "sessions" in inactive context') throw error;
        const directory = native.call(target, id);
        original = native.bind(target);
        descriptor = undefined;
        return directory;
      }
    } : original);
    Object.defineProperty(target, key, { configurable: true, writable: true, value: replacement });
    return () => {
      if (Object.getOwnPropertyDescriptor(target, key)?.value !== replacement) return;
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else delete target[key];
    };
  });
}

// A previous version could fail during slot injection. DSH then retires that
// registration for the window's lifetime, even after directoryFor is repaired.
// Reuse the host component only when its original entry is still registered
// and the model slot has no live renderer. Never compete with a working seat.
export function recoverModelSeat(slots, render) {
  const name = 'conversation.input.model';
  if (!slots.entries || !slots.entriesOfSlot || slots.entriesOfSlot(name).length) return;
  const entries = slots.entries(name);
  const seat = entries.find(e => e.locale === 'model' && e.inject && e.component &&
    e.children?.['conversation.input.model.label']);
  if (!seat) return;
  const priority = 1 + Math.max(0, ...entries.map(e => e.options.priority ?? 0));
  // Only the original owner can declare the child slots. Use ModelSelect's
  // own fallback label until the window reloads with the original owner.
  const renderSlot = (_key, _owner, options) => options?.fallback ?? null;
  return slots.register({ name, priority, locale: seat.locale, inject: seat.inject },
    props => render(seat.component, { ...props, renderSlot }));
}
