/** Remove tiny binary rounding tails from saved and calculated trade values. */
export function cleanTradeNumber(value: number): number {
  if (!Number.isFinite(value) || Number.isInteger(value)) return value
  const rounded = Number(value.toPrecision(14))
  const tolerance = 2 * Number.EPSILON * Math.abs(value)
  // Require a substantially shorter decimal as well as a difference close to
  // machine precision. Keep small quotes and genuinely precise inputs intact.
  return Math.abs(rounded - value) <= tolerance && String(rounded).length + 3 <= String(value).length
    ? rounded : value
}

/** Keep genuine small moves, but remove floating-point residue after offsetting fills. */
export function cleanSlippage(value: number, scale = Math.abs(value)) {
  if (Math.abs(value) <= 8 * Number.EPSILON * scale) return 0
  return Number(value.toPrecision(14))
}

export function formatTradeNumber(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(cleanTradeNumber(value)) : '—'
}
