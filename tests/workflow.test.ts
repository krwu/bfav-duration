import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import YAML from 'yaml';

const ROOT = process.cwd();
const raw = readFileSync(join(ROOT, '.workflow/edgeone-preview.yml'), 'utf8');
const pipeline = YAML.parse(raw) as Record<string, any>;

describe('Gitee Go workflow — .workflow/edgeone-preview.yml', () => {
  it('parses as valid YAML with the required Gitee Go top-level fields', () => {
    expect(pipeline.version).toBe('1.0');
    expect(pipeline.name).toBeTruthy();
    expect(pipeline.displayName).toBeTruthy();
    expect(Array.isArray(pipeline.stages)).toBe(true);
    expect(pipeline.stages.length).toBeGreaterThan(0);
  });

  it('does not use GitHub Actions syntax (the original syntax error)', () => {
    expect(pipeline).not.toHaveProperty('jobs');
    expect(pipeline).not.toHaveProperty('on');
    expect(raw).not.toContain('runs-on');
    expect(raw).not.toContain('uses:');
    expect(raw).not.toContain('${{ secrets.');
  });

  it('every stage has steps backed by a Gitee Go plugin with commands', () => {
    for (const stage of pipeline.stages) {
      expect(stage.name, 'stage needs a machine-readable name').toBeTruthy();
      expect(stage.displayName).toBeTruthy();
      expect(Array.isArray(stage.steps) && stage.steps.length > 0).toBe(true);
      for (const step of stage.steps) {
        expect(step.step, 'step must reference a plugin').toBeTruthy();
        expect(step.name).toBeTruthy();
        expect(Array.isArray(step.commands), `${step.name} must have commands`).toBe(true);
      }
    }
  });

  it('triggers on pushes to main only', () => {
    const branches = pipeline.triggers?.push?.branches;
    const targets = [...(branches?.precise ?? []), ...(branches?.include ?? [])];
    expect(targets).toContain('main');
    expect(targets).not.toContain('release');
  });

  it('installs and tests in the CI step', () => {
    const ci = pipeline.stages[0].steps.find((s: any) => s.name === 'ci');
    expect(ci).toBeTruthy();
    const joined = ci.commands.join('\n');
    expect(joined).toContain('npm ci');
    expect(joined).toContain('npm test');
    // CI step must not build/deploy — webhook does not need artifacts.
    expect(joined).not.toContain('npm run build');
    expect(joined).not.toContain('edgeone');
  });

  it('calls the preview deploy webhook in a separate step', () => {
    const steps = pipeline.stages[0].steps;
    expect(steps).toHaveLength(2);
    const deploy = steps[1];
    expect(deploy.name).toBe('trigger_preview_deploy');
    // Must use a real Gitee Go plugin; build@shell/shell@agent (needs a host group)
    // are not suitable here — build@nodejs provides curl in its base image.
    expect(deploy.step).toBe('build@nodejs');
    const joined = deploy.commands.join('\n');
    expect(joined).toContain('curl');
    expect(joined).toContain('-X POST');
    expect(joined).toContain('${EDGEONE_WEBHOOK_URL}');
    // No npm/build dependency in the deploy step.
    expect(joined).not.toContain('npm');
    expect(joined).not.toContain('node_modules');
  });

  it('pins a Node version that actually exists in the Gitee Go catalog', () => {
    const ci = pipeline.stages[0].steps.find((s: any) => s.name === 'ci');
    expect(Object.prototype.hasOwnProperty.call(ci, 'nodeVersion')).toBe(true);
    expect(ci.nodeVersion).not.toBe('24.18.0');
    expect(['24.5.0', '24.13.0', '24.22.1']).toContain(String(ci.nodeVersion));
  });

  it('sets an npm cache path Gitee Go recognises (default /.npm is ignored)', () => {
    const ci = pipeline.stages[0].steps.find((s: any) => s.name === 'ci');
    const cacheCommand = (ci.commands as string[]).find((c) => c.includes('npm config set cache'));
    expect(cacheCommand).toBeTruthy();
    expect(cacheCommand).toMatch(/~\/\.npm|\/root\/workspace\/\.npm|workspace\//);
    expect(cacheCommand).not.toContain('/.npm"');
  });

  it('declares the webhook URL via ref_variable (Gitee Go variable injection)', () => {
    expect(pipeline.ref_variable).toContain('EDGEONE_WEBHOOK_URL');
  });

  it('never embeds a literal webhook token or echoes the secret', () => {
    expect(raw).toContain('${EDGEONE_WEBHOOK_URL}');
    expect(raw).not.toMatch(/pages-api\.cloud\.tencent\.com\/v1\/webhook\/[A-Za-z0-9]/);
    expect(raw).not.toMatch(/EDGEONE_WEBHOOK_URL\s*=\s*[^\s$'"]{12,}/);
    expect(raw).not.toMatch(/echo[^\n]*\$\{?EDGEONE_WEBHOOK_URL/);
    expect(raw).not.toMatch(/[A-Za-z0-9_-]{32,}/);
  });

  it('no longer uses the CLI token or direct-upload deploy', () => {
    expect(pipeline.ref_variable).not.toContain('EDGEONE_API_TOKEN');
    expect(raw).not.toContain('edgeone makers deploy');
    expect(raw).not.toContain('EDGEONE_API_TOKEN');
  });
});
