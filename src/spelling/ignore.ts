/** The ignore list's limits, apart from the checker so that Options doesn't load the dictionaries' reader. */
export const MAX_IGNORED = 1000;
const MAX_ENTRY = 100;

/** Why an entry can't be in the ignore list, or null. */
export function ignoreEntryError(entry: string): string | null {
    if (!/\p{L}/u.test(entry)) return 'a word needs a letter';
    return entry.length > MAX_ENTRY ? `a word can't be longer than ${MAX_ENTRY} characters` : null;
}
