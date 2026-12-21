'use client'

import { Suspense, useEffect } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

type Pixel = ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue: unknown[][]; push?: Pixel; loaded?: boolean; version?: string }
declare global { interface Window { fbq?: Pixel; _fbq?: Pixel } }
const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID

function ensurePixel(): Pixel | undefined {
  if (!pixelId || typeof window === 'undefined') return
  if (!window.fbq) {
    const pixel: Pixel = Object.assign(function (...args: unknown[]) {
      if (pixel.callMethod) pixel.callMethod(...args)
      else pixel.queue.push(args)
    }, { queue: [] as unknown[][] })
    pixel.push = pixel; pixel.loaded = true; pixel.version = '2.0'
    window.fbq = pixel; window._fbq = pixel
    pixel('init', pixelId)
    const script = document.createElement('script')
    script.id = 'obs-meta-pixel'; script.async = true
    script.src = 'https://connect.facebook.net/en_US/fbevents.js'
    document.head.appendChild(script)
  }
  return window.fbq
}

export function trackMeta(event: string, data?: Record<string, unknown>) {
  const pixel = ensurePixel()
  if (pixel) pixel('track', event, data)
}

function PixelNavigation() {
  const pathname = usePathname()
  const search = useSearchParams().toString()
  useEffect(() => {
    if (!pixelId) return
    trackMeta('PageView')
  }, [pathname, search])
  return null
}

export default function MetaPixel() {
  return <Suspense fallback={null}><PixelNavigation /></Suspense>
}
