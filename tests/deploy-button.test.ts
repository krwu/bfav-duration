import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');

describe('README documentation contract', () => {
  it('starts with project overview and features before deployment steps', () => {
    const featuresIndex = readme.indexOf('## 功能');
    const deployIndex = readme.indexOf('## 手动部署');
    expect(featuresIndex).toBeGreaterThan(-1);
    expect(deployIndex).toBeGreaterThan(featuresIndex);
  });

  it('does not include any one-click deploy button', () => {
    expect(readme).not.toContain('一键部署');
    expect(readme).not.toContain('cdnstatic.tencentcs.com/edgeone/pages/deploy.svg');
    expect(readme).not.toContain('console.cloud.tencent.com/edgeone/makers/new');
  });

  it('states the real repository address without placeholders', () => {
    expect(readme).toContain('https://gitee.com/krwu/bfav-duration');
    expect(readme).toContain('https://gitee.com/krwu/bfav-duration.git');
    expect(readme).not.toContain('YOUR_GITEE_USERNAME');
    expect(readme).not.toContain('YOUR_GITHUB_USERNAME');
  });

  it('documents manual deployment steps for EdgeOne Makers', () => {
    expect(readme).toContain('EdgeOne Makers');
    expect(readme).toContain('edgeone.json');
    expect(readme).toContain('npm install');
    expect(readme).toContain('npm run build');
    expect(readme).toContain('dist');
  });

  it('documents manual deployment steps for Alibaba Cloud ESA Functions and Pages', () => {
    expect(readme).toContain('函数和 Pages');
    expect(readme).toContain('esa.jsonc');
    expect(readme).toContain('./esa/index.js');
  });

  it('documents manual deployment steps for Cloudflare Workers', () => {
    expect(readme).toContain('Cloudflare Workers');
    expect(readme).toContain('wrangler.jsonc');
    expect(readme).toContain('./cloudflare/index.js');
    expect(readme).toContain('npx wrangler deploy');
  });

  it('declares the MIT license and links to LICENSE', () => {
    expect(readme).toContain('MIT');
    expect(readme).toContain('LICENSE');
  });
});
