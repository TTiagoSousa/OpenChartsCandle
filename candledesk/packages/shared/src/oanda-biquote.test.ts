import { afterEach, describe, expect, it, vi } from 'vitest';
import { BiquoteProvider, biquoteDayRule, biquoteSymbols } from './providers/biquote';
import { resetRests } from './providers/http';
import {
  CME_DAY,
  FX_DAY,
  OANDA_NO_TOKEN,
  OandaProvider,
  oandaCode,
  oandaConfig,
  oandaDayRule,
  oandaSymbols,
  sessionBucket,
  tradingDay,
} from './providers/oanda';
import type { Bar, Credentials, Quote } from './types';

/** Um WebSocket falso que fala SignalR: responde ao handshake e guarda o que se manda. */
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
    if (message.includes('"protocol"')) setTimeout(() => this.onmessage?.({ data: '{}\x1e' }), 0);
  }
  deliver(...records: unknown[]) {
    this.onmessage?.({ data: records.map((r) => JSON.stringify(r) + '\x1e').join('') });
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Um `fetch` falso que responde pelo caminho (o primeiro prefixo que bate). */
function router(routes: Record<string, (u: URL, init?: RequestInit) => unknown>, calls: { url: string; init?: RequestInit }[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => (u.host + u.pathname).startsWith(k) || u.pathname.startsWith(k));
    if (!key) return json({ message: 'NotFound' }, 404);
    const body = await routes[key](u, init);
    return body instanceof Response ? body : json(body);
  }) as typeof fetch;
}

const iso = (t: number) => new Date(t * 1000).toISOString().replace('.000Z', 'Z');
const T = Date.UTC(2026, 11, 16, 12, 0, 0) / 1000; // quarta, 16 dez 2026, 12:00 UTC

afterEach(() => {
  FakeSocket.all = [];
  resetRests();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------------------------

describe('sessões', () => {
  it('o dia do forex começa às 17:00 em Nova Iorque e leva a data do dia seguinte', () => {
    // 17 dez 22:00 UTC = 17:00 em Nova Iorque (inverno) → sexta 18.
    expect(tradingDay(Date.UTC(2026, 11, 17, 22) / 1000, FX_DAY)).toBe(Date.UTC(2026, 11, 18) / 1000);
    expect(tradingDay(Date.UTC(2026, 11, 17, 21, 59) / 1000, FX_DAY)).toBe(Date.UTC(2026, 11, 17) / 1000);
    // Verão: 17:00 em Nova Iorque = 21:00 UTC.
    expect(tradingDay(Date.UTC(2026, 6, 1, 21) / 1000, FX_DAY)).toBe(Date.UTC(2026, 6, 2) / 1000);
    // O ouro abre às 18:00: domingo à noite é segunda.
    expect(tradingDay(Date.UTC(2026, 11, 13, 23) / 1000, CME_DAY)).toBe(Date.UTC(2026, 11, 14) / 1000);
  });

  it('as velas de 4 h contam a partir da abertura do dia', () => {
    // 17:00 em Nova Iorque = 22:00 UTC: velas às 22, 2, 6, 10, 14, 18 UTC.
    expect(sessionBucket(Date.UTC(2026, 11, 16, 12, 30) / 1000, 14400, FX_DAY)).toBe(Date.UTC(2026, 11, 16, 10) / 1000);
    expect(sessionBucket(Date.UTC(2026, 11, 16, 12, 30) / 1000, 60, FX_DAY)).toBe(Date.UTC(2026, 11, 16, 12, 30) / 1000);
  });

  it('regras do dia por mercado', () => {
    expect(oandaDayRule('XAU_USD')).toBe(CME_DAY);
    expect(oandaDayRule('SPX500_USD')).toBe(CME_DAY);
    expect(oandaDayRule('EUR_USD')).toBe(FX_DAY);
    expect(oandaDayRule('BCO_USD').tz).toBe('Europe/London');
    expect(biquoteDayRule('XAUUSD')).toBe(CME_DAY);
    expect(biquoteDayRule('US500')).toBe(CME_DAY);
    expect(biquoteDayRule('UKOIL')?.tz).toBe('Europe/London');
    expect(biquoteDayRule('EURUSD')).toBeNull();
    expect(biquoteDayRule('DXY')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------

describe('biquote', () => {
  const list = [
    { name: 'EURUSD', description: 'Euro / US Dollar', type: 'Forex', source: 'ScoreCM.com', digits: 5, tickSize: 0.00001, currency: 'USD' },
    { name: 'EURUSD_HRM', description: 'Euro', type: 'Forex', source: 'haremaltin', digits: 4 },
    { name: 'USTEC_X100', description: 'US Tech x100', type: 'Index', source: 'Broker 1', digits: 2 },
    { name: 'US500', description: 'US SPX 500 Index', type: 'Index', source: 'Broker 1', digits: 2 },
    { name: 'XAUEUR', description: 'Gold vs Euro', type: 'Commodity', source: 'Broker 1', digits: 2, currency: 'USD' },
    { name: 'BTCUSD', description: 'Bitcoin', type: 'Crypto', source: 'Broker 1', digits: 2 },
    { name: 'AAPL', description: 'Apple', type: 'Stock', source: 'aggr', digits: 2 },
  ];

  it('só forex, índices e matérias-primas, sem repetições nem alavancados', () => {
    const out = biquoteSymbols(list);
    expect(out.map((s) => s.symbol)).toEqual(['BIQUOTE:EURUSD', 'BIQUOTE:US500', 'BIQUOTE:XAUEUR']);
    expect(out[0]).toEqual({
      symbol: 'BIQUOTE:EURUSD',
      name: 'Euro / US Dollar',
      exchange: 'Biquote',
      type: 'forex',
      precision: 5,
      currency: 'USD',
      timezone: 'Etc/UTC',
      provider: 'biquote',
    });
    expect(out[1].type).toBe('index');
    expect(out[2]).toMatchObject({ type: 'commodity', currency: 'EUR' });
  });

  it('a lista vem da API, a mesma enquanto não muda; os prefixos do OpenBar também são dele', async () => {
    const calls: { url: string }[] = [];
    const p = new BiquoteProvider({ fetch: router({ '/api/symbols': () => list }, calls), WebSocket: FakeSocket as never });
    const a = await p.symbols();
    expect(a).toHaveLength(3);
    expect(await p.symbols()).toBe(a);
    expect(calls[0].url).toBe('https://biquote.io/api/symbols?quotedWithinDays=7');
    expect(p.owns('BIQUOTE:EURUSD') && p.owns('Biquote:EURUSD') && p.owns('BQ:EURUSD')).toBe(true);
    expect(p.owns('FX:EURUSD') || p.owns('OANDA:EURUSD') || p.owns('EURUSD=X')).toBe(false);
  });

  const ohlc = (bars: Bar[]) => ({
    bars: [...bars].reverse().map((b) => ({ openTime: iso(b.time), open: b.open, high: b.high, low: b.low, close: b.close, volume: 0, tickVolume: b.volume })),
  });
  const hours = (from: number, n: number, step = 3600): Bar[] =>
    Array.from({ length: n }, (_, i) => ({ time: from + i * step, open: 100 + i, high: 101 + i, low: 99 + i, close: 100.5 + i, volume: 10 }));

  it('velas: a hora de abertura, o volume dos ticks, o `to` e o fim da janela', async () => {
    const calls: { url: string }[] = [];
    const p = new BiquoteProvider({ fetch: router({ '/api/EURUSD/ohlc': () => ohlc(hours(T - 10 * 3600, 10)) }, calls), WebSocket: FakeSocket as never });
    const r = await p.bars({ symbol: 'BIQUOTE:EURUSD', tf: 3600, to: T, countBack: 5 });
    expect(r.bars.map((b) => b.time)).toEqual([5, 4, 3, 2, 1].map((k) => T - k * 3600));
    expect(r.bars[0].volume).toBe(10);
    expect(r.noMore).toBe(false);
    const u = new URL(calls[0].url);
    expect(u.searchParams.get('interval')).toBe('1h');
    expect(u.searchParams.get('to')).toBe(iso(T - 1));
    const all = await p.bars({ symbol: 'BIQUOTE:EURUSD', tf: 3600, to: T, countBack: 50 });
    expect(all.bars).toHaveLength(10);
    expect(all.noMore).toBe(true);
  });

  it('2 h juntam-se com as horas (sem o período cortado do início)', async () => {
    const p = new BiquoteProvider({ fetch: router({ '/api/EURUSD/ohlc': () => ohlc(hours(T - 9 * 3600, 9)) }), WebSocket: FakeSocket as never });
    const r = await p.bars({ symbol: 'BIQUOTE:EURUSD', tf: 7200, to: T, countBack: 10 });
    // T-9h é ímpar: a primeira vela de 2 h estaria cortada.
    expect(r.bars.map((b) => b.time)).toEqual([8, 6, 4, 2].map((k) => T - k * 3600));
    expect(r.bars[0]).toMatchObject({ open: 101, close: 102.5, high: 103, low: 100, volume: 20 });
  });

  it('os dias do ouro fazem-se com as horas da sessão; antes delas, os dias do Biquote', async () => {
    // Horas de segunda 14 dez 23:00 UTC (18:00 NY, a sessão de dia 15) a quarta 16 dez 21:00.
    const start = Date.UTC(2026, 11, 14, 23) / 1000;
    const h = hours(start, 47);
    const days: Bar[] = [
      { time: Date.UTC(2026, 11, 11) / 1000, open: 1, high: 2, low: 1, close: 2, volume: 5 },
      { time: Date.UTC(2026, 11, 13) / 1000, open: 3, high: 3, low: 3, close: 3, volume: 1 }, // domingo
      { time: Date.UTC(2026, 11, 14) / 1000, open: 4, high: 6, low: 2, close: 5, volume: 9 },
      { time: Date.UTC(2026, 11, 15) / 1000, open: 5, high: 6, low: 4, close: 5, volume: 9 },
    ];
    const p = new BiquoteProvider({
      fetch: router({ '/api/XAUUSD/ohlc': (u) => ohlc(u.searchParams.get('interval') === '1h' ? h : days.filter((d) => d.time <= Date.parse(u.searchParams.get('to')!) / 1000)) }),
      WebSocket: FakeSocket as never,
    });
    const r = await p.bars({ symbol: 'BIQUOTE:XAUUSD', tf: 86400, to: Date.UTC(2026, 11, 18) / 1000, countBack: 10 });
    const d = (m: number) => Date.UTC(2026, 11, m) / 1000;
    // O 1.º dia das horas (15) pode estar cortado: sai, e fica o do Biquote; o 16 é das horas;
    // o 14 do Biquote leva o domingo.
    expect(r.bars.map((b) => b.time)).toEqual([d(11), d(14), d(15), d(16)]);
    expect(r.bars[1]).toMatchObject({ open: 3, close: 5, volume: 10 });
    expect(r.bars[3]).toMatchObject({ open: 124, volume: 230 });
  });

  it('um erro do Biquote (intervalo inválido) rejeita com a mensagem dele', async () => {
    const p = new BiquoteProvider({ fetch: router({ '/api/': () => json({ message: "Invalid interval '2h'" }, 400) }), WebSocket: FakeSocket as never });
    await expect(p.bars({ symbol: 'BIQUOTE:EURUSD', tf: 60, to: T, countBack: 5 })).rejects.toThrow(/HTTP 400/);
    expect(() => p.subscribeBars('BIQUOTE:EURUSD', 7, () => undefined)).toThrow(/não suportado/);
  });

  const hubRoutes = (extra: Record<string, (u: URL) => unknown> = {}) => ({
    '/hubs/tick/negotiate': () => ({ negotiateVersion: 1, connectionId: 'c1', connectionToken: 't1' }),
    '/api/latest': () => ({ EURUSD: { symbol: 'EURUSD', mid: 1.1, dayDiffPercent: 10, high: 1.2, low: 1.0 } }),
    ...extra,
  });

  it('cotações: a REST logo, depois os ticks do hub (subscreve depois do handshake)', async () => {
    const quotes: Quote[] = [];
    const p = new BiquoteProvider({ fetch: router(hubRoutes()), WebSocket: FakeSocket as never, restMs: 60_000 });
    const off = p.subscribeQuotes(['BIQUOTE:EURUSD', 'BTCUSDT'], (q) => quotes.push(q));
    await vi.waitFor(() => expect(FakeSocket.all[0]?.sent.some((m) => m.includes('Subscribe'))).toBe(true));
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://biquote.io/hubs/tick?id=t1');
    expect(JSON.parse(ws.sent[1].replace('\x1e', ''))).toMatchObject({ type: 1, target: 'Subscribe', arguments: [['EURUSD']] });
    await vi.waitFor(() => expect(quotes).toHaveLength(1));
    expect(quotes[0].symbol).toBe('BIQUOTE:EURUSD');
    expect(quotes[0].open).toBeCloseTo(1);
    expect(quotes[0].change).toBeCloseTo(0.1);
    ws.deliver({ type: 1, target: 'ReceiveTick', arguments: [{ symbol: 'EURUSD', bid: 1.2, ask: 1.4, dayDiffPercent: 0 }] });
    ws.deliver({ type: 1, target: 'ReceiveTick', arguments: [{ symbol: 'GBPUSD', mid: 2 }] });
    expect(quotes).toHaveLength(2);
    expect(quotes[1].last).toBeCloseTo(1.3);
    off();
  });

  it('velas em tempo real pelos ticks; um tick velho não conta; nova ligação → resync', async () => {
    const now = T * 1000 + 30_000;
    const bars: Bar[] = [];
    const resyncs: number[] = [];
    const p = new BiquoteProvider({
      fetch: router(hubRoutes({ '/api/XAUUSD/ohlc': () => ohlc([{ time: T, open: 10, high: 11, low: 9, close: 10, volume: 5 }]) })),
      WebSocket: FakeSocket as never,
      now: () => now,
      restMs: 60_000,
    });
    const off = p.subscribeBars('BIQUOTE:XAUUSD', 60, (b) => bars.push(b), () => resyncs.push(1));
    await vi.waitFor(() => expect(bars).toHaveLength(1));
    await vi.waitFor(() => expect(FakeSocket.all[0]?.sent.length).toBe(2));
    const ws = FakeSocket.all[0];
    const tick = (mid: number, t: number) => ws.deliver({ type: 1, target: 'ReceiveTick', arguments: [{ symbol: 'XAUUSD', mid, timestamp: iso(t) }] });
    tick(12, T + 20);
    expect(bars[1]).toMatchObject({ time: T, high: 12, close: 12, volume: 6 });
    tick(50, T - 600); // mais de 2 min: um preço morto
    expect(bars).toHaveLength(2);
    tick(13, T + 61); // outro minuto
    expect(bars[2]).toMatchObject({ time: T + 60, open: 13, close: 13, volume: 1 });
    ws.close(); // cai a ligação: volta a ligar
    await vi.waitFor(() => expect(resyncs).toHaveLength(1), { timeout: 3000 });
    off();
  });

  it('verificações: REST e WebSocket; HTTP de erro → offline com o código', async () => {
    const ok = new BiquoteProvider({ fetch: router(hubRoutes()), WebSocket: FakeSocket as never });
    const [rest, ws] = await ok.probe();
    expect(rest).toMatchObject({ id: 'biquote.rest', status: 'online', httpStatus: 200 });
    expect(ws).toMatchObject({ id: 'biquote.ws', status: 'online' });
    const down = new BiquoteProvider({ fetch: router({ '/': () => json({}, 503) }), WebSocket: FakeSocket as never });
    const [r2, w2] = await down.probe();
    expect(r2).toMatchObject({ status: 'offline', httpStatus: 503 });
    expect(w2.status).toBe('offline');
  });
});

// ---------------------------------------------------------------------------------------------

const TOKEN = 'secret-token-1234567890';
const creds = (c: Partial<Credentials> = {}): (() => Credentials) => () => ({ key: TOKEN, ...c });

const instruments = {
  instruments: [
    { name: 'EUR_USD', type: 'CURRENCY', displayName: 'EUR/USD', pipLocation: -4, displayPrecision: 5 },
    { name: 'SPX500_USD', type: 'CFD', displayName: 'US SPX 500', pipLocation: 0, displayPrecision: 1 },
    { name: 'WTICO_USD', type: 'CFD', displayName: 'West Texas Oil', pipLocation: -2, displayPrecision: 3 },
  ],
};

const candle = (t: number, c: number, v = 7) => ({ time: new Date(t * 1000).toISOString().replace('Z', '000000Z'), volume: v, complete: true, mid: { o: String(c - 1), h: String(c + 1), l: String(c - 2), c: String(c) } });

/** Um corpo em pedaços que os testes vão enchendo (o fluxo de preços). */
function chunked() {
  let ctrl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctrl = c) });
  const enc = new TextEncoder();
  return {
    response: () => new Response(body, { status: 200 }),
    push: (v: unknown) => ctrl.enqueue(enc.encode(JSON.stringify(v) + '\n')),
    end: () => ctrl.close(),
  };
}

const oandaRoutes = (extra: Record<string, (u: URL, init?: RequestInit) => unknown> = {}) => ({
  '/v3/accounts/101-1/instruments': () => instruments,
  '/v3/accounts/101-1/summary': () => ({ account: { id: '101-1' } }),
  '/v3/accounts/101-1/pricing/stream': () => json({ errorMessage: 'not here' }, 400),
  '/v3/accounts': () => ({ accounts: [{ id: '101-1' }, { id: '101-2' }] }),
  ...extra,
});

describe('oanda', () => {
  it('nomes: OANDA:XAUUSD ↔ XAU_USD; credenciais', () => {
    expect(oandaCode('OANDA:XAUUSD')).toBe('XAU_USD');
    expect(oandaCode('Oanda:SPX500USD')).toBe('SPX500_USD');
    expect(oandaCode('OANDA:EUR_USD')).toBe('EUR_USD');
    expect(oandaConfig({ key: ' t ', secret: '', passphrase: 'LIVE' })).toEqual({ token: 't', account: undefined, env: 'live' });
    expect(oandaConfig({ key: 't', secret: '1', passphrase: 'practice' })).toEqual({ token: 't', account: '1', env: 'practice' });
    expect(oandaConfig({ key: '' })).toBeNull();
  });

  it('a lista: tipos, precisão, ouro e prata mesmo sem a conta os ter', () => {
    const out = oandaSymbols(instruments.instruments);
    expect(out.map((s) => s.symbol)).toEqual(['OANDA:EURUSD', 'OANDA:SPX500USD', 'OANDA:WTICOUSD', 'OANDA:XAGUSD', 'OANDA:XAUUSD']);
    expect(out[0]).toEqual({
      symbol: 'OANDA:EURUSD',
      name: 'EUR/USD',
      exchange: 'OANDA',
      type: 'forex',
      precision: 5,
      currency: 'USD',
      timezone: 'America/New_York',
      provider: 'oanda',
    });
    expect(out[1].type).toBe('index');
    expect(out[2].type).toBe('commodity');
    expect(out[4].type).toBe('commodity');
  });

  it('sem token: nenhum símbolo, as velas pedem o token, verificações por configurar', async () => {
    const calls: { url: string }[] = [];
    const p = new OandaProvider({ fetch: router(oandaRoutes(), calls) });
    expect(p.needsKey).toBe(true);
    expect(await p.symbols()).toEqual([]);
    await expect(p.bars({ symbol: 'OANDA:EURUSD', tf: 60, to: T, countBack: 5 })).rejects.toThrow(OANDA_NO_TOKEN);
    const checks = await p.probe();
    expect(checks.map((c) => [c.id, c.status])).toEqual([
      ['oanda.rest', 'unconfigured'],
      ['oanda.stream', 'unconfigured'],
    ]);
    p.subscribeBars('OANDA:EURUSD', 60, () => undefined)();
    p.subscribeQuotes(['OANDA:EURUSD'], () => undefined)();
    expect(calls).toHaveLength(0);
  });

  it('a conta vem de /v3/accounts quando não é dada; o token vai no cabeçalho; a mesma lista', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const p = new OandaProvider({ fetch: router(oandaRoutes(), calls), credentials: creds() });
    const a = await p.symbols();
    expect(a).toHaveLength(5);
    expect(await p.symbols()).toBe(a);
    expect(calls.map((c) => c.url)).toEqual(['https://api-fxpractice.oanda.com/v3/accounts', 'https://api-fxpractice.oanda.com/v3/accounts/101-1/instruments']);
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls.every((c) => !c.url.includes(TOKEN))).toBe(true);
  });

  it('live: os servidores fxtrade; sem ambiente, a live quando a practice recusa o token', async () => {
    const calls: { url: string }[] = [];
    const p = new OandaProvider({ fetch: router(oandaRoutes(), calls), credentials: creds({ secret: '101-1', passphrase: 'live' }) });
    await p.symbols();
    expect(calls.map((c) => c.url)).toEqual(['https://api-fxtrade.oanda.com/v3/accounts/101-1/instruments']);

    const calls2: { url: string }[] = [];
    const f = router(
      {
        'api-fxpractice.oanda.com/': () => json({ errorMessage: 'Insufficient authorization to perform request.' }, 401),
        'api-fxtrade.oanda.com/v3/accounts/101-1/instruments': () => instruments,
        'api-fxtrade.oanda.com/v3/accounts': () => ({ accounts: [{ id: '101-1' }] }),
      },
      calls2,
    );
    const auto = new OandaProvider({ fetch: f, credentials: creds() });
    expect(await auto.symbols()).toHaveLength(5);
    expect(calls2.map((c) => new URL(c.url).host)).toEqual(['api-fxpractice.oanda.com', 'api-fxtrade.oanda.com', 'api-fxtrade.oanda.com']);
  });

  it('velas: o meio, o volume em ticks, o alinhamento e o `to`', async () => {
    const calls: { url: string }[] = [];
    const now = (T + 3600) * 1000;
    const p = new OandaProvider({
      fetch: router(oandaRoutes({ '/v3/instruments/EUR_USD/candles': () => ({ candles: [candle(T - 120, 11), candle(T - 60, 12, 9)] }) }), calls),
      credentials: creds({ secret: '101-1', passphrase: 'practice' }),
      now: () => now,
    });
    const r = await p.bars({ symbol: 'OANDA:EURUSD', tf: 60, to: T, countBack: 2 });
    expect(r.bars).toEqual([
      { time: T - 120, open: 10, high: 12, low: 9, close: 11, volume: 7 },
      { time: T - 60, open: 11, high: 13, low: 10, close: 12, volume: 9 },
    ]);
    expect(r.noMore).toBe(true);
    const u = new URL(calls.find((c) => c.url.includes('/candles'))!.url);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      granularity: 'M1',
      price: 'M',
      dailyAlignment: '17',
      alignmentTimezone: 'America/New_York',
      to: new Date(T * 1000).toISOString(),
    });
  });

  it('dias com a data do dia de negociação; semanas com os dias; o ouro às 18:00 de Nova Iorque', async () => {
    const calls: { url: string }[] = [];
    // Sessões das 17:00 em Nova Iorque (22:00 UTC) de domingo 13 a quinta 17 dez.
    const sessions = [13, 14, 15, 16, 17].map((d, i) => candle(Date.UTC(2026, 11, d, 22) / 1000, 10 + i));
    const p = new OandaProvider({
      fetch: router(oandaRoutes({ '/v3/instruments/': () => ({ candles: sessions }) }), calls),
      credentials: creds({ secret: '101-1', passphrase: 'practice' }),
      now: () => Date.UTC(2026, 11, 18, 12),
    });
    const days = await p.bars({ symbol: 'OANDA:EURUSD', tf: 86400, to: Date.UTC(2026, 11, 19) / 1000, countBack: 10 });
    expect(days.bars.map((b) => new Date(b.time * 1000).toISOString().slice(0, 10))).toEqual(['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']);
    const weeks = await p.bars({ symbol: 'OANDA:EURUSD', tf: 604800, to: Date.UTC(2026, 11, 21) / 1000, countBack: 10 });
    expect(weeks.bars).toEqual([{ time: Date.UTC(2026, 11, 14) / 1000, open: 9, high: 15, low: 8, close: 14, volume: 35 }]);
    await p.bars({ symbol: 'OANDA:XAUUSD', tf: 86400, to: Date.UTC(2026, 11, 19) / 1000, countBack: 3 });
    const gold = new URL(calls.filter((c) => c.url.includes('XAU_USD'))[0].url);
    expect(gold.searchParams.get('dailyAlignment')).toBe('18');
    expect(gold.searchParams.get('granularity')).toBe('D');
    // O `to` no futuro não vai (a OANDA recusava-o).
    expect(gold.searchParams.has('to')).toBe(false);
  });

  it('token recusado: as velas rejeitam sem mostrar o token; as verificações dizem key_rejected', async () => {
    const f = router({ '/': () => json({ errorMessage: 'Insufficient authorization to perform request.' }, 401) });
    const p = new OandaProvider({ fetch: f, credentials: creds({ secret: '101-1', passphrase: 'practice' }) });
    const err = await p.bars({ symbol: 'OANDA:EURUSD', tf: 60, to: T, countBack: 5 }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/recusou o token/);
    expect((err as Error).message).not.toContain(TOKEN);
    const checks = await p.probe();
    expect(checks.map((c) => [c.id, c.status, c.httpStatus])).toEqual([
      ['oanda.rest', 'key_rejected', 401],
      ['oanda.stream', 'key_rejected', 401],
    ]);
    expect(JSON.stringify(checks)).not.toContain(TOKEN);
    // As credenciais passadas à verificação contam, mesmo sem as guardadas.
    const other = new OandaProvider({ fetch: f });
    expect((await other.probe({ key: TOKEN }))[0].status).toBe('key_rejected');
  });

  it('verificações com tudo bem: REST e fluxo (primeira linha do fluxo)', async () => {
    const s = chunked();
    const p = new OandaProvider({
      fetch: router(oandaRoutes({ '/v3/accounts/101-1/pricing/stream': () => s.response() })),
      credentials: creds({ secret: '101-1', passphrase: 'practice' }),
    });
    setTimeout(() => s.push({ type: 'HEARTBEAT', time: iso(T) }), 10);
    const checks = await p.probe();
    expect(checks.map((c) => [c.id, c.status])).toEqual([
      ['oanda.rest', 'online'],
      ['oanda.stream', 'online'],
    ]);
  });

  it('velas em tempo real pelo fluxo: o meio, a vela seguinte, o volume pela REST', async () => {
    const s = chunked();
    const nowMs = (T + 30) * 1000;
    const streamCalls: string[] = [];
    const p = new OandaProvider({
      fetch: router(
        oandaRoutes({
          '/v3/accounts/101-1/pricing/stream': (u) => {
            streamCalls.push(u.searchParams.get('instruments')!);
            return s.response();
          },
          '/v3/instruments/EUR_USD/candles': () => ({ candles: [candle(T - 60, 1.1), { ...candle(T, 1.2, 3), complete: false }] }),
        }),
      ),
      credentials: creds({ secret: '101-1', passphrase: 'practice' }),
      now: () => nowMs,
      pollMs: 60_000,
    });
    const bars: Bar[] = [];
    const off = p.subscribeBars('OANDA:EURUSD', 60, (b) => bars.push(b));
    await vi.waitFor(() => expect(streamCalls).toEqual(['EUR_USD']));
    await vi.waitFor(() => expect(bars.some((b) => b.time === T)).toBe(true));
    const price = (bid: number, ask: number, t: number) => s.push({ type: 'PRICE', instrument: 'EUR_USD', time: iso(t), bids: [{ price: String(bid) }], asks: [{ price: String(ask) }] });
    s.push({ type: 'HEARTBEAT', time: iso(T) });
    price(1.5, 1.7, T + 10);
    await vi.waitFor(() => expect(bars[bars.length - 1]).toMatchObject({ time: T, close: 1.6, high: 2.2 }));
    price(1.0, 1.2, T + 61); // outro minuto
    await vi.waitFor(() => expect(bars[bars.length - 1]).toMatchObject({ time: T + 60, open: 1.1, close: 1.1 }));
    off();
    s.end();
  });

  it('um mercado que a conta não negoceia não vai no fluxo: é consultado', async () => {
    const calls: { url: string }[] = [];
    let n = 0;
    const p = new OandaProvider({
      fetch: router(oandaRoutes({ '/v3/instruments/XAU_USD/candles': () => ({ candles: [candle(T, 2000 + n++)] }) }), calls),
      credentials: creds({ secret: '101-1', passphrase: 'practice' }),
      now: () => (T + 30) * 1000,
      pollMs: 10,
    });
    const bars: Bar[] = [];
    const off = p.subscribeBars('OANDA:XAUUSD', 60, (b) => bars.push(b));
    await vi.waitFor(() => expect(bars.length).toBeGreaterThanOrEqual(3));
    off();
    expect(calls.some((c) => c.url.includes('/pricing/stream'))).toBe(false);
    expect(bars[bars.length - 1].close).toBeGreaterThan(bars[0].close);
  });

  it('o fluxo cai: consulta as velas até voltar, e depois pede o resync', async () => {
    let attempt = 0;
    const streams = [chunked(), chunked()];
    const resyncs: number[] = [];
    let candleCalls = 0;
    const p = new OandaProvider({
      fetch: router(
        oandaRoutes({
          '/v3/accounts/101-1/pricing/stream': () => streams[Math.min(attempt++, 1)].response(),
          '/v3/instruments/EUR_USD/candles': () => {
            candleCalls++;
            return { candles: [candle(T, 1.2)] };
          },
        }),
      ),
      credentials: creds({ secret: '101-1', passphrase: 'practice' }),
      now: () => (T + 30) * 1000,
      pollMs: 10,
      streamRetryMs: 30,
    });
    const off = p.subscribeBars('OANDA:EURUSD', 60, () => undefined, () => resyncs.push(1));
    await vi.waitFor(() => expect(attempt).toBe(1));
    streams[0].push({ type: 'HEARTBEAT' });
    await new Promise((r) => setTimeout(r, 30));
    const before = candleCalls;
    await new Promise((r) => setTimeout(r, 50));
    expect(candleCalls - before).toBeLessThanOrEqual(1); // com o fluxo aberto não se consulta
    streams[0].end(); // cai
    await vi.waitFor(() => expect(attempt).toBe(2));
    streams[1].push({ type: 'HEARTBEAT' });
    await vi.waitFor(() => expect(resyncs).toHaveLength(1));
    expect(candleCalls).toBeGreaterThan(before);
    off();
  });

  it('cotações: o dia pela vela diária, o último preço pelo fluxo', async () => {
    const s = chunked();
    const day = Date.UTC(2026, 11, 15, 22) / 1000; // a sessão de 16 dez
    const p = new OandaProvider({
      fetch: router(
        oandaRoutes({
          '/v3/accounts/101-1/pricing/stream': () => s.response(),
          '/v3/instruments/EUR_USD/candles': () => ({ candles: [candle(day, 2)] }),
        }),
      ),
      credentials: creds({ secret: '101-1', passphrase: 'practice' }),
      now: () => T * 1000,
      quotePollMs: 60_000,
    });
    const quotes: Quote[] = [];
    const off = p.subscribeQuotes(['OANDA:EURUSD', 'BTCUSDT'], (q) => quotes.push(q));
    await vi.waitFor(() => expect(quotes).toHaveLength(1));
    expect(quotes[0]).toMatchObject({ symbol: 'OANDA:EURUSD', last: 2, open: 1, high: 3, low: 0 });
    s.push({ type: 'PRICE', instrument: 'EUR_USD', time: iso(T), bids: [{ price: '1.1' }], asks: [{ price: '1.3' }] });
    await vi.waitFor(() => expect(quotes).toHaveLength(2));
    expect(quotes[1].last).toBeCloseTo(1.2);
    expect(quotes[1]).toMatchObject({ open: 1, high: 3 });
    expect(quotes[1].change).toBeCloseTo(0.2);
    off();
    s.end();
  });
});
