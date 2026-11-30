/** A shortcut should leave native scrolling available when it cannot change pages. */
export function keyboardPageTarget(key: string, currentPage: number, pageCount: number): number | undefined {
  let target: number;
  switch (key) {
    case "PageDown": target = currentPage + 1; break;
    case "PageUp": target = currentPage - 1; break;
    case "Home": target = 1; break;
    case "End": target = pageCount; break;
    default: return undefined;
  }
  return target !== currentPage && target >= 1 && target <= pageCount ? target : undefined;
}
