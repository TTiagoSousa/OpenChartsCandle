import { afterEach, describe, expect, it } from 'vitest';
import { depthStats, depthSteps, groupDepth, OrderBook, stepDecimals, supportsDepth, throttle, type DepthBook, type DepthEvent } from './providers/depth';
import { crc32 as zlibCrc32 } from 'node:zlib';
import { binanceDepth, bybitDepth, coinbaseDepth, crc32, okxChecksum, okxDepth } from './providers/depth-feeds';
import { buildOptionsChain, DeribitOptions, deribitOptions, maxPain, parseDeribitName, putCallRatio } from './providers/deribit';
import { BinanceProvider } from './providers/binance';
import { resetRests } from './providers/http';
import { createProviders, Market } from './providers/registry';

/** Um WebSocket falso: guarda o que se manda e deixa os testes entregar mensagens. */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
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
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  close() {
    this.readyState = 3;
  }
}

const WS = FakeSocket as unknown as typeof WebSocket;
const tick = () => new Promise((r) => setTimeout(r, 5));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Um `fetch` falso que responde pelo caminho (o primeiro prefixo que bate). */
function router(routes: Record<string, (u: URL) => unknown>, calls: string[] = []): typeof fetch {
  return (async (url: string) => {
    calls.push(url);
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => (u.host + u.pathname).startsWith(k) || u.pathname.startsWith(k));
    if (!key) return json({ msg: 'NotFound' }, 404);
    const body = routes[key](u);
    return body instanceof Response ? body : json(body);
  }) as typeof fetch;
}

/** Recolhe os livros que saem; `last` é o mais recente. */
function collector() {
  const books: DepthBook[] = [];
  return { books, onBook: (b: DepthBook) => books.push(b), last: () => books[books.length - 1] };
}

afterEach(() => {
  FakeSocket.all = [];
  resetRests();
});

describe('livro local', () => {
  it('aplica a fotografia e as diferenças, apaga com quantidade 0 e ordena os lados', () => {
    const book = new OrderBook();
    book.reset(
      [
        ['100', '1'],
        ['99', '2'],
      ],
      [
        ['101', '1'],
        ['102', '3'],
      ],
    );
    book.apply([['100', '0'], ['99.5', '4']], [['100.5', '2']]);
    book.update('ask', '102', 0);
    expect(book.top(5)).toEqual({
      bids: [
        { price: 99.5, size: 4 },
        { price: 99, size: 2 },
      ],
      asks: [
        { price: 100.5, size: 2 },
        { price: 101, size: 1 },
      ],
    });
  });

  it('converte contratos e corta os níveis mais longe quando passam do limite', () => {
    const book = new OrderBook(2);
    book.reset([['10', '100'], ['9', '1'], ['8', '1'], ['7', '1'], ['6', '1']], [], 0.01);
    const { bids } = book.top(10);
    expect(bids.map((b) => b.price)).toEqual([10, 9]);
    expect(bids[0].size).toBeCloseTo(1);
  });

  it('agrupa compras para baixo e vendas para cima, sem cruzar o livro', () => {
    const book: DepthBook = {
      symbol: 'X',
      time: 0,
      bids: [
        { price: 100.3, size: 1 },
        { price: 100.1, size: 2 },
        { price: 99.9, size: 3 },
      ],
      asks: [
        { price: 100.4, size: 1 },
        { price: 100.5, size: 2 },
        { price: 101.2, size: 5 },
      ],
    };
    const g = groupDepth(book, 0.5);
    expect(g.bids).toEqual([
      { price: 100, size: 3 },
      { price: 99.5, size: 3 },
    ]);
    expect(g.asks).toEqual([
      { price: 100.5, size: 3 },
      { price: 101.5, size: 5 },
    ]);
    expect(groupDepth(book, 0.1, 1).asks).toEqual([{ price: 100.4, size: 1 }]);
    // 0.3 / 0.1 dá 2.9999999999999996: tem de ficar no degrau 0.3.
    expect(groupDepth({ ...book, bids: [{ price: 0.3, size: 1 }], asks: [] }, 0.1).bids[0].price).toBe(0.3);
  });

  it('oferece múltiplos do passo e calcula a diferença e o meio', () => {
    expect(depthSteps(0.01).slice(0, 5)).toEqual([0.01, 0.02, 0.05, 0.1, 0.25]);
    expect(stepDecimals(0.05)).toBe(2);
    expect(stepDecimals(10)).toBe(0);
    expect(depthStats({ bids: [{ price: 99, size: 1 }], asks: [{ price: 101, size: 1 }] })).toEqual({ bestBid: 99, bestAsk: 101, spread: 2, mid: 100 });
    expect(supportsDepth({ exchange: 'BYBIT' })).toBe(true);
    expect(supportsDepth({ exchange: 'NASDAQ' })).toBe(false);
  });

  it('manda no máximo uma vez por intervalo', async () => {
    let n = 0;
    const t = throttle(40, () => n++);
    t.mark();
    t.mark();
    t.mark();
    expect(n).toBe(1);
    await new Promise((r) => setTimeout(r, 60));
    expect(n).toBe(2);
    t.mark();
    t.stop();
    await new Promise((r) => setTimeout(r, 60));
    expect(n).toBe(2);
  });
});

describe('Binance', () => {
  it('spot: guarda as diferenças, pede a fotografia, descarta as velhas e aplica as seguintes', async () => {
    const calls: string[] = [];
    const fetchFn = router(
      { '/api/v3/depth': () => ({ lastUpdateId: 100, bids: [['100', '1']], asks: [['101', '1']] }) },
      calls,
    );
    const out = collector();
    const stop = binanceDepth({ symbol: 'BTCUSDT', native: 'BTCUSDT', futures: false, levels: 10, onBook: out.onBook, WS, fetch: fetchFn, emitMs: 0 });
    await tick();
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://stream.binance.com:9443/ws/btcusdt@depth@100ms');
    ws.deliver({ e: 'depthUpdate', U: 95, u: 99, b: [['100', '9']], a: [] }); // mais velha do que a fotografia
    ws.deliver({ e: 'depthUpdate', U: 100, u: 102, b: [['99', '2']], a: [] });
    await tick();
    expect(calls[0]).toContain('api.binance.com/api/v3/depth?symbol=BTCUSDT&limit=1000');
    ws.deliver({ e: 'depthUpdate', U: 103, u: 104, b: [], a: [['101', '0'], ['102', '5']] });
    expect(out.last().bids).toEqual([
      { price: 100, size: 1 },
      { price: 99, size: 2 },
    ]);
    expect(out.last().asks).toEqual([{ price: 102, size: 5 }]);
    stop();
  });

  it('spot: um buraco na sequência pede outra fotografia', async () => {
    const calls: string[] = [];
    let snapshotId = 100;
    const fetchFn = router({ '/api/v3/depth': () => ({ lastUpdateId: snapshotId, bids: [['100', String(snapshotId)]], asks: [] }) }, calls);
    const out = collector();
    const stop = binanceDepth({ symbol: 'BTCUSDT', native: 'BTCUSDT', futures: false, levels: 10, onBook: out.onBook, WS, fetch: fetchFn, emitMs: 0 });
    await tick();
    const ws = FakeSocket.all[0];
    ws.deliver({ U: 101, u: 101, b: [], a: [] });
    await tick();
    expect(calls).toHaveLength(1);
    const before = out.books.length;
    snapshotId = 200;
    ws.deliver({ U: 150, u: 151, b: [['1', '1']], a: [] }); // falta 102–149
    expect(out.books.length).toBe(before); // o buraco não sai para o ecrã
    ws.deliver({ U: 199, u: 201, b: [], a: [] });
    await tick();
    expect(calls).toHaveLength(2);
    expect(out.last().bids).toEqual([{ price: 100, size: 200 }]);
    stop();
  });

  it('futuros: segue o pu e recomeça quando não bate', async () => {
    const calls: string[] = [];
    const fetchFn = router({ '/fapi/v1/depth': () => ({ lastUpdateId: 50, bids: [['10', '1']], asks: [['11', '1']] }) }, calls);
    const out = collector();
    const stop = binanceDepth({ symbol: 'BTCUSDT.P', native: 'BTCUSDT', futures: true, levels: 10, onBook: out.onBook, WS, fetch: fetchFn, emitMs: 0 });
    await tick();
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://fstream.binance.com/public/ws/btcusdt@depth@100ms');
    ws.deliver({ U: 40, u: 55, pu: 39, b: [['10', '2']], a: [] }); // cobre a fotografia (U ≤ 50 ≤ u)
    await tick();
    expect(calls[0]).toContain('fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT');
    ws.deliver({ U: 56, u: 60, pu: 55, b: [['9', '1']], a: [] });
    expect(out.last().bids).toEqual([
      { price: 10, size: 2 },
      { price: 9, size: 1 },
    ]);
    ws.deliver({ U: 70, u: 75, pu: 65, b: [], a: [] }); // pu ≠ 60
    ws.deliver({ U: 76, u: 80, pu: 75, b: [], a: [] });
    await tick();
    expect(calls).toHaveLength(2);
    stop();
  });

  it('o provider da Binance encaminha o livro pelo símbolo (.P = futuros)', async () => {
    const provider = new BinanceProvider({ WebSocket: WS, fetch: router({}), symbols: [] });
    const stop = provider.subscribeDepth('ETHUSDT.P', 20, () => undefined);
    await tick();
    expect(FakeSocket.all[0].url).toContain('fstream.binance.com/public/ws/ethusdt@depth@100ms');
    stop();
  });
});

describe('Bybit', () => {
  it('fotografia, diferenças seguidas e nova subscrição quando falta uma', async () => {
    const out = collector();
    const stop = bybitDepth({ symbol: 'BYBIT:BTCUSDT.P', native: 'BTCUSDT', category: 'linear', levels: 10, onBook: out.onBook, WS, emitMs: 0 });
    await tick();
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://stream.bybit.com/v5/public/linear');
    expect(JSON.parse(ws.sent[0])).toEqual({ op: 'subscribe', args: ['orderbook.200.BTCUSDT'] });
    const topic = 'orderbook.200.BTCUSDT';
    ws.deliver({ topic, type: 'snapshot', data: { s: 'BTCUSDT', b: [['100', '1']], a: [['101', '1']], u: 10 } });
    ws.deliver({ topic, type: 'delta', data: { s: 'BTCUSDT', b: [['100', '0'], ['99', '3']], a: [], u: 11 } });
    expect(out.last().bids).toEqual([{ price: 99, size: 3 }]);
    const shown = out.books.length;
    ws.deliver({ topic, type: 'delta', data: { b: [['98', '1']], a: [], u: 13 } }); // falta o 12
    expect(ws.sent.slice(1).map((m) => JSON.parse(m).op)).toEqual(['unsubscribe', 'subscribe']);
    ws.deliver({ topic, type: 'delta', data: { b: [['97', '1']], a: [], u: 14 } }); // ignorada até à fotografia
    expect(out.books.length).toBe(shown);
    ws.deliver({ topic, type: 'snapshot', data: { b: [['95', '1']], a: [['96', '1']], u: 1 } });
    expect(out.last().bids).toEqual([{ price: 95, size: 1 }]);
    stop();
  });
});

describe('OKX', () => {
  it('perpétuos: converte contratos com o ctVal e segue o prevSeqId', async () => {
    const calls: string[] = [];
    const fetchFn = router({ '/api/v5/public/instruments': () => ({ code: '0', data: [{ instId: 'BTC-USDT-SWAP', ctVal: '0.01' }] }) }, calls);
    const out = collector();
    const stop = okxDepth({ symbol: 'OKX:BTC-USDT-SWAP', instId: 'BTC-USDT-SWAP', levels: 10, onBook: out.onBook, WS, fetch: fetchFn, emitMs: 0 });
    await tick();
    await tick();
    expect(calls[0]).toContain('instType=SWAP&instId=BTC-USDT-SWAP');
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://ws.okx.com/ws/v5/public');
    const arg = { channel: 'books', instId: 'BTC-USDT-SWAP' };
    ws.deliver({ arg, action: 'snapshot', data: [{ bids: [['100', '200', '0', '3']], asks: [['101', '100', '0', '1']], seqId: 5, prevSeqId: -1 }] });
    expect(out.last().bids[0].size).toBeCloseTo(2);
    ws.deliver({ arg, action: 'update', data: [{ bids: [['99', '50', '0', '1']], asks: [], seqId: 7, prevSeqId: 5 }] });
    expect(out.last().bids.map((b) => b.price)).toEqual([100, 99]);
    ws.deliver({ arg, action: 'update', data: [{ bids: [], asks: [], seqId: 9, prevSeqId: 8 }] }); // falta o 8
    expect(ws.sent.slice(1).map((m) => JSON.parse(m).op)).toEqual(['unsubscribe', 'subscribe']);
    stop();
  });

  it('checksum: CRC32 do zlib, com sinal, dos 25 melhores alternados', () => {
    expect(crc32('3366.1:7:3366.8:9')).toBe(zlibCrc32('3366.1:7:3366.8:9') | 0);
    const side = (l: [string, string][]) => new Map(l.map((x) => [Number(x[0]), x] as [number, [string, string]]));
    // Mais compras do que vendas: as que sobram vão no fim, pela ordem.
    const bids = side([['99', '2'], ['100', '1.50'], ['98', '3']]);
    const asks = side([['101', '4']]);
    expect(okxChecksum(bids, asks)).toBe(zlibCrc32('100:1.50:101:4:99:2:98:3') | 0);
  });

  it('checksum errado volta a subscrever; 0 (o que a OKX manda hoje) não se verifica', async () => {
    const out = collector();
    const stop = okxDepth({ symbol: 'OKX:BTC-USDT', instId: 'BTC-USDT', levels: 10, onBook: out.onBook, WS, emitMs: 0 });
    await tick();
    const ws = FakeSocket.all[0];
    const arg = { channel: 'books', instId: 'BTC-USDT' };
    const good = zlibCrc32('100:1:101:2') | 0;
    ws.deliver({ arg, action: 'snapshot', data: [{ bids: [['100', '1', '0', '1']], asks: [['101', '2', '0', '1']], seqId: 1, checksum: good }] });
    expect(out.books).toHaveLength(1);
    ws.deliver({ arg, action: 'update', data: [{ bids: [['99', '5', '0', '1']], asks: [], seqId: 2, prevSeqId: 1, checksum: 0 }] });
    expect(out.last().bids).toHaveLength(2);
    expect(ws.sent).toHaveLength(1);
    ws.deliver({ arg, action: 'update', data: [{ bids: [['98', '1', '0', '1']], asks: [], seqId: 3, prevSeqId: 2, checksum: 12345 }] });
    expect(out.last().bids).toHaveLength(2); // não aplicada
    expect(ws.sent.slice(1).map((m) => JSON.parse(m).op)).toEqual(['unsubscribe', 'subscribe']);
    stop();
  });

  it('spot: não pede o valor do contrato', async () => {
    const calls: string[] = [];
    const out = collector();
    const stop = okxDepth({ symbol: 'OKX:BTC-USDT', instId: 'BTC-USDT', levels: 10, onBook: out.onBook, WS, fetch: router({}, calls), emitMs: 0 });
    await tick();
    const ws = FakeSocket.all[0];
    ws.deliver({ arg: { channel: 'books', instId: 'BTC-USDT' }, action: 'snapshot', data: [{ bids: [['100', '2', '0', '1']], asks: [], seqId: 1 }] });
    expect(calls).toEqual([]);
    expect(out.last().bids).toEqual([{ price: 100, size: 2 }]);
    stop();
  });
});

describe('Coinbase', () => {
  it('fotografia do level2_batch e mudanças com o lado', async () => {
    const out = collector();
    const stop = coinbaseDepth({ symbol: 'COINBASE:BTC-USD', product: 'BTC-USD', levels: 10, onBook: out.onBook, WS, emitMs: 0 });
    await tick();
    const ws = FakeSocket.all[0];
    expect(JSON.parse(ws.sent[0])).toMatchObject({ type: 'subscribe', product_ids: ['BTC-USD'], channels: ['level2_batch', 'heartbeat'] });
    ws.deliver({ type: 'l2update', product_id: 'BTC-USD', changes: [['buy', '1', '1']] }); // antes da fotografia: ignorada
    expect(out.books).toHaveLength(0);
    ws.deliver({ type: 'snapshot', product_id: 'BTC-USD', bids: [['100', '1']], asks: [['101', '2']] });
    ws.deliver({ type: 'l2update', product_id: 'BTC-USD', changes: [['sell', '101', '0'], ['sell', '102', '1.5'], ['buy', '100.5', '3']] });
    expect(out.last()).toMatchObject({
      symbol: 'COINBASE:BTC-USD',
      bids: [
        { price: 100.5, size: 3 },
        { price: 100, size: 1 },
      ],
      asks: [{ price: 102, size: 1.5 }],
    });
    stop();
  });
});

describe('Market.subscribeDepth', () => {
  it('diz quando o símbolo não tem livro', async () => {
    const market = new Market(createProviders(), (id) => id === 'simulator');
    const events: DepthEvent[] = [];
    const stop = market.subscribeDepth('SIMBTC', 50, (e) => events.push(e));
    await tick();
    expect(events[0]?.type).toBe('error');
    stop();
    market.close();
  });
});

describe('Deribit', () => {
  it('lê os nomes das opções', () => {
    expect(parseDeribitName('BTC-27DEC26-90000-C')).toEqual({ expiryCode: '27DEC26', expiry: Date.UTC(2026, 11, 27, 8), strike: 90000, call: true });
    expect(parseDeribitName('ETH-3JAN27-2500-P')).toMatchObject({ expiry: Date.UTC(2027, 0, 3, 8), strike: 2500, call: false });
    expect(parseDeribitName('XRP_USDC-3JAN27-0d55-C')?.strike).toBe(0.55);
    expect(parseDeribitName('BTC-PERPETUAL')).toBeNull();
    expect(parseDeribitName('BTC-31FEB27-1000-C')).toBeNull();
    expect(parseDeribitName('BTC-27DEC26-90000-X')).toBeNull();
  });

  it('dor máxima e rácio put/call', () => {
    const strikes = [
      { strike: 90, callOi: 0, putOi: 10 },
      { strike: 100, callOi: 5, putOi: 5 },
      { strike: 110, callOi: 10, putOi: 0 },
    ];
    expect(maxPain(strikes)).toBe(100);
    expect(maxPain([{ strike: 100, callOi: 100, putOi: 0 }, { strike: 120, callOi: 0, putOi: 1 }])).toBe(100);
    expect(putCallRatio(10, 5)).toBe(0.5);
    expect(putCallRatio(0, 5)).toBeNull();
  });

  it('junta por vencimento, tira os vencidos e escolhe a volatilidade fora do dinheiro', () => {
    const now = Date.UTC(2026, 11, 19);
    const rows = [
      { instrument_name: 'BTC-27DEC26-90-C', open_interest: 1, mark_iv: 60, underlying_price: 100, estimated_delivery_price: 99 },
      { instrument_name: 'BTC-27DEC26-90-P', open_interest: 4, mark_iv: 70, underlying_price: 100, estimated_delivery_price: 99 },
      { instrument_name: 'BTC-27DEC26-110-C', open_interest: 3, mark_iv: 55, underlying_price: 100, estimated_delivery_price: 99 },
      { instrument_name: 'BTC-27DEC26-110-P', open_interest: 0, mark_iv: 58, underlying_price: 100, estimated_delivery_price: 99 },
      { instrument_name: 'BTC-18DEC26-100-C', open_interest: 9, mark_iv: 50, underlying_price: 100 }, // já venceu
      { instrument_name: 'BTC-27MAR27-100-C', open_interest: 2, mark_iv: 0, underlying_price: 100 }, // sem IV
      { instrument_name: 'lixo', open_interest: 2, mark_iv: 50, underlying_price: 100 },
    ];
    const chain = buildOptionsChain('BTC', deribitOptions(rows), now);
    expect(chain.index).toBe(99);
    expect(chain.expiries).toHaveLength(1);
    const e = chain.expiries[0];
    expect(e).toMatchObject({ code: '27DEC26', callOi: 4, putOi: 4, putCallRatio: 1, underlying: 100 });
    expect(e.strikes.map((s) => [s.strike, s.iv])).toEqual([
      [90, 70],
      [110, 55],
    ]);
    expect(e.maxPain).toBe(90);
  });

  it('guarda a resposta 30 s e faz um só pedido de cada vez', async () => {
    let t = Date.UTC(2026, 11, 19);
    const calls: string[] = [];
    const fetchFn = router(
      {
        '/api/v2/public/get_book_summary_by_currency': () => ({
          result: [{ instrument_name: 'ETH-27DEC26-3000-C', open_interest: 10, mark_iv: 65, underlying_price: 3100 }],
        }),
      },
      calls,
    );
    const deribit = new DeribitOptions({ fetch: fetchFn, now: () => t });
    const [a, b] = await Promise.all([deribit.chain('ETH'), deribit.chain('ETH')]);
    expect(a).toBe(b);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=ETH&kind=option');
    t += 10_000;
    await deribit.chain('ETH');
    expect(calls).toHaveLength(1);
    t += 25_000;
    const c = await deribit.chain('ETH');
    expect(calls).toHaveLength(2);
    expect(c.expiries[0].strikes[0]).toMatchObject({ strike: 3000, callOi: 10, iv: 65 });
  });

  it('um erro não fica guardado', async () => {
    let fail = true;
    const fetchFn = router({
      '/api/v2/public': () => (fail ? json({ error: { message: 'down' } }, 500) : { result: [] }),
    });
    const deribit = new DeribitOptions({ fetch: fetchFn });
    await expect(deribit.chain('BTC')).rejects.toThrow();
    fail = false;
    await expect(deribit.chain('BTC')).resolves.toMatchObject({ currency: 'BTC', expiries: [] });
  });
});
