import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { compareVersions, readUpdateStatus, writeUpdateRequest } from './updates';

describe('updates', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'cd-updates-'));
    mkdirSync(join(dir, 'state'));
    mkdirSync(join(dir, 'request'));
    process.env.CANDLEDESK_UPDATES_DIR = dir;
  });

  afterAll(() => {
    delete process.env.CANDLEDESK_UPDATES_DIR;
  });

  it('compares versions by number, not text', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.3.0')).toBeLessThan(0);
  });

  it('is idle with nothing written', async () => {
    expect((await readUpdateStatus()).state).toBe('idle');
  });

  it('reports a written request as queued', async () => {
    await writeUpdateRequest('candledesk-v0.3.0');
    expect(readFileSync(join(dir, 'request', 'update'), 'utf8')).toBe('candledesk-v0.3.0\n');
    const s = await readUpdateStatus();
    expect(s.state).toBe('queued');
    expect(s.target).toBe('candledesk-v0.3.0');
  });

  it('hides the previous update log while a request waits', async () => {
    writeFileSync(join(dir, 'state', 'status.json'), JSON.stringify({ state: 'success', target: 'candledesk-v0.3.0' }));
    writeFileSync(join(dir, 'state', 'update.log'), '==> Updated to candledesk-v0.3.0.\n');
    await writeUpdateRequest('candledesk-v0.4.1');
    const s = await readUpdateStatus();
    expect(s.state).toBe('queued');
    expect(s.log).toEqual([]);
  });

  it('reads the status and the log without terminal colours', async () => {
    writeFileSync(join(dir, 'state', 'status.json'), JSON.stringify({ state: 'running', step: 'build', target: 'candledesk-v0.3.0' }));
    writeFileSync(join(dir, 'state', 'update.log'), '\u001b[1;36m==>\u001b[0m Building\n\nDone\n');
    const s = await readUpdateStatus();
    expect(s.state).toBe('running');
    expect(s.step).toBe('build');
    expect(s.log).toEqual(['==> Building', 'Done']);
  });

  it('keeps running when a new request arrives mid-update', async () => {
    writeFileSync(join(dir, 'state', 'status.json'), JSON.stringify({ state: 'running', step: 'migrate' }));
    await writeUpdateRequest('candledesk-v0.4.0');
    expect((await readUpdateStatus()).state).toBe('running');
  });
});
