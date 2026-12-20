import { describe, expect, it } from "vitest";
import {
  APP_NAME,
  APP_VERSION,
  MIN_TERMINAL_WIDTH,
  COLUMN_DEFINITIONS,
} from "./constants.js";

describe("constants", () => {
  describe("Application Metadata", () => {
    it("should have correct APP_NAME", () => {
      expect(APP_NAME).toBe("MumblingToad SEO Crawler");
    });

    it("should have correct APP_VERSION", () => {
      expect(APP_VERSION).toBe("1.0.0");
    });

    it("should have correct MIN_TERMINAL_WIDTH", () => {
      expect(MIN_TERMINAL_WIDTH).toBe(100);
    });
  });

  describe("COLUMN_DEFINITIONS", () => {
    it("should have exactly 16 column definitions", () => {
      expect(COLUMN_DEFINITIONS).toHaveLength(16);
    });

    it("should have priorities from 1 to 16 with no gaps", () => {
      const priorities = COLUMN_DEFINITIONS.map((col) => col.priority);
      const sortedPriorities = [...priorities].sort((a, b) => a - b);
      expect(sortedPriorities).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
    });

    it("should have no duplicate priorities", () => {
      const priorities = COLUMN_DEFINITIONS.map((col) => col.priority);
      const uniquePriorities = new Set(priorities);
      expect(uniquePriorities.size).toBe(16);
    });

    it("should have unique column keys", () => {
      const keys = COLUMN_DEFINITIONS.map((col) => col.key);
      const uniqueKeys = new Set(keys);
      expect(uniqueKeys.size).toBe(16);
    });

    it("should show Redirect To at priority 5, after Indexable", () => {
      const col = COLUMN_DEFINITIONS.find((c) => c.key === "redirectUrl");
      expect(col).toEqual({ key: "redirectUrl", label: "Redirect To", minWidth: 20, priority: 5 });
      expect(COLUMN_DEFINITIONS.find((c) => c.key === "canonical")?.priority).toBe(6);
      expect(COLUMN_DEFINITIONS.find((c) => c.key === "crawlDepth")?.priority).toBe(12);
    });

    it("should show Inlinks at priority 13, Score at 14, Sitemap at 15 and HTML Size last, at 16", () => {
      const col = COLUMN_DEFINITIONS.find((c) => c.key === "inlinksCount");
      expect(col).toEqual({ key: "inlinksCount", label: "Inlinks", minWidth: 9, priority: 13 });
      expect(COLUMN_DEFINITIONS.at(-3)).toEqual({ key: "linkScore", label: "Score", minWidth: 8, priority: 14 });
      expect(COLUMN_DEFINITIONS.at(-2)).toEqual({ key: "inSitemap", label: "Sitemap", minWidth: 10, priority: 15 });
      expect(COLUMN_DEFINITIONS.at(-1)).toEqual({ key: "htmlBytes", label: "HTML Size", minWidth: 11, priority: 16 });
    });

    it("should have url as first priority column", () => {
      const priority1Column = COLUMN_DEFINITIONS.find(
        (col) => col.priority === 1,
      );
      expect(priority1Column).toBeDefined();
      expect(priority1Column?.key).toBe("url");
    });

    it("should have all required columns with expected structure", () => {
      const expectedKeys = [
        "url",
        "statusCode",
        "title",
        "isIndexable",
        "redirectUrl",
        "canonical",
        "responseTimeMs",
        "h1",
        "wordCount",
        "metaDescription",
        "contentType",
        "crawlDepth",
        "inlinksCount",
        "linkScore",
        "inSitemap",
        "htmlBytes",
      ];

      const actualKeys = COLUMN_DEFINITIONS.map((col) => col.key);
      expect(actualKeys.sort()).toEqual(expectedKeys.sort());

      for (const col of COLUMN_DEFINITIONS) {
        expect(col).toHaveProperty("key");
        expect(col).toHaveProperty("label");
        expect(col).toHaveProperty("minWidth");
        expect(col).toHaveProperty("priority");
        expect(typeof col.key).toBe("string");
        expect(typeof col.label).toBe("string");
        expect(typeof col.minWidth).toBe("number");
        expect(typeof col.priority).toBe("number");
        expect(col.minWidth).toBeGreaterThan(0);
      }
    });
  });
});
