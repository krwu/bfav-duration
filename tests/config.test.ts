import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const readJson = (p: string) => JSON.parse(read(p)) as Record<string, unknown>;

describe('Phase 0 — scaffolding contract', () => {
  it('package.json is ESM and declares the required scripts', () => {
    const pkg = readJson('package.json');
    expect(pkg.type).toBe('module');
    expect(JSON.stringify(pkg.scripts)).toContain('vitest run');
    const scripts = pkg.scripts as Record<string, string>;
    expect(scripts.dev).toContain('vite');
    expect(scripts.build).toContain('vite build');
    expect(scripts.test).toBe('vitest run');
  });

  it('edgeone.json builds to dist and does not shadow /api/* with rewrites', () => {
    const cfg = readJson('edgeone.json');
    expect(cfg.buildCommand).toContain('npm run build');
    expect(cfg.outputDirectory).toBe('dist');
    expect(cfg.devCommand).toBe('npm run dev');
    // A catch-all rewrite would turn /api/folders into index.html.
    expect(cfg.rewrites).toBeUndefined();
  });

  it('vite.config.ts honours the EdgeOne preview asset prefix', () => {
    expect(read('vite.config.ts')).toContain('EDGEONE_PREVIEW_ASSET_PREFIX');
  });

  it('vite.config.ts serves /api/* from the real handlers in dev and preview', () => {
    const source = read('vite.config.ts');
    expect(source).toContain('apiDevPlugin');
    // The dev middleware must be installed for both `vite` and `vite preview`,
    // otherwise the SPA fallback answers /api/* with index.html.
    expect(read('dev/vite-api-plugin.ts')).toContain('configureServer');
    expect(read('dev/vite-api-plugin.ts')).toContain('configurePreviewServer');
  });

  it('.gitignore excludes build output and deployment credentials', () => {
    const ignore = read('.gitignore');
    for (const entry of ['node_modules/', 'dist/', '.edgeone/', 'coverage/', '.env']) {
      expect(ignore).toContain(entry);
    }
  });

  it('AGENTS.md pins the offline TDD rules for this repo', () => {
    const text = read('AGENTS.md');
    expect(text).toContain('npm test');
    expect(text).toContain('Mock');
    expect(text).toContain('离线');
    expect(text).toContain('Conventional Commits');
  });
});

describe('open-source metadata', () => {
  it('package.json declares the MIT license', () => {
    expect(readJson('package.json').license).toBe('MIT');
  });

  it('ships an MIT LICENSE with the current year and repository owner', () => {
    const license = read('LICENSE');
    expect(license).toContain('MIT License');
    expect(license).toContain('Copyright (c) 2026 krwu');
    expect(license).toContain('Permission is hereby granted, free of charge');
    expect(license).toContain('THE SOFTWARE IS PROVIDED "AS IS"');
  });
});

describe('Git-based one-click deploy configuration', () => {
  it('edgeone.json declares install command and a pinned Node build version', () => {
    const cfg = readJson('edgeone.json');
    expect(cfg.installCommand).toBe('npm install');
    expect(cfg.nodeVersion).toBe('24.18.0');
  });

  it('pins Node.js 24.18.0 for both EdgeOne and ESA', () => {
    const pkg = readJson('package.json');
    const engines = pkg.engines as { node?: string };
    const edgeone = readJson('edgeone.json');
    expect(engines.node).toBe('24.18.0');
    expect(edgeone.nodeVersion).toBe(engines.node);
  });

  it('esa.jsonc hosts dist as an SPA, points at the Node 24 entry, and routes /api/* to the function first', () => {
    const cfg = readJson('esa.jsonc');
    expect(cfg.name).toBe('fav-duration');
    expect(cfg.installCommand).toBe('npm install');
    expect(cfg.buildCommand).toBe('npm run build');
    expect(cfg.entry).toBe('./esa/index.js');
    const assets = cfg.assets as { directory?: string; notFoundStrategy?: string };
    expect(assets.directory).toBe('./dist');
    expect(assets.notFoundStrategy).toBe('singlePageApplication');
    expect(cfg.edgeFunctionFirst).toEqual(['/api/*']);
    expect(cfg.rewrites).toBeUndefined();
  });

  it('ESA entry exports fetch and only routes the short APIs', () => {
    const source = read('esa/index.js');
    expect(source).toContain('export default');
    expect(source).toContain('async fetch');
    expect(source).toContain("path === '/api/speed'");
    expect(source).toContain("path === '/api/folders'");
    expect(source).toContain("path === '/api/media-page'");
    expect(source).toContain("path === '/api/part-duration'");
    expect(source).not.toContain('/api/summary');
    expect(source).not.toContain('localSessionOnly: true');
    expect(source).toContain('resolveKvRiskBreaker');
    expect(source).toContain('retries: 0');
    expect(source).toContain('timeoutMs: 8000');
  });

  it('cloudflare/index.js exports fetch(request, env, …), routes the short APIs and never serves /api/* from assets', () => {
    const source = read('cloudflare/index.js');
    expect(source).toContain('export default');
    expect(source).toContain('async fetch(request, env');
    for (const route of ['/api/speed', '/api/ticket', '/api/folders', '/api/media-page', '/api/part-duration']) {
      expect(source).toContain(`path === '${route}'`);
    }
    expect(source).not.toContain('/api/summary');
    expect(source).toContain('env.ASSETS.fetch');
    expect(source).not.toContain('localSessionOnly: true');
    expect(source).toContain('defaultRiskBreaker');
    expect(source).not.toContain('createCacheApiBreakerStore');
    expect(source).not.toContain('caches.default');
  });

  it('wrangler.jsonc serves dist as an SPA and runs the Worker first for /api/*', () => {
    const cfg = readJson('wrangler.jsonc');
    expect(cfg.name).toBe('bfav-duration');
    expect(cfg.main).toBe('./cloudflare/index.js');
    expect(cfg.compatibility_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(cfg.compatibility_flags).toBeUndefined();
    expect(cfg.previews).toEqual({});
    const assets = cfg.assets as {
      directory?: string;
      binding?: string;
      not_found_handling?: string;
      run_worker_first?: string[];
    };
    expect(assets.directory).toBe('./dist');
    expect(assets.binding).toBe('ASSETS');
    expect(assets.not_found_handling).toBe('single-page-application');
    expect(assets.run_worker_first).toContain('/api/*');
  });

  it('keeps the project a plain npm project: no platform-specific dependencies', () => {
    const pkg = readJson('package.json') as Record<string, Record<string, string> | undefined>;
    const names = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})];
    for (const forbidden of ['wrangler', 'edgeone', 'esa-cli', '@cloudflare/workers-types']) {
      expect(names).not.toContain(forbidden);
    }
  });

  it('shared/ and server/ stay runtime-neutral (no node:* imports, no require)', () => {
    for (const dir of ['shared', 'server']) {
      for (const name of readdirSync(join(ROOT, dir))) {
        const source = read(`${dir}/${name}`);
        expect(source, `${dir}/${name}`).not.toMatch(/from\s+['"]node:/);
        expect(source, `${dir}/${name}`).not.toMatch(/require\(/);
      }
    }
  });

  it('tsconfig type-checks the Cloudflare entry and .gitignore skips .wrangler/', () => {
    expect((readJson('tsconfig.json').include as string[]).includes('cloudflare')).toBe(true);
    expect(read('.gitignore')).toContain('.wrangler/');
  });

  it('cloud function maxDuration is unchanged', () => {
    const cfg = readJson('edgeone.json');
    // `cloudFunctions.nodejs.maxDuration` is deprecated by CLI 1.7.2;
    // the top-level field is the current form.
    const cloudFunctions = cfg.cloudFunctions as { maxDuration?: number };
    expect(cloudFunctions.maxDuration).toBe(120);
  });
});

describe('Phase 5 — Cloud Function file-structure contract', () => {
  const dir = join(ROOT, 'cloud-functions/api');

  it('every file under cloud-functions/api carries a .js extension', () => {
    const files = readdirSync(dir).filter((name) => !name.startsWith('.'));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      expect(name.endsWith('.js'), `${name} must have a .js extension`).toBe(true);
    }
  });

  it('the removed /api/summary function stays removed', () => {
    expect(readdirSync(dir)).not.toContain('summary.js');
    expect(existsSync(join(ROOT, 'server/summary-service.js'))).toBe(false);
  });

  it('folders.js, media-page.js, part-duration.js, speed.js and ticket.js export onRequestGet', () => {
    for (const name of ['folders.js', 'media-page.js', 'part-duration.js', 'speed.js', 'ticket.js']) {
      const source = read(`cloud-functions/api/${name}`);
      expect(source).toContain('export async function onRequestGet');
      expect(source).toContain('handle');
    }
  });

  it('cloud functions are Node Cloud Functions, not Edge Functions', () => {
    // Response.json() is available in Node.js Cloud Functions but NOT in the
    // V8 Edge runtime; asserting its use guards against an accidental migration.
    expect(read('server/handlers.js')).toContain('Response.json');
  });
});
