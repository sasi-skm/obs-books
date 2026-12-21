'use client'

import { Suspense, useEffect } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

type Pixel = ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue: unknown[][]; push?: Pixel; loaded?: boolean; version?: string }
declare global { interface Window { fbq?: Pixel; _fbq?: Pixel } }
const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID

// Never load or fire the pixel on private pages: their URLs carry order
// numbers (/track?order=, /slip-upload/<order>) or account/admin data.
// Checkout stays tracked (InitiateCheckout / Purchase) - its URLs hold no
// personal data.
const PRIVATE_ROUTE = /^\/(admin|track|slip-upload|account|login|signup|forgot-password|reset-password|order)(\/|$)/
export const isPrivateRoute = (path: string) => PRIVATE_ROUTE.test(path)

function ensurePixel(): Pixel | undefined {
  if (!pixelId || typeof window === 'undefined') return
  if (isPrivateRoute(window.location.pathname)) return
  if (!window.fbq) {
    const pixel: Pixel = Object.assign(function (...args: unknown[]) {
      if (pixel.callMethod) pixel.callMethod(...args)
      else pixel.queue.push(args)
    }, { queue: [] as unknown[][] })
    pixel.push = pixel; pixel.loaded = true; pixel.version = '2.0'
    // Stop fbevents.js auto-firing PageView on history changes: that would
    // double-count, and would report private URLs (e.g. /track?order=)
    // after an in-app navigation. PixelNavigation sends the gated PageView.
    ;(pixel as Pixel & { disablePushState?: boolean }).disablePushState = true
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
    if (!pixelId || isPrivateRoute(pathname)) return
    trackMeta('PageView')
  }, [pathname, search])
  return null
}

export default function MetaPixel() {
  return <Suspense fallback={null}><PixelNavigation /></Suspense>
}
