/**
 * Lazy-cancel helper — auto-expires a single order if it's past the
 * 24-hour unpaid window.
 *
 * Called from the order-lookup paths (/api/orders/lookup,
 * /api/orders GET) so that when a customer opens the /track or
 * /slip-upload page on a stale unpaid order, it gets cancelled and
 * stock restored immediately — without waiting for the nightly cron.
 *
 * This is the "on the dot" UX layer. The daily cron is the sweep that
 * catches orders no one ever checks again.
 *
 * Returns true if the order was cancelled, false otherwise.
 */

import { ORPHAN_SESSION_WINDOW_MS } from './restore-stock'

const WINDOW_MS = 24 * 60 * 60 * 1000

export interface ExpireCandidate {
  id: string
  order_number: string
  customer_name?: string | null
  customer_email?: string | null
  customer_phone?: string | null
  total_amount?: number | null
  currency?: string | null
  created_at: string
  payment_method?: string
  stripe_session_id?: string | null
  payment_status: string
  order_status: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  items?: any[] | null
}

export async function maybeExpireOrder(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  order: ExpireCandidate,
): Promise<boolean> {
  // Only expire orders still awaiting payment upload.
  const isCard = order.payment_method === 'stripe'
  if (isCard) {
    // Lookup callers may omit this internal field. Never infer no session.
    if (!Object.prototype.hasOwnProperty.call(order, 'stripe_session_id')) {
      const { data, error } = await supabaseAdmin.from('orders').select('stripe_session_id').eq('id', order.id).single()
      if (error || !data || data.stripe_session_id) return false
    } else if (order.stripe_session_id) return false
  }
  if (order.payment_status !== 'pending') return false
  if (order.order_status !== 'new') return false

  const createdMs = new Date(order.created_at).getTime()
  if (!Number.isFinite(createdMs)) return false
  if (isCard ? Date.now() - createdMs <= ORPHAN_SESSION_WINDOW_MS : Date.now() - createdMs < WINDOW_MS) return false

  // Past the window — expire it.
  try {
    const items = Array.isArray(order.items) ? order.items : []
    const { releaseCheckoutOrder } = await import('./restore-stock')
    if (!await releaseCheckoutOrder(supabaseAdmin, order.id, isCard ? 'Stripe session creation could not be recovered before expiry' : 'No payment received within 24 hours')) return false
    if (isCard) return true

    // Email the customer if they gave an address. Non-blocking.
    if (order.customer_email) {
      try {
        const { sendAutoCancellationEmail } = await import('./email')
        await sendAutoCancellationEmail({
          to: order.customer_email,
          customerName: order.customer_name || '',
          orderNumber: order.order_number,
          totalAmount: Number(order.total_amount) || 0,
          currency: (order.currency as 'THB' | 'USD') || 'THB',
          items: items.map(it => ({
            title: it.title,
            price: Number(it.price) || 0,
            quantity: Number(it.quantity) || 1,
          })),
        })
      } catch (emailErr) {
        console.error('[maybeExpireOrder] email failed:', emailErr)
      }
    }

    return true
  } catch (err) {
    console.error('[maybeExpireOrder] threw:', err)
    return false
  }
}
