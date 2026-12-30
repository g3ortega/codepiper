export interface ReadingPlace {
  id: number;
  offset: number;
}

function rowsOf(list: HTMLElement) {
  return Array.from(list.querySelectorAll<HTMLElement>("[data-row]"));
}

function offsetOf(list: HTMLElement, row: HTMLElement) {
  return list.scrollTop + row.getBoundingClientRect().bottom;
}

/** Note where a row is in its list before rows are added or dropped around it. */
export function holdPlace(list: HTMLElement | null, edge: "first" | "last") {
  const rows = list ? rowsOf(list) : [];
  const row = rows[edge === "first" ? 0 : rows.length - 1];
  return list && row ? { id: Number(row.dataset.row), offset: offsetOf(list, row) } : null;
}

/** Scroll by as much as the row has moved. The list needs `overflow-anchor: none`, or the browser does it too. */
export function restorePlace(list: HTMLElement, place: ReadingPlace) {
  const rows = rowsOf(list);
  // A message that grew carries the ID of its new last row.
  const row =
    rows.find((item) => Number(item.dataset.row) === place.id) ??
    rows.find((item) => Number(item.dataset.row) > place.id);
  if (!row) return;
  const offset = offsetOf(list, row);
  list.scrollTop += offset - place.offset;
  place.offset = offset;
}
