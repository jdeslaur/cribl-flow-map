const BYTE_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'] as const

/**
 * Binary divisors (1024) with decimal unit labels — strictly these are KiB/MiB/GiB, and the
 * labels are kept anyway because Cribl's own Monitoring screens display volume the same way.
 * Someone reading this App beside the product UI must see the same number, and an off-by-7%
 * discrepancy would look like a bug in whichever screen they trusted less.
 */
export function formatBytes(bytes: number, decimals = 2): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes === 0) return '0 B'
  const k = 1024
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), BYTE_UNITS.length - 1)
  return `${parseFloat((bytes / k ** i).toFixed(decimals))} ${BYTE_UNITS[i]}`
}

const COUNT_UNITS = ['', 'K', 'M', 'B', 'T'] as const

/**
 * Event counts, deliberately formatted differently from {@link formatBytes}: the pipeline column
 * reports events and the source/destination columns report bytes, and the two must never look
 * like the same quantity on the same screen.
 */
export function formatCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value === 0) return '0'
  const i = Math.min(Math.floor(Math.log10(value) / 3), COUNT_UNITS.length - 1)
  if (i === 0) return String(Math.round(value))
  return `${parseFloat((value / 1000 ** i).toFixed(1))}${COUNT_UNITS[i]}`
}
