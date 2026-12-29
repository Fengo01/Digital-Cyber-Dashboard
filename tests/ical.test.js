// Kalender-Abos: node --test tests/ical.test.js
process.env.TZ = 'Europe/Berlin';
const test = require('node:test');
const assert = require('node:assert');
require('./deutsch.js');
const {parseICS, expand} = require('../web/ical.js');

const ev = (...l) => ['BEGIN:VEVENT', ...l, 'END:VEVENT'];
const two = n => String(n).padStart(2, '0');
const JAN = [new Date(2026, 0, 1), new Date(2026, 1, 1)];
/* alle Termine im Zeitraum als "JJJJ-MM-TT HH:MM" */
function dates(lines, [from, to] = JAN) {
  const out = [];
  parseICS(['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n')).forEach(e => expand(e.start, e.rule, from, to, e.len, e.ex,
    d => out.push(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`)));
  return out.sort();
}
const days = (...a) => dates(...a).map(x => x.slice(0, 10));

test('wöchentliche Serie', () => {
  assert.deepEqual(days(ev('UID:a', 'DTSTART:20260105T100000', 'RRULE:FREQ=WEEKLY')), ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26']);
});
test('abgesagter Einzeltermin einer Serie fehlt', () => {
  assert.deepEqual(days([...ev('UID:a', 'DTSTART:20260105T100000', 'RRULE:FREQ=WEEKLY'),
    ...ev('UID:a', 'RECURRENCE-ID:20260112T100000', 'DTSTART:20260112T100000', 'STATUS:CANCELLED')]), ['2026-01-05', '2026-01-19', '2026-01-26']);
});
test('Absage ohne DTSTART wirkt auch', () => {
  assert.deepEqual(days([...ev('UID:a', 'RECURRENCE-ID:20260112T100000', 'STATUS:CANCELLED'),
    ...ev('UID:a', 'DTSTART:20260105T100000', 'RRULE:FREQ=WEEKLY')]), ['2026-01-05', '2026-01-19', '2026-01-26']);
});
test('verschobener Einzeltermin ersetzt den Serientermin', () => {
  assert.deepEqual(days([...ev('UID:a', 'DTSTART:20260105T100000', 'RRULE:FREQ=WEEKLY'),
    ...ev('UID:a', 'RECURRENCE-ID:20260112T100000', 'DTSTART:20260114T100000')]), ['2026-01-05', '2026-01-14', '2026-01-19', '2026-01-26']);
});
test('abgesagter Termin ohne Serie fehlt', () => {
  assert.deepEqual(days(ev('UID:a', 'DTSTART:20260105T100000', 'STATUS:CANCELLED')), []);
});
test('zweiter Dienstag im Monat (BYSETPOS=2)', () => {
  assert.deepEqual(days(ev('UID:b', 'DTSTART:20251209T100000', 'RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2')), ['2026-01-13']);
});
test('letzter Werktag im Monat (BYSETPOS=-1)', () => {
  assert.deepEqual(days(ev('UID:c', 'DTSTART:20251231T100000', 'RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1')), ['2026-01-30']);
});
test('BYSETPOS mit COUNT zählt nur gewählte Termine', () => {
  assert.deepEqual(days(ev('UID:c', 'DTSTART:20251111T100000', 'RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;COUNT=3')), ['2026-01-13']);
  assert.deepEqual(days(ev('UID:c', 'DTSTART:20251111T100000', 'RRULE:FREQ=MONTHLY;BYDAY=TU;BYSETPOS=2;COUNT=2')), []);
});
test('jährlich am zweiten Dienstag im Januar (Outlook)', () => {
  assert.deepEqual(days(ev('UID:y', 'DTSTART:20250114T100000', 'RRULE:FREQ=YEARLY;BYDAY=TU;BYMONTH=1;BYSETPOS=2')), ['2026-01-13']);
});
test('tägliche Serie seit 2014 läuft weiter', () => {
  const d = dates(ev('UID:d', 'DTSTART:20140101T100000', 'RRULE:FREQ=DAILY'));
  assert.equal(d.length, 31);
  assert.ok(d.every(x => x.endsWith('10:00')));
});
test('lange tägliche Serie mit COUNT endet richtig', () => {
  assert.equal(days(ev('UID:d', 'DTSTART:20140101T100000', 'RRULE:FREQ=DAILY;COUNT=4388')).at(-1), '2026-01-05');
});
test('alle 3 Tage seit 2010 bleibt im Takt', () => {
  const d = days(ev('UID:d', 'DTSTART:20100101T100000', 'RRULE:FREQ=DAILY;INTERVAL=3'));
  const n = Math.round((Date.UTC(2026, 0, +d[0].slice(8)) - Date.UTC(2010, 0, 1)) / 864e5);
  assert.ok(d.length >= 10 && n % 3 === 0);
});
test('alle 2 Wochen seit 2000 bleibt im Takt', () => {
  assert.deepEqual(days(ev('UID:w', 'DTSTART:20000103T100000', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE')), ['2026-01-12', '2026-01-14', '2026-01-26', '2026-01-28']);
});
test('monatlich am 31. lässt kurze Monate aus', () => {
  assert.deepEqual(days(ev('UID:m', 'DTSTART:20200131T100000', 'RRULE:FREQ=MONTHLY'), [new Date(2026, 0, 1), new Date(2026, 4, 1)]), ['2026-01-31', '2026-03-31']);
});
test('UNTIL beendet die Serie', () => {
  assert.deepEqual(days(ev('UID:u', 'DTSTART:20140101T100000', 'RRULE:FREQ=DAILY;UNTIL=20260103T235959')), ['2026-01-01', '2026-01-02', '2026-01-03']);
});
test('mehrtägiger Serientermin, der vor dem Zeitraum beginnt, bleibt sichtbar', () => {
  assert.deepEqual(days(ev('UID:l', 'DTSTART;VALUE=DATE:20151230', 'DTEND;VALUE=DATE:20160103', 'RRULE:FREQ=YEARLY')), ['2025-12-30']);
});
test('unmögliches Datum endet ohne Hänger', () => {
  assert.deepEqual(days(ev('UID:x', 'DTSTART:20140130T100000', 'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30')), []);
});
