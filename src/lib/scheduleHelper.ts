export type QuizAccessWindowStatus = 'open' | 'upcoming' | 'closed';

export function getQuizAccessWindowStatus(
  accessStartAt?: string | null,
  accessEndAt?: string | null,
  nowMs: number = Date.now()
): QuizAccessWindowStatus {
  if (accessStartAt) {
    const startMs = new Date(accessStartAt).getTime();
    if (!Number.isNaN(startMs) && nowMs < startMs) {
      return 'upcoming';
    }
  }
  if (accessEndAt) {
    const endMs = new Date(accessEndAt).getTime();
    if (!Number.isNaN(endMs) && nowMs > endMs) {
      return 'closed';
    }
  }
  return 'open';
}

export function formatQuizScheduleDateTime(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  const datePart = new Intl.DateTimeFormat('id-ID', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);

  const timePart = new Intl.DateTimeFormat('id-ID', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(date)
    .replace(/\./g, ':');

  return `${datePart}, ${timePart}`;
}

export function formatQuizScheduleRange(
  accessStartAt?: string | null,
  accessEndAt?: string | null
): string {
  const startDate = accessStartAt ? new Date(accessStartAt) : null;
  const endDate = accessEndAt ? new Date(accessEndAt) : null;
  const hasStart = Boolean(startDate && !Number.isNaN(startDate.getTime()));
  const hasEnd = Boolean(endDate && !Number.isNaN(endDate.getTime()));

  if (!hasStart && !hasEnd) return 'Kapan saja selama aktif';
  if (hasStart && !hasEnd) {
    return `Mulai ${formatQuizScheduleDateTime(accessStartAt)}`;
  }
  if (!hasStart && hasEnd) {
    return `Sampai ${formatQuizScheduleDateTime(accessEndAt)}`;
  }

  const s = startDate!;
  const e = endDate!;
  const sameDay =
    s.getFullYear() === e.getFullYear() &&
    s.getMonth() === e.getMonth() &&
    s.getDate() === e.getDate();

  if (sameDay) {
    const endTime = new Intl.DateTimeFormat('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })
      .format(e)
      .replace(/\./g, ':');
    return `${formatQuizScheduleDateTime(accessStartAt)} – ${endTime}`;
  }

  return `${formatQuizScheduleDateTime(accessStartAt)} – ${formatQuizScheduleDateTime(accessEndAt)}`;
}

export function isoToDatetimeLocalInput(iso?: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export function datetimeLocalInputToIso(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}
