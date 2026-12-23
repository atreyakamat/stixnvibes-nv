import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

// Razorpay Payment Links client: creates a hosted payment page for an order
// and checks the webhooks Razorpay sends back.
// API: https://razorpay.com/docs/api/payments/payment-links/
// Webhooks: https://razorpay.com/docs/webhooks/validate-test/

export type RazorpayConfig = { keyId: string; keySecret: string; webhookSecret: string };

const API = "https://api.razorpay.com/v1/payment_links";

/** How long the customer waits for Razorpay before getting the QR instead. */
export const CREATE_TIMEOUT_MS = 6000;

/** Payment pages live on these hosts; anything else is refused. */
const PAY_HOSTS = ["rzp.io", "razorpay.com", "razorpay.me"];
const isPayHost = (h: string) => PAY_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));

const createResponse = z.object({ id: z.string().min(1), short_url: z.string().url() });

export type StartPayment = {
  orderNumber: string;
  amountPaise: number;
  returnUrl: string;
  customer: { name: string; phone: string };
};

/**
 * Creates a payment link for the order. Returns the link, or null when
 * Razorpay is down, slow or answers with something unexpected.
 */
export async function startPayment(cfg: RazorpayConfig, p: StartPayment, fetchImpl: typeof fetch = fetch): Promise<{ checkoutUrl: string; paymentId: string } | null> {
  try {
    const phone = p.customer.phone.replace(/\D/g, "").slice(-10);
    const res = await fetchImpl(API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`).toString("base64")}`,
      },
      body: JSON.stringify({
        amount: p.amountPaise,
        currency: "INR",
        // Razorpay refuses a second link with the same reference, so add the
        // amount and time: a changed total or a retry gets a fresh link.
        reference_id: `${p.orderNumber}-${p.amountPaise}-${Date.now().toString(36)}`.slice(0, 40),
        description: `Stix N Vibes ${p.orderNumber}`,
        customer: { name: p.customer.name.slice(0, 50), ...(phone.length === 10 ? { contact: `+91${phone}` } : {}) },
        notify: { sms: false, email: false },
        reminder_enable: false,
        notes: { order: p.orderNumber },
        callback_url: p.returnUrl,
        callback_method: "get",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(CREATE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = createResponse.safeParse(await res.json());
    if (!body.success) return null;
    const url = new URL(body.data.short_url);
    if (url.protocol !== "https:" || !isPayHost(url.hostname)) return null;
    return { checkoutUrl: url.toString(), paymentId: body.data.id };
  } catch {
    return null;
  }
}

/** Razorpay signs the raw body with HMAC-SHA256 (hex) in X-Razorpay-Signature. */
export function webhookIsGenuine(secret: string, rawBody: string, headers: Headers): boolean {
  const got = headers.get("x-razorpay-signature") ?? "";
  if (!/^[0-9a-f]{64}$/i.test(got)) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(got.toLowerCase(), "hex"));
}

const payment = z.object({
  id: z.string().max(100),
  amount: z.number().int().nonnegative(),
  currency: z.string(),
  status: z.string(),
  method: z.string().default(""),
  acquirer_data: z.object({ rrn: z.string().nullish(), upi_transaction_id: z.string().nullish() }).partial().nullish(),
});

export const webhookSchema = z.object({
  event: z.string(),
  payload: z.object({
    payment_link: z.object({ entity: z.object({ id: z.string(), status: z.string(), notes: z.object({ order: z.string().max(40) }).partial().nullish() }) }).optional(),
    payment: z.object({ entity: payment }).optional(),
  }),
});

export type RazorpayWebhook = z.infer<typeof webhookSchema>;

/** The payment a paid-link webhook reports, in the shop's own terms; null for any other event. */
export function paidPayment(e: RazorpayWebhook) {
  const link = e.payload.payment_link?.entity;
  const pay = e.payload.payment?.entity;
  if (e.event !== "payment_link.paid" || !link || !pay || link.status !== "paid" || pay.status !== "captured") return null;
  const orderNumber = link.notes?.order ?? "";
  return {
    orderNumber,
    paymentId: pay.id,
    amountPaise: pay.amount,
    currency: pay.currency,
    method: pay.method.toUpperCase(),
    utr: pay.acquirer_data?.rrn ?? pay.acquirer_data?.upi_transaction_id ?? "",
  };
}
