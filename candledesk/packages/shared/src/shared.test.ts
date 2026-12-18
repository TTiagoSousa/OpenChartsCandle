import { describe, expect, it } from 'vitest';
import { BinanceProvider } from './providers/binance';
import { Market, createProviders } from './providers/registry';
import { SimulatorProvider } from './providers/simulator';
import { aggregate, bucketStart, sliceBefore } from './time';
import {
  LAYOUTS,
  defaultWorkspace,
  isSyncedKey,
  layoutCount,
  newTab,
  normalizeSettings,
  normalizeWorkspace,
  paneStorageKey,
  withLayout,
} from './workspace';

describe('time', () => {
  it('weeks start on Monday', () => {
    // 2026-12-16 (quarta) → 2026-12-14 (segunda)
    expect(bucketStart(Date.UTC(2026, 11, 16, 10) / 1000, 604800)).toBe(Date.UTC(2026, 11, 14) / 1000);
  });

  it('aggregates and slices blocks', () => {
    const base = Array.from({ length: 10 }, (_, i) => ({ time: i * 60, open: i, high: i + 1, low: i - 1, close: i + 0.5, volume: 1 }));
    const five = aggregate(base, 300);
    expect(five).toHaveLength(2);
    expect(five[0]).toMatchObject({ time: 0, open: 0, high: 5, low: -1, close: 4.5, volume: 5 });
    expect(sliceBefore(base, 300, 3)).toMatchObject({ noMore: false });
    expect(sliceBefore(base, 300, 3).bars.map((b) => b.time)).toEqual([120, 180, 240]);
    expect(sliceBefore(base, 300, 10).noMore).toBe(true);
  });
});

describe('workspace', () => {
  it('every layout has a known number of panes', () => {
    for (const l of LAYOUTS) expect(layoutCount(l)).toBeGreaterThan(0);
    expect(layoutCount(LAYOUTS.find((l) => l.id === '1-2')!)).toBe(3);
    expect(layoutCount(LAYOUTS.find((l) => l.id === '8')!)).toBe(8);
  });

  it('changing the layout keeps the existing panes', () => {
    const tab = newTab('A', '2h');
    const four = withLayout(tab, '4');
    expect(four.panes.slice(0, 2)).toEqual(tab.panes);
    expect(four.panes).toHaveLength(4);
    expect(withLayout(four, '1').panes).toEqual([tab.panes[0]]);
  });

  it('repairs broken saved data', () => {
    expect(normalizeWorkspace(null).profiles).toHaveLength(1);
    const ws = normalizeWorkspace({
      activeProfile: 'nope',
      profiles: [{ id: 'p', name: 'X', tabs: [{ id: 't', layout: '4', panes: ['a'] }, 'junk'] }],
    });
    expect(ws.activeProfile).toBe('p');
    expect(ws.profiles[0].tabs).toHaveLength(1);
    expect(ws.profiles[0].tabs[0].panes).toHaveLength(4);
    expect(ws.profiles[0].tabs[0].panes[0]).toBe('a');
    expect(ws.profiles[0].activeTab).toBe('t');
    expect(normalizeWorkspace(defaultWorkspace()).profiles[0].tabs[0].layout).toBe('1');
  });

  it('settings and synced keys', () => {
    expect(normalizeSettings({ theme: 'light', language: 'xx' })).toEqual({ theme: 'light', language: 'pt-PT' });
    expect(isSyncedKey(paneStorageKey('abc') + '.state')).toBe(true);
    expect(isSyncedKey('openchartscandle.state')).toBe(false);
  });
});

describe('simulator', () => {
  it('serves blocks back in time until the start of the history', async () => {
    const sim = new SimulatorProvider({ historyDays: 2 });
    const now = Math.floor(Date.now() / 1000) + 60;
    const first = await sim.bars({ symbol: 'SIMBTC', tf: 3600, to: now, countBack: 10 });
    expect(first.bars).toHaveLength(10);
    expect(first.noMore).toBe(false);
    const older = await sim.bars({ symbol: 'SIMBTC', tf: 3600, to: first.bars[0].time, countBack: 10_000 });
    expect(older.noMore).toBe(true);
    expect(older.bars[older.bars.length - 1].time).toBeLessThan(first.bars[0].time);
    await expect(sim.bars({ symbol: 'NOPE', tf: 60, to: now, countBack: 1 })).rejects.toThrow(/desconhecido/);
  });
});

/** Um WebSocket que falha logo: as verificações não ficam à espera do tempo limite. */
class FailingSocket {
  onerror: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  constructor() {
    setTimeout(() => this.onerror?.(), 0);
  }
  close() {}
}

describe('binance', () => {
  const kline = (t: number) => [t * 1000, '1', '2', '0.5', '1.5', '10'];

  it('pages back 1000 bars at a time', async () => {
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      const end = Number(/endTime=(\d+)/.exec(url)![1]) / 1000;
      const limit = Number(/limit=(\d+)/.exec(url)![1]);
      const last = Math.floor(end / 60) * 60;
      const rows = Array.from({ length: limit }, (_, i) => kline(last - (limit - 1 - i) * 60));
      return new Response(JSON.stringify(rows), { status: 200 });
    }) as typeof fetch;
    const b = new BinanceProvider({ fetch: fakeFetch, WebSocket: FailingSocket as never });
    const block = await b.bars({ symbol: 'BTCUSDT', tf: 60, to: 1_800_000_000, countBack: 1500 });
    expect(block.bars).toHaveLength(1500);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('limit=500');
    expect(block.bars[0].time).toBeLessThan(block.bars[1].time);
    expect(block.bars[block.bars.length - 1].time).toBeLessThan(1_800_000_000);
  });

  it('falls back to the market-data mirror', async () => {
    const hosts: string[] = [];
    const fakeFetch = (async (url: string) => {
      hosts.push(new URL(url).host);
      if (url.startsWith('https://api.binance.com')) return new Response('', { status: 451 });
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    const b = new BinanceProvider({ fetch: fakeFetch, WebSocket: FailingSocket as never });
    const [rest] = await b.probe(null).then((r) => r.filter((c) => c.id === 'binance.rest'));
    expect(rest.status).toBe('online');
    expect(hosts).toEqual(['api.binance.com', 'data-api.binance.vision']);
  });
});

describe('market', () => {
  it('routes a symbol to its provider and hides disabled ones', async () => {
    const market = new Market(createProviders({ simulator: { historyDays: 1 } }), (id) => id === 'simulator');
    const symbols = await market.symbols();
    expect(symbols.every((s) => s.provider === 'simulator')).toBe(true);
    expect((await market.providerFor('SIMETH')).id).toBe('simulator');
    await expect(market.providerFor('BTCUSDT')).rejects.toThrow();
    market.close();
  });
});

describe('simulator streams', () => {
  it('dá o mesmo preço a todos os gráficos do mesmo símbolo', async () => {
    const sim = new SimulatorProvider({ historyDays: 2, tickMs: 20 });
    const a: number[] = [];
    const b: number[] = [];
    const offA = sim.subscribeBars('SIMBTC', 60, (bar) => a.push(bar.close));
    const offB = sim.subscribeBars('SIMBTC', 60, (bar) => b.push(bar.close));
    await new Promise((r) => setTimeout(r, 150));
    offA();
    offB();
    sim.close();
    expect(a.length).toBeGreaterThan(2);
    expect(a.slice(0, b.length)).toEqual(b.slice(0, a.length));
  });
});
