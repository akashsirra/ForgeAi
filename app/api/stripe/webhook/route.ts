import { NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { getAdminDb } from "../../../../lib/firebase-admin";

function verifyStripeSignature(payload: string, signature: string, secret: string) {
  const parts = signature.split(",");
  const timestamp = parts.find((part) => part.startsWith("t="))?.slice(2);
  const signatures = parts
    .filter((part) => part.startsWith("v1="))
    .map((part) => part.slice(3));

  if (!timestamp || signatures.length === 0) return false;
  const timestampNumber = Number(timestamp);
  if (!Number.isFinite(timestampNumber) || Math.abs(Date.now() / 1000 - timestampNumber) > 300) {
    return false;
  }

  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");

  return signatures.some((candidate) => {
    const a = Buffer.from(expected, "utf8");
    const b = Buffer.from(candidate, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

// Reconcile the current provider state, never grant access from an event payload alone.
const relevantEvents = new Set([
  "checkout.session.completed", "checkout.session.async_payment_succeeded",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
  "customer.subscription.paused", "customer.subscription.resumed",
]);

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const apiKey = process.env.STRIPE_SECRET_KEY;
  const priceId = process.env.STRIPE_PRICE_ID;
  const signature = req.headers.get("stripe-signature");
  if (!secret || !apiKey || !priceId) return NextResponse.json({ error: "Billing unavailable." }, { status: 503 });
  if (!signature) return NextResponse.json({ error: "Missing signature." }, { status: 400 });
  const payload = await req.text();
  if (!verifyStripeSignature(payload, signature, secret)) {
    return NextResponse.json({ error: "Invalid webhook signature." }, { status: 400 });
  }

  try {
    const event = JSON.parse(payload);
    if (!relevantEvents.has(event.type)) return NextResponse.json({ received: true });
    if (event.livemode !== true || event.account ||
        typeof event.id !== "string" || !/^evt_[A-Za-z0-9_]+$/.test(event.id) ||
        !Number.isSafeInteger(event.created)) {
      return NextResponse.json({ received: true, ignored: true });
    }
    const object = event.data?.object;
    const checkout = event.type.startsWith("checkout.");
    const subscriptionId = checkout ? object?.subscription : object?.id;
    const uid = object?.metadata?.userId;
    if (typeof subscriptionId !== "string" || !/^sub_[A-Za-z0-9]+$/.test(subscriptionId) ||
        typeof uid !== "string" || !uid || uid.length > 128 || uid.includes("/") ||
        (checkout && object.client_reference_id !== uid)) {
      return NextResponse.json({ received: true, ignored: true });
    }
    const db = getAdminDb();
    const userRef = db.collection("users").doc(uid);
    const eventRef = db.collection("stripeEvents").doc(event.id);
    if ((await eventRef.get()).exists) return NextResponse.json({ received: true, duplicate: true });
    const previous = await userRef.get();
    const response = await fetch(
      "https://api.stripe.com/v1/subscriptions/" + encodeURIComponent(subscriptionId) + "?expand[]=latest_invoice",
      { headers: { Authorization: "Bearer " + apiKey }, cache: "no-store", signal: AbortSignal.timeout(15000) }
    );
    if (!response.ok) throw new Error("Subscription verification failed.");
    const sub = await response.json();
    if (sub.id !== subscriptionId || sub.livemode !== true ||
        sub.metadata?.userId !== uid || typeof sub.customer !== "string" ||
        sub.customer !== object.customer) {
      return NextResponse.json({ received: true, ignored: true });
    }
    const items = Array.isArray(sub.items?.data) ? sub.items.data : [];
    const item = items.length === 1 && !sub.items.has_more && items[0]?.price?.id === priceId ? items[0] : null;
    const periodEnd = sub.status === "trialing" ? sub.trial_end : (item?.current_period_end ?? sub.current_period_end);
    const eligible = Boolean(item && sub.collection_method === "charge_automatically" &&
      typeof periodEnd === "number" && periodEnd > Date.now() / 1000 &&
      (sub.status === "trialing" || (sub.status === "active" && sub.latest_invoice?.status === "paid")));
    await db.runTransaction(async tx => {
      const [seen, current] = await Promise.all([tx.get(eventRef), tx.get(userRef)]);
      if (seen.exists) return;
      // A concurrent reconciliation must fetch provider state again, rather than overwrite it.
      if (current.exists !== previous.exists ||
          (current.exists && !current.updateTime?.isEqual(previous.updateTime!))) {
        throw new Error("Concurrent billing reconciliation.");
      }
      const data = current.data();
      const sameCustomer = !data?.stripeCustomerId || data.stripeCustomerId === sub.customer;
      const sameSubscription = !data?.subscriptionId || data.subscriptionId === subscriptionId;
      const older = typeof data?.stripeEventCreated === "number" && event.created < data.stripeEventCreated;
      // Never silently rebind an existing account to another customer's subscription.
      // Replacement subscriptions require a reviewed account migration.
      if (sameCustomer && sameSubscription && !older) {
        tx.set(userRef, {
          plan: eligible ? "pro" : "free",
          subscriptionStatus: typeof sub.status === "string" ? sub.status : "canceled",
          stripeCustomerId: sub.customer, subscriptionId,
          currentPeriodEnd: typeof periodEnd === "number" ? periodEnd : null,
          verifiedStripePriceId: item ? priceId : null,
          verifiedStripeLiveMode: true, stripeEventCreated: event.created,
          updatedAt: new Date().toISOString(),
        }, { merge: true });
      }
      tx.create(eventRef, { created: event.created, processedAt: new Date().toISOString() });
    });
    return NextResponse.json({ received: true });
  } catch {
    console.error("Stripe reconciliation failed; retry required.");
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
