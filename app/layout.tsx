import type { Metadata } from 'next'
import { getBooks } from '@/lib/books-data'
import MetaPixel from '@/components/layout/MetaPixel'
import { Cormorant_Garamond, Jost, Noto_Sans_Thai } from 'next/font/google'
import './globals.css'
import { LanguageProvider } from '@/components/layout/LanguageContext'
import { CartProvider } from '@/components/cart/CartContext'
import { AuthProvider } from '@/lib/AuthContext'
import Nav from '@/components/layout/Nav'
import Footer from '@/components/layout/Footer'
import CartDrawer from '@/components/cart/CartDrawer'
import TawktoChat from '@/components/layout/TawktoChat'
import UtilityStrip from '@/components/layout/UtilityStrip'

const cormorant = Cormorant_Garamond({
  subsets: ['latin'],
  weight: ['400', '600'],
  variable: '--font-cormorant',
  display: 'swap',
})

const jost = Jost({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-jost',
  display: 'swap',
})

const notoThai = Noto_Sans_Thai({
  subsets: ['thai'],
  weight: ['400', '500'],
  variable: '--font-noto-thai',
  display: 'swap',
})

export const metadata: Metadata = {
  metadataBase: new URL('https://www.obsbooks.com'),
  title: 'OBS Books - The Book Itself Is a Treasure',
  description: 'Curated vintage & used illustrated books - especially flowers & nature. Based in Bangkok, Thailand.',
  keywords: ['used books', 'vintage books', 'botanical books', 'illustrated books', 'Bangkok', 'Thailand', 'OBS Books'],
  openGraph: {
    title: 'OBS Books - The Book Itself Is a Treasure',
    description: 'Curated vintage & used illustrated books - especially flowers & nature. Based in Bangkok, Thailand.',
    type: 'website',
    url: 'https://www.obsbooks.com',
    siteName: 'OBS Books',
    images: [
      {
        url: '/images/obs-share-1200x630.jpg',
        width: 1200,
        height: 630,
        alt: 'OBS Books - Vintage illustrated books collection',
      },
    ],
    locale: 'en_US',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'OBS Books - The Book Itself Is a Treasure',
    description: 'Curated vintage & used illustrated books - especially flowers & nature.',
    images: ['/images/obs-share-1200x630.jpg'],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true, 'max-image-preview': 'large' },
  },
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const availableCategories = Array.from(new Set((await getBooks()).map(book => book.category)))
  return (
    <html lang="en" className={`${cormorant.variable} ${jost.variable} ${notoThai.variable}`}>
      <body className="font-body antialiased bg-cream text-ink">
        <UtilityStrip />
        <LanguageProvider>
          <AuthProvider>
            <CartProvider>
              <Nav availableCategories={availableCategories} />
              <CartDrawer />
              <main>{children}</main>
              <Footer availableCategories={availableCategories} />
              <TawktoChat />
              <MetaPixel />
            </CartProvider>
          </AuthProvider>
        </LanguageProvider>
      </body>
    </html>
  )
}
