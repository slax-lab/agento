// DSH 0.4 removed the page alias. Only fall back on hosts without events,
// never on a failed or cancelled history read.
export function sessionHistory(controller, request, signal) {
  return typeof controller.events === 'function'
    ? controller.events(request, signal)
    : controller.page(request, signal);
}
