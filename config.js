require('dotenv').config();

const { STRIPE_API_VERSION } = require('./lib/demo-catalog');

const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || null;
const STRIPE_PUBLISHABLE_KEY = process.env.STRIPE_PUBLISHABLE_KEY || null;
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';

const buildStripeClient = (secretKey) => {
  if (!secretKey) {
    return null;
  }

  const Stripe = require('stripe');
  return new Stripe(secretKey, { apiVersion: STRIPE_API_VERSION });
};

const stripe = buildStripeClient(STRIPE_SECRET_KEY);

module.exports = {
  HOST,
  PORT,
  STRIPE_API_VERSION,
  STRIPE_PUBLISHABLE_KEY,
  STRIPE_SECRET_KEY,
  buildStripeClient,
  stripe,
};
