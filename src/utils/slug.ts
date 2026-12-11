export function toSlug(input: string): string {
  const normalized = input
    .trim()
    .toLowerCase()
    .replace(/['’"]/g, '')
    .replace(/[^a-z0-9\u0980-\u09ff]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || `item-${Date.now()}`;
}

export function buildPagination(pageRaw?: unknown, limitRaw?: unknown, maxLimit = 100) {
  const page = Math.max(1, Number.parseInt(String(pageRaw ?? '1'), 10) || 1);
  const limit = Math.min(
    maxLimit,
    Math.max(1, Number.parseInt(String(limitRaw ?? '20'), 10) || 20)
  );
  const skip = (page - 1) * limit;
  return { page, limit, skip };
}
