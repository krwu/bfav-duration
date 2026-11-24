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

  it('triggers on pushes to main', () => {
    const branches = pipeline.triggers?.push?.branches;
    expect(branches?.precise ?? branches?.include ?? []).toContain('main');
  });

  it('installs, tests, builds and deploys in one stage (shared node_modules)', () => {
    expect(pipeline.stages).toHaveLength(1);
    const commands: string[] = pipeline.stages[0].steps[0].commands;
    const joined = commands.join('\n');
    expect(joined).toContain('npm ci');
    expect(joined).toContain('npm test');
    expect(joined).toContain('npm run build');
    expect(joined).toContain('edgeone makers deploy');
    expect(joined).toContain('-e preview');
  });

  it('does not pass ./dist to deploy (that would drop cloud functions)', () => {
    const commands: string[] = pipeline.stages[0].steps[0].commands;
    expect(commands.join('\n')).not.toContain('./dist');
  });

  it('references the token indirectly and never embeds a literal secret', () => {
    expect(raw).toContain('${EDGEONE_API_TOKEN}');
    expect(raw).not.toMatch(/EDGEONE_API_TOKEN\s*=\s*[^\s$'"]{12,}/);
    expect(raw).not.toMatch(/[A-Za-z0-9_-]{32,}/);
  });
});
