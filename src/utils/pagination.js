// Page buttons to show: every page when there are 7 or fewer; otherwise the
// first and last page, the current page with one neighbour on each side,
// and "gap" for each skipped run (1 … 9 10 11 … 40). A gap of exactly one
// page shows that page instead of "…".
export function pageItems(current, totalPages) {
  if (totalPages <= 7) return Array.from({ length: totalPages }, (_, index) => index + 1);
  const pages = new Set([1, totalPages, current - 1, current, current + 1]);
  if (current <= 3) [2, 3, 4].forEach((page) => pages.add(page));
  if (current >= totalPages - 2) [totalPages - 3, totalPages - 2, totalPages - 1].forEach((page) => pages.add(page));
  const sorted = [...pages].filter((page) => page >= 1 && page <= totalPages).sort((a, b) => a - b);
  const items = [];
  sorted.forEach((page, index) => {
    const previous = sorted[index - 1];
    if (index > 0 && page - previous === 2) items.push(page - 1);
    else if (index > 0 && page - previous > 2) items.push("gap");
    items.push(page);
  });
  return items;
}

// Style for the "…" between page buttons (kept inline so every list's own
// pagination stylesheet doesn't need a new rule).
export const PAGE_GAP_STYLE = { minWidth: 28, textAlign: "center", color: "#8096a1", fontWeight: 700, userSelect: "none" };
