import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { RedirectChain } from '../analysis/redirect-chains.js';
import { tmpDir } from '../storage/test-helpers.js';
import { renderIssuesMarkdown, writeBrokenLinksCsv, writeIssuesCsv, writeRedirectsCsv } from './reports.js';

const lines = (path: string) => readFileSync(path, 'utf8').trimEnd().split('\n');

describe('writeIssuesCsv', () => {
  it('writes the header, one row per issue with its registry fields, and neutralizes formulas', () => {
    const path = join(tmpDir(), 'issues.csv');
    writeIssuesCsv([
      { issueId: 'response-4xx', url: 'https://e.com/x', detail: '404' },
      { issueId: 'title-missing', url: 'https://e.com/y', detail: '=cmd()' },
      { issueId: 'no-such-issue', url: 'https://e.com/z', detail: null },
    ], path);
    expect(lines(path)).toEqual([
      'issue_id,type,priority,category,issue,url,detail',
      'response-4xx,issue,high,response,4xx client error,https://e.com/x,404',
      "title-missing,issue,high,titles,Title missing,https://e.com/y,'=cmd()",
      'no-such-issue,,,,,https://e.com/z,',
    ]);
  });

  it('writes only the header for no rows', () => {
    const path = join(tmpDir(), 'issues.csv');
    writeIssuesCsv([], path);
    expect(lines(path)).toEqual(['issue_id,type,priority,category,issue,url,detail']);
  });
});

describe('writeBrokenLinksCsv', () => {
  it('writes source, target, anchor and status', () => {
    const path = join(tmpDir(), 'broken.csv');
    writeBrokenLinksCsv([{ source: 'https://e.com/a', target: 'https://e.com/gone', anchor: 'Gone', status: 404 }], path);
    expect(lines(path)).toEqual(['source,target,anchor,status', 'https://e.com/a,https://e.com/gone,Gone,404']);
  });
});

describe('writeRedirectsCsv', () => {
  const chain = (over: Partial<RedirectChain>): RedirectChain => ({
    startUrl: 'https://e.com/a', finalUrl: 'https://e.com/c', hops: 1, hopUrls: [], finalStatusCode: 200,
    isLoop: false, hasTemporary: false, ...over,
  });

  it('writes a loop with an empty final and a 2-hop temporary chain', () => {
    const path = join(tmpDir(), 'redirects.csv');
    writeRedirectsCsv([
      chain({ startUrl: 'https://e.com/p', finalUrl: null, finalStatusCode: null, hops: 2, isLoop: true }),
      chain({ hops: 2, hasTemporary: true }),
    ], path);
    expect(lines(path)).toEqual([
      'start,hops,final,final_status,loop,temporary',
      'https://e.com/p,2,,,yes,no',
      'https://e.com/a,2,https://e.com/c,200,no,yes',
    ]);
  });
});

describe('renderIssuesMarkdown', () => {
  const meta = { startUrl: 'https://e.com/', sessionId: 7 };

  it('groups issues by category in IssueCategory order, with a table and a bullet per issue', () => {
    const md = renderIssuesMarkdown(new Map([['title-missing', 3], ['response-4xx', 1]]), meta);
    expect(md.startsWith('# Issues summary: https://e.com/\n')).toBe(true);
    expect(md).toContain('Session 7.');
    expect(md.indexOf('## Response codes')).toBeGreaterThan(-1);
    expect(md.indexOf('## Response codes')).toBeLessThan(md.indexOf('## Page titles'));
    expect(md).toContain('| Issue | Type | Priority | URLs |');
    expect(md).toContain('| 4xx client error | issue | high | 1 |');
    expect(md).toContain('| Title missing | issue | high | 3 |');
    expect(md).toContain('- **Title missing**:');
    // Descriptions stay plain text: their markup characters are escaped.
    expect(md).toContain('- **Title missing**: The page has no \\<title\\>, or an empty one.');
    expect(md).not.toContain('## Links');
  });

  it('sorts a category table by compareIssues', () => {
    const md = renderIssuesMarkdown(new Map([['response-5xx', 1], ['response-4xx', 2]]), meta);
    expect(md.indexOf('| 4xx client error')).toBeLessThan(md.indexOf('| 5xx server error'));
  });

  it('renders "No issues found." for an empty map', () => {
    const md = renderIssuesMarkdown(new Map(), meta);
    expect(md).toContain('No issues found.');
    expect(md).not.toContain('##');
  });

  it('escapes | and newlines and neutralizes markup in crawled text', () => {
    const md = renderIssuesMarkdown(new Map(), { startUrl: 'https://e.com/?a=|b\n# <script>x</script> [l](j:s)', sessionId: 1 });
    const [heading, ...rest] = md.split('\n');
    expect(heading).toBe('# Issues summary: https://e.com/?a=\\|b \\# \\<script\\>x\\</script\\> \\[l\\](j:s)');
    expect(rest.join('\n')).not.toContain('<script>');
  });

  it('ignores ids missing from the registry', () => {
    expect(renderIssuesMarkdown(new Map([['no-such-issue', 4]]), meta)).toContain('No issues found.');
  });
});
