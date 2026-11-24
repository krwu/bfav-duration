import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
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

  it('esa.jsonc hosts dist as an SPA and points at the Node 24 entry', () => {
    const cfg = readJson('esa.jsonc');
    expect(cfg.name).toBe('fav-duration');
    expect(cfg.installCommand).toBe('npm install');
    expect(cfg.buildCommand).toBe('npm run build');
    expect(cfg.entry).toBe('./esa/index.js');
    const assets = cfg.assets as { directory?: string; notFoundStrategy?: string };
    expect(assets.directory).toBe('./dist');
    expect(assets.notFoundStrategy).toBe('singlePageApplication');
    expect(cfg.rewrites).toBeUndefined();
  });

  it('ESA entry exports fetch and only routes the short APIs', () => {
    const source = read('esa/index.js');
    expect(source).toContain('export default');
    expect(source).toContain('async fetch');
    expect(source).toContain("path === '/api/folders'");
    expect(source).toContain("path === '/api/media-page'");
    expect(source).toContain("path === '/api/part-duration'");
    expect(source).not.toContain('/api/summary');
    expect(source).toContain('localSessionOnly: true');
    expect(source).toContain('retries: 0');
    expect(source).toContain('timeoutMs: 8000');
  });

  it('cloud function maxDuration covers the orchestrator deadline', async () => {
    const cfg = readJson('edgeone.json');
    // `cloudFunctions.nodejs.maxDuration` is deprecated by CLI 1.7.2;
    // the top-level field is the current form.
    const cloudFunctions = cfg.cloudFunctions as { maxDuration?: number };
    const maxDurationMs = (cloudFunctions.maxDuration ?? 0) * 1000;
    // Platform default is only 30s — a large folder would be killed mid-run.
    expect(cloudFunctions.maxDuration).toBe(120);
    const { SERVICE_LIMITS } = await import('../server/summary-service.js');
    expect(SERVICE_LIMITS.deadlineMs).toBeLessThan(maxDurationMs);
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

  it('folders.js, summary.js, media-page.js and part-duration.js export onRequestGet', () => {
    for (const name of ['folders.js', 'summary.js', 'media-page.js', 'part-duration.js']) {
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
