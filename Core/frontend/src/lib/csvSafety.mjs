const formulaPrefix = /^[\u0000-\u0020\u00a0\ufeff]*[=+\-@]/;

export function escapeCsvCell(value) {
  const text = String(value ?? '');
  const safeText = formulaPrefix.test(text) ? `'${text}` : text;
  return `"${safeText.replaceAll('"', '""')}"`;
}
