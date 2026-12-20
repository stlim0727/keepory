/** Picks which of a user's existing tags go into the enrichment prompt.
 *
 *  `rankedTags` is every active tag, most-used first. Capping to the top N by
 *  popularity alone hides niche-but-relevant tags (e.g. a rarely used tag that
 *  appears verbatim in the bookmark title), so the model coins a near-duplicate
 *  instead of reusing it. Tags mentioned in the bookmark's own text are placed
 *  first; the remaining slots are filled by popularity. */
export function selectExistingTags(
  rankedTags: string[],
  fields: Array<string | null | undefined>,
  max: number,
): string[] {
  if (max <= 0) return [];
  if (rankedTags.length <= max) return rankedTags;
  const haystack = fields
    .filter((f): f is string => typeof f === 'string' && f.length > 0)
    .join('\n')
    .toLowerCase();
  const relevant: string[] = [];
  const rest: string[] = [];
  for (const name of rankedTags) {
    const needle = name.toLowerCase();
    if (needle.length >= 2 && haystack.includes(needle)) relevant.push(name);
    else rest.push(name);
  }
  return [...relevant, ...rest].slice(0, max);
}
