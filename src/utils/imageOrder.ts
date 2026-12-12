/** Templates are matched to pages in order, so picked files are ordered by name: 1, 2, 10. */
export function sortByName<T extends { name: string }>(files: ArrayLike<T>): T[] {
  return Array.from(files).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
}
