// Plain-language interpretations for the Reports & Analytics charts.
// Each function reads the same data the chart draws and returns one or two
// sentences, so the explanation always matches the selected filters.

const peso = (value) => `₱${Number(value || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (value) => Number(value || 0);
const sum = (rows, key) => (rows || []).reduce((total, row) => total + num(row[key]), 0);
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const top = (rows, key) => [...(rows || [])].sort((a, b) => num(b[key]) - num(a[key]))[0];
const nonZero = (rows, key) => (rows || []).filter((row) => num(row[key]) > 0);
const NO_DATA = "No data for the selected filters yet.";

function listNames(rows) {
  const names = rows.map((row) => row.name || row.day || row.hour);
  if (names.length <= 1) return names[0] || "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

// Direction of a series from its first to its last point that has data.
function direction(rows, key) {
  const points = nonZero(rows, key);
  if (points.length < 2) return null;
  const first = num(points[0][key]);
  const last = num(points[points.length - 1][key]);
  const change = pct(Math.abs(last - first), first);
  if (change < 10) return { word: "stayed about the same", first: points[0], last: points[points.length - 1] };
  return { word: last > first ? `went up by about ${change}%` : `went down by about ${change}%`, first: points[0], last: points[points.length - 1] };
}

export function salesTrendInsight(trend) {
  const days = nonZero(trend, "netSales");
  if (!days.length) return "No paid sales were recorded in this range.";
  const peak = top(days, "netSales");
  const gross = sum(trend, "grossSales");
  const net = sum(trend, "netSales");
  const dir = direction(trend, "netSales");
  const parts = [`Paid sales were recorded on ${plural(days.length, "period")}, with the highest net sales on ${peak.label} (${peso(peak.netSales)}).`];
  if (dir) parts.push(`From ${dir.first.label} to ${dir.last.label}, net sales ${dir.word}.`);
  parts.push(gross - net > 0.005
    ? `The gap between the Gross and Net lines (${peso(gross - net)}, ${pct(gross - net, gross)}% of gross) is sales that were voided, cancelled, refunded or discounted.`
    : "Gross and net are the same because no sales were voided, refunded or discounted.");
  return parts.join(" ");
}

export function paymentMethodInsight(methods) {
  const rows = nonZero(methods, "value");
  if (!rows.length) return NO_DATA;
  const total = sum(rows, "value");
  const best = top(rows, "value");
  const others = rows.filter((row) => row !== best).sort((a, b) => num(b.value) - num(a.value));
  const rest = others.map((row) => `${row.name} ${pct(num(row.value), total)}%`).join(", ");
  return `${best.name} is the most used payment method, bringing in ${peso(best.value)} (${pct(num(best.value), total)}% of sales)${rest ? `, followed by ${rest}` : ""}. This shows which payment options the clinic should keep ready.`;
}

export function bestSellingInsight(products) {
  const rows = nonZero(products, "quantity");
  if (!rows.length) return "No products were sold in this range.";
  const max = num(top(rows, "quantity").quantity);
  const leaders = rows.filter((row) => num(row.quantity) === max);
  const lead = leaders.length > 1
    ? `${listNames(leaders)} are tied as the best sellers with ${plural(max, "unit")} each.`
    : `${leaders[0].name} is the best seller with ${plural(max, "unit")} sold.`;
  return `${lead} The chart shows the top ${plural(rows.length, "product")} by quantity; fast-moving items should be restocked first.`;
}

export function servicesInsight(services) {
  const rows = nonZero(services, "quantity");
  if (!rows.length) return "No services were availed in this range.";
  const best = top(rows, "quantity");
  const total = sum(rows, "quantity");
  if (rows.length === 1) return `${best.name} is the only service availed, ${plural(num(best.quantity), "time")} in this range. It is the clinic's main service demand.`;
  return `${best.name} is the most availed service (${plural(num(best.quantity), "time")}, ${pct(num(best.quantity), total)}% of all services), so it drives most of the clinic's service workload.`;
}

export function inventoryStatusInsight(statuses) {
  const rows = nonZero(statuses, "value");
  if (!rows.length) return "No inventory items to summarize.";
  const total = sum(rows, "value");
  const find = (name) => num(rows.find((row) => row.name === name)?.value);
  const inStock = find("In Stock");
  const problems = rows.filter((row) => row.name !== "In Stock");
  const head = `${pct(inStock, total)}% of the ${plural(total, "item")} (${inStock}) are in stock.`;
  if (!problems.length) return `${head} No items need attention right now.`;
  return `${head} ${problems.map((row) => `${plural(num(row.value), "item")} ${num(row.value) === 1 ? "is" : "are"} ${row.name.toLowerCase()}`).join(", ")}; these should be checked first to avoid running out or wasting stock.`;
}

export function stockMovementInsight(trend) {
  const stockIn = sum(trend, "stockIn");
  const stockOut = sum(trend, "stockOut");
  if (!stockIn && !stockOut) return "No stock movements were recorded in this range.";
  const peakIn = top(nonZero(trend, "stockIn"), "stockIn");
  const parts = [`${plural(stockIn, "unit")} came in and ${plural(stockOut, "unit")} went out.`];
  if (peakIn) parts.push(`Most restocking happened on ${peakIn.label} (${plural(num(peakIn.stockIn), "unit")}).`);
  parts.push(stockIn >= stockOut ? "Stock grew overall, since more items were added than used or sold." : "More stock went out than came in, so restocking may be needed soon.");
  return parts.join(" ");
}

export function appointmentStatusInsight(statuses) {
  const rows = nonZero(statuses, "value");
  if (!rows.length) return NO_DATA;
  const total = sum(rows, "value");
  const value = (name) => num(rows.find((row) => row.name === name)?.value);
  const completed = value("Completed");
  const confirmed = value("Confirmed");
  const cancelled = value("Cancelled");
  const parts = [`Out of ${plural(total, "appointment")}, ${completed} (${pct(completed, total)}%) were completed`];
  if (confirmed) parts.push(`${confirmed} are still confirmed and waiting`);
  parts.push(cancelled ? `${cancelled} (${pct(cancelled, total)}%) were cancelled` : "none were cancelled");
  return `${parts.join(", ")}. ${pct(completed, total) >= 70 ? "Most bookings push through, which shows a good show-up rate." : "Many bookings have not been completed yet."}`;
}

export function appointmentTrendInsight(trend) {
  const rows = nonZero(trend, "total");
  if (!rows.length) return NO_DATA;
  const peak = top(rows, "total");
  const cancelled = sum(trend, "cancelled");
  const gap = sum(trend, "total") - sum(trend, "completed") - cancelled;
  const parts = [`The busiest booking period was ${peak.label} with ${plural(num(peak.total), "appointment")}.`];
  if (gap > 0) parts.push(`The space between the Total and Completed lines is ${plural(gap, "appointment")} that are still confirmed (upcoming or not yet marked done).`);
  parts.push(cancelled ? `${plural(cancelled, "cancellation")} were recorded.` : "The Cancelled line stays at zero, so no bookings were cancelled.");
  return parts.join(" ");
}

export function vetWorkloadInsight(vets) {
  const rows = (vets || []).map((vet) => ({ ...vet, total: num(vet.completed) + num(vet.confirmed) + num(vet.cancelled) })).filter((vet) => vet.total > 0);
  if (!rows.length) return NO_DATA;
  const busiest = top(rows, "total");
  if (rows.length === 1) return `${busiest.name} handled all ${plural(busiest.total, "appointment")} in this range (${num(busiest.completed)} completed).`;
  const all = sum(rows, "total");
  const least = [...rows].sort((a, b) => a.total - b.total)[0];
  const balanced = busiest.total - least.total <= Math.max(1, Math.round(all * 0.1));
  return `${busiest.name} has the most appointments (${busiest.total}, ${num(busiest.completed)} completed), while ${least.name} has ${least.total}. ${balanced ? "The workload is fairly balanced between veterinarians." : "The workload is uneven, so new bookings could be shared more evenly."}`;
}

export function queueStatusInsight(statuses) {
  const rows = nonZero(statuses, "value");
  if (!rows.length) return NO_DATA;
  const total = sum(rows, "value");
  const value = (name) => num(rows.find((row) => row.name === name)?.value);
  const served = value("Served");
  const open = rows.filter((row) => row.name !== "Served");
  const head = `${served} of ${plural(total, "queue entry", "queue entries")} (${pct(served, total)}%) were served.`;
  if (!open.length) return `${head} Every patient in the queue was attended to.`;
  return `${head} ${open.map((row) => `${num(row.value)} ${num(row.value) === 1 ? "is" : "are"} still marked ${row.name}`).join(", ")}. Old entries still marked Serving or Waiting should be closed so the queue stays accurate.`;
}

export function busiestDaysInsight(days) {
  const rows = nonZero(days, "count");
  if (!rows.length) return NO_DATA;
  const peak = top(rows, "count");
  const quiet = (days || []).filter((row) => !num(row.count)).map((row) => row.day);
  return `${peak.day} is the busiest day with ${plural(num(peak.count), "patient")} in the queue.${quiet.length ? ` ${listNames(quiet.map((day) => ({ day })))} had no queue entries.` : ""} More staff can be scheduled on the busiest days.`;
}

export function busiestHoursInsight(hours) {
  const rows = nonZero(hours, "count");
  if (!rows.length) return NO_DATA;
  const peak = top(rows, "count");
  return `Patients arrive between ${rows[0].hour} and ${rows[rows.length - 1].hour}, and the peak is ${peak.hour} with ${plural(num(peak.count), "patient")}. Hours with no bars had no queue activity.`;
}
