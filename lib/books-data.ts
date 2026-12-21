import { cache } from 'react'
import { revalidateTag } from 'next/cache'
import { Book } from '@/types'

const BOOKS_TAG = 'books'
const FALLBACK_COVER = '/images/hero-botanical.jpeg'

function isDataUri(url: unknown): boolean {
  return typeof url === 'string' && url.startsWith('data:')
}

function stripDataUriImages<T extends Book | null>(book: T): T {
  if (!book) return book
  const hasBadCover = isDataUri(book.image_url)
  const hasBadGallery = Array.isArray(book.images) && book.images.some(isDataUri)
  if (!hasBadCover && !hasBadGallery) return book

  console.warn(
    `[books-data] book ${book.id} ("${book.title}") stores base64 image data; serving placeholder instead. Run scripts/migrate-data-uri-images.mjs to repair it.`,
  )
  return {
    ...book,
    image_url: hasBadCover ? FALLBACK_COVER : book.image_url,
    images: Array.isArray(book.images) ? book.images.filter(u => !isDataUri(u)) : book.images,
  }
}


const LISTING_FIELDS = [
  'id', 'title', 'author', 'price', 'category', 'condition',
  'copies', 'status', 'image_url', 'featured', 'created_at', 'updated_at',
  'weight_grams', 'condition_prices', 'condition_copies',
  'product_type', 'dimensions_width', 'dimensions_length', 'material', 'technique', 'era',
].join(',')

async function readBooks<T>(query: string): Promise<T[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key || url === 'https://placeholder.supabase.co') return []
  const response = await fetch(`${url}/rest/v1/books?${query}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    next: { revalidate: 60, tags: [BOOKS_TAG] },
    signal: AbortSignal.timeout(8000),
  })
  // Let ISR retain the last successful page when the data source fails.
  if (!response.ok) throw new Error(`Storefront books GET failed: ${response.status}`)
  return response.json()
}

export const getBooks = cache(async (): Promise<Book[]> => {
  const rows: Book[] = []
  for (let offset = 0; ; offset += 1000) {
    const page = await readBooks<Book>(`select=${LISTING_FIELDS}&status=eq.available&copies=gt.0&order=created_at.desc,id&offset=${offset}&limit=1000`)
    rows.push(...page.map(stripDataUriImages))
    if (page.length < 1000) return rows
  }
})

export const getBookById = cache(async (id: string): Promise<Book | null> => {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return null
  const rows = await readBooks<Book>(`select=*&id=eq.${encodeURIComponent(id)}&status=in.(available,sold)&limit=1`)
  return stripDataUriImages(rows[0] || null)
})

export async function getPublicBookIds(): Promise<{ id: string }[]> {
  const rows: { id: string }[] = []
  for (let offset = 0; ; offset += 1000) {
    const page = await readBooks<{ id: string }>(`select=id&status=in.(available,sold)&order=id&offset=${offset}&limit=1000`)
    rows.push(...page)
    if (page.length < 1000) return rows
  }
}

export async function getBooksByCategory(category: string): Promise<Book[]> {
  return (await getBooks()).filter(book => book.category === category)
}
export async function getFeaturedBooks(): Promise<Book[]> {
  return (await getBooks()).filter(book => book.featured)
}
export function resetBooksCache(): void {
  revalidateTag(BOOKS_TAG)
}
