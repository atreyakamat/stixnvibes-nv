import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { payProvider } from "@/lib/env";
import { priceLines } from "@/lib/orders";
import { applyRazorpayWebhook } from "@/lib/payments";
import { startPayment, webhookIsGenuine, webhookSchema } from "@/lib/razorpay";
import { getStore } from "@/lib/store";
import { seedOffers } from "@/lib/store/seed";

const cfg = { keyId: "rzp_test_abc123", keySecret: "key-secret", webhookSecret: "w".repeat(32) };
const sign = (data: string) => createHmac("sha256", cfg.webhookSecret).update(data).digest("hex");
const start = { orderNumber: "SNV-ABCDEF", amountPaise: 12050, returnUrl: "https://shop.stixnvibes.com/order/SNV-ABCDEF?k=x&paid=1", customer: { name: "Meera", phone: "+91 98765 43210" } };

describe("starting a Razorpay payment", () => {
  it("creates a payment link in paise with the order in notes, and returns its short link", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ id: "plink_1", short_url: "https://rzp.io/rzp/abc" }));
    const r = await startPayment(cfg, start, fetchImpl as unknown as typeof fetch);
    expect(r).toEqual({ paymentId: "plink_1", checkoutUrl: "https://rzp.io/rzp/abc" });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.razorpay.com/v1/payment_links");
    const sent = JSON.parse(String(init.body));
    expect(sent).toMatchObject({ amount: 12050, currency: "INR", notes: { order: "SNV-ABCDEF" }, customer: { contact: "+919876543210" }, callback_method: "get" });
    expect(sent.reference_id.length).toBeLessThanOrEqual(40);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from("rzp_test_abc123:key-secret").toString("base64")}`);
  });

  it("returns null (QR fallback) when Razorpay is down, errors or points elsewhere", async () => {
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await startPayment(cfg, start, down as unknown as typeof fetch)).toBeNull();
    const error = vi.fn(async () => Response.json({ error: { code: "BAD_REQUEST_ERROR" } }, { status: 400 }));
    expect(await startPayment(cfg, start, error as unknown as typeof fetch)).toBeNull();
    const elsewhere = vi.fn(async () => Response.json({ id: "plink_1", short_url: "https://evil.example/pay" }));
    expect(await startPayment(cfg, start, elsewhere as unknown as typeof fetch)).toBeNull();
    const lookalike = vi.fn(async () => Response.json({ id: "plink_1", short_url: "https://rzp.io.evil.example/pay" }));
    expect(await startPayment(cfg, start, lookalike as unknown as typeof fetch)).toBeNull();
  });
});

describe("Razorpay webhooks", () => {
  it("accepts the right signature and refuses a forged or changed body", () => {
    const body = JSON.stringify({ event: "payment_link.paid" });
    expect(webhookIsGenuine(cfg.webhookSecret, body, new Headers({ "x-razorpay-signature": sign(body) }))).toBe(true);
    expect(webhookIsGenuine(cfg.webhookSecret, body.replace("paid", "x"), new Headers({ "x-razorpay-signature": sign(body) }))).toBe(false);
    expect(webhookIsGenuine("x".repeat(32), body, new Headers({ "x-razorpay-signature": sign(body) }))).toBe(false);
    expect(webhookIsGenuine(cfg.webhookSecret, body, new Headers({}))).toBe(false);
  });
});

describe("applying a Razorpay payment", () => {
  async function order(number: string, totalPaise = 3000) {
    const store = getStore();
    const lines = priceLines([{ productId: "p-lofi-03", qty: 3, selections: {}, custom: {} }], await store.listProducts(), seedOffers()).lines;
    await store.createOrder({
      number,
      viewKey: "k".repeat(22),
      customerName: "A",
      customerPhone: "9876543210",
      fulfilment: "pickup",
      address: { line: "", city: "", state: "", pincode: "" },
      customerNote: "",
      lines,
      subtotalPaise: totalPaise,
      discountPaise: 0,
      totalPaise,
      offers: [],
      couponCode: "",
      source: "",
      instagram: "",
    });
  }
  const paid = (order: string, amount: number, over: { event?: string; status?: string; method?: string } = {}) =>
    webhookSchema.parse({
      event: over.event ?? "payment_link.paid",
      payload: {
        payment_link: { entity: { id: "plink_1", status: "paid", notes: { order } } },
        payment: { entity: { id: `pay_${order}`, amount, currency: "INR", status: over.status ?? "captured", method: over.method ?? "upi", acquirer_data: { rrn: "123456789012" } } },
      },
    });

  it("marks the order paid once, by any method, and records the payment", async () => {
    await order("SNV-RZP001");
    expect(await applyRazorpayWebhook(paid("SNV-RZP001", 3000, { method: "card" }))).toBe("paid");
    const o = (await getStore().getOrder("SNV-RZP001"))!;
    expect(o.status).toBe("paid");
    expect(o.adminNote).toMatch(/via Razorpay.*UTR 123456789012, payment pay_SNV-RZP001/);
    expect(await applyRazorpayWebhook(paid("SNV-RZP001", 3000))).toBe("already-paid");
  });

  it("ignores other events and leaves wrong amounts alone", async () => {
    await order("SNV-RZP002");
    expect(await applyRazorpayWebhook(paid("SNV-RZP002", 3000, { event: "payment_link.partially_paid" }))).toBe("ignored");
    expect(await applyRazorpayWebhook(paid("SNV-RZP002", 3000, { status: "authorized" }))).toBe("ignored");
    expect(await applyRazorpayWebhook(paid("SNV-RZP002", 100))).toBe("mismatch");
    expect((await getStore().getOrder("SNV-RZP002"))!.status).toBe("new");
    expect(await applyRazorpayWebhook(paid("SNV-NOPE00", 3000))).toBe("unknown-order");
  });
});

describe("choosing a gateway", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("keeps YouPI as the default and only switches to Razorpay when it's picked and set up", () => {
    vi.stubEnv("YOUPI_URL", "");
    expect(payProvider()).toBeNull();
    vi.stubEnv("PAY_PROVIDER", "razorpay");
    expect(payProvider()).toBeNull();
    vi.stubEnv("RAZORPAY_KEY_ID", cfg.keyId);
    vi.stubEnv("RAZORPAY_KEY_SECRET", cfg.keySecret);
    vi.stubEnv("RAZORPAY_WEBHOOK_SECRET", cfg.webhookSecret);
    expect(payProvider()).toBe("razorpay");
    vi.stubEnv("PAY_PROVIDER", "off");
    expect(payProvider()).toBeNull();
  });
});
