export function splitOnBookName(ref: string): [string, string] {
  const lastSpace = ref.lastIndexOf(" ");
  return [ref.slice(0, lastSpace), ref.slice(lastSpace + 1)];
}

function splitPrefixAndSegment(location: string): [string, string] {
  const lastColonIndex = location.lastIndexOf(":");
  return [location.slice(0, lastColonIndex), location.slice(lastColonIndex + 1)];
}

function rangeEndpoints(ref: string): [[string, string], [string, string]] {
  if (ref.includes("-")) {
    const [start, end] = ref.split("-");
    const [startPage, startSegment] = splitPrefixAndSegment(start);
    if (!end.includes(":")) {
      return [[startPage, startSegment], [startPage, end]];
    } else {
      return [[startPage, startSegment], splitPrefixAndSegment(end)];
    }
  }
  const [page, segment] = splitPrefixAndSegment(ref);
  return [[page, segment], [page, segment]];
}

/**
 * The range from the start of `first` to the end of `second`, either of which may itself be a
 * range: "Arakhin 8b:17" + "Arakhin 10a:1" -> "Arakhin 8b:17-10a:1", and "Arakhin 8b:15" +
 * "Arakhin 8b:16" -> "Arakhin 8b:15-16".
 */
export function refRange(first: string, second: string): string {
  if (first === second) return first;
  const [bookName, firstLocation] = splitOnBookName(first);
  const [, secondLocation] = splitOnBookName(second);
  const [startPage, startSegment] = rangeEndpoints(firstLocation)[0];
  const [endPage, endSegment] = rangeEndpoints(secondLocation)[1];
  return startPage === endPage
    ? `${bookName} ${startPage}:${startSegment}-${endSegment}`
    : `${bookName} ${startPage}:${startSegment}-${endPage}:${endSegment}`;
}
