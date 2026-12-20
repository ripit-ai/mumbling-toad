/** The link graph as GraphML, for Gephi, yEd, Cytoscape and the like. */
import fs from 'fs';
import { graphEdges, graphNodes } from '../storage/graph.js';
import type { Store } from '../storage/store.js';
import { escapeXml } from './reports.js';

const NODE_KEYS = {
  label: 'string', url: 'string', title: 'string', status: 'int', depth: 'int', indexable: 'boolean', inlinks: 'int', linkScore: 'double',
} as const;
/** `weight` is the name graph tools read an edge's weight from. */
const EDGE_KEYS = { type: 'string', weight: 'int', nofollow: 'boolean' } as const;

const keysXml = (target: 'node' | 'edge', keys: Record<string, string>) =>
  Object.entries(keys).map(([name, type]) => `  <key id="${target}-${name}" for="${target}" attr.name="${name}" attr.type="${type}"/>\n`).join('');

/** A `data` element per value; values that are unknown are left out. */
const dataXml = (target: 'node' | 'edge', values: Record<string, string | number | boolean | null>) =>
  Object.entries(values).map(([name, v]) => (v === null || v === '' ? '' : `<data key="${target}-${name}">${escapeXml(String(v))}</data>`)).join('');

const WRITE_EVERY = 1000;

export function writeGraphml(store: Store, sessionId: number, path: string): void {
  const site = new URL(store.sessions.get(sessionId)!.startUrl).origin;
  function* parts() {
    yield `<?xml version="1.0" encoding="UTF-8"?>\n<graphml xmlns="http://graphml.graphdrawing.org/xmlns">\n`;
    yield `${keysXml('node', NODE_KEYS)}${keysXml('edge', EDGE_KEYS)}  <graph id="links" edgedefault="directed">\n`;
    for (const n of graphNodes(store, sessionId)) {
      yield `    <node id="n${n.id}">${dataXml('node', {
        // The crawled site's own pages go by their path, which is what fits on a drawing.
        label: n.url.startsWith(`${site}/`) ? n.url.slice(site.length) : n.url,
        url: n.url, title: n.title, status: n.status, depth: n.depth !== null && n.depth < 0 ? null : n.depth,
        indexable: n.indexable === 1, inlinks: n.inlinks, linkScore: n.linkScore,
      })}</node>\n`;
    }
    for (const e of graphEdges(store, sessionId)) {
      yield `    <edge source="n${e.from}" target="n${e.to}">${dataXml('edge', { type: e.type, weight: e.count, nofollow: e.nofollow === 1 })}</edge>\n`;
    }
    yield '  </graph>\n</graphml>\n';
  }
  const fd = fs.openSync(path, 'w');
  try {
    let batch: string[] = [];
    for (const part of parts()) {
      if (batch.push(part) < WRITE_EVERY) continue;
      fs.writeSync(fd, batch.join(''));
      batch = [];
    }
    fs.writeSync(fd, batch.join(''));
  } finally {
    fs.closeSync(fd);
  }
}
