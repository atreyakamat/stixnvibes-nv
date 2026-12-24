import { json } from "@/lib/api";
import { razorpayConfig } from "@/lib/env";
import { applyRazorpayWebhook } from "@/lib/payments";
import { webhookIsGenuine, webhookSchema } from "@/lib/razorpay";

// Razorpay posts here for the events chosen in Dashboard → Webhooks.
// Pick "payment_link.paid"; others are accepted and ignored.
export async function POST(req: Request) {
  const cfg = razorpayConfig();
  if (!cfg) return json({ error: "Not found." }, 404);
  const raw = await req.text();
  if (raw.length > 100_000 || !webhookIsGenuine(cfg.webhookSecret, raw, req.headers)) return json({ error: "Invalid signature." }, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "Invalid body." }, 400);
  }
  const event = webhookSchema.safeParse(body);
  if (!event.success) return json({ received: true, outcome: "ignored" });
  try {
    const outcome = await applyRazorpayWebhook(event.data);
    return json({ received: true, outcome });
  } catch (err) {
    console.error("[razorpay webhook]", err);
    // 500 so Razorpay retries later.
    return json({ error: "Try again." }, 500);
  }
}
