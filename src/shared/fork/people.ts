/**
 * The dashboard leaves out likely bots unless this filter says otherwise. "Everyone" travels as one more dashboard filter,
 * so the URL, the remembered view and every card carry it without changes to upstream. Upstream ignores filters it doesn't
 * know and shows any filter as a chip reading "<key> is <value>", hence the wording.
 */
export const BOTS_FILTER = 'Likely bot traffic';
export const BOTS_SHOWN = 'included';
