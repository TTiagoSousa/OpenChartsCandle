import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { changelogSections, getReleases, parseReleasesAtom, resetReleasesCache } from './updates';

const ATOM = `<?xml version="1.0"?><feed>
  <entry>
    <id>tag:github.com,2008:Repository/1/candledesk-v0.6.0</id>
    <updated>2026-12-20T02:49:15Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/candledesk-v0.6.0"/>
    <title>CandleDesk 0.6.0</title>
    <content type="html">&lt;p&gt;x&lt;/p&gt;</content>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/candledesk-latest</id>
    <updated>2026-12-20T02:49:00Z</updated>
    <title>CandleDesk (latest)</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/candledesk-v0.5.5</id>
    <updated>2026-12-20T02:30:00Z</updated>
    <title>candledesk-v0.5.5</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/v1.1.0</id>
    <updated>2026-12-01T00:00:00Z</updated>
    <title>OpenChartsCandle 1.1.0</title>
  </entry>
  <entry>
    <id>tag:github.com,2008:Repository/1/candledesk-v0.5.1</id>
    <updated>2026-12-20T02:20:00Z</updated>
    <link rel="alternate" type="text/html" href="https://github.com/o/r/releases/tag/candledesk-v0.5.1"/>
    <title>CandleDesk 0.5.1</title>
  </entry>
</feed>`;

const CHANGELOG = `# Changelog

Intro.

## 0.6.0

### Indicadores
- Favoritos.

## 0.5.1

- Futuros.
`;

const text = (body: string, status = 200) => new Response(body, { status });

/** Um fetch falso: a API do GitHub responde `api`, o feed e o CHANGELOG respondem o que é dado. */
function fakeFetch(api: () => Response, feed = () => text(ATOM), changelog = () => text(CHANGELOG), calls: string[] = []): typeof fetch {
  return (async (url: string) => {
    calls.push(url);
    if (url.startsWith('https://api.github.com/')) return api();
    if (url.endsWith('releases.atom')) return feed();
    if (url.includes('raw.githubusercontent.com')) return changelog();
    return text('', 404);
  }) as typeof fetch;
}

describe('releases', () => {
  beforeEach(() => {
    process.env.CANDLEDESK_CACHE_DIR = mkdtempSync(join(tmpdir(), 'cd-releases-'));
    resetReleasesCache();
  });
  afterAll(() => delete process.env.CANDLEDESK_CACHE_DIR);

  it('reads only candledesk-vX.Y.Z entries from the feed', () => {
    expect(parseReleasesAtom(ATOM).map((r) => [r.tag, r.version, r.title, r.date])).toEqual([
      ['candledesk-v0.6.0', '0.6.0', 'CandleDesk 0.6.0', '2026-12-20T02:49:15Z'],
      ['candledesk-v0.5.5', '0.5.5', 'candledesk-v0.5.5', '2026-12-20T02:30:00Z'],
      ['candledesk-v0.5.1', '0.5.1', 'CandleDesk 0.5.1', '2026-12-20T02:20:00Z'],
    ]);
  });

  it('splits the changelog by version', () => {
    const s = changelogSections(CHANGELOG);
    expect([...s.keys()]).toEqual(['0.6.0', '0.5.1']);
    expect(s.get('0.6.0')).toBe('### Indicadores\n- Favoritos.');
  });

  // 0.5.5 é uma tag sem secção no CHANGELOG (release que falhou): não aparece.
  it('uses the feed and the changelog when the API hits its rate limit', async () => {
    const calls: string[] = [];
    const r = await getReleases(true, fakeFetch(() => text('{"message":"API rate limit exceeded"}', 403), undefined, undefined, calls));
    expect(r.offline).toBe(false);
    expect(r.releases.map((x) => x.tag)).toEqual(['candledesk-v0.6.0', 'candledesk-v0.5.1']);
    expect(r.releases[1].notes).toBe('- Futuros.');
    expect(calls.some((u) => u.endsWith('releases.atom'))).toBe(true);
  });

  it('keeps the last good list on disk for after a restart, and says it is offline', async () => {
    await getReleases(true, fakeFetch(() => text('', 403)));
    await new Promise((r) => setTimeout(r, 50)); // a escrita em disco é em segundo plano
    resetReleasesCache(); // como um reinício
    const down = () => text('', 503);
    const r = await getReleases(false, fakeFetch(down, down, down));
    expect(r.offline).toBe(true);
    expect(r.releases.map((x) => x.version)).toEqual(['0.6.0', '0.5.1']);
  });

  it('prefers the API when it answers', async () => {
    const api = () =>
      text(
        JSON.stringify([
          { tag_name: 'candledesk-v0.6.0', name: 'CandleDesk 0.6.0', body: 'notas', published_at: 'd', html_url: 'u', draft: false, prerelease: false },
          { tag_name: 'candledesk-latest', name: 'x', body: '', published_at: 'd', html_url: 'u', draft: false, prerelease: true },
        ]),
      );
    const calls: string[] = [];
    const r = await getReleases(true, fakeFetch(api, undefined, undefined, calls));
    expect(r.releases).toEqual([{ tag: 'candledesk-v0.6.0', version: '0.6.0', title: 'CandleDesk 0.6.0', date: 'd', notes: 'notas', url: 'u' }]);
    expect(calls).toHaveLength(1);
  });
});
