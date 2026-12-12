import type { StripeGateway } from './payment-service.ts';
import { stripeRequest } from './stripe.ts';
import type { CheckoutSession, StripeConfig } from './stripe.ts';

export function stripeGateway(config: StripeConfig): StripeGateway {
  return {
    createCheckoutSession: (params, idempotencyKey) =>
      stripeRequest<CheckoutSession>(config.secretKey, 'POST', '/v1/checkout/sessions', params, idempotencyKey),
    getCheckoutSession: (id) =>
      stripeRequest<CheckoutSession>(config.secretKey, 'GET', `/v1/checkout/sessions/${encodeURIComponent(id)}`),
  };
}
