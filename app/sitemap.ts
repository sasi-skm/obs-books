import { MetadataRoute } from 'next'
import { getBooks, getPublicBookIds } from '@/lib/books-data'
import { CATEGORIES } from '@/lib/translations'

export const revalidate = 60

const BASE_URL = 'https://www.obsbooks.com'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [books, publicIds] = await Promise.all([getBooks(), getPublicBookIds()])

  const staticPages: MetadataRoute.Sitemap = [
    {
      url: BASE_URL,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 1.0,
    },
    {
      url: `${BASE_URL}/shop`,
      lastModified: new Date(),
      changeFrequency: 'daily',
      priority: 0.9,
    },
    {
      url: `${BASE_URL}/shipping`,
      lastModified: new Date(),
      changeFrequency: 'monthly',
      priority: 0.5,
    },
    {
      url: `${BASE_URL}/about`,
      lastModified: new Date(),
      changeFrequency: 'monthly',
      priority: 0.5,
    },
  ]

  staticPages.push(...['privacy', 'terms'].map(path => ({ url: `${BASE_URL}/${path}`, changeFrequency: 'monthly' as const, priority: 0.5 })))

  const categoryPages: MetadataRoute.Sitemap = CATEGORIES.filter(cat => books.some(book => book.category === cat.id)).map((cat) => ({
    url: `${BASE_URL}/category/${cat.id}`,
    lastModified: new Date(),
    changeFrequency: 'weekly' as const,
    priority: 0.8,
  }))

  const bookPages: MetadataRoute.Sitemap = publicIds.map((book) => ({
    url: `${BASE_URL}/book/${book.id}`,
    lastModified: new Date(),
    changeFrequency: 'weekly' as const,
    priority: 0.7,
  }))

  return [...staticPages, ...categoryPages, ...bookPages]
}
