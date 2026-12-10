export function nowUtc(): Date {
  return new Date();
}

export function toUtcIso(value: Date | string | number | null | undefined): string | null {
  const parsed = parseUtcDate(value);
  return parsed ? parsed.toISOString() : null;
}

export function parseUtcDate(value: Date | string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date;
}

export function computeNonNegativeDurationMs(
  start: Date | string | null | undefined,
  end: Date | string | null | undefined
): number | null {
  const startDate = parseUtcDate(start);
  const endDate = parseUtcDate(end);
  if (!startDate || !endDate) {
    return null;
  }
  const delta = endDate.getTime() - startDate.getTime();
  return delta >= 0 ? delta : 0;
}
