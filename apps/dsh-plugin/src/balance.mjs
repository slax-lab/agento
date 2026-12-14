const digits = (n) => String(n).padStart(2, '0');
export function resetLabel(value, now = new Date()) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const day = date.toDateString();
  const label =
    day === now.toDateString()
      ? '今天'
      : day === tomorrow.toDateString()
        ? '明天'
        : date.getMonth() + 1 + '/' + date.getDate();
  return label + ' ' + digits(date.getHours()) + ':' + digits(date.getMinutes());
}

export function accountLabel(value) {
  // Keep a long relay email from displacing the plan or balance in the menu.
  return (value || '').replace(/^([^@\s]{3})[^@\s]{4,}([^@\s]{2})@[^\s]+/, '$1…$2');
}

export function needsQuotaRead(rows, now = Date.now()) {
  return rows.some((r) => !r.updatedAt || now - Date.parse(r.updatedAt) > 300000 || r.stale);
}
