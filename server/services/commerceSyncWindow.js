function dateOnly(value) {
  const raw = String(value || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new TypeError("Date must use YYYY-MM-DD");
  const date = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw) {
    throw new TypeError("Date must be a valid calendar date");
  }
  return date;
}

function shiftDays(date, days) {
  const shifted = new Date(date.getTime());
  shifted.setUTCDate(shifted.getUTCDate() + days);
  return shifted;
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function initialBackfillWindow(today) {
  const anchor = dateOnly(today);
  return {
    from: formatDate(shiftDays(anchor, -89)),
    to: formatDate(shiftDays(anchor, -1))
  };
}

function rollingWindow(today) {
  const anchor = dateOnly(today);
  return {
    from: formatDate(shiftDays(anchor, -3)),
    to: formatDate(shiftDays(anchor, -1))
  };
}

function assertSalesWindow(from, to) {
  const start = dateOnly(from);
  const end = dateOnly(to);
  const days = Math.floor((end.getTime() - start.getTime()) / 86_400_000) + 1;
  if (days < 1 || days > 90) throw new RangeError("Sales sync window must contain 1 to 90 days");
  return { from: formatDate(start), to: formatDate(end) };
}

module.exports = {
  assertSalesWindow,
  initialBackfillWindow,
  rollingWindow
};
