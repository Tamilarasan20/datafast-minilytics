/**
 * The "Real people" switch travels as one more dashboard filter, so the URL, the remembered view and every card carry it
 * without changes to upstream. Upstream ignores filters it doesn't know and shows any filter as a chip reading
 * "<key> is <value>", hence the wording.
 */
export const PEOPLE_FILTER = 'Likely bot traffic';
export const PEOPLE_VALUE = 'hidden';
