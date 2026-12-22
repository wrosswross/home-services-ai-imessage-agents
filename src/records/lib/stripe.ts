import Stripe from "stripe";

declare global {
  var stripeClientGlobal: Stripe | undefined;
}

function requiredStripeSecretKey(): string {
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey || secretKey.trim().length === 0) {
    throw new Error(
      "⚠️  STRIPE_SECRET_KEY is not set.\n" +
        "Add it to your .env.local file. You can find your secret key at:\n" +
        "https://dashboard.stripe.com/apikeys",
    );
  }
  return secretKey;
}

function getStripeClient(): Stripe {
  if (!globalThis.stripeClientGlobal) {
    globalThis.stripeClientGlobal = new Stripe(requiredStripeSecretKey());
  }
  return globalThis.stripeClientGlobal;
}

export const stripeClient: Stripe = new Proxy({} as Stripe, {
  get(_target, prop, receiver) {
    const client = getStripeClient();
    const value = Reflect.get(client as object, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
});
