const SCALE = 100_000_000n;

/** Format a nonnegative 8-decimal base-unit BigInt as a UI decimal string. */
export function formatUnits(value) {
  if (typeof value !== 'bigint' || value < 0n) throw new TypeError('value must be a nonnegative BigInt');
  const whole = value / SCALE;
  const fraction = (value % SCALE).toString().padStart(8, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

/** Parse a nonnegative decimal string with at most eight fractional digits. */
export function parseUnits(value) {
  if (typeof value !== 'string' || !/^\d+(?:\.\d{0,8})?$/.test(value)) throw new TypeError('invalid 8-decimal amount');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * SCALE + BigInt((fraction + '00000000').slice(0, 8));
}
