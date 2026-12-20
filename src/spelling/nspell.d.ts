declare module 'nspell' {
    /** The parts used here. `data` maps a word to its affix flags; `flags` names the special ones. */
    interface NSpell {
        correct(word: string): boolean;
        readonly data: Readonly<Record<string, readonly string[] | undefined>>;
        readonly flags: Readonly<Record<string, string | undefined>>;
    }
    export default function nspell(dictionary: { aff: string; dic: string }): NSpell;
}
