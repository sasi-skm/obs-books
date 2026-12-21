'use client'

import { Suspense, useEffect } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

type Pixel = ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue: unknown[][]; push?: Pixel; loaded?: boolean; version?: string; disablePushState?: boolean }
declare global { interface Window { fbq?: Pixel; _fbq?: Pixel } }
const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID

// Meta attaches the full page URL to every event. Never send anything while
// the URL could identify an order or a person:
// - private pages (order numbers in the path, account, auth, admin);
// - any page whose query holds a sensitive value. /checkout/success?session_id=
//   renders the buyer's name, email and items to whoever has the URL, so the
//   session id works as a bearer token. The success page must strip it from
//   the URL (history.replaceState) before it fires Purchase.
const PRIVATE_ROUTE = /^\/(admin|track|slip-upload|account|login|signup|forgot-password|reset-password|order)(\/|$)/
const SENSITIVE_PARAMS = ['session_id', 'order', 'email', 'phone', 'token', 'code']

export function isPrivateLocation(pathname: string, search: string): boolean {
  if (PRIVATE_ROUTE.test(pathname)) return true
  const params = new URLSearchParams(search)
  return SENSITIVE_PARAMS.some(p => params.has(p))
}

const currentIsPrivate = () =>
  typeof window === 'undefined' || isPrivateLocation(window.location.pathname, window.location.search)

function ensurePixel(): Pixel | undefined {
  if (!pixelId || currentIsPrivate()) return
  if (!window.fbq) {
    const pixel: Pixel = Object.assign(function (...args: unknown[]) {
      if (pixel.callMethod) pixel.callMethod(...args)
      else pixel.queue.push(args)
    }, { queue: [] as unknown[][] })
    pixel.push = pixel; pixel.loaded = true; pixel.version = '2.0'
    // No automatic PageView on history changes (would double-count and could
    // report a private URL after an in-app navigation) and no automatic
    // button/form event collection. Only the explicit, gated calls below send.
    pixel.disablePushState = true
    window.fbq = pixel; window._fbq = pixel
    pixel('set', 'autoConfig', false, pixelId)
    pixel('init', pixelId)
    const script = document.createElement('script')
    script.id = 'obs-meta-pixel'; script.async = true
    script.src = 'https://connect.facebook.net/en_US/fbevents.js'
    document.head.appendChild(script)
  }
  return window.fbq
}

export function trackMeta(event: string, data?: Record<string, unknown>, options?: { eventID?: string }) {
  const pixel = ensurePixel()
  if (pixel) pixel('track', event, data, options)
}

function PixelNavigation() {
  const pathname = usePathname()
  const search = useSearchParams().toString()
  useEffect(() => {
    if (!pixelId) return
    if (isPrivateLocation(pathname, search)) {
      // Pixel may already be loaded from a public page: stop all sending.
      window.fbq?.('consent', 'revoke')
      return
    }
    window.fbq?.('consent', 'grant')
    trackMeta('PageView')
  }, [pathname, search])
  return null
}

export default function MetaPixel() {
  return <Suspense fallback={null}><PixelNavigation /></Suspense>
}
