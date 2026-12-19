import { afterEach, describe, expect, it, vi } from 'vitest';
import { BINANCE_SYMBOLS, BinanceProvider, binancePerpSymbols, binanceSpotSymbols } from './providers/binance';
import { BybitProvider } from './providers/bybit';
import { SymbolCatalog, pairName } from './providers/catalog';
import { COINBASE_SYMBOLS, CoinbaseProvider, applyTrade, coinbaseGranularity, coinbaseSymbols } from './providers/coinbase';
import { OkxProvider } from './providers/okx';
import { Market, createProviders } from './providers/registry';
import type { Bar, MarketSymbol } from './types';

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
    this.readyState = 3;
  }
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const offline = (async () => {
  throw new Error('sem rede');
}) as unknown as typeof fetch;

/** Um `fetch` falso que responde pelo caminho (o primeiro prefixo que bate). */
function router(routes: Record<string, (u: URL, init?: RequestInit) => unknown>, calls: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push(url);
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => (u.host + u.pathname).startsWith(k) || u.pathname.startsWith(k));
    if (!key) return json({ message: 'NotFound' }, 404);
    const body = routes[key](u, init);
    return body instanceof Response ? body : json(body);
  }) as typeof fetch;
}

afterEach(() => {
  FakeSocket.all = [];
  vi.useRealTimers();
});

const priceFilter = (tickSize: string) => [{ filterType: 'LOT_SIZE' }, { filterType: 'PRICE_FILTER', tickSize }];

describe('nomes e listas', () => {
  it('escreve os nomes como o TradingView', () => {
    expect(pairName('BTC', 'USDT')).toBe('Bitcoin / TetherUS');
    expect(pairName('ETH', 'USD')).toBe('Ethereum / U.S. Dollar');
    expect(pairName('BTC', 'USDT', true)).toBe('Bitcoin / TetherUS Perpetual');
    expect(pairName('XYZ', 'EUR')).toBe('XYZ / Euro');
  });

  it('Binance spot: só os que estão em negociação, com a precisão do passo de preço, os conhecidos primeiro', () => {
    const list = binanceSpotSymbols([
      { symbol: 'ZZZUSDT', status: 'TRADING', baseAsset: 'ZZZ', quoteAsset: 'USDT', filters: priceFilter('0.00010000') },
      { symbol: 'BTCTRY', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'TRY', filters: priceFilter('1.00000000') },
      { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', filters: priceFilter('0.01000000') },
      { symbol: 'OLDUSDT', status: 'BREAK', baseAsset: 'OLD', quoteAsset: 'USDT', filters: priceFilter('0.01') },
    ]);
    expect(list.map((s) => s.symbol)).toEqual(['BTCUSDT', 'BTCTRY', 'ZZZUSDT']);
    expect(list[0]).toEqual({
      symbol: 'BTCUSDT',
      name: 'Bitcoin / TetherUS',
      exchange: 'BINANCE',
      type: 'crypto',
      precision: 2,
      currency: 'USDT',
      timezone: 'Etc/UTC',
      provider: 'binance',
    });
    expect(list[1]).toMatchObject({ precision: 0, currency: 'TRY', name: 'Bitcoin / Turkish Lira' });
    expect(list[2].precision).toBe(4);
  });

  it('Binance perpétuos: só os PERPETUAL, com o sufixo .P', () => {
    const list = binancePerpSymbols([
      { symbol: 'BTCUSDT', status: 'TRADING', contractType: 'PERPETUAL', baseAsset: 'BTC', quoteAsset: 'USDT', filters: priceFilter('0.10') },
      { symbol: 'BTCUSDT_261225', status: 'TRADING', contractType: 'CURRENT_QUARTER', baseAsset: 'BTC', quoteAsset: 'USDT' },
      { symbol: 'OLDUSDT', status: 'SETTLING', contractType: 'PERPETUAL', baseAsset: 'OLD', quoteAsset: 'USDT' },
    ]);
    expect(list).toEqual([expect.objectContaining({ symbol: 'BTCUSDT.P', type: 'futures', precision: 1, name: 'Bitcoin / TetherUS Perpetual' })]);
  });

  it('Coinbase: só os produtos online e não desligados', () => {
    const list = coinbaseSymbols([
      { id: 'BTC-USD', base_currency: 'BTC', quote_currency: 'USD', quote_increment: '0.01', status: 'online', trading_disabled: false },
      { id: 'OLD-USD', base_currency: 'OLD', quote_currency: 'USD', quote_increment: '0.01', status: 'delisted' },
      { id: 'OFF-USD', base_currency: 'OFF', quote_currency: 'USD', quote_increment: '0.01', status: 'online', trading_disabled: true },
    ]);
    expect(list).toEqual([
      {
        symbol: 'COINBASE:BTC-USD',
        name: 'Bitcoin / U.S. Dollar',
        exchange: 'COINBASE',
        type: 'crypto',
        precision: 2,
        currency: 'USD',
        timezone: 'Etc/UTC',
        provider: 'coinbase',
      },
    ]);
  });
});

describe('binance: spot e perpétuos', () => {
  const info = {
    '/api/v3/exchangeInfo': () => ({
      symbols: [
        { symbol: 'BTCUSDT', status: 'TRADING', baseAsset: 'BTC', quoteAsset: 'USDT', filters: priceFilter('0.01') },
        { symbol: 'ETHBTC', status: 'TRADING', baseAsset: 'ETH', quoteAsset: 'BTC', filters: priceFilter('0.00001') },
      ],
    }),
    '/fapi/v1/exchangeInfo': () => ({
      symbols: [{ symbol: 'BTCUSDT', status: 'TRADING', contractType: 'PERPETUAL', baseAsset: 'BTC', quoteAsset: 'USDT', filters: priceFilter('0.1') }],
    }),
  };

  it('carrega o spot e os perpétuos, e pede só os que estão em negociação', async () => {
    const calls: string[] = [];
    const b = new BinanceProvider({ fetch: router(info, calls), WebSocket: FakeSocket as never });
    const list = await b.symbols();
    expect(list.map((s) => s.symbol)).toEqual(['BTCUSDT', 'ETHBTC', 'BTCUSDT.P']);
    expect(calls.some((c) => c.includes('/api/v3/exchangeInfo?symbolStatus=TRADING'))).toBe(true);
    expect(calls.some((c) => c.startsWith('https://fapi.binance.com/fapi/v1/exchangeInfo'))).toBe(true);
  });

  it('os perpétuos usam a API e o WebSocket dos futuros', async () => {
    const calls: string[] = [];
    const fetchFn = router({ '/fapi/v1/klines': () => [[1_800_000_000_000, '1', '2', '0.5', '1.5', '10']] }, calls);
    const b = new BinanceProvider({ fetch: fetchFn, WebSocket: FakeSocket as never });
    const block = await b.bars({ symbol: 'BTCUSDT.P', tf: 3600, to: 1_800_003_600, countBack: 10 });
    expect(block.bars).toHaveLength(1);
    expect(calls[0]).toMatch(/^https:\/\/fapi\.binance\.com\/fapi\/v1\/klines\?symbol=BTCUSDT&interval=1h&/);

    const bars: Bar[] = [];
    const quotes: { symbol: string }[] = [];
    const offBars = b.subscribeBars('BTCUSDT.P', 60, (bar) => bars.push(bar));
    const offQuotes = b.subscribeQuotes(['BTCUSDT.P', 'BTCUSDT'], (q) => quotes.push(q));
    await tick();
    const [barSocket, spotQuotes, perpQuotes] = FakeSocket.all;
    expect(barSocket.url).toBe('wss://fstream.binance.com/market/ws/btcusdt@kline_1m');
    expect(spotQuotes.url).toBe('wss://stream.binance.com:9443/stream?streams=btcusdt@ticker');
    expect(perpQuotes.url).toBe('wss://fstream.binance.com/market/stream?streams=btcusdt@ticker');
    const t = { s: 'BTCUSDT', c: '100', p: '1', P: '1', o: '99', h: '101', l: '98', v: '5' };
    spotQuotes.deliver({ stream: 'btcusdt@ticker', data: t });
    perpQuotes.deliver({ stream: 'btcusdt@ticker', data: t });
    expect(quotes.map((q) => q.symbol)).toEqual(['BTCUSDT', 'BTCUSDT.P']);
    offBars();
    offQuotes();
  });

  it('muitas cotações dividem-se por várias ligações', async () => {
    const symbols = Array.from({ length: 450 }, (_, i) => `C${i}USDT.P`);
    const b = new BinanceProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const off = b.subscribeQuotes(symbols, () => {});
    expect(FakeSocket.all).toHaveLength(3);
    expect(FakeSocket.all.map((s) => s.url.split('/').length > 0 && s.url.split('streams=')[1].split('/').length)).toEqual([200, 200, 50]);
    off();
  });

  it('sem rede fica com a lista de recurso', async () => {
    const b = new BinanceProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const list = await b.symbols();
    expect(list.map((s) => s.symbol)).toEqual([...BINANCE_SYMBOLS.map((s) => s.symbol), 'BTCUSDT.P', 'ETHUSDT.P', 'SOLUSDT.P']);
  });
});

describe('bybit: spot e perpétuos lineares', () => {
  it('carrega o spot e o linear às páginas, sem os contratos de prazo', async () => {
    const calls: string[] = [];
    const fetchFn = router(
      {
        '/v5/market/instruments-info': (u) => {
          const category = u.searchParams.get('category');
          if (category === 'spot') {
            return { retCode: 0, retMsg: 'OK', result: { list: [{ symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading', priceFilter: { tickSize: '0.1' } }] } };
          }
          const cursor = u.searchParams.get('cursor');
          const list = cursor
            ? [{ symbol: 'ETHUSDT', baseCoin: 'ETH', quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearPerpetual', priceFilter: { tickSize: '0.01' } }]
            : [
                { symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'Trading', contractType: 'LinearPerpetual', priceFilter: { tickSize: '0.10' } },
                { symbol: 'BTC-26DEC26', baseCoin: 'BTC', quoteCoin: 'USDC', status: 'Trading', contractType: 'LinearFutures', priceFilter: { tickSize: '0.5' } },
              ];
          return { retCode: 0, retMsg: 'OK', result: { list, nextPageCursor: cursor ? '' : 'pagina2' } };
        },
      },
      calls,
    );
    const b = new BybitProvider({ fetch: fetchFn, WebSocket: FakeSocket as never });
    const list = await b.symbols();
    expect(list.map((s) => s.symbol)).toEqual(['BYBIT:BTCUSDT', 'BYBIT:BTCUSDT.P', 'BYBIT:ETHUSDT.P']);
    expect(list[1]).toMatchObject({ type: 'futures', exchange: 'BYBIT', precision: 1, name: 'Bitcoin / TetherUS Perpetual' });
    expect(calls.filter((c) => c.includes('category=linear'))).toHaveLength(2);
    expect(calls.some((c) => c.includes('cursor=pagina2'))).toBe(true);
  });

  it('os perpétuos usam a categoria linear e juntam as atualizações parciais das cotações', async () => {
    const calls: string[] = [];
    const fetchFn = router({ '/v5/market/kline': () => ({ retCode: 0, retMsg: 'OK', result: { list: [['1800000000000', '1', '2', '0.5', '1.5', '10', '15']] } }) }, calls);
    const b = new BybitProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0 });
    await b.bars({ symbol: 'BYBIT:BTCUSDT.P', tf: 60, to: 1_800_000_060, countBack: 5 });
    expect(calls[0]).toContain('category=linear&symbol=BTCUSDT&');

    const quotes: { symbol: string; last: number; changePct: number }[] = [];
    const offBars = b.subscribeBars('BYBIT:ETHUSDT.P', 60, () => {});
    const off = b.subscribeQuotes(['BYBIT:BTCUSDT.P', 'BYBIT:BTCUSDT'], (q) => quotes.push(q));
    await tick();
    const [bars, spot, linear] = FakeSocket.all;
    expect(bars.url).toBe('wss://stream.bybit.com/v5/public/linear');
    expect(JSON.parse(bars.sent[0])).toEqual({ op: 'subscribe', args: ['kline.1.ETHUSDT'] });
    expect(spot.url).toBe('wss://stream.bybit.com/v5/public/spot');
    expect(linear.url).toBe('wss://stream.bybit.com/v5/public/linear');
    expect(JSON.parse(linear.sent[0])).toEqual({ op: 'subscribe', args: ['tickers.BTCUSDT'] });
    linear.deliver({
      topic: 'tickers.BTCUSDT',
      type: 'snapshot',
      data: { symbol: 'BTCUSDT', lastPrice: '100', prevPrice24h: '50', price24hPcnt: '1', highPrice24h: '101', lowPrice24h: '49', volume24h: '9' },
    });
    linear.deliver({ topic: 'tickers.BTCUSDT', type: 'delta', data: { symbol: 'BTCUSDT', lastPrice: '110' } });
    expect(quotes).toEqual([
      expect.objectContaining({ symbol: 'BYBIT:BTCUSDT.P', last: 100, changePct: 100 }),
      expect.objectContaining({ symbol: 'BYBIT:BTCUSDT.P', last: 110, changePct: 100, change: 60 }),
    ]);
    off();
    offBars();
  });
});

describe('okx: spot e perpétuos', () => {
  it('carrega o spot e os SWAP com margem em USDT; o volume dos SWAP é o da moeda base', async () => {
    const calls: string[] = [];
    const fetchFn = router(
      {
        '/api/v5/public/instruments': (u) =>
          u.searchParams.get('instType') === 'SPOT'
            ? { code: '0', msg: '', data: [{ instId: 'BTC-USDT', baseCcy: 'BTC', quoteCcy: 'USDT', tickSz: '0.1', state: 'live' }] }
            : {
                code: '0',
                msg: '',
                data: [
                  { instId: 'BTC-USDT-SWAP', ctValCcy: 'BTC', settleCcy: 'USDT', tickSz: '0.1', state: 'live' },
                  { instId: 'BTC-USD-SWAP', ctValCcy: 'USD', settleCcy: 'BTC', tickSz: '0.1', state: 'live' },
                ],
              },
        '/api/v5/market/candles': () => ({ code: '0', msg: '', data: [['1800000000000', '1', '2', '0.5', '1.5', '1000', '10', '15000', '1']] }),
      },
      calls,
    );
    const o = new OkxProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0 });
    const list = await o.symbols();
    expect(list.map((s) => s.symbol)).toEqual(['OKX:BTC-USDT', 'OKX:BTC-USDT-SWAP']);
    expect(list[1]).toMatchObject({ type: 'futures', currency: 'USDT', name: 'Bitcoin / TetherUS Perpetual', precision: 1 });
    const block = await o.bars({ symbol: 'OKX:BTC-USDT-SWAP', tf: 60, to: 1_800_000_060, countBack: 1 });
    expect(block.bars[0].volume).toBe(10);
    expect(calls.some((c) => c.includes('instId=BTC-USDT-SWAP&bar=1m'))).toBe(true);
  });
});

describe('coinbase', () => {
  const NOW = 1_800_000_000;

  /** Velas de `granularity` de `floor` até agora (das mais novas para as mais antigas), com um buraco opcional. */
  const fakeCandles = (calls: string[], floor: number, gap?: [number, number], seen: Record<string, string>[] = []) =>
    router(
      {
        '/products/': (u, init) => {
          seen.push(init?.headers as Record<string, string>);
          const g = Number(u.searchParams.get('granularity'));
          const start = Date.parse(u.searchParams.get('start')!) / 1000;
          const end = Date.parse(u.searchParams.get('end')!) / 1000;
          expect((end - start) / g).toBeLessThan(300);
          const rows: number[][] = [];
          for (let t = Math.floor(end / g) * g; t >= Math.max(start, floor); t -= g) {
            if (gap && t >= gap[0] && t < gap[1]) continue;
            rows.push([t, 1, 3, 2, 2.5, 1]);
          }
          return rows;
        },
      },
      calls,
    );

  it('pagina 300 velas de cada vez e acaba no início da cotação', async () => {
    const calls: string[] = [];
    const seen: Record<string, string>[] = [];
    const c = new CoinbaseProvider({ fetch: fakeCandles(calls, NOW - 60 * 1000, undefined, seen), now: () => NOW * 1000, pageDelayMs: 0 });
    const first = await c.bars({ symbol: 'COINBASE:BTC-USD', tf: 60, to: NOW, countBack: 700 });
    expect(first.bars).toHaveLength(700);
    expect(first.noMore).toBe(false);
    expect(calls).toHaveLength(3);
    expect(calls[0]).toContain('/products/BTC-USD/candles?granularity=60&');
    expect(seen[0]['User-Agent']).toBeTruthy();
    for (let i = 1; i < first.bars.length; i++) expect(first.bars[i].time - first.bars[i - 1].time).toBe(60);
    expect(first.bars[first.bars.length - 1]).toEqual({ time: NOW - 60, open: 2, high: 3, low: 1, close: 2.5, volume: 1 });

    const older = await c.bars({ symbol: 'COINBASE:BTC-USD', tf: 60, to: first.bars[0].time, countBack: 1000 });
    expect(older.noMore).toBe(true);
    expect(older.bars).toHaveLength(300);
    expect(older.bars[0].time).toBe(NOW - 60 * 1000);
  });

  it('salta os buracos sem negócios com a ajuda dos dias', async () => {
    const calls: string[] = [];
    // Uma semana sem nada em 1 min: dezenas de páginas vazias se se fosse página a página.
    const gap: [number, number] = [NOW - 86400 * 8, NOW - 86400];
    const c = new CoinbaseProvider({ fetch: fakeCandles(calls, 0, gap), now: () => NOW * 1000, pageDelayMs: 0 });
    const block = await c.bars({ symbol: 'COINBASE:ETH-USD', tf: 60, to: NOW - 86400, countBack: 100 });
    expect(block.bars).toHaveLength(100);
    expect(block.bars[block.bars.length - 1].time).toBe(gap[0] - 60);
    expect(calls.length).toBeLessThanOrEqual(4);
  });

  it('junta 4 h a partir de 1 h e semanas a partir de dias, só com períodos completos', async () => {
    expect(coinbaseGranularity(14400)).toBe(3600);
    expect(coinbaseGranularity(604800)).toBe(86400);
    expect(coinbaseGranularity(180)).toBe(60);
    expect(() => coinbaseGranularity(42)).toThrow(/não suportado/);
    const calls: string[] = [];
    const c = new CoinbaseProvider({ fetch: fakeCandles(calls, 0), now: () => NOW * 1000, pageDelayMs: 0 });
    const to = Math.floor(NOW / 14400) * 14400;
    const four = await c.bars({ symbol: 'COINBASE:BTC-USD', tf: 14400, to, countBack: 100 });
    expect(four.bars).toHaveLength(100);
    expect(calls[0]).toContain('granularity=3600');
    for (const b of four.bars) {
      expect(b.time % 14400).toBe(0);
      expect(b.volume).toBe(4);
    }
    const weeks = await c.bars({ symbol: 'COINBASE:BTC-USD', tf: 604800, to: NOW, countBack: 10 });
    expect(weeks.bars).toHaveLength(10);
    for (const b of weeks.bars.slice(0, -1)) {
      expect(new Date(b.time * 1000).getUTCDay()).toBe(1);
      expect(b.volume).toBe(7);
    }
  });

  it('junta os negócios na vela em curso', () => {
    let r = applyTrade(null, 60, 120.5, 10, 1);
    expect(r.bar).toEqual({ time: 120, open: 10, high: 10, low: 10, close: 10, volume: 1 });
    r = applyTrade(r.bar, 60, 130, 12, 2);
    expect(r.bar).toMatchObject({ high: 12, close: 12, volume: 3 });
    const old = applyTrade(r.bar, 60, 100, 1, 1);
    expect(old.changed).toBe(false);
    const next = applyTrade(r.bar, 60, 185, 9, 1);
    expect(next.closed).toMatchObject({ time: 120, close: 12 });
    expect(next.bar).toEqual({ time: 180, open: 9, high: 9, low: 9, close: 9, volume: 1 });
  });

  it('velas em tempo real: começa na vela da REST e junta os negócios do canal matches', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout', 'clearInterval'] });
    let now = (NOW + 30) * 1000;
    const fetchFn = router({ '/products/': () => [[NOW, 1, 3, 2, 2.5, 5]] });
    const c = new CoinbaseProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, now: () => now, emitMs: 100 });
    const bars: Bar[] = [];
    const off = c.subscribeBars('COINBASE:BTC-USD', 60, (b) => bars.push(b));
    await vi.advanceTimersByTimeAsync(1);
    const socket = FakeSocket.all[0];
    expect(socket.url).toBe('wss://ws-feed.exchange.coinbase.com');
    expect(JSON.parse(socket.sent[0])).toEqual({
      type: 'subscribe',
      channels: [
        { name: 'matches', product_ids: ['BTC-USD'] },
        { name: 'heartbeat', product_ids: ['BTC-USD'] },
      ],
    });
    expect(bars[bars.length - 1]).toEqual({ time: NOW, open: 2, high: 3, low: 1, close: 2.5, volume: 5 });
    const match = (t: number, price: string, size: string) =>
      socket.deliver({ type: 'match', product_id: 'BTC-USD', price, size, time: new Date(t * 1000).toISOString() });
    match(NOW + 40, '4', '1');
    match(NOW + 41, '3.5', '1');
    socket.deliver({ type: 'heartbeat', product_id: 'BTC-USD' });
    await vi.advanceTimersByTimeAsync(150);
    expect(bars[bars.length - 1]).toEqual({ time: NOW, open: 2, high: 4, low: 1, close: 3.5, volume: 7 });
    const count = bars.length;
    now = (NOW + 61) * 1000;
    match(NOW + 61, '5', '2');
    // A vela nova vai logo, sem esperar pelo temporizador.
    expect(bars.length).toBe(count + 1);
    expect(bars[bars.length - 1]).toEqual({ time: NOW + 60, open: 5, high: 5, low: 5, close: 5, volume: 2 });
    off();
  });

  it('cotações do canal ticker, em mensagens de 100 produtos', async () => {
    const c = new CoinbaseProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const ids = Array.from({ length: 150 }, (_, i) => `COINBASE:C${i}-USD`);
    const quotes: { symbol: string; change: number; changePct: number }[] = [];
    const off = c.subscribeQuotes(['COINBASE:BTC-USD', ...ids, 'BTCUSDT'], (q) => quotes.push(q));
    await tick();
    const socket = FakeSocket.all[0];
    expect(socket.sent).toHaveLength(2);
    const first = JSON.parse(socket.sent[0]);
    expect(first.channels[0].product_ids).toHaveLength(100);
    expect(first.channels[1]).toEqual({ name: 'heartbeat', product_ids: ['BTC-USD'] });
    socket.deliver({ type: 'ticker', product_id: 'BTC-USD', price: '110', open_24h: '100', high_24h: '111', low_24h: '99', volume_24h: '3', best_bid: '109', best_ask: '111' });
    expect(quotes).toEqual([expect.objectContaining({ symbol: 'COINBASE:BTC-USD', change: 10, changePct: 10, volume: 3 })]);
    off();
  });

  it('verifica a REST e o WebSocket, sem chave', async () => {
    const c = new CoinbaseProvider({ fetch: router({ '/time': () => ({ iso: 'x', epoch: 1 }) }), WebSocket: FakeSocket as never });
    const pending = c.probe(null);
    await tick();
    FakeSocket.all[0].deliver({ type: 'ticker', product_id: 'BTC-USD', price: '1' });
    const checks = await pending;
    expect(checks.map((x) => [x.id, x.status])).toEqual([
      ['coinbase.rest', 'online'],
      ['coinbase.ws', 'online'],
    ]);
  });

  it('sem rede fica com a lista de recurso', async () => {
    const c = new CoinbaseProvider({ fetch: offline });
    expect(await c.symbols()).toEqual(COINBASE_SYMBOLS);
  });
});

describe('catálogo de símbolos', () => {
  const sym = (symbol: string): MarketSymbol => ({ symbol, precision: 2, provider: 'binance' });

  it('um só pedido para carregamentos ao mesmo tempo; volta a pedir passado o prazo, sem fazer esperar', async () => {
    let now = 0;
    let loads = 0;
    let resolveLoad: (list: MarketSymbol[]) => void = () => {};
    const catalog = new SymbolCatalog(
      [
        {
          load: () => {
            loads++;
            return new Promise<MarketSymbol[]>((r) => (resolveLoad = r));
          },
          fallback: [sym('FALLBACK')],
        },
      ],
      { ttlMs: 1000, now: () => now },
    );
    const a = catalog.list();
    const b = catalog.list();
    resolveLoad([sym('A')]);
    expect((await a).map((s) => s.symbol)).toEqual(['A']);
    expect(await b).toBe(await a);
    expect(loads).toBe(1);
    expect(await catalog.list()).toBe(await a); // dentro do prazo: nada
    expect(loads).toBe(1);
    now = 1000;
    const stale = await catalog.list(); // passou o prazo: devolve a que tem e atualiza em fundo
    expect(stale.map((s) => s.symbol)).toEqual(['A']);
    expect(loads).toBe(2);
    resolveLoad([sym('B')]);
    await tick();
    expect((await catalog.list()).map((s) => s.symbol)).toEqual(['B']);
    expect(catalog.has('B')).toBe(true);
    expect(catalog.has('A')).toBe(false);
  });

  it('quando falha fica a última boa (ou a de recurso) e tenta outra vez mais tarde', async () => {
    let now = 0;
    let fail = true;
    let loads = 0;
    const catalog = new SymbolCatalog(
      [
        {
          load: async () => {
            loads++;
            if (fail) throw new Error('sem rede');
            return [sym('GOOD')];
          },
          fallback: [sym('FALLBACK')],
        },
        { load: async () => [sym('OTHER')], fallback: [] },
      ],
      { ttlMs: 10_000, retryMs: 100, now: () => now },
    );
    expect((await catalog.list()).map((s) => s.symbol)).toEqual(['FALLBACK', 'OTHER']);
    await catalog.list();
    expect(loads).toBe(1); // ainda não passou o tempo de nova tentativa
    now = 100;
    fail = false;
    await catalog.list();
    await tick();
    expect((await catalog.list()).map((s) => s.symbol)).toEqual(['GOOD', 'OTHER']);
    now = 20_000;
    fail = true;
    await catalog.list();
    await tick();
    expect((await catalog.list()).map((s) => s.symbol)).toEqual(['GOOD', 'OTHER']);
  });
});

describe('market: encaminhamento dos novos símbolos', () => {
  const market = () =>
    new Market(
      createProviders({
        simulator: { historyDays: 1 },
        binance: { fetch: offline },
        bybit: { fetch: offline },
        okx: { fetch: offline },
        coinbase: { fetch: offline },
        yahoo: { fetch: offline },
        eastmoney: { fetch: offline },
        mexc: { fetch: offline },
        bitget: { fetch: offline },
        bitstamp: { fetch: offline },
        hyperliquid: { fetch: offline },
        biquote: { fetch: offline },
        oanda: { fetch: offline },
        tqsdk: { fetch: offline },
      }),
    );

  it('cada formato vai para a sua fonte, mesmo fora das listas', async () => {
    const m = market();
    const cases: [string, string][] = [
      ['BTCUSDT', 'binance'],
      ['BTCUSDT.P', 'binance'],
      ['1000PEPEUSDT.P', 'binance'],
      ['BYBIT:BTCUSDT', 'bybit'],
      ['BYBIT:BTCUSDT.P', 'bybit'],
      ['BYBIT:NEWUSDT.P', 'bybit'],
      ['OKX:BTC-USDT', 'okx'],
      ['OKX:BTC-USDT-SWAP', 'okx'],
      ['OKX:NEW-USDT-SWAP', 'okx'],
      ['COINBASE:BTC-USD', 'coinbase'],
      ['COINBASE:NEW-EUR', 'coinbase'],
      ['AAPL', 'yahoo'],
    ];
    for (const [symbol, id] of cases) expect([symbol, (await m.providerFor(symbol)).id]).toEqual([symbol, id]);
    m.close();
  });

  it('devolve a mesma lista enquanto nenhuma fonte muda', async () => {
    const m = market();
    const a = await m.symbols();
    const b = await m.symbols();
    expect(b).toBe(a);
    expect(a.some((s) => s.symbol === 'BTCUSDT.P' && s.type === 'futures')).toBe(true);
    expect(a.some((s) => s.symbol === 'COINBASE:BTC-USD')).toBe(true);
    m.close();
  });
});
