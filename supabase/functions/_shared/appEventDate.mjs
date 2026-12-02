// The admin date picker stores calendar days as midnight UTC in a timestamptz.
// Preserve that convention for existing rows. Timed events use the venue's day.
export function eventDay(value, timezone = 'America/Chicago') {
  if (!value) return ''
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  const instant = new Date(value)
  if (Number.isNaN(instant.getTime())) return ''
  const iso = instant.toISOString()
  if (iso.endsWith('T00:00:00.000Z')) return iso.slice(0, 10)
  return venueDay(instant, timezone)
}

export function venueDay(instant, timezone) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(instant)
}
