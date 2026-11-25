import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
const edgeone = JSON.parse(readFileSync(join(ROOT, 'edgeone.json'), 'utf8')) as Record<string, unknown>;

/** Extract the deploy-button target URL from the README Markdown. */
function deployButtonUrl(): URL {
  const match = readme.match(
    /\[!\[使用 EdgeOne Makers 部署\]\([^)]+\)\]\((https:\/\/[^)\s]+)\)/,
  );
  expect(match, 'README must contain a rendered one-click deploy button').not.toBeNull();
  return new URL(match![1]);
}

describe('one-click deploy button (Gitee-hosted repository)', () => {
  it('uses the official EdgeOne Makers deploy badge', () => {
    expect(readme).toContain(
      '[![使用 EdgeOne Makers 部署](https://cdnstatic.tencentcs.com/edgeone/pages/deploy.svg)]',
    );
  });

  it('points at the China Makers console, which supports Gitee authorization', () => {
    const url = deployButtonUrl();
    expect(`${url.origin}${url.pathname}`).toBe(
      'https://console.cloud.tencent.com/edgeone/makers/new',
    );
  });

  it('carries the URL-encoded real Gitee repository URL (not GitHub, no placeholder)', () => {
    const raw = deployButtonUrl().searchParams.get('repository-url');
    expect(raw).toBeTruthy();
    expect(raw).toMatch(/^https:\/\/gitee\.com\/krwu\/bfav-duration$/);
    expect(raw).not.toContain('github.com');
    expect(raw).not.toContain('YOUR_GITEE_USERNAME');
  });

  it('pre-fills build config that matches edgeone.json', () => {
    const params = deployButtonUrl().searchParams;
    expect(params.get('install-command')).toBe('npm install');
    expect(params.get('build-command')).toBe('npm run build');
    expect(params.get('output-directory')).toBe('dist');
    expect(edgeone.buildCommand).toBe(params.get('build-command'));
    expect(edgeone.outputDirectory).toBe(params.get('output-directory'));
    expect(edgeone.installCommand).toBe(params.get('install-command'));
  });

  it('pre-fills a project name the clicker can still change', () => {
    expect(deployButtonUrl().searchParams.get('project-name')).toBe('fav-duration');
  });

  it('explains that deployment needs no secrets or env vars', () => {
    expect(readme).toContain('零配置');
    expect(readme).toContain('不需要任何 Token');
  });

  it('states the real repository address, including the .git clone URL', () => {
    expect(readme).toContain('https://gitee.com/krwu/bfav-duration.git');
    expect(readme).toContain('https://gitee.com/krwu/bfav-duration');
    expect(readme).not.toContain('YOUR_GITEE_USERNAME');
    expect(readme).not.toContain('YOUR_GITHUB_USERNAME');
  });

  it('documents the international endpoint as a fallback', () => {
    expect(readme).toContain('https://edgeone.ai/pages/new');
  });

  it('discloses that the official deploy-button docs use GitHub as the example', () => {
    expect(readme).toContain('GitHub');
    expect(readme).toContain('Gitee');
  });

  it('provides a manual Gitee import fallback with the exact build settings', () => {
    expect(readme).toContain('手动导入');
    expect(readme).toContain('npm install');
    expect(readme).toContain('npm run build');
    expect(readme).toContain('dist');
  });

  it('documents Alibaba Cloud ESA Functions and Pages import', () => {
    expect(readme).toContain('函数和 Pages');
    expect(readme).toContain('esa.jsonc');
    expect(readme).toContain('./esa/index.js');
  });

  it('documents Cloudflare Workers deployment without platform-specific npm packages', () => {
    expect(readme).toContain('Cloudflare Workers');
    expect(readme).toContain('wrangler.jsonc');
    expect(readme).toContain('./cloudflare/index.js');
    expect(readme).toContain('npx wrangler deploy');
    expect(readme).toContain('Workers Builds');
  });

  it('documents the visit ticket and run-based rate limit', () => {
    expect(readme).toContain('/api/ticket');
    expect(readme).toContain('fav_ticket');
    expect(readme).toContain('10 分钟内最多 5 次');
    expect(readme).toContain('RATE_LIMIT_SECRET');
  });

  it('no longer mentions the removed /api/summary as a live endpoint', () => {
    expect(readme).toContain('/api/summary` 已移除');
  });

  it('declares the MIT license and links to LICENSE', () => {
    expect(readme).toContain('MIT');
    expect(readme).toContain('LICENSE');
  });
});
