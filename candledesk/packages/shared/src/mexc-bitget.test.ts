import { afterEach, describe, expect, it, vi } from 'vitest';
import { BITGET_PERP_SYMBOLS, BITGET_SYMBOLS, BitgetProvider, bitgetPerpSymbols, bitgetSpotSymbols } from './providers/bitget';
import { HttpError, resetRests } from './providers/http';
import { MEXC_PERP_SYMBOLS, MEXC_SYMBOLS, MexcProvider, mexcPerpSymbols, mexcSpotSymbols } from './providers/mexc';
import { parseMexcPush, pbFields } from './providers/mexc-proto';
import type { Bar, Quote } from './types';

/** Um WebSocket falso: guarda o que se manda e deixa os testes entregar mensagens (texto ou binárias). */
class FakeSocket {
  static all: FakeSocket[] = [];
  readyState = 0;
  binaryType = 'blob';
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
    this.onmessage?.({ data: typeof data === 'string' || data instanceof ArrayBuffer ? data : JSON.stringify(data) });
  }
  /** Perde a ligação (como se a rede caísse). */
  drop() {
    this.readyState = 3;
    this.onclose?.();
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

// Um escritor mínimo de protobuf, para fazer as mensagens dos streams spot da MEXC.
const enc = new TextEncoder();
function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
}
function pb(fields: [number, string | number | number[]][]): number[] {
  const out: number[] = [];
  for (const [num, value] of fields) {
    if (typeof value === 'number') out.push(...varint(num * 8), ...varint(value));
    else {
      const bytes = typeof value === 'string' ? [...enc.encode(value)] : value;
      out.push(...varint(num * 8 + 2), ...varint(bytes.length), ...bytes);
    }
  }
  return out;
}
const buffer = (bytes: number[]) => new Uint8Array(bytes).buffer;
const klinePush = (channel: string, symbol: string, time: number, o: string, c: string, h: string, l: string, v: string) =>
  pb([
    [1, channel],
    [3, symbol],
    [5, 1_800_000_000_123],
    [308, pb([[1, 'Min1'], [2, time], [3, o], [4, c], [5, h], [6, l], [7, v], [8, '999'], [9, time + 60]])],
  ]);

afterEach(() => {
  FakeSocket.all = [];
  resetRests();
  vi.useRealTimers();
});

describe('listas da MEXC e da Bitget', () => {
  it('MEXC: spot em negociação com as casas decimais da cotação; perpétuos USDT em estado 0', () => {
    const spot = mexcSpotSymbols([
      { symbol: 'BTCUSDT', status: '1', baseAsset: 'BTC', quoteAsset: 'USDT', quotePrecision: 2, isSpotTradingAllowed: true },
      { symbol: 'OLDUSDT', status: '2', baseAsset: 'OLD', quoteAsset: 'USDT', quotePrecision: 4 },
      { symbol: 'DOGEUSDC', status: '1', baseAsset: 'DOGE', quoteAsset: 'USDC', quotePrecision: 5 },
    ]);
    expect(spot.map((s) => [s.symbol, s.precision])).toEqual([
      ['MEXC:BTCUSDT', 2],
      ['MEXC:DOGEUSDC', 5],
    ]);
    expect(spot[0]).toEqual({
      symbol: 'MEXC:BTCUSDT',
      name: 'Bitcoin / TetherUS',
      exchange: 'MEXC',
      type: 'crypto',
      precision: 2,
      currency: 'USDT',
      timezone: 'Etc/UTC',
      provider: 'mexc',
    });
    const perps = mexcPerpSymbols([
      { symbol: 'BTC_USDT', baseCoin: 'BTC', quoteCoin: 'USDT', state: 0, futureType: 1, priceScale: 1, contractSize: 0.0001 },
      { symbol: 'PEPE_USDT', baseCoin: 'PEPE', quoteCoin: 'USDT', state: 0, priceUnit: 1e-10 },
      { symbol: 'BTC_USD', baseCoin: 'BTC', quoteCoin: 'USD', state: 0 },
      { symbol: 'OLD_USDT', baseCoin: 'OLD', quoteCoin: 'USDT', state: 4 },
    ]);
    expect(perps.map((s) => [s.symbol, s.precision, s.type])).toEqual([
      ['MEXC:BTCUSDT.P', 1, 'futures'],
      ['MEXC:PEPEUSDT.P', 10, 'futures'],
    ]);
  });

  it('Bitget: spot online, perpétuos USDT normais (sem os de prazo), com as casas do preço', () => {
    const spot = bitgetSpotSymbols([
      { symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', status: 'online', pricePrecision: '2' },
      { symbol: 'OFFUSDT', baseCoin: 'OFF', quoteCoin: 'USDT', status: 'offline', pricePrecision: '4' },
    ]);
    expect(spot).toEqual([expect.objectContaining({ symbol: 'BITGET:BTCUSDT', precision: 2, exchange: 'BITGET', provider: 'bitget', type: 'crypto' })]);
    const perps = bitgetPerpSymbols([
      { symbol: 'BTCUSDT', baseCoin: 'BTC', quoteCoin: 'USDT', symbolStatus: 'normal', symbolType: 'perpetual', pricePlace: '1' },
      { symbol: 'BTCUSDT_261225', baseCoin: 'BTC', quoteCoin: 'USDT', symbolStatus: 'normal', symbolType: 'delivery', pricePlace: '1' },
      { symbol: 'ETHUSDT', baseCoin: 'ETH', quoteCoin: 'USDT', symbolStatus: 'maintain', symbolType: 'perpetual', pricePlace: '2' },
    ]);
    expect(perps).toEqual([expect.objectContaining({ symbol: 'BITGET:BTCUSDT.P', precision: 1, type: 'futures', name: 'Bitcoin / TetherUS Perpetual' })]);
  });

  it('carregam as duas partes, devolvem a mesma lista enquanto não muda, e sem rede ficam com a de recurso', async () => {
    const calls: string[] = [];
    const mexc = new MexcProvider({
      fetch: router(
        {
          '/api/v3/exchangeInfo': () => ({ symbols: [{ symbol: 'BTCUSDT', status: '1', baseAsset: 'BTC', quoteAsset: 'USDT', quotePrecision: 2 }] }),
          'contract.mexc.com/api/v1/contract/detail': () => ({
            success: true,
            code: 0,
            data: [{ symbol: 'BTC_USDT', baseCoin: 'BTC', quoteCoin: 'USDT', state: 0, priceScale: 1, contractSize: 0.0001 }],
          }),
        },
        calls,
      ),
      WebSocket: FakeSocket as never,
    });
    const list = await mexc.symbols();
    expect(list.map((s) => s.symbol)).toEqual(['MEXC:BTCUSDT', 'MEXC:BTCUSDT.P']);
    expect(await mexc.symbols()).toBe(list);
    expect(mexc.owns('MEXC:ANYTHING')).toBe(true);
    expect(mexc.owns('BTCUSDT')).toBe(false);

    const bitget = new BitgetProvider({ fetch: offline, WebSocket: FakeSocket as never });
    expect((await bitget.symbols()).map((s) => s.symbol)).toEqual([...BITGET_SYMBOLS, ...BITGET_PERP_SYMBOLS].map((s) => s.symbol));
    const mexcOff = new MexcProvider({ fetch: offline, WebSocket: FakeSocket as never });
    expect((await mexcOff.symbols()).map((s) => s.symbol)).toEqual([...MEXC_SYMBOLS, ...MEXC_PERP_SYMBOLS].map((s) => s.symbol));
  });
});

describe('mexc: velas', () => {
  it('spot: janelas de 500 a partir do início (startTime..endTime), a recuar até uma página vazia', async () => {
    const calls: string[] = [];
    const T = 1_800_000_000; // múltiplo de 60
    const fetchFn = router(
      {
        '/api/v3/klines': (u) => {
          const start = Number(u.searchParams.get('startTime'));
          const end = Number(u.searchParams.get('endTime'));
          const rows: unknown[] = [];
          // Há velas de T - 700 min até T.
          for (let t = start; t < end; t += 60_000) if (t >= (T - 700 * 60) * 1000) rows.push([t, '1', '2', '0.5', '1.5', '3', t + 60_000, '9']);
          return rows;
        },
      },
      calls,
    );
    const m = new MexcProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0 });
    const block = await m.bars({ symbol: 'MEXC:BTCUSDT', tf: 60, to: T, countBack: 1000 });
    expect(block.noMore).toBe(true);
    expect(block.bars).toHaveLength(700);
    expect(block.bars[0].time).toBe(T - 700 * 60);
    expect(block.bars.at(-1)!.time).toBe(T - 60);
    expect(calls[0]).toBe(`https://api.mexc.com/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=500&startTime=${(T - 500 * 60) * 1000}&endTime=${T * 1000}`);
    expect(calls[1]).toContain(`limit=500&startTime=${(T - 1000 * 60) * 1000}&endTime=${(T - 500 * 60) * 1000}`);
    expect(calls).toHaveLength(3);

    const short = await m.bars({ symbol: 'MEXC:BTCUSDT', tf: 60, to: T, countBack: 100 });
    expect(short).toMatchObject({ noMore: false });
    expect(short.bars).toHaveLength(100);
  });

  it('3 min e 2 h fazem-se juntando 1 min e 1 h; a mais antiga, talvez cortada, fica de fora', async () => {
    const calls: string[] = [];
    const T = 1_800_000_000 - (1_800_000_000 % 180);
    const fetchFn = router(
      {
        '/api/v3/klines': (u) => {
          const start = Number(u.searchParams.get('startTime'));
          const end = Number(u.searchParams.get('endTime'));
          const rows: unknown[] = [];
          for (let t = start; t < end; t += 60_000) rows.push([t, String(t / 60_000), String(t / 60_000 + 1), '0', String(t / 60_000 + 0.5), '1']);
          return rows;
        },
      },
      calls,
    );
    const m = new MexcProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0 });
    const block = await m.bars({ symbol: 'MEXC:BTCUSDT', tf: 180, to: T, countBack: 2 });
    expect(calls[0]).toContain('interval=1m&limit=9&');
    expect(block.bars).toHaveLength(2);
    const first = (T - 360) / 60;
    expect(block.bars[0]).toEqual({ time: T - 360, open: first, high: first + 3, low: 0, close: first + 2.5, volume: 3 });
    expect(block.bars[1].time).toBe(T - 180);
    await expect(m.bars({ symbol: 'MEXC:BTCUSDT', tf: 45, to: T, countBack: 2 })).rejects.toThrow(/não suportado/);
  });

  it('perpétuos: colunas de /kline em segundos, volume em contratos × tamanho do contrato', async () => {
    const calls: string[] = [];
    const fetchFn = router(
      {
        'contract.mexc.com/api/v1/contract/detail': () => ({ success: true, code: 0, data: { symbol: 'BTC_USDT', contractSize: 0.0001 } }),
        'contract.mexc.com/api/v1/contract/kline/': () => ({
          success: true,
          code: 0,
          data: { time: [1_800_000_000, 1_800_003_600], open: [1, 2], high: [3, 4], low: [0.5, 1], close: [2, 3], vol: [10_000, 20_000] },
        }),
      },
      calls,
    );
    const m = new MexcProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0 });
    const block = await m.bars({ symbol: 'MEXC:BTCUSDT.P', tf: 3600, to: 1_800_007_200, countBack: 2 });
    expect(block.bars).toEqual([
      { time: 1_800_000_000, open: 1, high: 3, low: 0.5, close: 2, volume: 1 },
      { time: 1_800_003_600, open: 2, high: 4, low: 1, close: 3, volume: 2 },
    ]);
    expect(calls[0]).toBe('https://contract.mexc.com/api/v1/contract/detail?symbol=BTC_USDT');
    expect(calls[1]).toBe(`https://contract.mexc.com/api/v1/contract/kline/BTC_USDT?interval=Min60&start=${1_800_007_200 - 7200}&end=${1_800_007_199}`);
    // O tamanho fica guardado.
    await m.bars({ symbol: 'MEXC:BTCUSDT.P', tf: 3600, to: 1_800_007_200, countBack: 2 });
    expect(calls.filter((c) => c.includes('/detail'))).toHaveLength(1);
  });

  it('um erro dos perpétuos (success false) e um limite de pedidos põem o servidor em descanso', async () => {
    const calls: string[] = [];
    const fetchFn = router(
      {
        'contract.mexc.com/api/v1/contract/detail': () => ({ success: false, code: 1001, message: 'contract not exists' }),
        '/api/v3/klines': () => new Response('{"code":429,"msg":"too many"}', { status: 429, headers: { 'retry-after': '120' } }),
      },
      calls,
    );
    const m = new MexcProvider({ fetch: fetchFn, WebSocket: FakeSocket as never });
    await expect(m.bars({ symbol: 'MEXC:NOPEUSDT.P', tf: 60, to: 1_800_000_000, countBack: 5 })).rejects.toThrow(/1001 contract not exists/);
    const err = await m.bars({ symbol: 'MEXC:BTCUSDT', tf: 60, to: 1_800_000_000, countBack: 5 }).catch((e) => e);
    expect(err).toBeInstanceOf(HttpError);
    expect((err as HttpError).status).toBe(429);
    const n = calls.length;
    // Em descanso: falha sem perguntar.
    await expect(m.bars({ symbol: 'MEXC:ETHUSDT', tf: 60, to: 1_800_000_000, countBack: 5 })).rejects.toThrow(/em descanso/);
    expect(calls).toHaveLength(n);
  });
});

describe('mexc: protobuf e streams', () => {
  it('lê a vela e o dia de um par do PushDataV3ApiWrapper', () => {
    const k = parseMexcPush(new Uint8Array(klinePush('spot@public.kline.v3.api.pb@BTCUSDT@Min1', 'BTCUSDT', 1_800_000_000, '10', '11', '12', '9', '5.5')));
    expect(k).toEqual({
      channel: 'spot@public.kline.v3.api.pb@BTCUSDT@Min1',
      symbol: 'BTCUSDT',
      at: 1_800_000_000_123,
      kline: { interval: 'Min1', time: 1_800_000_000, open: 10, close: 11, high: 12, low: 9, volume: 5.5 },
    });
    const mini = pb([
      [1, 'spot@public.miniTicker.v3.api.pb@BTCUSDT@24H'],
      [3, 'BTCUSDT'],
      [309, pb([[1, 'BTCUSDT'], [2, '110'], [3, '0.5'], [4, '0.1'], [5, '120'], [6, '90'], [7, '5000'], [8, '50']])],
    ]);
    expect(parseMexcPush(new Uint8Array(mini)).ticker).toEqual({ price: 110, rate: 0.1, high: 120, low: 90, quoteVolume: 5000, volume: 50 });
    expect(() => pbFields(new Uint8Array([0x0a, 0x05, 0x41]), () => {})).toThrow(/comprimento/);
  });

  it('spot: subscreve o canal protobuf, manda PING, lê mensagens binárias e volta a pedir depois de cair', async () => {
    vi.useFakeTimers();
    const m = new MexcProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const bars: Bar[] = [];
    let resyncs = 0;
    const off = m.subscribeBars('MEXC:BTCUSDT', 60, (b) => bars.push(b), () => resyncs++);
    await vi.advanceTimersByTimeAsync(1);
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://wbs-api.mexc.com/ws');
    expect(ws.binaryType).toBe('arraybuffer');
    expect(JSON.parse(ws.sent[0])).toEqual({ method: 'SUBSCRIPTION', params: ['spot@public.kline.v3.api.pb@BTCUSDT@Min1'] });
    ws.deliver('{"id":0,"code":0,"msg":"spot@public.kline.v3.api.pb@BTCUSDT@Min1"}');
    ws.deliver(buffer(klinePush('spot@public.kline.v3.api.pb@BTCUSDT@Min1', 'BTCUSDT', 1_800_000_000, '10', '11', '12', '9', '5')));
    ws.deliver(buffer(klinePush('spot@public.kline.v3.api.pb@ETHUSDT@Min1', 'ETHUSDT', 1_800_000_000, '1', '1', '1', '1', '1')));
    expect(bars).toEqual([{ time: 1_800_000_000, open: 10, high: 12, low: 9, close: 11, volume: 5 }]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(JSON.parse(ws.sent.at(-1)!)).toEqual({ method: 'PING' });

    ws.drop();
    await vi.advanceTimersByTimeAsync(1100);
    expect(FakeSocket.all).toHaveLength(2);
    expect(resyncs).toBe(1);
    off();
  });

  it('spot: cotações do miniTicker, 30 por ligação; a abertura sai do preço e da variação', async () => {
    const m = new MexcProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const quotes: Quote[] = [];
    const symbols = Array.from({ length: 31 }, (_, i) => `MEXC:C${i}USDT`);
    const off = m.subscribeQuotes(['MEXC:BTCUSDT', ...symbols], (q) => quotes.push(q));
    await tick();
    expect(FakeSocket.all).toHaveLength(2);
    const ws = FakeSocket.all[0];
    expect(JSON.parse(ws.sent[0]).params).toHaveLength(30);
    expect(JSON.parse(ws.sent[0]).params[0]).toBe('spot@public.miniTicker.v3.api.pb@BTCUSDT@24H');
    ws.deliver(buffer(pb([[1, 'spot@public.miniTicker.v3.api.pb@BTCUSDT@24H'], [3, 'BTCUSDT'], [309, pb([[2, '110'], [4, '0.1'], [5, '120'], [6, '90'], [7, '5000'], [8, '50']])]])));
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({ symbol: 'MEXC:BTCUSDT', last: 110, changePct: 10, high: 120, low: 90, volume: 50 });
    expect(quotes[0].open).toBeCloseTo(100);
    expect(quotes[0].change).toBeCloseTo(10);
    off();
  });

  it('perpétuos: sub.kline e sub.ticker em JSON, ping {"method":"ping"}, volume na moeda base', async () => {
    vi.useFakeTimers();
    const fetchFn = router({ 'contract.mexc.com/api/v1/contract/detail': () => ({ success: true, code: 0, data: { symbol: 'BTC_USDT', contractSize: 0.0001 } }) });
    const m = new MexcProvider({ fetch: fetchFn, WebSocket: FakeSocket as never });
    const bars: Bar[] = [];
    const quotes: Quote[] = [];
    const offBars = m.subscribeBars('MEXC:BTCUSDT.P', 60, (b) => bars.push(b));
    const offQuotes = m.subscribeQuotes(['MEXC:BTCUSDT.P'], (q) => quotes.push(q));
    await vi.advanceTimersByTimeAsync(1);
    const [barWs, quoteWs] = FakeSocket.all;
    expect(barWs.url).toBe('wss://contract.mexc.com/edge');
    expect(JSON.parse(barWs.sent[0])).toEqual({ method: 'sub.kline', param: { symbol: 'BTC_USDT', interval: 'Min1' } });
    expect(JSON.parse(quoteWs.sent[0])).toEqual({ method: 'sub.ticker', param: { symbol: 'BTC_USDT' } });
    barWs.deliver({ channel: 'push.kline', symbol: 'BTC_USDT', data: { symbol: 'BTC_USDT', interval: 'Min1', t: 1_800_000_000, o: 1, h: 3, l: 0.5, c: 2, q: 30_000 } });
    expect(bars).toEqual([{ time: 1_800_000_000, open: 1, high: 3, low: 0.5, close: 2, volume: 3 }]);
    quoteWs.deliver({
      channel: 'push.ticker',
      data: { symbol: 'BTC_USDT', lastPrice: 110, riseFallRate: 0.5, riseFallRatesOfTimezone: [0.1, 0.2, 0.5], high24Price: 120, lower24Price: 90, volume24: 500_000 },
    });
    expect(quotes[0]).toMatchObject({ symbol: 'MEXC:BTCUSDT.P', last: 110, high: 120, low: 90, volume: 50 });
    expect(quotes[0].changePct).toBeCloseTo(10);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(JSON.parse(barWs.sent.at(-1)!)).toEqual({ method: 'ping' });
    offBars();
    offQuotes();
  });

  it('3 min em tempo real: começa com os minutos do período em curso pela REST e junta os que chegam', async () => {
    const now = 1_800_000_000 - (1_800_000_000 % 180) + 130; // no 3.º minuto do período
    const start = now - 130;
    const fetchFn = router({
      '/api/v3/klines': () => [
        [(start - 60) * 1000, '1', '1', '1', '1', '1'],
        [start * 1000, '10', '15', '9', '12', '1'],
        [(start + 60) * 1000, '12', '13', '11', '12.5', '2'],
      ],
    });
    const m = new MexcProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, now: () => now * 1000 });
    const bars: Bar[] = [];
    const off = m.subscribeBars('MEXC:BTCUSDT', 180, (b) => bars.push(b));
    await tick();
    expect(bars.at(-1)).toEqual({ time: start, open: 10, high: 15, low: 9, close: 12.5, volume: 3 });
    const ws = FakeSocket.all[0];
    expect(JSON.parse(ws.sent[0]).params).toEqual(['spot@public.kline.v3.api.pb@BTCUSDT@Min1']);
    ws.deliver(buffer(klinePush('spot@public.kline.v3.api.pb@BTCUSDT@Min1', 'BTCUSDT', start + 120, '12.5', '16', '16', '12', '4')));
    expect(bars.at(-1)).toEqual({ time: start, open: 10, high: 16, low: 9, close: 16, volume: 7 });
    // O período seguinte começa de novo.
    ws.deliver(buffer(klinePush('spot@public.kline.v3.api.pb@BTCUSDT@Min1', 'BTCUSDT', start + 180, '16', '17', '18', '15', '1')));
    expect(bars.at(-1)).toEqual({ time: start + 180, open: 16, high: 18, low: 15, close: 17, volume: 1 });
    off();
  });

  it('verifica a REST e o WebSocket do spot e dos perpétuos', async () => {
    const fetchFn = router({
      '/api/v3/ping': () => ({}),
      'contract.mexc.com/api/v1/contract/ping': () => ({ success: true, code: 0, data: 1 }),
    });
    const m = new MexcProvider({ fetch: fetchFn, WebSocket: FakeSocket as never });
    const pending = m.probe();
    await tick();
    const [spotWs, perpWs] = FakeSocket.all;
    const sub = JSON.parse(spotWs.sent[0]);
    spotWs.deliver({ id: 0, code: 0, msg: sub.params[0] });
    perpWs.deliver({ channel: 'push.ticker', data: { symbol: 'BTC_USDT', lastPrice: 1 } });
    const checks = await pending;
    expect(checks.map((c) => [c.id, c.status, c.httpStatus ?? null])).toEqual([
      ['mexc.rest', 'online', 200],
      ['mexc.ws', 'online', null],
      ['mexc.perp.rest', 'online', 200],
      ['mexc.perp.ws', 'online', null],
    ]);
  });
});

describe('bitget: velas', () => {
  const DAY = 86400;
  const row = (t: number, c = '1.5') => [String(t * 1000), '1', '2', '0.5', c, '10', '15', '15'];

  it('recentes por /candles; o que falta vem de /history-candles (200 por pedido, uma vela além do fim)', async () => {
    const calls: string[] = [];
    const now = 1_800_000_000 - (1_800_000_000 % 3600);
    const fetchFn = router(
      {
        '/api/v2/mix/market/candles': () => ({ code: '00000', msg: 'success', data: [row(now - 7200), row(now - 3600)] }),
        '/api/v2/mix/market/history-candles': (u) => {
          const end = Number(u.searchParams.get('endTime'));
          const start = Number(u.searchParams.get('startTime'));
          const rows: string[][] = [];
          for (let t = Math.ceil(start / 3_600_000) * 3_600_000; t <= end; t += 3_600_000) if (t >= (now - 300 * 3600) * 1000 && t + 3_600_000 <= end) rows.push(row(t / 1000));
          return { code: '00000', msg: 'success', data: rows.slice(-Number(u.searchParams.get('limit'))) };
        },
      },
      calls,
    );
    const b = new BitgetProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0, now: () => now * 1000 });
    const block = await b.bars({ symbol: 'BITGET:BTCUSDT.P', tf: 3600, to: now, countBack: 250 });
    expect(block.bars).toHaveLength(250);
    expect(block.noMore).toBe(false);
    expect(block.bars.at(-1)!.time).toBe(now - 3600);
    expect(block.bars.every((x, i) => !i || x.time - block.bars[i - 1].time === 3600)).toBe(true);
    expect(calls[0]).toBe(`https://api.bitget.com/api/v2/mix/market/candles?symbol=BTCUSDT&granularity=1H&limit=250&endTime=${now * 1000 - 1}&productType=USDT-FUTURES`);
    const h = new URL(calls[1]);
    const end = (now - 7200) * 1000 - 1;
    expect(h.searchParams.get('limit')).toBe('200');
    expect(h.searchParams.get('endTime')).toBe(String(end + 3_600_000));
    expect(h.searchParams.get('startTime')).toBe(String(end + 3_600_000 - 202 * 3_600_000));
    expect(h.searchParams.get('granularity')).toBe('1H');

    // Até ao início da cotação: noMore.
    const all = await b.bars({ symbol: 'BITGET:BTCUSDT.P', tf: 3600, to: now, countBack: 1000 });
    expect(all.noMore).toBe(true);
    expect(all.bars).toHaveLength(300);
  });

  it('mais de 30 dias para trás vai direto à história; nos dias a janela tem no máximo 89 dias', async () => {
    const calls: string[] = [];
    const now = 1_800_000_000 - (1_800_000_000 % DAY);
    const fetchFn = router(
      { '/api/v2/spot/market/history-candles': () => ({ code: '00000', msg: 'success', data: [row(now - 100 * DAY)] }) },
      calls,
    );
    const b = new BitgetProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0, now: () => now * 1000 });
    await b.bars({ symbol: 'BITGET:BTCUSDT', tf: DAY, to: now - 60 * DAY, countBack: 300 });
    expect(calls[0]).toContain('/spot/market/history-candles?symbol=BTCUSDT&granularity=1Dutc&limit=200&');
    const u = new URL(calls[0]);
    expect(Number(u.searchParams.get('endTime')) - Number(u.searchParams.get('startTime'))).toBe(89 * DAY * 1000);
    expect(calls.some((c) => c.includes('/market/candles'))).toBe(false);
  });

  it('se a história falhar depois de /candles dar velas, fica com elas; um código de erro da Bitget é erro', async () => {
    const now = 1_800_000_000 - (1_800_000_000 % 60);
    const fetchFn = router({
      '/api/v2/spot/market/candles': (u) =>
        u.searchParams.get('symbol') === 'BTCUSDT' ? { code: '00000', data: [row(now - 60)] } : { code: '40034', msg: 'Parameter does not exist' },
      '/api/v2/spot/market/history-candles': () => json({ code: '40017', msg: 'Parameter verification failed' }, 400),
    });
    const b = new BitgetProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0, now: () => now * 1000 });
    expect(await b.bars({ symbol: 'BITGET:BTCUSDT', tf: 60, to: now, countBack: 10 })).toEqual({
      bars: [{ time: now - 60, open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
      noMore: false,
    });
    await expect(b.bars({ symbol: 'BITGET:NOPE', tf: 60, to: now, countBack: 10 })).rejects.toThrow(/40034 Parameter does not exist/);
  });

  it('2 h fazem-se juntando 1 h', async () => {
    const calls: string[] = [];
    const now = 1_800_000_000 - (1_800_000_000 % 7200);
    const fetchFn = router(
      { '/api/v2/spot/market/candles': () => ({ code: '00000', data: [row(now - 3 * 3600, '1'), row(now - 7200, '2'), row(now - 3600, '3')] }) },
      calls,
    );
    const b = new BitgetProvider({ fetch: fetchFn, WebSocket: FakeSocket as never, pageDelayMs: 0, now: () => now * 1000 });
    const block = await b.bars({ symbol: 'BITGET:BTCUSDT', tf: 7200, to: now, countBack: 1 });
    expect(calls[0]).toContain('granularity=1h&limit=4&');
    expect(block.bars).toEqual([{ time: now - 7200, open: 1, high: 2, low: 0.5, close: 3, volume: 20 }]);
  });
});

describe('bitget: streams', () => {
  it('velas: subscreve com o nome dos perpétuos, da fotografia só conta a última, ping em texto', async () => {
    vi.useFakeTimers();
    const b = new BitgetProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const bars: Bar[] = [];
    let resyncs = 0;
    const off = b.subscribeBars('BITGET:BTCUSDT', 3600, (x) => bars.push(x), () => resyncs++);
    await vi.advanceTimersByTimeAsync(1);
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://ws.bitget.com/v2/ws/public');
    expect(JSON.parse(ws.sent[0])).toEqual({ op: 'subscribe', args: [{ instType: 'SPOT', channel: 'candle1H', instId: 'BTCUSDT' }] });
    const arg = { instType: 'SPOT', channel: 'candle1H', instId: 'BTCUSDT' };
    ws.deliver({ event: 'subscribe', arg });
    ws.deliver({ action: 'snapshot', arg, data: [['1800003600000', '2', '3', '1', '2.5', '7'], ['1800000000000', '1', '2', '0.5', '1.5', '10']] });
    ws.deliver({ action: 'update', arg, data: [['1800003600000', '2', '4', '1', '3', '8']] });
    ws.deliver({ action: 'update', arg: { ...arg, instType: 'USDT-FUTURES' }, data: [['1800003600000', '9', '9', '9', '9', '9']] });
    expect(bars).toEqual([
      { time: 1_800_003_600, open: 2, high: 3, low: 1, close: 2.5, volume: 7 },
      { time: 1_800_003_600, open: 2, high: 4, low: 1, close: 3, volume: 8 },
    ]);
    ws.deliver('pong');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(ws.sent.at(-1)).toBe('ping');
    ws.drop();
    await vi.advanceTimersByTimeAsync(1100);
    expect(FakeSocket.all).toHaveLength(2);
    expect(resyncs).toBe(1);
    off();
  });

  it('cotações: o perpétuo guarda o .P; a variação vem de change24h; 10 subscrições por mensagem', async () => {
    const b = new BitgetProvider({ fetch: offline, WebSocket: FakeSocket as never });
    const quotes: Quote[] = [];
    const spot = Array.from({ length: 11 }, (_, i) => `BITGET:C${i}USDT`);
    const off = b.subscribeQuotes([...spot, 'BITGET:BTCUSDT.P'], (q) => quotes.push(q));
    await tick();
    const [spotWs, perpWs] = FakeSocket.all;
    expect(spotWs.sent.map((s) => JSON.parse(s).args.length)).toEqual([10, 1]);
    expect(JSON.parse(perpWs.sent[0])).toEqual({ op: 'subscribe', args: [{ instType: 'USDT-FUTURES', channel: 'ticker', instId: 'BTCUSDT' }] });
    perpWs.deliver({
      action: 'snapshot',
      arg: { instType: 'USDT-FUTURES', channel: 'ticker', instId: 'BTCUSDT' },
      data: [{ instId: 'BTCUSDT', lastPr: '110', open24h: '1', change24h: '0.1', high24h: '120', low24h: '90', baseVolume: '50' }],
    });
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({ symbol: 'BITGET:BTCUSDT.P', last: 110, high: 120, low: 90, volume: 50 });
    expect(quotes[0].changePct).toBeCloseTo(10);
    expect(quotes[0].open).toBeCloseTo(100);
    off();
  });

  it('verifica a REST e o WebSocket', async () => {
    const b = new BitgetProvider({ fetch: router({ '/api/v2/public/time': () => ({ code: '00000', data: { serverTime: '1' } }) }), WebSocket: FakeSocket as never });
    const pending = b.probe();
    await tick();
    FakeSocket.all[0].deliver({ event: 'subscribe', arg: { instId: 'BTCUSDT' } });
    FakeSocket.all[0].deliver({ action: 'snapshot', arg: { instType: 'SPOT', channel: 'ticker', instId: 'BTCUSDT' }, data: [] });
    const checks = await pending;
    expect(checks.map((c) => [c.id, c.provider, c.status])).toEqual([
      ['bitget.rest', 'bitget', 'online'],
      ['bitget.ws', 'bitget', 'online'],
    ]);
  });
});
