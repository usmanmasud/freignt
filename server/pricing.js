// The whole business model lives here. Change a number and the site follows.
export const PLANS = {
  standard: { name: 'Standard', feeRate: 0.08, monthly: 0 },
  business: { name: 'Business', feeRate: 0.04, monthly: 50000 },
};

export const PAYMENT_WINDOW_HOURS = 24;

/** Price for `tonnes` on a leg whose full truck costs `fullPrice`. */
export function askingPrice(fullPrice, capacity, tonnes, partLoads) {
  if (!partLoads || tonnes >= capacity) return fullPrice;
  return Math.ceil((fullPrice * tonnes) / capacity / 100) * 100;
}

/** The shipper pays the fee on top; the driver keeps the full price. */
export function withFee(price, plan) {
  const fee = Math.round(price * (PLANS[plan] ?? PLANS.standard).feeRate);
  return { price, fee, total: price + fee };
}
