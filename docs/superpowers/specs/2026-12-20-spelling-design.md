# F40: spelling

Roadmap item F40. Decisions were made by the implementer under the standing instruction "use your best judgement"; the ones worth checking are marked **Call**.

## Why

Content teams want the typos on a site in one list. The risk is noise: brand names, jargon and code drown the real mistakes, and then nobody reads the list. Every decision below favours fewer false alarms over catching everything.

## Goals

- With one option on, each page's possible spelling mistakes, with the likely correction.
- One CSV of words across the site, to work through and to build the ignore list from.
- An ignore list that travels with the site's settings file.

Not goals: grammar, style, editing text, checking during typing.

**Call: no grammar.** It needs LanguageTool: a Java server to run, or a public service the site's text would be sent to. Rules light enough to bundle find little. The roadmap marks this part as left out.

## Approaches

1. **`nspell` with the English Hunspell dictionaries (chosen).** Pure JavaScript, MIT; loads in 0.1 s, 200,000 lookups take 0.05 s. Its own suggestions take up to 0.2 s per word, so ours are made by trying every one-letter edit.
2. Hunspell compiled to WebAssembly. Handles more languages, but 1–19 MB and copyleft licences or long unmaintained.
3. `cspell-lib`. Made for code; many dependencies and its own configuration.

## Behaviour

**Options**, in a new **Content** section: `spelling` (*Check spelling*, off) and `spellingIgnore` (*Ignored words*, a list). An ignored entry with several words ignores each of them. Case doesn't matter.

**Text checked:** title, meta description and the body, without `nav`, `footer`, `code`, `pre`, `kbd`, `samp`, `script`, `style`, `noscript`, `template`, `svg`, `textarea`, `select`, `address`, `aria-hidden="true"`, `translate="no"` / `.notranslate`, and parts whose `lang` is another language than the page's. Only pages that load with a 2xx status.

**Words:** letters, with inner apostrophes; hyphenated words are checked part by part. Skipped: shorter than 3 letters or longer than 40, next to a digit, underscore, `@`, or inside an address or file name; ALL CAPS; mixed case (`iPhone`); and capitalised words inside a sentence, which are mostly names. A capitalised word that starts a sentence or a block is checked when a lowercase word follows (`Recieve our mail`, not `Zofia Kowalski`), unless the page also has it capitalised inside a sentence. A full stop after a title (`Dr.`) or an initial doesn't end a sentence. Words in another script than the dictionary's are skipped. German capitalises all nouns, so there they are checked.

**Language**, from `<html lang>`: `en-US` uses the American dictionary; `en`, `en-CA` and pages without a language accept American and British spellings; other English uses the British. Any other language needs its Hunspell files (`de.aff` and `de.dic`, or `de_AT`) in `dictionaries` in the program's data folder, the same for every database. Without them the page isn't checked, and the log says so once per language.

**A page in another language than it says**: with 20 or more different words and over 40% of them unknown, the page is taken to be in another language and reports nothing. The page detail says so.

**Common web words** the dictionaries lack (`ecommerce`, `signup`, `dropdown`, …) are accepted.

**Results:** per page, up to 50 different words with how often each occurs and one suggestion, in `spelling_json` (migration 14).
- Issue `content-spelling`, *Possible spelling mistakes*: a low-priority **warning**, so it never fails `--fail-on`.
- Page detail: `recieve → receive (2×)`.
- Export `spelling`, `-spelling.csv`: one row per word: `word`, `suggestion`, `pages`, `occurrences`, `language`, `example_url`; the words on most pages first, as these are names for the ignore list or template typos.
- Comparisons leave the issue out when either crawl didn't check spelling.

## Left to the builder

The word list, wording, exact tokenising.
