-- Review and apply BEFORE deploying checkout code. NOT applied by this worker.
-- Run with the database owner in Supabase SQL Editor, inside this transaction.
BEGIN;

CREATE OR REPLACE FUNCTION public.create_checkout_order(p_order jsonb, p_items jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_book public.books%ROWTYPE;
  v_item jsonb;
  v_qty integer;
  v_condition text;
  v_conditions jsonb;
BEGIN
  IF jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'Missing order lines';
  END IF;
  INSERT INTO public.orders (
    order_number, customer_name, customer_phone, customer_email, shipping_address,
    payment_method, payment_status, order_status, note, total_amount, currency,
    destination_country, user_id
  ) VALUES (
    p_order->>'order_number', p_order->>'customer_name', p_order->>'customer_phone',
    p_order->>'customer_email', p_order->>'shipping_address', p_order->>'payment_method',
    'pending', 'new', p_order->>'note', (p_order->>'total_amount')::integer,
    p_order->>'currency', p_order->>'destination_country', (p_order->>'user_id')::uuid
  ) RETURNING * INTO v_order;

  -- Stable lock order avoids deadlock for overlapping multi-book carts.
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
    ORDER BY value->>'book_id', value->>'condition'
  LOOP
    v_qty := (v_item->>'quantity')::integer;
    v_condition := nullif(v_item->>'condition', '');
    IF v_qty IS NULL OR v_qty < 1 OR v_qty > 100 THEN RAISE EXCEPTION 'Invalid quantity'; END IF;
    SELECT * INTO STRICT v_book FROM public.books WHERE id = (v_item->>'book_id')::uuid FOR UPDATE;
    IF v_book.status IS DISTINCT FROM 'available' OR coalesce(v_book.copies, 0) < v_qty THEN
      RAISE EXCEPTION 'Book no longer available: %', v_book.title;
    END IF;
    v_conditions := v_book.condition_copies;
    IF v_condition IS NULL AND v_conditions IS NOT NULL AND v_conditions <> '{}'::jsonb THEN
      RAISE EXCEPTION 'Condition required: %', v_book.title;
    END IF;
    IF v_condition IS NOT NULL AND v_conditions IS NOT NULL AND v_conditions <> '{}'::jsonb THEN
      IF coalesce((v_conditions->>v_condition)::integer, 0) < v_qty THEN
        RAISE EXCEPTION 'Condition no longer available: %', v_book.title;
      END IF;
      v_conditions := jsonb_set(v_conditions, ARRAY[v_condition], to_jsonb((v_conditions->>v_condition)::integer - v_qty));
    END IF;
    UPDATE public.books SET copies = copies - v_qty,
      status = CASE WHEN copies - v_qty = 0 THEN 'sold' ELSE status END,
      condition_copies = v_conditions, updated_at = now() WHERE id = v_book.id;
    INSERT INTO public.order_items (order_id, book_id, title, author, price, image_url, condition, quantity)
    VALUES (v_order.id, v_book.id, v_item->>'title', v_item->>'author',
      (v_item->>'price')::integer, v_item->>'image_url', v_condition, v_qty);
  END LOOP;
  -- Manual benefits are acquired together with the inventory reservation.
  IF v_order.payment_method IN ('promptpay', 'transfer') THEN
    IF coalesce((p_order->>'redeem_points')::boolean, false) THEN
      UPDATE public.profiles SET points_balance = points_balance - 100
        WHERE id = v_order.user_id AND points_balance >= 100;
      IF NOT FOUND THEN RAISE EXCEPTION 'Points balance changed'; END IF;
      INSERT INTO public.points_transactions(user_id, points, type, reference_id, book_title)
        VALUES (v_order.user_id, -100, 'redeemed', v_order.id::text, NULL);
    END IF;
    IF nullif(p_order->>'voucher_id', '') IS NOT NULL THEN
      INSERT INTO public.voucher_uses(voucher_id, email, order_id)
        VALUES ((p_order->>'voucher_id')::uuid, v_order.customer_email, v_order.id);
    END IF;
  END IF;
  RETURN to_jsonb(v_order);
END;
$$;
REVOKE ALL ON FUNCTION public.create_checkout_order(jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_checkout_order(jsonb, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.cancel_checkout_order(p_order_id uuid, p_reason text, p_remove boolean DEFAULT false)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  v_order public.orders%ROWTYPE;
  v_item record;
  v_book public.books%ROWTYPE;
  v_conditions jsonb;
  v_refund record;
BEGIN
  -- This row lock and stock updates are one transaction. Webhook, cancel page,
  -- retry, lazy expiry and cron cannot each restore the same order.
  SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR v_order.order_status <> 'new' OR v_order.payment_status <> 'pending' THEN RETURN false; END IF;
  FOR v_item IN SELECT book_id, condition, sum(coalesce(quantity, 1))::integer AS qty
    FROM public.order_items WHERE order_id = p_order_id
    GROUP BY book_id, condition ORDER BY book_id, condition
  LOOP
    SELECT * INTO STRICT v_book FROM public.books WHERE id = v_item.book_id FOR UPDATE;
    v_conditions := v_book.condition_copies;
    IF v_item.condition IS NOT NULL AND v_conditions IS NOT NULL AND v_conditions <> '{}'::jsonb THEN
      v_conditions := jsonb_set(v_conditions, ARRAY[v_item.condition], to_jsonb(coalesce((v_conditions->>v_item.condition)::integer, 0) + v_item.qty));
    END IF;
    UPDATE public.books SET copies = coalesce(copies, 0) + v_item.qty, status = 'available',
      condition_copies = v_conditions, updated_at = now() WHERE id = v_book.id;
  END LOOP;
  -- Only the successful, row-locked unpaid release returns benefits.
  -- The order state transition below makes repeated calls a no-op.
  IF v_order.payment_method IN ('promptpay', 'transfer') THEN
    FOR v_refund IN SELECT user_id, -sum(points)::integer AS points
      FROM public.points_transactions
      WHERE reference_id = p_order_id::text AND type = 'redeemed' AND points < 0
      GROUP BY user_id
    LOOP
      UPDATE public.profiles SET points_balance = coalesce(points_balance, 0) + v_refund.points
        WHERE id = v_refund.user_id;
      IF NOT FOUND THEN RAISE EXCEPTION 'Points owner missing'; END IF;
      -- Remove the unpaid redemption: no points were consumed by this order.
      DELETE FROM public.points_transactions WHERE reference_id = p_order_id::text
        AND user_id = v_refund.user_id AND type = 'redeemed' AND points < 0;
    END LOOP;
    DELETE FROM public.voucher_uses WHERE order_id = p_order_id;
  END IF;
  IF p_remove THEN DELETE FROM public.orders WHERE id = p_order_id;
  ELSE
    UPDATE public.orders SET order_status = 'cancelled', updated_at = now(),
      cancelled_items = (SELECT coalesce(jsonb_agg(jsonb_build_object('book_id', book_id,
        'title', title, 'price', price * coalesce(quantity, 1), 'reason', p_reason)), '[]'::jsonb)
        FROM public.order_items WHERE order_id = p_order_id)
      WHERE id = p_order_id;
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.cancel_checkout_order(uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_checkout_order(uuid, text, boolean) TO service_role;
CREATE OR REPLACE FUNCTION public.confirm_checkout_order(p_order_id uuid, p_session_id text,
  p_payment_intent_id text, p_total integer, p_currency text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE v_order public.orders%ROWTYPE; v_pricing jsonb; v_marker text := E'\n[checkout-pricing] ';
BEGIN
  SELECT * INTO STRICT v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF v_order.payment_method <> 'stripe' OR v_order.total_amount <> p_total
    OR lower(coalesce(v_order.currency, 'USD')) <> lower(p_currency)
    OR (v_order.stripe_session_id IS NOT NULL AND v_order.stripe_session_id <> p_session_id)
  THEN RAISE EXCEPTION 'Payment does not match order'; END IF;
  IF v_order.payment_status = 'confirmed' THEN RETURN jsonb_build_object('first_confirmation', false); END IF;
  IF v_order.order_status <> 'new' THEN RAISE EXCEPTION 'Order is no longer payable'; END IF;
  IF strpos(coalesce(v_order.note, ''), v_marker) > 0 THEN
    -- Text after the LAST marker (the server appends it last; matches
    -- readCheckoutPricing in lib/shipping.ts). Never let a bad note block
    -- confirming a payment that Stripe has already taken.
    BEGIN
      v_pricing := (regexp_split_to_array(v_order.note, E'\\n\\[checkout-pricing\\] '))[
        array_length(regexp_split_to_array(v_order.note, E'\\n\\[checkout-pricing\\] '), 1)]::jsonb;
    EXCEPTION WHEN others THEN
      v_pricing := NULL;
    END;
    IF v_pricing IS NOT NULL AND nullif(v_pricing->>'voucher_id', '') IS NOT NULL THEN
      INSERT INTO public.voucher_uses(voucher_id, email, order_id)
      SELECT (v_pricing->>'voucher_id')::uuid, v_order.customer_email, p_order_id
      WHERE NOT EXISTS (SELECT 1 FROM public.voucher_uses WHERE order_id = p_order_id);
    END IF;
  END IF;
  UPDATE public.orders SET payment_status = 'confirmed', order_status = 'paid',
    stripe_session_id = p_session_id, stripe_payment_intent_id = p_payment_intent_id, updated_at = now()
    WHERE id = p_order_id RETURNING * INTO v_order;
  RETURN jsonb_build_object('first_confirmation', true, 'order', to_jsonb(v_order));
END;
$$;
REVOKE ALL ON FUNCTION public.confirm_checkout_order(uuid, text, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_checkout_order(uuid, text, text, integer, text) TO service_role;
COMMIT;
