'use client'

import { Suspense, useEffect } from 'react'
import { usePathname, useSearchParams } from 'next/navigation'

type Pixel = ((...args: unknown[]) => void) & { callMethod?: (...args: unknown[]) => void; queue: unknown[][]; push?: Pixel; loaded?: boolean; version?: string; disablePushState?: boolean }
declare global { interface Window { fbq?: Pixel; _fbq?: Pixel } }
// The pixel ID is public (it appears in every page's source). It is shared with
// The Flower Letter. Built in so no Vercel setting is needed, and only used on the
// live domain so previews and local runs never send events.
const pixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID ||
  (typeof window !== 'undefined' && /(^|\.)obsbooks\.com$/.test(window.location.hostname) ? '1010963814715136' : undefined)

// Meta attaches the full page URL to every event. Never send anything while
// the URL could identify an order or a person:
// - private pages (order numbers in the path, account, auth, admin);
// - any page whose query has a key outside the SAFE_PARAM allowlist. Example:
//   /checkout/success?session_id= renders the buyer's name, email and items to
//   whoever has the URL, so the session id works as a bearer token. The success
//   page must strip its query (history.replaceState) before it calls trackMeta.
const PRIVATE_ROUTE = /^\/(admin|track|slip-upload|account|login|signup|forgot-password|reset-password|order)(\/|$)/
// Allowlist, not a denylist: a page is trackable only if EVERY query key is
// known to be harmless (ad-campaign tags and storefront filters).
const SAFE_PARAM = /^(utm_[a-z0-9_]+|fbclid|gclid|ttclid|author|category|q|lang|sort|page)$/

export function isPrivateLocation(pathname: string, search: string, hash = ''): boolean {
  if (hash) return true
  if (PRIVATE_ROUTE.test(pathname)) return true
  return Array.from(new URLSearchParams(search).keys()).some(key => !SAFE_PARAM.test(key.toLowerCase()))
}

// Meta also sends document.referrer. If this page was reached by a full page
// load from one of our private URLs, stay silent. (Private pages also send
// Referrer-Policy: no-referrer, see next.config.mjs; this is the second guard.)
function referrerIsPrivate(): boolean {
  if (!document.referrer) return false
  try {
    const ref = new URL(document.referrer)
    if (ref.origin !== window.location.origin) return false
    return isPrivateLocation(ref.pathname, ref.search, ref.hash)
  } catch {
    return true
  }
}

const currentIsPrivate = () =>
  typeof window === 'undefined' ||
  isPrivateLocation(window.location.pathname, window.location.search, window.location.hash) ||
  referrerIsPrivate()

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

// One Purchase per order per browser. Goes through trackMeta, so it is
// silent on private URLs; the card success page strips its query first.
const purchases = new Set<string>()
export async function trackPurchaseOnce(orderNumber: string, value: number, currency: string): Promise<void> {
  if (typeof window === 'undefined' || !pixelId || currentIsPrivate()) return
  const key = `obs-purchase-${orderNumber}`
  if (purchases.has(key)) return
  try { if (localStorage.getItem(key)) return } catch {}
  purchases.add(key)
  let eventID: string | undefined
  try {
    if (window.crypto?.subtle) {
      const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(orderNumber))
      eventID = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 24)
    }
  } catch { /* Send without an identifier when hashing is unavailable. */ }
  // Recheck after hashing in case navigation changed the URL.
  if (currentIsPrivate()) { purchases.delete(key); return }
  try { localStorage.setItem(key, '1') } catch {}
  trackMeta('Purchase', { value, currency }, eventID ? { eventID } : undefined)
}

export function trackInitiateCheckout(data: Record<string, unknown>): void {
  trackMeta('InitiateCheckout', data)
}

function PixelNavigation() {
  const pathname = usePathname()
  const search = useSearchParams().toString()
  useEffect(() => {
    if (!pixelId) return
    if (currentIsPrivate()) {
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
