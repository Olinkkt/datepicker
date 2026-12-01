// The kinds of space: a couple, a friend group and a double date (two couples). Shared by the browser app and
// the server. No DOM access in this file.

export const COUPLE = 'couple';
export const GROUP = 'group';
export const DOUBLE = 'double';

/** How many people a space holds. A double date has no own members: they come from its two couples. */
export const MAX_MEMBERS = { [COUPLE]: 2, [GROUP]: 8 };

/** Spaces saved before groups existed have no kind: they are couples. */
export const kindOf = (space) => space?.kind ?? COUPLE;
