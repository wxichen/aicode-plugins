export function sanitizeName(raw: string): string {
  const cleaned = Array.from(raw)
    .map((ch) => (/[\p{L}\p{N}_-]/u.test(ch) ? ch : '-'))
    .join('')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'memory';
}

export function memoryFileName(name: string): string {
  return `${sanitizeName(name)}.md`;
}
