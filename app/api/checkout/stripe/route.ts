import { NextRequest, NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { stripe } from '@/lib/stripe'
import { supabaseAdmin } from '@/lib/supabase-server'
import { createReservedOrder, releaseCheckoutOrder, expireCardCheckout, SESSION_TTL_SECONDS } from '@/lib/restore-stock'
import { rateLimit } from '@/lib/rate-limit'
import { buildServerLines, buildCardQuote, getAuthedUser, type IncomingItem } from '@/lib/order-pricing'
import { CHECKOUT_NOTE_MARKER } from '@/lib/shipping'
import { t } from '@/lib/translations'

export const runtime = 'nodejs'
const isDefiniteRejection = (err: unknown) => {
  const status = (err as { statusCode?: number } | null)?.statusCode
  return typeof status === 'number' && status >= 400 && status < 500
}

type Body = {
  customer_name?: string; customer_phone?: string; customer_email?: string
  shipping_address?: string; destination_country?: string; note?: string
  items?: IncomingItem[]; voucher_id?: string | null; dhl_account?: string
  quote_key?: string; previous_session_id?: string
}

export async function DELETE(req: NextRequest) {
  if (req.headers.get('origin') && req.headers.get('origin') !== req.nextUrl.origin) {
    return NextResponse.json({ error: 'Invalid origin' }, { status: 403 })
  }
  const rl = await rateLimit(req, { id: 'stripe-cancel', limit: 20, windowMs: 60000 })
  if (!rl.ok) return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  try {
    const { session_id } = await req.json()
    if (typeof session_id !== 'string') return NextResponse.json({ error: 'Missing session' }, { status: 400 })
    await expireCardCheckout(supabaseAdmin, session_id)
    return NextResponse.json({ cancelled: true })
  } catch (err) {
    console.error('[stripe cancel]', err)
    return NextResponse.json({ error: t('cardCancelError', 'en'), code: err instanceof Error && err.message === 'PAYMENT_COMPLETED' ? 'PAYMENT_COMPLETED' : 'RELEASE_FAILED' }, { status: 409 })
  }
}

export async function POST(req: NextRequest) {
  const rl = await rateLimit(req, { id: 'stripe-checkout', limit: 5, windowMs: 60000 })
  if (!rl.ok) return NextResponse.json({ error: 'Too many requests' }, { status: 429 })
  let reservedOrderId: string | null = null
  let createdSession: Stripe.Checkout.Session | null = null
  let attemptedSession = false
  try {
    const body = await req.json() as Body
    const email = body.customer_email?.trim().toLowerCase() || ''
    if (!body.customer_name?.trim() || !body.customer_phone?.trim() || !body.shipping_address?.trim() || !Array.isArray(body.items) || !body.items.length || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: t('checkoutRequiredError', 'en') }, { status: 400 })
    }
    const country = (body.destination_country || '').toUpperCase()
    const dhlAccount = country !== 'TH' ? body.dhl_account?.trim() || '' : ''
    if (dhlAccount && !/^\d{9}$/.test(dhlAccount)) return NextResponse.json({ error: t('dhlAccountInvalid', 'en') }, { status: 400 })
    if (body.previous_session_id) await expireCardCheckout(supabaseAdmin, body.previous_session_id)
    const built = await buildServerLines(supabaseAdmin, body.items)
    if ('error' in built) return NextResponse.json({ error: built.error }, { status: built.status })
    const quote = await buildCardQuote(supabaseAdmin, built.lines, country, email, body.voucher_id || null, dhlAccount)
    if (built.lines.length + (quote.shipping ? 1 : 0) > 100) {
      return NextResponse.json({ error: t('cardLineLimit', 'en'), error_th: t('cardLineLimit', 'th'), code: 'CARD_LINE_LIMIT' }, { status: 400 })
    }
    // Reject a stale quote before any DB or Stripe creation. The browser re-quotes.
    if (body.quote_key !== quote.key) return NextResponse.json({ error: t('quoteChanged', 'en'), code: 'QUOTE_CHANGED' }, { status: 409 })
    if (quote.total <= 0) return NextResponse.json({ error: t('cardPositiveTotal', 'en') }, { status: 400 })
    const authed = await getAuthedUser()
    const orderNumber = 'OBS-' + crypto.randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()
    // Remove the marker until none is left: a single pass can be bypassed by
    // nesting it ("\n[checkout-\n[checkout-pricing] pricing] ").
    let customerNote = String(body.note || '')
    for (let prev = ''; prev !== customerNote; ) { prev = customerNote; customerNote = customerNote.split(CHECKOUT_NOTE_MARKER.trim()).join('') }
    const note = customerNote
      + (dhlAccount ? `\nDHL account: ${dhlAccount}. Bill shipping to receiver.` : '')
      + CHECKOUT_NOTE_MARKER + JSON.stringify({ ...quote, dhl_account: dhlAccount || undefined })
    const order = await createReservedOrder(supabaseAdmin, {
      order_number: orderNumber, customer_name: body.customer_name.trim(), customer_phone: body.customer_phone.trim(),
      customer_email: email, shipping_address: body.shipping_address, payment_method: 'stripe',
      payment_status: 'pending', order_status: 'new', note, total_amount: quote.total,
      currency: quote.currency, destination_country: country, user_id: authed?.id || null,
    }, built.lines)
    reservedOrderId = order.id
    type Line = NonNullable<Stripe.Checkout.SessionCreateParams['line_items']>[number]
    const lineItems: Line[] = built.lines.map((line, i) => ({
      price_data: {
        currency: quote.currency.toLowerCase(), unit_amount: quote.unit_amounts[i],
        product_data: {
          name: line.condition ? `${line.title} (${line.condition})` : line.title,
          images: line.image_url && line.image_url.length <= 2048 && /^https?:\/\//i.test(line.image_url) ? [line.image_url] : undefined,
          metadata: { book_id: line.book_id, condition: line.condition || '' },
        },
      }, quantity: line.quantity,
    }))
    if (quote.shipping) lineItems.push({ price_data: { currency: 'usd', unit_amount: quote.shipping, product_data: { name: t('shippingEstimate', 'en') } }, quantity: 1 })
    // A per-session coupon is applied in the same currency/minor units as the quote.
    const coupon = quote.voucher_discount > 0 ? await stripe.coupons.create({
      amount_off: quote.voucher_discount, currency: quote.currency.toLowerCase(), duration: 'once',
      metadata: { order_id: order.id, voucher_id: quote.voucher_id || '' },
    }, { idempotencyKey: `coupon-${order.id}` }) : null
    const origin = process.env.NEXT_PUBLIC_SITE_URL || req.nextUrl.origin
    attemptedSession = true
    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment', line_items: lineItems, discounts: coupon ? [{ coupon: coupon.id }] : undefined,
      customer_email: email,
      success_url: `${origin}/checkout/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/checkout/cancelled?order_id=${order.id}`,
      metadata: { order_id: order.id, order_number: orderNumber },
      payment_intent_data: { metadata: { order_id: order.id, order_number: orderNumber } },
      locale: 'auto', expires_at: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
    }
    const sessionOptions = { idempotencyKey: `checkout-${order.id}`, maxNetworkRetries: 0 }
    try {
      createdSession = await stripe.checkout.sessions.create(sessionParams, sessionOptions)
    } catch (createError) {
      if (isDefiniteRejection(createError)) { attemptedSession = false; throw createError }
      // Replay the identical request once. A recovered session must be closed
      // before inventory is released, including if persistence never happened.
      try {
        createdSession = await stripe.checkout.sessions.create(sessionParams, sessionOptions)
      } catch (retryError) {
        if (isDefiniteRejection(retryError)) attemptedSession = false
        throw retryError
      }
      throw createError
    }
    if (createdSession.amount_total !== quote.total || createdSession.currency?.toUpperCase() !== quote.currency || !createdSession.url) throw new Error('Stripe amount differs from quote')
    const { data: persisted, error } = await supabaseAdmin.from('orders').update({ stripe_session_id: createdSession.id }).eq('id', order.id).eq('order_status', 'new').select('id')
    if (error || persisted?.length !== 1) throw error || new Error('Could not save session')
    return NextResponse.json({ url: createdSession.url, session_id: createdSession.id, order_id: order.id, order_number: orderNumber, total: quote.total, currency: quote.currency })
  } catch (err) {
    console.error('[stripe checkout]', err)
    if (reservedOrderId) {
      try {
        if (createdSession) await expireCardCheckout(supabaseAdmin, createdSession.id)
        // A transport timeout can hide a successfully-created Stripe session.
        // Keep its reservation until the expiry webhook rather than oversell it.
        else if (!attemptedSession) await releaseCheckoutOrder(supabaseAdmin, reservedOrderId, 'Checkout setup failed', true)
      } catch (rollbackErr) { console.error('[stripe checkout] rollback failed', rollbackErr) }
    }
    return NextResponse.json({ error: t('stripeError', 'en') }, { status: 503 })
  }
}
