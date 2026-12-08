import Razorpay from "razorpay";
import {
  validatePaymentVerification,
  validateWebhookSignature,
} from "razorpay/dist/utils/razorpay-utils.js";

export interface RazorpayOrderRecord {
  id: string;
  amount: number;
  currency: string;
  status: string;
  amount_paid?: number;
  receipt?: string;
}

export interface RazorpayPaymentRecord {
  id: string;
  order_id: string | null;
  amount: number;
  currency: string;
  status: string;
  method?: string;
  error_code?: string | null;
  error_description?: string | null;
}

export interface RazorpayGateway {
  readonly keyId: string;
  isConfigured(): boolean;
  hasWebhookSecret(): boolean;
  createOrder(params: {
    amount: number;
    currency: "INR";
    receipt: string;
    notes?: Record<string, string>;
  }): Promise<RazorpayOrderRecord>;
  fetchOrder(orderId: string): Promise<RazorpayOrderRecord>;
  fetchPayment(paymentId: string): Promise<RazorpayPaymentRecord>;
  verifyCheckoutSignature(orderId: string, paymentId: string, signature: string): boolean;
  verifyWebhookSignature(rawBody: string, signature: string): boolean;
}

export interface RazorpayEnvConfig {
  keyId?: string;
  keySecret?: string;
  webhookSecret?: string;
}

export function createRazorpayGateway(config: RazorpayEnvConfig = {}): RazorpayGateway | null {
  const keyId = (config.keyId ?? process.env.RAZORPAY_KEY_ID ?? "").trim();
  const keySecret = (config.keySecret ?? process.env.RAZORPAY_KEY_SECRET ?? "").trim();
  const webhookSecret = (config.webhookSecret ?? process.env.RAZORPAY_WEBHOOK_SECRET ?? "").trim();

  if (!keyId || !keySecret) {
    return null;
  }

  const sdk = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });

  return {
    keyId,
    isConfigured: () => Boolean(keyId && keySecret),
    hasWebhookSecret: () => Boolean(webhookSecret),
    async createOrder(params) {
      const order = await sdk.orders.create({
        amount: params.amount,
        currency: params.currency,
        receipt: params.receipt,
        notes: params.notes,
      });
      return {
        id: String(order.id),
        amount: Number(order.amount),
        currency: String(order.currency),
        status: String(order.status),
        amount_paid: order.amount_paid != null ? Number(order.amount_paid) : undefined,
        receipt: order.receipt != null ? String(order.receipt) : undefined,
      };
    },
    async fetchOrder(orderId) {
      const order = await sdk.orders.fetch(orderId);
      return {
        id: String(order.id),
        amount: Number(order.amount),
        currency: String(order.currency),
        status: String(order.status),
        amount_paid: order.amount_paid != null ? Number(order.amount_paid) : undefined,
        receipt: order.receipt != null ? String(order.receipt) : undefined,
      };
    },
    async fetchPayment(paymentId) {
      const payment = await sdk.payments.fetch(paymentId);
      return {
        id: String(payment.id),
        order_id: payment.order_id ? String(payment.order_id) : null,
        amount: Number(payment.amount),
        currency: String(payment.currency),
        status: String(payment.status),
        method: payment.method ? String(payment.method) : undefined,
        error_code: payment.error_code ? String(payment.error_code) : null,
        error_description: payment.error_description ? String(payment.error_description) : null,
      };
    },
    verifyCheckoutSignature(orderId, paymentId, signature) {
      if (!orderId || !paymentId || !signature) return false;
      try {
        return validatePaymentVerification(
          { order_id: orderId, payment_id: paymentId },
          signature,
          keySecret,
        );
      } catch {
        return false;
      }
    },
    verifyWebhookSignature(rawBody, signature) {
      if (!webhookSecret || !rawBody || !signature) return false;
      try {
        return validateWebhookSignature(rawBody, signature, webhookSecret);
      } catch {
        return false;
      }
    },
  };
}
