/** Every audit threshold, in one place so a config file can expose them later. */
export const THRESHOLDS = {
    titleMaxChars: 60,
    titleMinChars: 30,
    titleMaxPx: 561,
    titleMinPx: 200,
    titleFontPx: 20,
    descriptionMaxChars: 155,
    descriptionMinChars: 70,
    descriptionMaxPx: 985,
    descriptionFontPx: 14,
    h1MaxChars: 70,
    h2MaxChars: 70,
    urlMaxChars: 115,
    maxCrawlDepth: 5,
    linkScoreDamping: 0.85,
    linkScoreIterations: 20,
} as const;
