import { afterEach, describe, expect, it } from 'vitest';
import { resetRests } from './providers/http';
import type { MarketProvider } from './providers/provider';
import { Market, PROVIDERS, createProviders, providerSettings, tqsdkSettings, yahooSettings } from './providers/registry';
import { checkProviderSettings, resolveProviderSettings, type ProviderSettingDef } from './providers/settings';
import { YahooProvider } from './providers/yahoo';
import type { ProviderId } from './types';

const NOW = Date.UTC(2026, 11, 18, 20) / 1000; // sexta, 15:00 em Nova Iorque

const DEFS: ProviderSettingDef[] = [
  {
    id: 'session',
    label: 'Sessão',
    options: [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B' },
    ],
    default: 'a',
  },
];

/** Um Yahoo falso (velas de 10 a negociar 24 h) que regista os pedidos. */
const fakeYahoo = (calls: URL[]) =>
  (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    calls.push(url);
    const step = ({ '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '60m': 3600, '1d': 86400 } as Record<string, number>)[url.searchParams.get('interval')!];
    const p1 = Number(url.searchParams.get('period1'));
    const p2 = Number(url.searchParams.get('period2'));
    const ts: number[] = [];
    for (let t = Math.ceil(p1 / step) * step; t <= Math.min(p2, NOW); t += step) ts.push(t);
    const body = {
      chart: {
        result: [
          {
            meta: { regularMarketPrice: 10, chartPreviousClose: 8, exchangeTimezoneName: 'America/New_York', firstTradeDate: null },
            timestamp: ts,
            indicators: {
              quote: [{ open: ts.map(() => 10), high: ts.map(() => 11), low: ts.map(() => 9), close: ts.map(() => 10), volume: ts.map(() => 3) }],
              adjclose: [{ adjclose: ts.map(() => 5) }],
            },
          },
        ],
        error: null,
      },
    };
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

afterEach(() => resetRests());

describe('definições das fontes', () => {
  it('cada definição declarada tem opções e um valor por omissão válido', () => {
    const withSettings = PROVIDERS.filter((p) => p.settings?.length);
    expect(withSettings.map((p) => p.id).sort()).toEqual(['tqsdk', 'yahoo']);
    for (const p of withSettings) {
      for (const d of p.settings!) {
        expect(d.options.length).toBeGreaterThan(1);
        expect(d.options.map((o) => o.value)).toContain(d.default);
      }
    }
  });

  it('resolve: valores por omissão no que falta e no que não existe', () => {
    expect(resolveProviderSettings(DEFS, null)).toEqual({ session: 'a' });
    expect(resolveProviderSettings(DEFS, { session: 'b', other: 'x' })).toEqual({ session: 'b' });
    expect(resolveProviderSettings(DEFS, { session: 'zzz' })).toEqual({ session: 'a' });
    expect(resolveProviderSettings(undefined, { session: 'b' })).toEqual({});
    expect(providerSettings('yahoo')).toEqual({ stockSession: 'rth', adjustment: 'splits', futuresSession: 'eth' });
    expect(providerSettings('binance', { x: 'y' })).toEqual({});
  });

  it('check: recusa definições e valores desconhecidos', () => {
    expect(checkProviderSettings(DEFS, { session: 'b' })).toEqual({ session: 'b' });
    expect(() => checkProviderSettings(DEFS, { session: 'c' })).toThrow(/Sessão/);
    expect(() => checkProviderSettings(DEFS, { nope: 'a' })).toThrow(/desconhecida/);
    expect(() => checkProviderSettings(DEFS, [])).toThrow();
  });

  it('as definições passam para as opções das fontes', () => {
    expect(yahooSettings({ stockSession: 'eth', adjustment: 'all', futuresSession: 'rth' })).toEqual({ stockSession: 'eth', adjustment: 'all', futuresSession: 'rth' });
    expect(yahooSettings({})).toEqual({ stockSession: 'rth', adjustment: 'splits', futuresSession: 'eth' });
    expect(tqsdkSettings({ nightSession: 'exclude' })).toEqual({ nightSession: 'exclude' });
    expect(tqsdkSettings({})).toEqual({ nightSession: 'include' });
  });

  it('createProviders lê as definições guardadas e Market.settingsChanged entrega-as completas', () => {
    const seen: [ProviderId, Record<string, string>][] = [];
    const fake: MarketProvider = {
      id: 'yahoo',
      name: 'Yahoo',
      needsKey: false,
      symbols: async () => [],
      bars: async () => ({ bars: [], noMore: true }),
      subscribeBars: () => () => undefined,
      subscribeQuotes: () => () => undefined,
      probe: async () => [],
      settingsChanged: (values) => seen.push(['yahoo', values]),
    };
    const market = new Market(new Map([['yahoo', fake]]));
    market.settingsChanged('yahoo', { stockSession: 'eth' });
    market.settingsChanged('tqsdk', { nightSession: 'exclude' }); // fonte que não está no mercado: nada
    expect(seen).toEqual([['yahoo', { stockSession: 'eth', adjustment: 'splits', futuresSession: 'eth' }]]);

    const asked: ProviderId[] = [];
    const providers = createProviders({ settings: (id) => (asked.push(id), null), yahoo: { directories: false } });
    expect(asked).toContain('yahoo');
    expect(asked).toContain('tqsdk');
    for (const p of providers.values()) p.close?.();
  });
});

describe('yahoo: definições em tempo de execução', () => {
  it('a sessão das ações muda o includePrePost dos pedidos seguintes', async () => {
    const calls: URL[] = [];
    const y = new YahooProvider({ fetch: fakeYahoo(calls), now: () => NOW * 1000, directories: false, pageDelayMs: 0 });
    await y.bars({ symbol: 'NASDAQ:AAPL', tf: 300, to: NOW, countBack: 10 });
    expect(calls.at(-1)!.searchParams.get('includePrePost')).toBe('false');
    y.settingsChanged({ stockSession: 'eth', adjustment: 'splits', futuresSession: 'eth' });
    await y.bars({ symbol: 'NASDAQ:AAPL', tf: 300, to: NOW, countBack: 10 });
    expect(calls.at(-1)!.searchParams.get('includePrePost')).toBe('true');
    y.close();
  });

  it('o ajuste com dividendos pede o adjclose nas velas diárias', async () => {
    const calls: URL[] = [];
    const y = new YahooProvider({ fetch: fakeYahoo(calls), now: () => NOW * 1000, directories: false, pageDelayMs: 0, backup: false });
    const before = await y.bars({ symbol: 'NASDAQ:AAPL', tf: 86400, to: NOW, countBack: 5 });
    expect(calls.at(-1)!.searchParams.get('includeAdjustedClose')).toBeNull();
    expect(before.bars.at(-1)!.close).toBe(10);
    y.settingsChanged({ stockSession: 'rth', adjustment: 'all', futuresSession: 'eth' });
    const after = await y.bars({ symbol: 'NASDAQ:AAPL', tf: 86400, to: NOW, countBack: 5 });
    expect(calls.at(-1)!.searchParams.get('includeAdjustedClose')).toBe('true');
    expect(after.bars.at(-1)!.close).toBe(5);
    y.close();
  });

  it('avisa os gráficos abertos com resync quando muda, e não quando fica igual', () => {
    const calls: URL[] = [];
    const y = new YahooProvider({ fetch: fakeYahoo(calls), now: () => NOW * 1000, directories: false, pageDelayMs: 0, pollMs: 60_000, idlePollMs: 60_000 });
    let resyncs = 0;
    const off = y.subscribeBars('NASDAQ:AAPL', 300, () => undefined, () => resyncs++);
    y.settingsChanged({ stockSession: 'rth', adjustment: 'splits', futuresSession: 'eth' });
    expect(resyncs).toBe(0);
    y.settingsChanged({ stockSession: 'eth', adjustment: 'splits', futuresSession: 'eth' });
    expect(resyncs).toBe(1);
    off();
    y.close();
  });
});
