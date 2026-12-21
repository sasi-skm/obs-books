import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-server'
import { restoreStock, releaseCheckoutOrder, expireCardCheckout } from '@/lib/restore-stock'
import { t } from '@/lib/translations'
import { requireAdmin } from '@/lib/admin-auth'

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const { id } = params
  const body = await req.json()

  // upload_slip is intentionally removed from this handler.
  // All slip uploads must go through /api/upload-slip which has its own
  // proper ownership/validation logic. No callers in the codebase use
  // this PATCH action -- the account page and email link both call
  // /api/upload-slip directly.
  if (body.action === 'upload_slip') {
    return NextResponse.json({ error: 'Use /api/upload-slip instead' }, { status: 410 })
  }

  if (body.action === 'confirm_payment') {
    const admin = await requireAdmin(req)
    if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('id, order_number, customer_name, customer_email, total_amount, currency, payment_method')
      .eq('id', id)
      .single()

    if (fetchError || !order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    const { error } = await supabaseAdmin
      .from('orders')
      .update({ payment_status: 'confirmed', order_status: 'paid' })
      .eq('id', id)

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    if (order.customer_email) {
      try {
        const { sendOrderStatusEmail } = await import('@/lib/email')
        await sendOrderStatusEmail({
          to: order.customer_email,
          customerName: order.customer_name,
          orderNumber: order.order_number,
          status: 'paid',
          totalAmount: order.total_amount / (order.payment_method === 'stripe' ? 100 : 1),
          currency: (order.currency as 'THB' | 'USD') || 'THB',
        })
      } catch {}
    }

    return NextResponse.json({ success: true })
  }

  if (body.action === 'ship') {
    const admin = await requireAdmin(req)
    if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { tracking_number, courier } = body
    if (!tracking_number) return NextResponse.json({ error: 'Missing tracking_number' }, { status: 400 })

    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('id, order_number, customer_name, customer_email, total_amount, currency, payment_method')
      .eq('id', id)
      .single()

    if (fetchError || !order) return NextResponse.json({ error: 'Order not found' }, { status: 404 })

    const { error } = await supabaseAdmin
      .from('orders')
      .update({ order_status: 'shipped', tracking_number, courier })
      .eq('id', id)

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    if (order.customer_email) {
      try {
        const { sendOrderStatusEmail } = await import('@/lib/email')
        await sendOrderStatusEmail({
          to: order.customer_email,
          customerName: order.customer_name,
          orderNumber: order.order_number,
          status: 'shipped',
          trackingNumber: tracking_number,
          courier,
          totalAmount: order.total_amount / (order.payment_method === 'stripe' ? 100 : 1),
          currency: (order.currency as 'THB' | 'USD') || 'THB',
        })
      } catch {}
    }

    return NextResponse.json({ success: true })
  }

  if (body.action === 'cancel') {
    // Customer self-cancel: verify the requester owns this order.
    // We accept either a logged-in Supabase session (Bearer token) whose
    // uid matches orders.user_id, OR whose email matches orders.customer_email.
    // Both signals are set at checkout time and are non-enumerable (UUIDs /
    // private email addresses). Admin users also pass this check naturally
    // since requireAdmin extracts the same token -- but we avoid admin-only
    // to preserve the customer self-cancel UX.
    let cancellerUid: string | null = null
    let cancellerEmail: string | null = null
    try {
      let token: string | null = null
      const authHeader = req.headers.get('authorization')
      if (authHeader?.startsWith('Bearer ')) token = authHeader.slice(7)
      if (token) {
        const { data: { user } } = await supabaseAdmin.auth.getUser(token)
        if (user) {
          cancellerUid = user.id
          cancellerEmail = user.email ?? null
        }
      }
    } catch { /* unauthenticated callers fall through to ownership check below */ }

    // Fetch the order including owner fields so we can verify ownership.
    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('id, order_status, payment_status, payment_method, stripe_session_id, user_id, customer_email, items:order_items(book_id, condition, quantity)')
      .eq('id', id)
      .single()

    if (fetchError || !order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }

    // Ownership check: requester must match user_id or customer_email.
    // Unauthenticated requests (no token) are rejected -- they cannot
    // prove ownership without one of these signals.
    const ownsOrder =
      (cancellerUid && order.user_id && cancellerUid === order.user_id) ||
      (cancellerEmail && order.customer_email && cancellerEmail === order.customer_email)

    if (!ownsOrder) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (order.order_status !== 'new' || order.payment_status !== 'pending') {
      return NextResponse.json({ error: 'Order cannot be cancelled at this stage' }, { status: 400 })
    }

    try {
      if (order.payment_method === 'stripe') {
        if (!order.stripe_session_id) throw new Error('Missing Stripe session')
        await expireCardCheckout(supabaseAdmin, order.stripe_session_id)
      } else {
        await releaseCheckoutOrder(supabaseAdmin, id, 'Cancelled by customer')
      }
    } catch {
      return NextResponse.json({ error: t('cardCancelError', 'en') }, { status: 409 })
    }

    return NextResponse.json({ success: true })
  }

  // ── Admin cancel (full or partial) with email notification ──
  if (body.action === 'admin_cancel') {
    const admin = await requireAdmin(req)
    if (!admin) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const { cancelled_items, admin_note } = body as {
      cancelled_items: { book_id: string; title: string; price: number; reason: string }[]
      admin_note?: string
    }

    if (!cancelled_items || cancelled_items.length === 0) {
      return NextResponse.json({ error: 'No items selected for cancellation' }, { status: 400 })
    }

    // Fetch full order with items
    const { data: order, error: fetchError } = await supabaseAdmin
      .from('orders')
      .select('*, items:order_items(*)')
      .eq('id', id)
      .single()

    if (fetchError || !order) {
      return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    }

    if (order.payment_method === 'stripe' && order.payment_status === 'pending' && order.order_status === 'new') {
      try {
        if (!order.stripe_session_id) throw new Error('Missing Stripe session')
        await expireCardCheckout(supabaseAdmin, order.stripe_session_id)
        return NextResponse.json({ success: true })
      } catch { return NextResponse.json({ error: 'Could not expire this card payment safely' }, { status: 409 }) }
    }
    if (order.order_status === 'cancelled' || order.order_status === 'refunded') return NextResponse.json({ error: 'Order already cancelled' }, { status: 409 })

    const allItems = order.items || []
    const isFullCancel = cancelled_items.length >= allItems.length

    // Determine customer language
    let customerLang: 'en' | 'th' = 'en'
    if (order.customer_email) {
      try {
        // Check if customer has a profile with language preference
        const { data: profile } = await supabaseAdmin
          .from('profiles')
          .select('language')
          .eq('email', order.customer_email)
          .single()
        if (profile?.language === 'th') customerLang = 'th'
      } catch {
        // No profile found, default to English
      }
    }

    if (isFullCancel) {
      // Full cancellation
      const { error } = await supabaseAdmin
        .from('orders')
        .update({
          order_status: 'cancelled',
          cancelled_items: cancelled_items,
        })
        .eq('id', id)

      if (error) return NextResponse.json({ error: error.message }, { status: 500 })

      // Restore stock for every item in the order.
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const result = await restoreStock(supabaseAdmin, allItems.map((it: any) => ({
          book_id: it.book_id,
          condition: it.condition,
          quantity: it.quantity,
        })))
        if (result.failures.length > 0) {
          console.error('[admin_cancel full] stock restore partial failures:', result.failures)
        }
      } catch (restoreErr) {
        console.error('[admin_cancel full] restoreStock threw:', restoreErr)
      }

      // Send full cancellation email
      if (order.customer_email) {
        try {
          const { sendFullCancellationEmail } = await import('@/lib/email')
          // Use per-book reason if all same, otherwise use first
          const reason = cancelled_items[0]?.reason || 'Out of stock'
          await sendFullCancellationEmail({
            to: order.customer_email,
            customerName: order.customer_name,
            orderNumber: order.order_number,
            items: allItems.map((item: { title: string; price: number; quantity?: number }) => ({
              title: item.title,
              price: item.price,
              quantity: item.quantity || 1,
            })),
            totalAmount: order.total_amount / (order.payment_method === 'stripe' ? 100 : 1),
          currency: (order.currency as 'THB' | 'USD') || 'THB',
            reason,
            adminNote: admin_note,
            lang: customerLang,
          })
        } catch (emailErr) {
          console.error('Failed to send cancellation email:', emailErr)
        }
      }
    } else {
      // Partial cancellation
      const refundAmount = cancelled_items.reduce((sum, ci) => sum + ci.price, 0)

      const { error } = await supabaseAdmin
        .from('orders')
        .update({
          order_status: 'partially_cancelled',
          cancelled_items: cancelled_items,
        })
        .eq('id', id)

      if (error) return NextResponse.json({ error: error.message }, { status: 500 })

      // Restore stock for the subset that was cancelled. cancelled_items
      // doesn't carry condition/quantity — look them up from allItems so
      // we restore the exact condition and qty the customer had reserved.
      try {
        const cancelledBookIds = new Set(cancelled_items.map(ci => ci.book_id))
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const itemsToRestore = (allItems as any[])
          .filter(it => cancelledBookIds.has(it.book_id))
          .map(it => ({ book_id: it.book_id, condition: it.condition, quantity: it.quantity }))
        const result = await restoreStock(supabaseAdmin, itemsToRestore)
        if (result.failures.length > 0) {
          console.error('[admin_cancel partial] stock restore partial failures:', result.failures)
        }
      } catch (restoreErr) {
        console.error('[admin_cancel partial] restoreStock threw:', restoreErr)
      }

      // Send partial cancellation email
      if (order.customer_email) {
        try {
          const { sendPartialCancellationEmail } = await import('@/lib/email')
          await sendPartialCancellationEmail({
            to: order.customer_email,
            customerName: order.customer_name,
            orderNumber: order.order_number,
            allItems: allItems.map((item: { title: string; price: number; quantity?: number; book_id: string }) => ({
              title: item.title,
              price: item.price,
              quantity: item.quantity || 1,
              book_id: item.book_id,
            })),
            cancelledItems: cancelled_items,
            refundAmount,
            adminNote: admin_note,
            lang: customerLang,
          })
        } catch (emailErr) {
          console.error('Failed to send partial cancellation email:', emailErr)
        }
      }
    }

    return NextResponse.json({ success: true, type: isFullCancel ? 'full' : 'partial' })
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
}
