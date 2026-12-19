import { afterEach, describe, expect, it } from 'vitest';
import { BITSTAMP_SYMBOLS, BitstampProvider, bitstampCode, bitstampId, bitstampStep, bitstampSymbols } from './providers/bitstamp';
import { HttpError, resetRests } from './providers/http';
import {
  HYPERLIQUID_SYMBOLS,
  HyperliquidProvider,
  hyperliquidCoin,
  hyperliquidDecimals,
  hyperliquidId,
  hyperliquidInterval,
  hyperliquidSymbols,
} from './providers/hyperliquid';
import { bucketStart } from './time';
import type { Bar, Quote } from './types';

/** Um WebSocket falso: guarda o que se manda e deixa os testes entregar mensagens. */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.all.push(this);
    setTimeout(() => {
      this.readyState = 1;
      this.onopen?.();
    }, 0);
  }
  send(message: string) {
    this.sent.push(message);
  }
  deliver(data: unknown) {
    this.onmessage?.({ data: typeof data === 'string' ? data : JSON.stringify(data) });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
}

const wait = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const offline = (async () => {
  throw new Error('sem rede');
}) as unknown as typeof fetch;

afterEach(() => {
  FakeSocket.all = [];
  resetRests();
});

const NOW = 1_800_000_000; // segundos; múltiplo de 60 e de 3600

describe('bitstamp', () => {
  it('nomes: btcusd → BITSTAMP:BTCUSD, btcusd-perp → BITSTAMP:BTCUSD.P, e de volta', () => {
    expect(bitstampId('btcusd')).toBe('BITSTAMP:BTCUSD');
    expect(bitstampId('btcusd-perp')).toBe('BITSTAMP:BTCUSD.P');
    expect(bitstampCode('BITSTAMP:ETHEUR')).toBe('etheur');
    expect(bitstampCode('BITSTAMP:BTCUSD.P')).toBe('btcusd-perp');
    expect(bitstampStep(604800)).toBe(86400);
    expect(bitstampStep(3600)).toBe(3600);
    expect(() => bitstampStep(42)).toThrow(/não suportado/);
  });

  it('lista os mercados em negociação, spot e perpétuos', () => {
    const list = bitstampSymbols([
      { market_symbol: 'btcusd', base_currency: 'BTC', counter_currency: 'USD', counter_decimals: 2, market_type: 'SPOT', trading: 'Enabled' },
      { market_symbol: 'btcusd-perp', base_currency: 'BTC', counter_currency: 'USD', counter_decimals: 0, market_type: 'PERPETUAL', trading: 'Enabled' },
      { market_symbol: 'pnutusd', base_currency: 'PNUT', counter_currency: 'USD', counter_decimals: 5, market_type: 'SPOT', trading: 'Disabled' },
    ]);
    expect(list).toEqual([
      {
        symbol: 'BITSTAMP:BTCUSD',
        name: 'Bitcoin / U.S. Dollar',
        exchange: 'BITSTAMP',
        type: 'crypto',
        precision: 2,
        currency: 'USD',
        timezone: 'Etc/UTC',
        provider: 'bitstamp',
      },
      expect.objectContaining({ symbol: 'BITSTAMP:BTCUSD.P', type: 'futures', precision: 0, name: 'Bitcoin / U.S. Dollar Perpetual' }),
    ]);
  });

  it('sem rede fica com a lista de recurso; a mesma lista enquanto não muda', async () => {
    const b = new BitstampProvider({ fetch: offline });
    const first = await b.symbols();
    expect(first).toEqual(BITSTAMP_SYMBOLS);
    expect(await b.symbols()).toBe(first);
    expect(b.owns('BITSTAMP:XYZEUR')).toBe(true);
    expect(b.owns('BTCUSDT')).toBe(false);
  });

  /** Velas de `step` desde `floor` até agora, como a Bitstamp: `end` inclusivo, as `limit` anteriores. */
  const fakeOhlc = (calls: URL[], floor: number) =>
    (async (url: string) => {
      const u = new URL(url);
      calls.push(u);
      if (!u.pathname.startsWith('/api/v2/ohlc/btcusd')) return json({ code: 'not-found' }, 404);
      const step = Number(u.searchParams.get('step'));
      const limit = Number(u.searchParams.get('limit'));
      const end = Math.min(Number(u.searchParams.get('end')), NOW);
      expect(limit).toBeLessThanOrEqual(1000);
      const ohlc = [];
      for (let t = Math.floor(end / step) * step; t >= floor && ohlc.length < limit; t -= step) {
        ohlc.unshift({ timestamp: String(t), open: '1', high: '3', low: '0.5', close: '2', volume: '1' });
      }
      return json({ data: { pair: 'BTC/USD', ohlc } });
    }) as unknown as typeof fetch;

  it('pagina pelo fim, 1000 de cada vez, até ao início do mercado', async () => {
    const calls: URL[] = [];
    const b = new BitstampProvider({ fetch: fakeOhlc(calls, NOW - 60 * 2400), now: () => NOW * 1000, pageDelayMs: 0 });
    const block = await b.bars({ symbol: 'BITSTAMP:BTCUSD', tf: 60, to: NOW + 60, countBack: 2200 });
    expect(block.bars).toHaveLength(2200);
    expect(block.noMore).toBe(false);
    expect(calls).toHaveLength(3);
    expect(calls[0].searchParams.get('end')).toBe(String(NOW)); // nunca depois de agora
    expect(calls[1].searchParams.get('end')).toBe(String(NOW - 999 * 60 - 1));
    for (let i = 1; i < block.bars.length; i++) expect(block.bars[i].time - block.bars[i - 1].time).toBe(60);
    expect(block.bars.at(-1)).toEqual({ time: NOW, open: 1, high: 3, low: 0.5, close: 2, volume: 1 });

    const older = await b.bars({ symbol: 'BITSTAMP:BTCUSD', tf: 60, to: block.bars[0].time, countBack: 1000 });
    expect(older.noMore).toBe(true);
    expect(older.bars).toHaveLength(2401 - 2200);
    expect(older.bars[0].time).toBe(NOW - 60 * 2400);
  });

  it('as semanas fazem-se dos dias, a começar à segunda', async () => {
    const calls: URL[] = [];
    const b = new BitstampProvider({ fetch: fakeOhlc(calls, 0), now: () => NOW * 1000, pageDelayMs: 0 });
    const block = await b.bars({ symbol: 'BITSTAMP:BTCUSD', tf: 604800, to: NOW, countBack: 3 });
    expect(calls[0].searchParams.get('step')).toBe('86400');
    expect(block.bars).toHaveLength(3);
    for (const bar of block.bars) expect(new Date(bar.time * 1000).getUTCDay()).toBe(1);
    expect(block.bars[0].volume).toBe(7);
  });

  it('um mercado desconhecido dá um erro claro', async () => {
    const b = new BitstampProvider({ fetch: fakeOhlc([], 0), now: () => NOW * 1000 });
    await expect(b.bars({ symbol: 'BITSTAMP:NOPEUSD', tf: 60, to: NOW, countBack: 10 })).rejects.toThrow(/desconhecido/);
  });

  it('depois de um 429 a Bitstamp fica em descanso: não se volta a perguntar', async () => {
    let n = 0;
    const fetchFn = (async () => {
      n++;
      return new Response('slow down', { status: 429, headers: { 'Retry-After': '120' } });
    }) as unknown as typeof fetch;
    const b = new BitstampProvider({ fetch: fetchFn, now: () => NOW * 1000 });
    await expect(b.bars({ symbol: 'BITSTAMP:BTCUSD', tf: 60, to: NOW, countBack: 10 })).rejects.toBeInstanceOf(HttpError);
    await expect(b.bars({ symbol: 'BITSTAMP:BTCUSD', tf: 60, to: NOW, countBack: 10 })).rejects.toThrow(/descanso/);
    expect(n).toBe(1);
  });

  it('as velas recentes pedem-se a intervalos; depois de falhar, avisa para voltar a pedir', async () => {
    let fail = false;
    let price = 2;
    const fetchFn = (async (url: string) => {
      if (fail) throw new Error('sem rede');
      const u = new URL(url);
      const end = Number(u.searchParams.get('end'));
      const t = Math.floor(end / 60) * 60;
      return json({ data: { ohlc: [t - 60, t].map((x) => ({ timestamp: String(x), open: '1', high: '3', low: '1', close: String(price), volume: '1' })) } });
    }) as unknown as typeof fetch;
    const b = new BitstampProvider({ fetch: fetchFn, now: () => NOW * 1000 + 5000, barPollMs: 10 });
    const bars: Bar[] = [];
    let resyncs = 0;
    const off = b.subscribeBars('BITSTAMP:BTCUSD', 60, (bar) => bars.push(bar), () => resyncs++);
    await wait(30);
    // Sem mudanças não se repete nada.
    expect(bars.map((x) => x.time)).toEqual([NOW - 60, NOW]);
    price = 2.5;
    await wait(30);
    expect(bars.at(-1)).toMatchObject({ time: NOW, close: 2.5 });
    fail = true;
    await wait(30);
    fail = false;
    await wait(120);
    expect(resyncs).toBe(1);
    off();
    const count = bars.length;
    price = 9;
    await wait(40);
    expect(bars).toHaveLength(count);
  });

  it('cotações do ticker de todos os mercados, num só pedido', async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return json([
        { pair: 'BTC/USD', last: '110', open_24: '100', high: '111', low: '99', volume: '3', percent_change_24: '10.00', market_type: 'SPOT' },
        { pair: 'BTC/USD-PERP', market: 'BTC/USD-PERP', last: '50', open_24: '40', volume: '2', market_type: 'PERPETUAL' },
        { pair: 'ETH/USD', last: '5', open_24: '5', market_type: 'SPOT' },
      ]);
    }) as unknown as typeof fetch;
    const b = new BitstampProvider({ fetch: fetchFn, quotePollMs: 1000 });
    const quotes: Quote[] = [];
    const off = b.subscribeQuotes(['BITSTAMP:BTCUSD', 'BITSTAMP:BTCUSD.P', 'BTCUSDT'], (q) => quotes.push(q));
    await wait(20);
    off();
    expect(calls).toEqual(['https://www.bitstamp.net/api/v2/ticker/']);
    expect(quotes).toEqual([
      { symbol: 'BITSTAMP:BTCUSD', last: 110, change: 10, changePct: 10, open: 100, high: 111, low: 99, volume: 3 },
      expect.objectContaining({ symbol: 'BITSTAMP:BTCUSD.P', last: 50, change: 10, changePct: 25 }),
    ]);
  });

  it('verifica a REST (não há WebSocket)', async () => {
    const ok = new BitstampProvider({ fetch: (async () => json({ last: '1' })) as unknown as typeof fetch });
    expect((await ok.probe()).map((c) => [c.id, c.status, c.httpStatus])).toEqual([['bitstamp.rest', 'online', 200]]);
    const down = new BitstampProvider({ fetch: (async () => new Response('x', { status: 503 })) as unknown as typeof fetch });
    expect((await down.probe()).map((c) => [c.id, c.status, c.httpStatus])).toEqual([['bitstamp.rest', 'offline', 503]]);
  });
});

describe('hyperliquid', () => {
  it('nomes como o OpenBar e o TradingView', () => {
    expect(hyperliquidId('BTC')).toBe('HYPERLIQUID:BTCUSDC.P');
    expect(hyperliquidCoin('HYPERLIQUID:BTCUSDC.P')).toBe('BTC');
    expect(hyperliquidCoin('HYPERLIQUID:kPEPEUSDC.P')).toBe('kPEPE');
    expect(hyperliquidCoin('HYPERLIQUID:xyz:XYZ100USDC.P')).toBe('xyz:XYZ100');
    expect(hyperliquidInterval(604800)).toEqual({ interval: '1d', step: 86400 });
    expect(hyperliquidInterval(14400)).toEqual({ interval: '4h', step: 14400 });
    expect(() => hyperliquidInterval(42)).toThrow(/não suportado/);
    // BTC a 100 000 com szDecimals 5: inteiros; ATOM a 0.99 com 2: 4 casas.
    expect(hyperliquidDecimals(100_000, 5)).toBe(0);
    expect(hyperliquidDecimals(0.99, 2)).toBe(4);
    expect(hyperliquidDecimals(NaN, 2)).toBe(4);
  });

  it('lista os perpétuos de todos os dex, sem os retirados', () => {
    const list = hyperliquidSymbols([
      {
        dex: '',
        universe: [
          { name: 'BTC', szDecimals: 5 },
          { name: 'OLD', szDecimals: 0, isDelisted: true },
          { name: '@1', szDecimals: 0 },
        ],
        contexts: [{ midPx: '100000.5' }, {}, {}],
      },
      { dex: 'xyz', universe: [{ name: 'xyz:XYZ100', szDecimals: 4 }], contexts: [{ markPx: '27000' }] },
    ]);
    expect(list).toEqual([
      {
        symbol: 'HYPERLIQUID:BTCUSDC.P',
        name: 'Bitcoin / USD Coin Perpetual',
        exchange: 'HYPERLIQUID',
        type: 'futures',
        precision: 0,
        currency: 'USDC',
        timezone: 'Etc/UTC',
        provider: 'hyperliquid',
      },
      expect.objectContaining({ symbol: 'HYPERLIQUID:xyz:XYZ100USDC.P', name: 'XYZ100 / USD Coin Perpetual (xyz)', precision: 0 }),
    ]);
  });

  /** Um /info falso: responde pelo `type` do corpo. */
  const fakeInfo = (handlers: Record<string, (body: Record<string, any>) => unknown>, bodies: Record<string, any>[] = []) =>
    (async (url: string, init?: RequestInit) => {
      expect(url).toBe('https://api.hyperliquid.xyz/info');
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body));
      bodies.push(body);
      const h = handlers[body.type];
      if (!h) return json('Failed to deserialize', 422);
      const out = h(body);
      return out instanceof Response ? out : json(out);
    }) as unknown as typeof fetch;

  it('carrega os dex todos; um dex de construtor que falhe não esconde os outros', async () => {
    const h = new HyperliquidProvider({
      fetch: fakeInfo({
        perpDexs: () => [null, { name: 'xyz' }, { name: 'bad' }],
        metaAndAssetCtxs: (b) =>
          b.dex === 'bad'
            ? new Response('x', { status: 500 })
            : b.dex === 'xyz'
              ? [{ universe: [{ name: 'xyz:GOLD', szDecimals: 2 }] }, [{ midPx: '2000' }]]
              : [{ universe: [{ name: 'ETH', szDecimals: 4 }] }, [{ midPx: '3000' }]],
      }),
    });
    const list = await h.symbols();
    expect(list.map((s) => s.symbol)).toEqual(['HYPERLIQUID:ETHUSDC.P', 'HYPERLIQUID:xyz:GOLDUSDC.P']);
    expect(await h.symbols()).toBe(list);
  });

  it('sem o primeiro dex fica com a lista de recurso', async () => {
    const h = new HyperliquidProvider({ fetch: offline });
    expect(await h.symbols()).toEqual(HYPERLIQUID_SYMBOLS);
    expect(h.owns('HYPERLIQUID:FOOUSDC.P')).toBe(true);
  });

  /** Velas de candleSnapshot de `floor` até agora, no máximo 5000, como a Hyperliquid. */
  const candles = (floor: number, bodies: Record<string, any>[] = []) =>
    fakeInfo(
      {
        candleSnapshot: ({ req }) => {
          if (req.coin === 'NOPE') return new Response('null', { status: 500 });
          const step = { '1m': 60, '1h': 3600, '1d': 86400 }[req.interval as string]!;
          const rows = [];
          for (let t = Math.ceil(req.startTime / 1000 / step) * step; t * 1000 <= req.endTime && t <= NOW; t += step) {
            if (t >= floor) rows.push({ t: t * 1000, T: (t + step) * 1000 - 1, s: req.coin, i: req.interval, o: '1', c: '2', h: '3', l: '0.5', v: '1', n: 1 });
          }
          return rows.slice(-5000);
        },
      },
      bodies,
    );

  it('histórico por janelas, com o pedido aninhado em req', async () => {
    const bodies: Record<string, any>[] = [];
    const h = new HyperliquidProvider({ fetch: candles(NOW - 60 * 1500, bodies), now: () => NOW * 1000 + 30_000, pageDelayMs: 0 });
    const block = await h.bars({ symbol: 'HYPERLIQUID:BTCUSDC.P', tf: 60, to: NOW + 60, countBack: 1000 });
    expect(block.bars).toHaveLength(1000);
    expect(block.noMore).toBe(false);
    expect(bodies[0]).toEqual({ type: 'candleSnapshot', req: { coin: 'BTC', interval: '1m', startTime: (NOW - 999 * 60) * 1000, endTime: (NOW + 60) * 1000 - 1 } });
    expect(block.bars.at(-1)).toEqual({ time: NOW, open: 1, high: 3, low: 0.5, close: 2, volume: 1 });

    const older = await h.bars({ symbol: 'HYPERLIQUID:BTCUSDC.P', tf: 60, to: block.bars[0].time, countBack: 1000 });
    expect(older.noMore).toBe(true);
    expect(older.bars).toHaveLength(501);
  });

  it('as semanas fazem-se dos dias (a começar à segunda); moeda desconhecida dá erro claro', async () => {
    const bodies: Record<string, any>[] = [];
    const h = new HyperliquidProvider({ fetch: candles(0, bodies), now: () => NOW * 1000, pageDelayMs: 0 });
    const block = await h.bars({ symbol: 'HYPERLIQUID:BTCUSDC.P', tf: 604800, to: NOW, countBack: 4 });
    expect(bodies[0].req.interval).toBe('1d');
    expect(block.bars).toHaveLength(4);
    for (const bar of block.bars) expect(new Date(bar.time * 1000).getUTCDay()).toBe(1);
    await expect(h.bars({ symbol: 'HYPERLIQUID:NOPEUSDC.P', tf: 60, to: NOW, countBack: 10 })).rejects.toThrow(/desconhecida/);
  });

  it('velas em tempo real pelo canal candle, com pings e onResync depois de voltar a ligar', async () => {
    const h = new HyperliquidProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const bars: Bar[] = [];
    let resyncs = 0;
    const off = h.subscribeBars('HYPERLIQUID:BTCUSDC.P', 60, (b) => bars.push(b), () => resyncs++);
    await wait();
    const socket = FakeSocket.all[0];
    expect(socket.url).toBe('wss://api.hyperliquid.xyz/ws');
    expect(JSON.parse(socket.sent[0])).toEqual({ method: 'subscribe', subscription: { type: 'candle', coin: 'BTC', interval: '1m' } });
    socket.deliver({ channel: 'subscriptionResponse', data: {} });
    socket.deliver({ channel: 'candle', data: { t: NOW * 1000, T: NOW * 1000 + 59_999, s: 'BTC', i: '1m', o: '1', c: '2', h: '3', l: '0.5', v: '4', n: 3 } });
    socket.deliver({ channel: 'candle', data: { t: NOW * 1000, s: 'ETH', i: '1m', o: '9', c: '9', h: '9', l: '9', v: '9' } });
    expect(bars).toEqual([{ time: NOW, open: 1, high: 3, low: 0.5, close: 2, volume: 4 }]);
    socket.close();
    await wait(1100);
    expect(FakeSocket.all).toHaveLength(2);
    expect(resyncs).toBe(1);
    off();
  });

  it('a semana em tempo real junta os dias anteriores (REST) com o dia em curso (WebSocket)', async () => {
    const monday = bucketStart(NOW, 604800);
    expect(new Date(monday * 1000).getUTCDay()).toBe(1);
    const today = monday + 2 * 86400;
    const fetchFn = fakeInfo({
      candleSnapshot: ({ req }) => {
        expect(req.interval).toBe('1d');
        expect(req.startTime).toBe(monday * 1000);
        return [0, 1, 2].map((d) => ({ t: (monday + d * 86400) * 1000, o: String(10 + d), c: String(11 + d), h: '20', l: '5', v: '1' }));
      },
    });
    const h = new HyperliquidProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, now: () => (today + 3600) * 1000 });
    const bars: Bar[] = [];
    const off = h.subscribeBars('HYPERLIQUID:BTCUSDC.P', 604800, (b) => bars.push(b));
    await wait(20);
    expect(bars.at(-1)).toEqual({ time: monday, open: 10, high: 20, low: 5, close: 13, volume: 3 });
    FakeSocket.all[0].deliver({ channel: 'candle', data: { t: today * 1000, s: 'BTC', i: '1d', o: '12', c: '30', h: '31', l: '5', v: '2' } });
    expect(bars.at(-1)).toEqual({ time: monday, open: 10, high: 31, low: 5, close: 30, volume: 4 });
    off();
  });

  it('cotações pelo canal activeAssetCtx', async () => {
    const h = new HyperliquidProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const quotes: Quote[] = [];
    const off = h.subscribeQuotes(['HYPERLIQUID:BTCUSDC.P', 'HYPERLIQUID:xyz:GOLDUSDC.P', 'BTCUSDT'], (q) => quotes.push(q));
    await wait();
    const socket = FakeSocket.all[0];
    expect(socket.sent.map((s) => JSON.parse(s).subscription)).toEqual([
      { type: 'activeAssetCtx', coin: 'BTC' },
      { type: 'activeAssetCtx', coin: 'xyz:GOLD' },
    ]);
    socket.deliver({ channel: 'activeAssetCtx', data: { coin: 'xyz:GOLD', ctx: { midPx: '110', markPx: '109', prevDayPx: '100', dayBaseVlm: '7', dayNtlVlm: '700' } } });
    socket.deliver({ channel: 'pong' });
    expect(quotes).toEqual([{ symbol: 'HYPERLIQUID:xyz:GOLDUSDC.P', last: 110, change: 10, changePct: 10, open: 100, volume: 7 }]);
    off();
  });

  it('verifica a REST e o WebSocket, sem chave', async () => {
    const h = new HyperliquidProvider({ fetch: fakeInfo({ allMids: () => ({ BTC: '100000' }) }), WebSocket: FakeSocket as never });
    const pending = h.probe(null);
    await wait();
    FakeSocket.all[0].deliver({ channel: 'activeAssetCtx', data: { coin: 'BTC', ctx: {} } });
    expect((await pending).map((c) => [c.id, c.status])).toEqual([
      ['hyperliquid.rest', 'online'],
      ['hyperliquid.ws', 'online'],
    ]);
    const down = new HyperliquidProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const p2 = down.probe();
    await wait();
    FakeSocket.all.at(-1)!.onerror?.();
    expect((await p2).map((c) => [c.id, c.status])).toEqual([
      ['hyperliquid.rest', 'offline'],
      ['hyperliquid.ws', 'offline'],
    ]);
  });
});
