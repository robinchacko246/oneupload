// Monthly plans paid through Razorpay Subscriptions.
// Env: RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET,
//      RAZORPAY_PLAN_STARTER / _PRO / _AGENCY (plan ids made in the Razorpay dashboard),
//      BILLING_ON=1 to enforce the channel limits (the owner account is never limited).
import crypto from 'node:crypto';

export const PLANS = [
  { id: 'starter', name: 'Starter', price: 499, channels: 5, storageGb: 2, env: 'RAZORPAY_PLAN_STARTER' },
  { id: 'pro', name: 'Pro', price: 999, channels: 15, storageGb: 5, env: 'RAZORPAY_PLAN_PRO' },
  { id: 'agency', name: 'Agency', price: 2499, channels: 50, storageGb: 15, env: 'RAZORPAY_PLAN_AGENCY' },
];
// storageGb: room for files of posts still waiting to go out (posted media is deleted right away).
export const TRIAL = { days: 14, channels: 5, storageGb: 1 };

export const billingConfigured = () => Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
export const billingEnforced = () => process.env.BILLING_ON === '1';
export const planById = (id) => PLANS.find((p) => p.id === id);

async function rzp(path, body, method = 'POST') {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Razorpay: ${json.error?.description || res.status}`), { status: 400 });
  return json;
}

export async function createSubscription(plan, userId) {
  const planId = process.env[plan.env];
  if (!planId) throw Object.assign(new Error(`The ${plan.name} plan is not set up yet (${plan.env} missing)`), { status: 400 });
  return rzp('/subscriptions', { plan_id: planId, total_count: 120, customer_notify: 1, notes: { userId, plan: plan.id } });
}

export const cancelSubscription = (id) => rzp(`/subscriptions/${encodeURIComponent(id)}/cancel`, { cancel_at_cycle_end: 1 });
export const fetchSubscription = (id) => rzp(`/subscriptions/${encodeURIComponent(id)}`, null, 'GET');

const sameHex = (a, b) => {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};

// Checkout success: signature = HMAC(payment_id|subscription_id, key secret).
export function checkoutSignatureOk({ paymentId, subscriptionId, signature }) {
  const want = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '').update(`${paymentId}|${subscriptionId}`).digest('hex');
  return sameHex(signature, want);
}

// Webhook: X-Razorpay-Signature = HMAC(raw body, webhook secret).
export function webhookSignatureOk(rawBody, signature) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !rawBody) return false;
  return sameHex(signature, crypto.createHmac('sha256', secret).update(rawBody).digest('hex'));
}

// Extra channels beyond the plan: ₹120 each per month.
export const EXTRA_PRICE = 120;

// One-time payment (e.g. ₹120 for an extra channel this month).
export const createOrder = (amountRupees, notes) =>
  rzp('/orders', { amount: Math.round(amountRupees * 100), currency: 'INR', receipt: `ou_${Date.now()}`, notes });

// Charges that go on the subscription's NEXT invoice (Razorpay "addons").
export const addAddon = (subscriptionId, name, amountRupees, quantity) =>
  rzp(`/subscriptions/${encodeURIComponent(subscriptionId)}/addons`, { item: { name, amount: Math.round(amountRupees * 100), currency: 'INR' }, quantity });
export const deleteAddon = (addonId) => rzp(`/addons/${encodeURIComponent(addonId)}`, null, 'DELETE');

// Switch plan from the next billing date.
export const switchPlan = (subscriptionId, planId) =>
  rzp(`/subscriptions/${encodeURIComponent(subscriptionId)}`, { plan_id: planId, schedule_change_at: 'cycle_end', customer_notify: 1 }, 'PATCH');

// Order checkout success: signature = HMAC(order_id|payment_id, key secret).
export function orderSignatureOk({ orderId, paymentId, signature }) {
  const want = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET || '').update(`${orderId}|${paymentId}`).digest('hex');
  return sameHex(signature, want);
}
export const planByRazorpayId = (rzpPlanId) => PLANS.find((p) => process.env[p.env] && process.env[p.env] === rzpPlanId);
