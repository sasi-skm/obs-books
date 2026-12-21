import { NextRequest, NextResponse } from 'next/server'
import { rateLimit } from '@/lib/rate-limit'
import {
  getAuthedUser,
  buildServerLines,
  buildCardQuote,
  resolveVoucherDiscount,
  pointsEligible,
  POINTS_DISCOUNT_THB,
  type IncomingItem,
} from '@/lib/order-pricing'

/** Read-only pricing before reservation. Card checkout revalidates this exact quote.
 * Manual checkout reserves the order before revealing QR or bank details.
 */
export async function POST(req: NextRequest) {
  const rl = await rateLimit(req, { id: 'orders-quote', limit: 20, windowMs: 60000 })
  if (!rl.ok) return NextResponse.json({ error: 'Too many requests' }, { status: 429 })

  try {
    const body = await req.json()
    const { items, voucher_id, customer_email, redeem_points, payment_method, destination_country, dhl_account } = body as {
      payment_method?: string
      destination_country?: string
      dhl_account?: string
      items?: IncomingItem[]
      voucher_id?: string | null
      customer_email?: string
      redeem_points?: boolean
    }

    if (!items?.length) {
      return NextResponse.json({ error: 'Missing items' }, { status: 400 })
    }

    const supabaseConfigured =
      process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY &&
      process.env.NEXT_PUBLIC_SUPABASE_URL !== 'https://placeholder.supabase.co'
    if (!supabaseConfigured) {
      return NextResponse.json({ error: 'Pricing unavailable' }, { status: 503 })
    }

    const { supabaseAdmin } = await import('@/lib/supabase-server')

    const built = await buildServerLines(supabaseAdmin, items)
    if ('error' in built) {
      return NextResponse.json({ error: built.error }, { status: built.status })
    }

    if (payment_method === 'stripe' || (destination_country && destination_country !== 'TH')) {
      const quote = await buildCardQuote(supabaseAdmin, built.lines, (destination_country || 'TH').toUpperCase(), customer_email || '', voucher_id || null, dhl_account)
      return NextResponse.json({ ...quote, points_discount: 0 })
    }

    const subtotal = built.lines.reduce((sum, l) => sum + l.price * l.quantity, 0)

    const authedUser = await getAuthedUser()
    const voucherEmail = customer_email || authedUser?.email || null
    const { discount: voucherDiscount } = await resolveVoucherDiscount(
      supabaseAdmin,
      voucher_id ?? null,
      voucherEmail,
      subtotal,
    )

    const pointsDiscount =
      redeem_points && (await pointsEligible(supabaseAdmin, authedUser?.id ?? null))
        ? POINTS_DISCOUNT_THB
        : 0

    const total = Math.max(0, subtotal - voucherDiscount - pointsDiscount)

    return NextResponse.json({
      subtotal,
      voucher_discount: voucherDiscount,
      points_discount: pointsDiscount,
      total,
      currency: 'THB',
    })
  } catch (err) {
    if (err instanceof Error && err.message === 'Voucher no longer valid') {
      return NextResponse.json({ error: err.message, code: 'VOUCHER_INVALID' }, { status: 409 })
    }
    console.error('[api/orders/quote] failed:', err)
    return NextResponse.json({ error: 'Could not compute total' }, { status: 500 })
  }
}
