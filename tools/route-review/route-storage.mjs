// Manual fine grids may cover many more cells than a route ever visits. Keep
// their numeric search state in lazily allocated pages, with an explicit memory
// failure instead of silently changing the selected grid spacing.
export const DENSE_SEARCH_NODES = 2000000;
export const PAGED_SEARCH_BYTES = 256 * 1024 ** 2;
// Small pages keep a narrow route across a wide DEM from paying for thousands
// of untouched cells on every row. Dense grids still use direct typed arrays.
const PAGE_SIZE = 256;

export function routeStorage({paged = false, maxBytes = PAGED_SEARCH_BYTES} = {}) {
  let allocatedBytes = 0;
  function allocate(Type, length, initial) {
    const bytes = length * Type.BYTES_PER_ELEMENT;
    if (paged && allocatedBytes + bytes > maxBytes) throw new Error('The selected search grid exhausted route memory. Choose a coarser grid or Auto, or reduce the terrain area. The requested spacing was not changed.');
    let data;
    try { data = new Type(length); if (initial !== 0) data.fill(initial); }
    catch { throw new Error('The browser could not allocate the selected search grid. Choose a coarser grid or Auto. The requested spacing was not changed.'); }
    allocatedBytes += bytes;
    return data;
  }
  return {
    get allocatedBytes() { return allocatedBytes; },
    array(Type, length, initial = 0) {
      if (!Number.isSafeInteger(length) || length < 0) throw new Error('Invalid route storage size');
      if (!paged) {
        const data = allocate(Type, length, initial);
        return {get: index => data[index], set: (index, value) => { data[index] = value; }, fill: value => data.fill(value)};
      }
      initial = Type.of(initial)[0];
      const pages = new Map();
      return {
        get(index) {
          const page = pages.get(Math.floor(index / PAGE_SIZE));
          return page ? page[index % PAGE_SIZE] : Number.isInteger(index) && index >= 0 && index < length ? initial : undefined;
        },
        set(index, value) {
          const key = Math.floor(index / PAGE_SIZE);
          let page = pages.get(key);
          if (!page) {
            if (!Number.isInteger(index) || index < 0 || index >= length) return;
            page = allocate(Type, Math.min(PAGE_SIZE, length - key * PAGE_SIZE), initial); pages.set(key, page);
          }
          page[index % PAGE_SIZE] = value;
        },
        fill(value) {
          const next = Type.of(value)[0];
          for (const page of pages.values()) allocatedBytes -= page.byteLength;
          pages.clear(); initial = next;
        },
      };
    },
  };
}
