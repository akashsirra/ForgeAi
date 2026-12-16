import { getAdminDb } from "./firebase-admin";

export const FREE_DEPLOYMENTS_PER_MONTH = 1;

export type BillingStatus = {
  plan: "free" | "pro";
  status: "free" | "trialing" | "active" | "past_due" | "canceled";
  subscriptionId?: string;
  currentPeriodEnd?: number | null;
};

export function getAppUrl(_request?: Request) {
  const configured = process.env.NEXT_PUBLIC_APP_URL;
  if (!configured) throw new Error("Billing redirect origin is not configured.");
  const url = new URL(configured);
  if (url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Billing redirect origin must be an approved HTTPS origin.");
  }
  return url.origin;
}

export function hasVerifiedPro(data?: Record<string, unknown>): boolean {
  return Boolean(process.env.STRIPE_PRICE_ID && data?.verifiedStripePriceId === process.env.STRIPE_PRICE_ID &&
    data.verifiedStripeLiveMode === true && data.plan === "pro" &&
    (data.subscriptionStatus === "active" || data.subscriptionStatus === "trialing") &&
    typeof data.currentPeriodEnd === "number" && data.currentPeriodEnd > Date.now() / 1000);
}

export async function getBillingStatus(userId: string): Promise<BillingStatus> {
  const snapshot = await getAdminDb().collection("users").doc(userId).get();
  const data = snapshot.data();
  const status = data?.subscriptionStatus;

  if (hasVerifiedPro(data)) {
    return {
      plan: "pro",
      status: status as "active" | "trialing",
      subscriptionId: data?.subscriptionId,
      currentPeriodEnd: data?.currentPeriodEnd ?? null,
    };
  }

  return { plan: "free", status: "free" };
}

export async function createCheckoutSession({
  userId,
  email,
  request,
}: {
  userId: string;
  email?: string | null;
  request: Request;
}) {
  const secret = process.env.STRIPE_SECRET_KEY;
  const priceId = process.env.STRIPE_PRICE_ID;

  if (!secret || !priceId || !process.env.STRIPE_WEBHOOK_SECRET || process.env.STRIPE_BILLING_ENABLED !== "true") {
    throw new Error("Stripe billing is not configured on the server.");
  }

  const baseUrl = getAppUrl(request);
  const form = new URLSearchParams();
  form.set("mode", "subscription");
  form.set("line_items[0][price]", priceId);
  form.set("line_items[0][quantity]", "1");
  form.set("success_url", `${baseUrl}/pricing?success=1`);
  form.set("cancel_url", `${baseUrl}/pricing?canceled=1`);
  form.set("client_reference_id", userId);
  form.set("metadata[userId]", userId);
  form.set("subscription_data[metadata][userId]", userId);
  if (email) form.set("customer_email", email);

  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });

  const data = await response.json();
  if (!response.ok || !data.url) {
    throw new Error(data?.error?.message || "Stripe could not create checkout.");
  }

  return data.url as string;
}

export async function createPortalSession({
  userId,
  request,
}: {
  userId: string;
  request: Request;
}) {
  const secret = process.env.STRIPE_SECRET_KEY;
  if (!secret) throw new Error("Stripe billing is not configured on the server.");

  const userSnapshot = await getAdminDb().collection("users").doc(userId).get();
  const customerId = userSnapshot.data()?.stripeCustomerId;
  if (!customerId) throw new Error("No Stripe customer is linked to this account yet.");

  const form = new URLSearchParams();
  form.set("customer", customerId);
  form.set("return_url", `${getAppUrl(request)}/pricing`);

  const response = await fetch("https://api.stripe.com/v1/billing_portal/sessions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form,
  });

  const data = await response.json();
  if (!response.ok || !data.url) {
    throw new Error(data?.error?.message || "Stripe could not open billing management.");
  }

  return data.url as string;
}
