import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

// On Vercel's Node.js runtime a default-exported *function* receives (req, res).
// Our handlers take a web Request, so there they must export `{ fetch }`;
// otherwise every call dies with "req.headers.get is not a function".
const API_DIR = join(__dirname, '../../api');
const nodeEndpoints = readdirSync(API_DIR, { recursive: true, encoding: 'utf-8' })
  .filter((f) => f.endsWith('.ts') && !f.startsWith('_shared'))
  .filter((f) => /runtime:\s*'nodejs'/.test(readFileSync(join(API_DIR, f), 'utf-8')));

describe('Node.js runtime endpoints', () => {
  it('finds the endpoints that opt in to the Node.js runtime', () => {
    expect(nodeEndpoints.length).toBeGreaterThan(0);
  });

  it.each(nodeEndpoints)('%s answers a web Request', async (file) => {
    const mod = await import(join(API_DIR, file));
    expect(typeof mod.default.fetch).toBe('function');
    const res: Response = await mod.default.fetch(
      new Request('https://example.test/', { method: 'OPTIONS' }),
    );
    expect(res.status).toBe(204);
  });
});

// Vercel compiles these endpoints file by file to ES modules, and Node resolves
// './_shared/cors' only with its extension. Without it the function crashes on
// load. Neither tsc nor vitest notices.
describe('relative imports in api/', () => {
  it('declares the package as ES modules, which Vercel needs to load them', () => {
    const pkg = JSON.parse(readFileSync(join(API_DIR, '../package.json'), 'utf-8'));
    expect(pkg.type).toBe('module');
  });

  const files = readdirSync(API_DIR, { recursive: true, encoding: 'utf-8' }).filter((f) => f.endsWith('.ts'));

  it.each(files)('%s uses .js extensions', (file) => {
    const source = readFileSync(join(API_DIR, file), 'utf-8');
    const specifiers = [...source.matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map((m) => m[1]);
    expect(specifiers.filter((s) => !s.endsWith('.js'))).toEqual([]);
  });
});
