// Number boxes keep their up/down arrows, but these keys are blocked:
// browsers otherwise let "-", "+" and "e"/"E" (scientific notation) into a
// number box, which is how "-0.1" and "e" got in.
export function blockNonNumericKeys(event) {
  if (["-", "+", "e", "E"].includes(event.key)) event.preventDefault();
}

// Weight/temperature values only ever hold a positive decimal: digits and a
// single ".", capped in length. This also catches what key blocking can't,
// such as a pasted "-5".
export function sanitizeDecimalInput(value, maxIntegerDigits, maxDecimals) {
  const cleaned = String(value ?? "").replace(/[^\d.]/g, "");
  const dot = cleaned.indexOf(".");
  if (dot === -1) return cleaned.slice(0, maxIntegerDigits);
  const whole = cleaned.slice(0, dot).slice(0, maxIntegerDigits);
  const fraction = cleaned.slice(dot + 1).replace(/\./g, "").slice(0, maxDecimals);
  return `${whole}.${fraction}`;
}
