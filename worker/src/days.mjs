// Calendar days in a time zone. A day lasts 23 or 25 hours when the clocks change.
const DAY_MS = 86400000;

function clock(timeZone) {
  const format = zone => new Intl.DateTimeFormat('en-US', { timeZone: zone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  // An unknown name throws a RangeError. Without a name Intl would use the zone of the server.
  try { return format(timeZone || 'UTC'); } catch { return format('UTC'); }
}

// Milliseconds to add to UTC to get the local time at this instant.
function offsetAt(format, at) {
  const part = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute, part.second) - Math.floor(at / 1000) * 1000;
}

// The first instant of a local day, given as days since 1970-01-01.
function startOf(format, day) {
  const midnight = day * DAY_MS;
  const before = offsetAt(format, midnight - DAY_MS);
  const after = offsetAt(format, midnight + DAY_MS);
  // Midnight by the old offset comes first if it occurs twice, and is the moment of the change if it is skipped.
  const changed = offsetAt(format, midnight - before) !== before && offsetAt(format, midnight - after) === after;
  return midnight - (changed ? after : before);
}

// The last `count` local days up to now, oldest first, each as [start, end) in UTC. An unknown zone means UTC.
export function lastDays(count, timeZone, now = Date.now()) {
  const format = clock(timeZone);
  const first = Math.floor((now + offsetAt(format, now)) / DAY_MS) - count + 1;
  const starts = Array.from({ length: count + 1 }, (_, i) => startOf(format, first + i));
  return starts.slice(0, count).map((start, i) => ({
    day: new Date((first + i) * DAY_MS).toISOString().slice(0, 10), start, end: starts[i + 1] }));
}
