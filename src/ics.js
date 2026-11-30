// Agreed date nights as calendar events (iCalendar, RFC 5545), for Apple Calendar, Google Calendar and Outlook.
// Times are "floating" local times: 18:00 stays 18:00 wherever the phone is, which is what a date night means.

export const EVENT_MINUTES = 120; // a date with a start time is put in for two hours
const PRODUCT = '-//Kebabkuv date picker//CS';

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
const local = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
const day = (d) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;

/** Start and end of a plan: a timed event of EVENT_MINUTES, or the whole day when no time was given. */
export function eventTimes(plan) {
  const [y, m, d] = plan.date.split('-').map(Number);
  if (plan.time == null) return { allDay: true, start: new Date(y, m - 1, d), end: new Date(y, m - 1, d + 1) };
  const start = new Date(y, m - 1, d, 0, plan.time);
  return { allDay: false, start, end: new Date(start.getTime() + EVENT_MINUTES * 60_000) };
}

const escapeText = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Lines longer than 75 bytes are folded (a CRLF and a space), never inside a character. */
function fold(line) {
  const out = [];
  let current = '';
  let bytes = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch);
    if (bytes + size > (out.length ? 74 : 75)) {
      out.push(current);
      current = '';
      bytes = 0;
    }
    current += ch;
    bytes += size;
  }
  out.push(current);
  return out.join('\r\n ');
}

/** A calendar file with one event per plan. `names` is "Anna a Tomáš". */
export function calendarFile(plans, names, now = new Date()) {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', `PRODID:${PRODUCT}`, 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  for (const plan of plans) {
    const { allDay, start, end } = eventTimes(plan);
    const summary = `Rande: ${plan.text}`;
    lines.push(
      'BEGIN:VEVENT',
      `UID:${plan.id}@kebabkuv-date-picker`, // the same plan imported twice updates instead of doubling
      `DTSTAMP:${stamp(now)}`,
      allDay ? `DTSTART;VALUE=DATE:${day(start)}` : `DTSTART:${local(start)}`,
      allDay ? `DTEND;VALUE=DATE:${day(end)}` : `DTEND:${local(end)}`,
      `SUMMARY:${escapeText(summary)}`,
      `DESCRIPTION:${escapeText(`${names}. Domluveno v Kebábkově date pickeru.`)}`,
    );
    if (!allDay) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${escapeText(summary)}`, 'TRIGGER:-PT1H', 'END:VALARM');
    lines.push('END:VEVENT');
  }
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}
