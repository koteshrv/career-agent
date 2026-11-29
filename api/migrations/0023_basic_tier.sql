-- 0023: the Basic tier and plan changes. subscriptions.plan now holds 'basic' or 'pro' (it is plain text already).

-- The Razorpay payment behind each invoice, so the unused days of a replaced plan can be refunded (Basic -> Pro).
-- Older rows stay NULL: their id is the invoice id, and the payment is not on record.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_id TEXT;
UPDATE invoices SET payment_id = id WHERE payment_id IS NULL AND id LIKE 'pay\_%';

-- A switch scheduled for current_period_end (Pro -> Basic at renewal): the plan that follows, else NULL.
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS next_plan TEXT;
