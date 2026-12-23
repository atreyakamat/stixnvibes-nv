import "server-only";
import { ORDER_NUMBER_RE } from "@/lib/constants";
import { formatINR } from "@/lib/money";
import { notifyPayment } from "@/lib/notify";
import { awaitingPayment, setOrderStatus } from "@/lib/orders";
import { getStore } from "@/lib/store";
import { paidPayment, type RazorpayWebhook } from "@/lib/razorpay";
import type { YoupiWebhook } from "@/lib/youpi";

export type PaymentOutcome = "paid" | "ignored" | "unknown-order" | "already-paid" | "mismatch";

/** A payment a gateway has confirmed, in the shop's own terms. */
export type ConfirmedPayment = {
  gateway: string;
  orderNumber: string;
  paymentId: string;
  amountPaise: number;
  currency: string;
  method: string;
  utr: string;
  /** Methods this gateway may mark paid; null = any method. */
  allowedMethods: string[] | null;
};

/**
 * Applies a verified payment. Only a payment of exactly the order total, in
 * INR, on an order still waiting for payment, marks it paid. Anything odd is
 * left alone and emailed to the owner to check by hand.
 */
export async function applyPayment(p: ConfirmedPayment): Promise<PaymentOutcome> {
  const number = p.orderNumber.toUpperCase();
  if (!ORDER_NUMBER_RE.test(number)) return "unknown-order";
  const store = getStore();
  const order = await store.getOrder(number);
  if (!order) return "unknown-order";

  const ref = { utr: p.utr, paymentId: p.paymentId, amountPaise: p.amountPaise };
  if (!awaitingPayment(order)) {
    // Webhooks are retried, so the same payment arriving twice is normal.
    if (order.adminNote.includes(p.paymentId)) return "already-paid";
    await notifyPayment(order, ref, `A second payment arrived for an order that is already ${order.status}.`);
    return "already-paid";
  }
  const methodOk = p.allowedMethods === null || p.allowedMethods.includes(p.method);
  if (p.currency !== "INR" || !methodOk || p.amountPaise !== order.totalPaise) {
    await notifyPayment(order, ref, `${p.gateway} reports ${formatINR(p.amountPaise)} by ${p.method}, but the order total is ${formatINR(order.totalPaise)}. It was not marked paid.`);
    return "mismatch";
  }

  const line = `Paid online via ${p.gateway} on ${new Date().toISOString().slice(0, 10)}. UTR ${p.utr || "not given"}, payment ${p.paymentId}.`;
  const updated = await setOrderStatus(number, "paid", order.adminNote ? `${order.adminNote}\n${line}` : line);
  await notifyPayment(updated, ref);
  return "paid";
}

/** Applies a verified YouPI webhook (UPI only). */
export async function applyYoupiWebhook(e: YoupiWebhook): Promise<PaymentOutcome> {
  if (e.event !== "SUCCESS") return "ignored";
  return applyPayment({ gateway: "YouPI", orderNumber: e.orderId, paymentId: e.paymentId, amountPaise: e.amountPaise, currency: e.currency, method: e.method, utr: e.utr, allowedMethods: ["UPI"] });
}

/** Applies a verified Razorpay webhook. Only payment_link.paid moves an order. */
export async function applyRazorpayWebhook(e: RazorpayWebhook): Promise<PaymentOutcome> {
  const paid = paidPayment(e);
  if (!paid) return "ignored";
  return applyPayment({ gateway: "Razorpay", ...paid, allowedMethods: null });
}
