/** The Hunspell dictionaries: English comes with the program, other languages from files the person adds. */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import nspell from 'nspell';

export interface Dictionary {
    /** The primary language code: `en`, `de`. */
    language: string;
    /** Whether the language capitalises more than names, so that a capital doesn't mark one. */
    capitalisesNouns: boolean;
    /** Whether the word is in the language's script: a Japanese word on an English page is no mistake. */
    canRead(word: string): boolean;
    has(word: string): boolean;
    /** The most likely correction among the words one edit away, or null. */
    suggest(word: string): string | null;
}

const CAPITALISED_NOUNS = new Set(['de', 'lb']);
const AMERICAN = /^en-(us|ph|pr)$/;
/** No region, or one that mixes both spellings. */
const ANY_ENGLISH = /^en(-ca)?$/;
const LETTERS = 'esianrtolcdugmphbyfvkwzxjq';

type Speller = ReturnType<typeof nspell>;

const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Armenian', 'Georgian', 'Devanagari', 'Bengali', 'Tamil', 'Telugu', 'Thai', 'Hangul']
    .map((name) => new RegExp(`^[\\p{Script=${name}}\\p{M}']+$`, 'u'));
const LATIN = SCRIPTS[0]!;
/** Lines looked at to tell a dictionary's script. */
const SCRIPT_SAMPLE = 200;

/** The script most of a dictionary's words are in; undefined when it is none of SCRIPTS. */
function scriptOf(dic: string): RegExp | undefined {
    const words = dic.split('\n', 10 * SCRIPT_SAMPLE).map((line) => line.split(/[/\s]/, 1)[0]!).filter((w) => /\p{L}/u.test(w)).slice(-SCRIPT_SAMPLE);
    return SCRIPTS.find((script) => words.filter((w) => script.test(w)).length > words.length / 2);
}

/** Both are right in British English; its dictionary has only `organise`. */
const IZE = /iz(e|es|ed|er|ers|ing|able|ation|ations|ational)$/;

function dictionaryOf(language: string, spellers: Speller[], letters: string, script: RegExp | undefined): Dictionary {
    const known = (word: string) => spellers.some((s) => s.correct(word));
    const has = (word: string) => known(word) || (language === 'en' && IZE.test(word) && known(word.replace(IZE, 'is$1')));
    /** Dictionaries mark the words that are correct but should not be offered, such as vulgar ones. */
    const offered = (word: string) => spellers.some((s) => {
        const flag = s.flags['NOSUGGEST'];
        return s.correct(word) && !(flag && s.data[word]?.includes(flag));
    });
    return {
        language,
        capitalisesNouns: CAPITALISED_NOUNS.has(language),
        canRead: (word) => script?.test(word) ?? true,
        has,
        suggest: (word) => {
            for (const candidate of oneEditAway(word, letters)) if (candidate.length > 1 && offered(candidate)) return candidate;
            return null;
        },
    };
}

/** Likeliest typing mistakes first: swapped letters, a missing one, an extra one, a wrong one. */
function* oneEditAway(word: string, letters: string): Generator<string> {
    const at = (i: number) => word.slice(0, i);
    for (let i = 0; i < word.length - 1; i++) if (word[i] !== word[i + 1]) yield at(i) + word[i + 1] + word[i] + word.slice(i + 2);
    for (let i = 1; i <= word.length; i++) for (const c of letters) yield at(i) + c + word.slice(i);
    for (const c of letters) yield c + word;
    for (let i = 0; i < word.length; i++) yield at(i) + word.slice(i + 1);
    for (let i = 0; i < word.length; i++) for (const c of letters) if (c !== word[i]) yield at(i) + c + word.slice(i + 1);
}

/** Dictionary files name their own encoding; TextDecoder throws on one it doesn't know. */
function readFiles(aff: string, dic: string): { aff: string; dic: string } {
    const affBytes = readFileSync(aff);
    const set = /^SET\s+(\S+)/m.exec(affBytes.toString('latin1'))?.[1] ?? 'UTF-8';
    const decoder = new TextDecoder(set.replace(/^ISO8859/i, 'ISO-8859').replace(/^microsoft-cp/i, 'windows-'));
    return { aff: decoder.decode(affBytes), dic: decoder.decode(readFileSync(dic)) };
}

/**
 * A dictionary without the entries that are only parts of compounds. nspell doesn't build compounds, and when a word is
 * listed a second time as such a part (`gehen/D` and `gehen/So`, as German ones do) it would refuse the word itself.
 */
function withoutCompoundParts(aff: string, dic: string): string {
    const part = /^ONLYINCOMPOUND\s+(\S+)/m.exec(aff)?.[1];
    // With AF, entries have the number of a set of flags instead of the flags.
    if (!part || /^AF\s/m.test(aff)) return dic;
    const type = /^FLAG\s+(\S+)/m.exec(aff)?.[1];
    const flagsOf = (text: string) => (type === 'num' ? text.split(',') : type === 'long' ? (text.match(/../gsu) ?? []) : [...text]);
    return dic.split('\n').filter((line) => {
        const flags = /^[^/\s]+\/(\S+)/.exec(line)?.[1];
        return !flags || !flagsOf(flags).includes(part);
    }).join('\n');
}

const lettersOf = (aff: string): string => {
    const listed = /^TRY\s+(\S+)/m.exec(aff)?.[1]?.toLowerCase() ?? '';
    return [...new Set([...listed, ...LETTERS])].filter((c) => /\p{L}/u.test(c)).join('');
};

/** Languages reported as having no dictionary: more would be a site making them up. */
const MAX_WARNINGS = 20;

/**
 * Loads each dictionary when a page first needs it. They are kept by dictionary, never by what a page calls its
 * language: a site could name any number of regions, and a dictionary can take hundreds of megabytes.
 */
export class Dictionaries {
    /** By file name, or by the English packages in use; null for one that can't be used. */
    private readonly loaded = new Map<string, Dictionary | null>();
    private readonly bundledSpellers = new Map<string, Speller>();
    private readonly warned = new Set<string>();
    private added: string[] | undefined;

    constructor(private readonly folder: string, private readonly warn: (message: string) => void) {}

    /** The dictionary for a page's `lang` value, or null (after one warning per language) when there is none. */
    for(tag: string): Dictionary | null {
        const language = tag.split('-')[0]!;
        if (language === 'en') {
            const packages = ANY_ENGLISH.test(tag) ? ['dictionary-en', 'dictionary-en-gb'] : AMERICAN.test(tag) ? ['dictionary-en'] : ['dictionary-en-gb'];
            return this.once(packages.join(), () => dictionaryOf('en', packages.map((p) => this.bundled(p)), LETTERS, LATIN));
        }
        const name = this.fileFor(tag, language);
        if (!name) {
            this.warnOnce(language, `no ${language} dictionary: to check these pages, add ${join(this.folder, `${language}.aff`)} and ${join(this.folder, `${language}.dic`)}`);
            return null;
        }
        return this.once(name, () => {
            try {
                const files = readFiles(join(this.folder, `${name}.aff`), join(this.folder, `${name}.dic`));
                return dictionaryOf(language, [nspell({ aff: files.aff, dic: withoutCompoundParts(files.aff, files.dic) })], lettersOf(files.aff), scriptOf(files.dic));
            } catch (err) {
                this.warnOnce(language, `the ${language} dictionary ${join(this.folder, `${name}.aff`)} can't be used: ${err instanceof Error ? err.message : String(err)}`);
                return null;
            }
        });
    }

    private once(key: string, load: () => Dictionary | null): Dictionary | null {
        let dictionary = this.loaded.get(key);
        if (dictionary === undefined) this.loaded.set(key, (dictionary = load()));
        return dictionary;
    }

    private bundled(name: string): Speller {
        let speller = this.bundledSpellers.get(name);
        if (!speller) {
            const folder = dirname(createRequire(import.meta.url).resolve(name));
            this.bundledSpellers.set(name, (speller = nspell(readFiles(join(folder, 'index.aff'), join(folder, 'index.dic')))));
        }
        return speller;
    }

    /** The added files' name for a language tag: that region's, the language's own, or another region's. Only names in the folder are ever used. */
    private fileFor(tag: string, language: string): string | null {
        const names = (this.added ??= this.addedNames());
        const tagOf = (name: string) => name.toLowerCase().replaceAll('_', '-');
        return names.find((n) => tagOf(n) === tag) ?? names.find((n) => tagOf(n) === language) ?? names.find((n) => tagOf(n).startsWith(`${language}-`)) ?? null;
    }

    private addedNames(): string[] {
        try {
            return readdirSync(this.folder).filter((f) => f.endsWith('.dic')).map((f) => f.slice(0, -'.dic'.length)).sort();
        } catch {
            return [];
        }
    }

    private warnOnce(language: string, message: string): void {
        if (this.warned.has(language) || this.warned.size >= MAX_WARNINGS) return;
        this.warned.add(language);
        this.warn(`Spelling: ${message}`);
    }
}
