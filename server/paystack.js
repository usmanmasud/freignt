import { createHmac, timingSafeEqual } from 'node:crypto';
import { fail } from './util.js';

/** Thin client for the two Paystack calls used here. */
export function paystack(secret) {
  async function call(path, init = {}) {
    let res, body;
    try {
      res = await fetch('https://api.paystack.co' + path, {
        ...init, signal: AbortSignal.timeout(15000),
        headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      });
      body = await res.json();
    } catch (e) {
      console.error('Paystack unreachable:', e.message);
      fail(502, 'The payment service is not answering. Try again in a minute.');
    }
    if (!res.ok || !body.status) {
      console.error('Paystack error:', res.status, body.message);
      fail(502, 'The payment service refused the request. Try again in a minute.');
    }
    return body.data;
  }
  return {
    start: ({ email, amount, reference, callbackUrl }) =>
      call('/transaction/initialize', { method: 'POST', body: JSON.stringify({ email, amount: amount * 100, currency: 'NGN', reference, callback_url: callbackUrl }) }),
    verify: (reference) => call('/transaction/verify/' + encodeURIComponent(reference)),
    validSignature(rawBody, signature) {
      const want = createHmac('sha512', secret).update(rawBody).digest();
      const got = Buffer.from(String(signature ?? ''), 'hex');
      return got.length === want.length && timingSafeEqual(got, want);
    },
  };
}
