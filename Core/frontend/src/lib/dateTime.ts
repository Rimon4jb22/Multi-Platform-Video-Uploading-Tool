interface ZonedDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

export function getZonedDateTimeParts(date: Date, timeZone: string): ZonedDateTimeParts {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23'
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find(part => part.type === type)?.value);
  return {
    year: value('year'),
    month: value('month'),
    day: value('day'),
    hour: value('hour'),
    minute: value('minute')
  };
}

export const MIN_SCHEDULE_GAP_MINUTES = 11;

export function getMinScheduleDate(nowMs: number = Date.now()): Date {
  const targetMs = nowMs + MIN_SCHEDULE_GAP_MINUTES * 60 * 1000;
  return new Date(Math.ceil(targetMs / 60000) * 60000);
}

export const pad2 = (value: number) => String(value).padStart(2, '0');

export function formatDateTimeLocal(date: Date, timeZone: string): string {
  const parts = getZonedDateTimeParts(date, timeZone);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function getMinScheduleLocalString(timeZone: string, nowMs: number = Date.now()): string {
  return formatDateTimeLocal(getMinScheduleDate(nowMs), timeZone);
}

export function getMaxFacebookScheduleLocalString(timeZone: string, nowMs: number = Date.now()): string {

  const targetMs = nowMs + (75 * 24 * 60 - 60) * 60 * 1000;
  return formatDateTimeLocal(new Date(Math.floor(targetMs / 60000) * 60000), timeZone);
}
