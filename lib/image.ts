// Only processed storage WebPs have thumbnail siblings. Local assets and
// legacy JPEGs remain valid until the reviewed backfill is applied.
export function thumbSrc(url?: string | null): string {
  if (!url) return ''
  if (!url.includes('/storage/v1/object/public/book-images/')) return url
  if (/-thumb\.webp(?=([?#]|$))/.test(url)) return url
  return url.replace(/\.webp(?=([?#]|$))/, '-thumb.webp')
}
