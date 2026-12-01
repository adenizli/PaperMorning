const longDate = new Intl.DateTimeFormat('tr-TR', {
  dateStyle: 'long',
  timeZone: 'UTC',
});
const month = new Intl.DateTimeFormat('tr-TR', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});
const day = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', timeZone: 'UTC' });

export function formatDate(value: string, format = longDate): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : format.format(date);
}

export function coverageDate(from: string, until: string): string {
  if (from === until) return formatDate(from);
  if (from.slice(0, 7) === until.slice(0, 7))
    return `${formatDate(from, day)}–${formatDate(until)}`;
  return `${formatDate(from)} – ${formatDate(until)}`;
}

export const monthLabel = (value: string) => formatDate(`${value}-01`, month);

export const pluralResearch = (count: number) => `${count} araştırma`;
