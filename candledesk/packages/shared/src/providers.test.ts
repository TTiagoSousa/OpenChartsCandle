import { afterEach, describe, expect, it, vi } from 'vitest';
import { BybitProvider } from './providers/bybit';
import { OkxProvider } from './providers/okx';
import { signAs, webCryptoSign } from './providers/provider';
import { Market, PROVIDERS, createProviders } from './providers/registry';
import { YahooProvider, deriveYahoo, localDay, normalizeYahoo, sessionAggregate, weekOf, yahooPlan } from './providers/yahoo';
import type { Bar } from './types';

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

/** Um WebSocket que falha logo: as verificações não ficam à espera do tempo limite. */
class FailingSocket {
  onerror: (() => void) | null = null;
  onmessage: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor() {
    setTimeout(() => this.onerror?.(), 0);
  }
  send() {}
  close() {}
}

const tick = () => new Promise((r) => setTimeout(r, 5));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  FakeSocket.all = [];
  vi.useRealTimers();
});

describe('assinaturas', () => {
  it('o WebCrypto dá o mesmo HMAC em hex e em base64', async () => {
    const hex = await webCryptoSign('segredo', 'mensagem');
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    const b64 = await webCryptoSign('segredo', 'mensagem', 'base64');
    expect(Buffer.from(b64, 'base64').toString('hex')).toBe(hex);
  });

  it('um sign antigo, só em hex, serve para base64', async () => {
    const legacy = async (secret: string, payload: string) => webCryptoSign(secret, payload);
    expect(await signAs(legacy, 'segredo', 'mensagem', 'base64')).toBe(await webCryptoSign('segredo', 'mensagem', 'base64'));
  });
});

describe('bybit', () => {
  /** Velas de 1 min até `end` (ms, inclusivo), das mais novas para as mais antigas, como a Bybit. */
  const fakeBybit = (calls: string[], floor = 0) =>
    (async (url: string) => {
      calls.push(url);
      const u = new URL(url);
      const end = Number(u.searchParams.get('end')) / 1000;
      const limit = Number(u.searchParams.get('limit'));
      const last = Math.floor(end / 60) * 60;
      const list: string[][] = [];
      for (let i = 0; i < limit; i++) {
        const t = last - i * 60;
        if (t < floor) break;
        list.push([String(t * 1000), '1', '2', '0.5', '1.5', '10', '15']);
      }
      return json({ retCode: 0, retMsg: 'OK', result: { category: 'spot', symbol: u.searchParams.get('symbol'), list } });
    }) as typeof fetch;

  it('pagina 1000 velas de cada vez, tira o prefixo e devolve das mais antigas para as mais novas', async () => {
    const calls: string[] = [];
    const b = new BybitProvider({ fetch: fakeBybit(calls), WebSocket: FakeSocket as never, pageDelayMs: 0 });
    const block = await b.bars({ symbol: 'BYBIT:BTCUSDT', tf: 60, to: 1_800_000_000, countBack: 1500 });
    expect(block.bars).toHaveLength(1500);
    expect(block.noMore).toBe(false);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('symbol=BTCUSDT&');
    expect(calls[0]).toContain('category=spot');
    expect(calls[0]).toContain('interval=1&');
    expect(calls[1]).toContain('limit=500');
    for (let i = 1; i < block.bars.length; i++) expect(block.bars[i].time - block.bars[i - 1].time).toBe(60);
    expect(block.bars[block.bars.length - 1].time).toBe(1_800_000_000 - 60 * 1 - (1_800_000_000 % 60));
  });

  it('acaba o histórico quando vêm menos velas do que as pedidas', async () => {
    const calls: string[] = [];
    const b = new BybitProvider({ fetch: fakeBybit(calls, 1_800_000_000 - 60 * 300), pageDelayMs: 0 });
    const block = await b.bars({ symbol: 'BYBIT:ETHUSDT', tf: 60, to: 1_800_000_000, countBack: 1000 });
    expect(block.noMore).toBe(true);
    expect(block.bars.length).toBeLessThan(1000);
  });

  it('passa para api.bytick.com quando a região está bloqueada', async () => {
    const hosts: string[] = [];
    const fakeFetch = (async (url: string) => {
      hosts.push(new URL(url).host);
      if (url.startsWith('https://api.bybit.com')) return new Response('', { status: 403 });
      return json({ retCode: 0, retMsg: 'OK', result: {} });
    }) as typeof fetch;
    const b = new BybitProvider({ fetch: fakeFetch, WebSocket: FailingSocket as never });
    const checks = await b.probe(null);
    expect(checks.find((c) => c.id === 'bybit.rest')!.status).toBe('online');
    expect(checks.find((c) => c.id === 'bybit.key')!.status).toBe('unconfigured');
    expect(hosts).toEqual(['api.bybit.com', 'api.bytick.com']);
  });

  it('subscreve velas e cotações pelo WebSocket, com o símbolo da Bybit e devolve o nosso', async () => {
    const b = new BybitProvider({ WebSocket: FakeSocket as never });
    const bars: Bar[] = [];
    const quotes: { symbol: string; changePct: number }[] = [];
    const offBars = b.subscribeBars('BYBIT:BTCUSDT', 3600, (bar) => bars.push(bar));
    const offQuotes = b.subscribeQuotes(['BYBIT:ETHUSDT', 'BTCUSDT', 'AAPL'], (q) => quotes.push(q));
    await tick();
    const [barSocket, quoteSocket] = FakeSocket.all;
    expect(barSocket.url).toBe('wss://stream.bybit.com/v5/public/spot');
    expect(JSON.parse(barSocket.sent[0])).toEqual({ op: 'subscribe', args: ['kline.60.BTCUSDT'] });
    expect(JSON.parse(quoteSocket.sent[0])).toEqual({ op: 'subscribe', args: ['tickers.ETHUSDT'] });
    barSocket.deliver({
      topic: 'kline.60.BTCUSDT',
      type: 'snapshot',
      data: [{ start: 1_800_000_000_000, end: 0, interval: '60', open: '1', close: '2', high: '3', low: '0.5', volume: '7', confirm: false }],
    });
    barSocket.deliver({ op: 'pong', success: true });
    quoteSocket.deliver({
      topic: 'tickers.ETHUSDT',
      data: { symbol: 'ETHUSDT', lastPrice: '110', prevPrice24h: '100', price24hPcnt: '0.1', highPrice24h: '111', lowPrice24h: '99', volume24h: '5' },
    });
    expect(bars).toEqual([{ time: 1_800_000_000, open: 1, high: 3, low: 0.5, close: 2, volume: 7 }]);
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({ symbol: 'BYBIT:ETHUSDT', changePct: 10 });
    offBars();
    offQuotes();
  });

  it('manda ping a cada 20 s', async () => {
    vi.useFakeTimers();
    const b = new BybitProvider({ WebSocket: FakeSocket as never });
    const off = b.subscribeBars('BYBIT:BTCUSDT', 60, () => {});
    await vi.advanceTimersByTimeAsync(1);
    const socket = FakeSocket.all[0];
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.sent).toContain(JSON.stringify({ op: 'ping' }));
    off();
  });

  it('confirma a chave com um pedido assinado e reconhece a recusa', async () => {
    let headers: Record<string, string> = {};
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      if (url.includes('/v5/account/wallet-balance')) {
        headers = init?.headers as Record<string, string>;
        return json({ retCode: 10003, retMsg: 'API key is invalid.', result: {} });
      }
      return json({ retCode: 0, retMsg: 'OK', result: {} });
    }) as typeof fetch;
    const signed: string[] = [];
    const sign = async (secret: string, payload: string, encoding?: string) => {
      signed.push(`${encoding}:${payload}`);
      return webCryptoSign(secret, payload);
    };
    const b = new BybitProvider({ fetch: fakeFetch, WebSocket: FailingSocket as never, sign });
    const checks = await b.probe({ key: 'K', secret: 'S' });
    const key = checks.find((c) => c.id === 'bybit.key')!;
    expect(key.status).toBe('key_rejected');
    expect(headers['X-BAPI-API-KEY']).toBe('K');
    expect(headers['X-BAPI-SIGN']).toMatch(/^[0-9a-f]{64}$/);
    expect(signed[0]).toBe(`hex:${headers['X-BAPI-TIMESTAMP']}K10000accountType=UNIFIED`);
  });
});

describe('okx', () => {
  const NOW = 1_800_000_000; // segundos
  const RECENT = 1440; // /candles só tem as últimas 1440 velas
  const FLOOR = NOW - 3600 * 2000; // o histórico começa aqui

  /** Velas de 1 h mais antigas do que `after`, das mais novas para as mais antigas, como a OKX. */
  const fakeOkx = (calls: string[]) =>
    (async (url: string) => {
      calls.push(url);
      const u = new URL(url);
      const after = Number(u.searchParams.get('after')) / 1000;
      const limit = Number(u.searchParams.get('limit'));
      const history = u.pathname.endsWith('history-candles');
      expect(limit).toBeLessThanOrEqual(history ? 100 : 300);
      const recentFloor = NOW - 3600 * RECENT;
      const data: string[][] = [];
      let t = Math.ceil(after / 3600) * 3600 - 3600;
      while (data.length < limit && t >= (history ? FLOOR : recentFloor)) {
        data.push([String(t * 1000), '1', '2', '0.5', '1.5', '10', '15', '15', '1']);
        t -= 3600;
      }
      return json({ code: '0', msg: '', data });
    }) as typeof fetch;

  it('usa as velas recentes e depois o histórico, até ao fim', async () => {
    const calls: string[] = [];
    const o = new OkxProvider({ fetch: fakeOkx(calls), WebSocket: FakeSocket as never, pageDelayMs: 0 });
    const first = await o.bars({ symbol: 'OKX:BTC-USDT', tf: 3600, to: NOW, countBack: 1500 });
    expect(first.bars).toHaveLength(1500);
    expect(first.noMore).toBe(false);
    expect(calls[0]).toContain('/api/v5/market/candles?instId=BTC-USDT&bar=1H&');
    expect(calls.some((c) => c.includes('history-candles'))).toBe(true);
    for (let i = 1; i < first.bars.length; i++) expect(first.bars[i].time - first.bars[i - 1].time).toBe(3600);
    expect(first.bars[first.bars.length - 1].time).toBe(NOW - 3600 - (NOW % 3600));

    const older = await o.bars({ symbol: 'OKX:BTC-USDT', tf: 3600, to: first.bars[0].time, countBack: 5000 });
    expect(older.noMore).toBe(true);
    expect(older.bars[0].time).toBe(Math.ceil(FLOOR / 3600) * 3600);
    expect(older.bars[older.bars.length - 1].time).toBe(first.bars[0].time - 3600);
  });

  it('dá os nomes de barra da OKX e recusa intervalos que não tem', async () => {
    const calls: string[] = [];
    const o = new OkxProvider({ fetch: fakeOkx(calls), pageDelayMs: 0 });
    await o.bars({ symbol: 'OKX:ETH-USDT', tf: 86400, to: NOW, countBack: 1 });
    await o.bars({ symbol: 'OKX:ETH-USDT', tf: 604800, to: NOW, countBack: 1 });
    expect(calls[0]).toContain('bar=1Dutc');
    expect(calls[1]).toContain('bar=1Wutc');
    await expect(o.bars({ symbol: 'OKX:ETH-USDT', tf: 42, to: NOW, countBack: 1 })).rejects.toThrow(/não suportado/);
  });

  it('velas pelo canal business e cotações pelo público, com "ping" em texto', async () => {
    vi.useFakeTimers();
    const o = new OkxProvider({ WebSocket: FakeSocket as never });
    const bars: Bar[] = [];
    const quotes: { symbol: string; change: number }[] = [];
    const offBars = o.subscribeBars('OKX:BTC-USDT', 900, (b) => bars.push(b));
    const offQuotes = o.subscribeQuotes(['OKX:SOL-USDT'], (q) => quotes.push(q));
    await vi.advanceTimersByTimeAsync(1);
    const [business, pub] = FakeSocket.all;
    expect(business.url).toBe('wss://ws.okx.com:8443/ws/v5/business');
    expect(pub.url).toBe('wss://ws.okx.com:8443/ws/v5/public');
    expect(JSON.parse(business.sent[0])).toEqual({ op: 'subscribe', args: [{ channel: 'candle15m', instId: 'BTC-USDT' }] });
    business.deliver({ event: 'subscribe', arg: { channel: 'candle15m', instId: 'BTC-USDT' } });
    business.deliver({
      arg: { channel: 'candle15m', instId: 'BTC-USDT' },
      data: [
        ['1800000900000', '2', '3', '1', '2.5', '4', '0', '0', '0'],
        ['1800000000000', '1', '2', '0.5', '1.5', '10', '0', '0', '1'],
      ],
    });
    business.deliver('pong');
    pub.deliver({ arg: { channel: 'tickers', instId: 'SOL-USDT' }, data: [{ instId: 'SOL-USDT', last: '105', open24h: '100', high24h: '106', low24h: '99', vol24h: '1' }] });
    expect(bars.map((b) => b.time)).toEqual([1_800_000_000, 1_800_000_900]);
    expect(quotes).toEqual([expect.objectContaining({ symbol: 'OKX:SOL-USDT', change: 5 })]);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(business.sent).toContain('ping');
    offBars();
    offQuotes();
  });

  it('assina em base64 com a frase-passe e tenta o domínio do EEE', async () => {
    const seen: { host: string; headers: Record<string, string> }[] = [];
    const fakeFetch = (async (url: string, init?: RequestInit) => {
      const u = new URL(url);
      if (u.pathname === '/api/v5/account/balance') {
        seen.push({ host: u.host, headers: init?.headers as Record<string, string> });
        if (u.host === 'www.okx.com') return json({ code: '50119', msg: "API key doesn't exist", data: [] }, 401);
        return json({ code: '0', msg: '', data: [{}] });
      }
      return json({ code: '0', msg: '', data: [{ ts: '1' }] });
    }) as typeof fetch;
    // Um sign antigo (como o que o servidor passa à Binance): só hex.
    const legacy = async (secret: string, payload: string) => webCryptoSign(secret, payload);
    const o = new OkxProvider({ fetch: fakeFetch, WebSocket: FailingSocket as never, sign: legacy });
    const checks = await o.probe({ key: 'K', secret: 'S', passphrase: 'P' });
    expect(checks.find((c) => c.id === 'okx.key')!.status).toBe('online');
    expect(seen.map((s) => s.host)).toEqual(['www.okx.com', 'my.okx.com']);
    const h = seen[1].headers;
    expect(h['OK-ACCESS-PASSPHRASE']).toBe('P');
    expect(h['OK-ACCESS-SIGN']).toBe(await webCryptoSign('S', `${h['OK-ACCESS-TIMESTAMP']}GET/api/v5/account/balance`, 'base64'));

    const noPass = await o.probe({ key: 'K', secret: 'S' });
    expect(noPass.find((c) => c.id === 'okx.key')!.status).toBe('degraded');
  });
});

describe('yahoo: intervalos', () => {
  it('serve os nossos intervalos com os do Yahoo e junta os que faltam', () => {
    expect(yahooPlan(60)).toMatchObject({ interval: '1m', derived: false, maxDays: 30, maxSpanDays: 7 });
    expect(yahooPlan(180)).toMatchObject({ interval: '1m', derived: true });
    expect(yahooPlan(300)).toMatchObject({ interval: '5m', derived: false, maxDays: 60 });
    expect(yahooPlan(900).interval).toBe('15m');
    expect(yahooPlan(1800).interval).toBe('30m');
    expect(yahooPlan(3600)).toMatchObject({ interval: '60m', derived: false, maxDays: 730 });
    expect(yahooPlan(7200)).toMatchObject({ interval: '60m', derived: true });
    expect(yahooPlan(14400)).toMatchObject({ interval: '60m', derived: true });
    expect(yahooPlan(86400)).toMatchObject({ interval: '1d', derived: false, maxDays: null });
    expect(yahooPlan(604800)).toMatchObject({ interval: '1d', derived: true });
    expect(() => yahooPlan(42)).toThrow(/não suportado/);
  });

  const bar = (time: number, close = 1, volume = 1): Bar => ({ time, open: 1, high: close, low: 0.5, close, volume });
  const NY = 'America/New_York';
  // 2026-12-17 (quinta) 9:30 em Nova Iorque = 14:30 UTC.
  const OPEN = Date.UTC(2026, 11, 17, 14, 30) / 1000;

  it('alinha o ponto final do Yahoo com a vela em curso, sem somar volumes', () => {
    const raw = [bar(OPEN, 1, 100), bar(OPEN + 3600, 2, 50), bar(OPEN + 3600 + 1798, 3, 0)];
    const out = normalizeYahoo(raw, yahooPlan(3600), NY);
    expect(out.map((b) => b.time)).toEqual([OPEN, OPEN + 3600]);
    expect(out[1]).toMatchObject({ close: 3, high: 3, volume: 50 });
  });

  it('o ponto do fecho da sessão junta-se à última vela de 1 min', () => {
    const close = OPEN + 390 * 60; // 16:00
    const raw = [bar(close - 120, 1, 5), bar(close - 60, 2, 7), bar(close, 3, 0)];
    const out = normalizeYahoo(raw, yahooPlan(60), NY, undefined, new Set([close]));
    expect(out.map((b) => b.time)).toEqual([close - 120, close - 60]);
    expect(out[1]).toMatchObject({ close: 3, volume: 7 });
  });

  it('os dias passam à meia-noite UTC do dia local', () => {
    // Forex em Londres no verão: o dia 2026-07-01 começa às 23:00 UTC do dia anterior.
    const fx = Date.UTC(2026, 5, 30, 23) / 1000;
    expect(localDay(fx, 'Europe/London')).toBe(Date.UTC(2026, 6, 1) / 1000);
    expect(normalizeYahoo([bar(OPEN)], yahooPlan(86400), NY)[0].time).toBe(Date.UTC(2026, 11, 17) / 1000);
  });

  it('junta 4 h a partir da abertura da sessão', () => {
    const hours = Array.from({ length: 7 }, (_, i) => bar(OPEN + i * 3600, i + 1, 10));
    const { bars: four } = sessionAggregate(hours, 14400, NY);
    expect(four.map((b) => b.time)).toEqual([OPEN, OPEN + 4 * 3600]);
    expect(four[0]).toMatchObject({ open: 1, close: 4, volume: 40 });
    expect(four[1]).toMatchObject({ close: 7, volume: 30 });
    const { bars: two } = sessionAggregate(hours, 7200, NY);
    expect(two.map((b) => (b.time - OPEN) / 3600)).toEqual([0, 2, 4, 6]);
  });

  it('as semanas fazem-se com os dias e começam à segunda (o domingo do forex conta para a seguinte)', () => {
    const day = (d: number) => Date.UTC(2026, 11, d) / 1000;
    // 2026-12-13 é domingo, 14 segunda, 18 sexta.
    const days = [day(11), day(13), day(14), day(15), day(18)].map((t, i) => bar(t, i + 1, 1));
    const weeks = deriveYahoo(days, 604800, 'UTC').bars;
    expect(weeks.map((b) => b.time)).toEqual([day(7), day(14)]);
    expect(weeks[1]).toMatchObject({ close: 5, volume: 4 });
    expect(weekOf(day(13))).toBe(day(14));
  });
});

describe('yahoo: pedidos', () => {
  const NOW = Date.UTC(2026, 11, 18, 12) / 1000;

  /** Um Yahoo falso de um ativo que negoceia 24 h (como o forex sem fins de semana). */
  const fakeYahoo = (calls: { url: URL; headers: Record<string, string> }[], options: { firstTrade?: number; status?: (host: string) => number; clock?: () => number } = {}) =>
    (async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      calls.push({ url, headers: init?.headers as Record<string, string> });
      const now = options.clock?.() ?? NOW;
      const status = options.status?.(url.host) ?? 200;
      if (status !== 200) return new Response('', { status });
      const interval = url.searchParams.get('interval')!;
      const step = { '1m': 60, '5m': 300, '60m': 3600, '1d': 86400 }[interval]!;
      let p1 = Number(url.searchParams.get('period1'));
      let p2 = Number(url.searchParams.get('period2'));
      const range = url.searchParams.get('range');
      if (range) {
        p2 = now;
        p1 = now - 86400;
      }
      if (interval === '1m' && (p1 < NOW - 30 * 86400 || p2 - p1 > 8 * 86400)) {
        return json({ chart: { result: null, error: { code: 'Unprocessable Entity', description: '1m data not available' } } }, 422);
      }
      const start = Math.max(p1, options.firstTrade ?? 0);
      const ts: number[] = [];
      // A vela em curso também vem (a acabar em `now`).
      for (let t = Math.ceil(start / step) * step; t <= Math.min(p2, now); t += step) ts.push(t);
      return json({
        chart: {
          result: [
            {
              meta: { regularMarketPrice: 10, chartPreviousClose: 8, exchangeTimezoneName: 'UTC', firstTradeDate: options.firstTrade ?? null },
              timestamp: ts,
              indicators: { quote: [{ open: ts.map(() => 1), high: ts.map(() => 2), low: ts.map(() => 0.5), close: ts.map((t) => t), volume: ts.map(() => 3) }] },
            },
          ],
          error: null,
        },
      });
    }) as typeof fetch;

  const yahoo = (fetchFn: typeof fetch, extra: Partial<ConstructorParameters<typeof YahooProvider>[0]> = {}) =>
    new YahooProvider({
      fetch: fetchFn,
      now: () => NOW * 1000,
      pageDelayMs: 0,
      symbols: [{ symbol: 'EURUSD=X', precision: 5, timezone: 'UTC', provider: 'yahoo' }],
      ...extra,
    });

  it('1 min em janelas de 7 dias até ao limite dos 30 dias', async () => {
    const calls: { url: URL; headers: Record<string, string> }[] = [];
    const y = yahoo(fakeYahoo(calls));
    const block = await y.bars({ symbol: 'EURUSD=X', tf: 60, to: NOW, countBack: 100_000 });
    expect(block.noMore).toBe(true);
    for (const c of calls) {
      const span = Number(c.url.searchParams.get('period2')) - Number(c.url.searchParams.get('period1'));
      expect(span).toBeLessThanOrEqual(7 * 86400);
    }
    expect(block.bars[0].time).toBeGreaterThanOrEqual(NOW - 30 * 86400);
    expect(block.bars.length).toBeGreaterThan(29 * 1440);
    expect(calls[0].headers['User-Agent']).toMatch(/^Mozilla\/5\.0/);
    expect(calls[0].url.pathname).toBe('/v8/finance/chart/EURUSD%3DX');
    // Para lá do limite já nem se pede.
    const before = calls.length;
    expect(await y.bars({ symbol: 'EURUSD=X', tf: 60, to: NOW - 31 * 86400, countBack: 10 })).toEqual({ bars: [], noMore: true });
    expect(calls.length).toBe(before);
  });

  it('um bloco pequeno pede pouco e não acaba o histórico', async () => {
    const calls: { url: URL; headers: Record<string, string> }[] = [];
    const y = yahoo(fakeYahoo(calls));
    const block = await y.bars({ symbol: 'EURUSD=X', tf: 300, to: NOW, countBack: 50 });
    expect(block.bars).toHaveLength(50);
    expect(block.noMore).toBe(false);
    expect(calls).toHaveLength(1);
    expect(block.bars[49].time).toBe(NOW - 300);
  });

  it('3 min juntam-se a partir de 1 min, com velas completas', async () => {
    const y = yahoo(fakeYahoo([]));
    const block = await y.bars({ symbol: 'EURUSD=X', tf: 180, to: NOW, countBack: 200 });
    expect(block.bars).toHaveLength(200);
    for (const b of block.bars) expect(b.volume).toBe(9); // 3 velas de 1 min, de volume 3
    expect(block.bars[199].time).toBe(NOW - 180);
  });

  it('dias até à primeira cotação: noMore', async () => {
    const firstTrade = NOW - 400 * 86400;
    const y = yahoo(fakeYahoo([], { firstTrade }));
    const block = await y.bars({ symbol: 'EURUSD=X', tf: 86400, to: NOW, countBack: 5000 });
    expect(block.noMore).toBe(true);
    expect(block.bars).toHaveLength(400);
    const weeks = await y.bars({ symbol: 'EURUSD=X', tf: 604800, to: NOW, countBack: 10 });
    expect(weeks.bars).toHaveLength(10);
    for (const w of weeks.bars.slice(0, -1)) expect(w.volume).toBe(21); // 7 dias de volume 3
  });

  it('passa para o query2 quando o query1 responde 429', async () => {
    const calls: { url: URL; headers: Record<string, string> }[] = [];
    const y = yahoo(fakeYahoo(calls, { status: (host) => (host.startsWith('query1') ? 429 : 200) }));
    await y.bars({ symbol: 'EURUSD=X', tf: 3600, to: NOW, countBack: 10 });
    expect(calls.map((c) => c.url.host)).toEqual(['query1.finance.yahoo.com', 'query2.finance.yahoo.com']);
    // As verificações dos hosts (as das reservas e das listas vêm a seguir).
    const checks = (await y.probe()).filter((c) => c.id.startsWith('yahoo.query'));
    expect(checks.map((c) => [c.id, c.status])).toEqual([
      ['yahoo.query1', 'offline'],
      ['yahoo.query2', 'online'],
    ]);
  });

  it('tempo real: uma consulta partilhada por todos os gráficos do símbolo', async () => {
    const calls: { url: URL; headers: Record<string, string> }[] = [];
    let now = NOW;
    const y = yahoo(fakeYahoo(calls, { clock: () => now }), { now: () => now * 1000, pollMs: 20, idlePollMs: 20 });
    const a: Bar[] = [];
    const b: Bar[] = [];
    const quotes: { last: number; change: number }[] = [];
    const offA = y.subscribeBars('EURUSD=X', 60, (bar) => a.push(bar));
    const offB = y.subscribeBars('EURUSD=X', 60, (bar) => b.push(bar));
    const offQ = y.subscribeQuotes(['EURUSD=X', 'BTCUSDT'], (q) => quotes.push(q));
    await new Promise((r) => setTimeout(r, 30));
    now += 60; // começa outra vela
    await new Promise((r) => setTimeout(r, 60));
    offA();
    offB();
    offQ();
    y.close();
    const barCalls = calls.filter((c) => c.url.searchParams.get('interval') === '1m');
    expect(a.length).toBeGreaterThanOrEqual(2);
    expect(a).toEqual(b);
    expect(a[a.length - 1].time).toBe(NOW + 60);
    // Um pedido por consulta, não um por gráfico.
    expect(barCalls.length).toBeLessThanOrEqual(6);
    expect(quotes[0]).toMatchObject({ last: 10, change: 2 });
  });
});

describe('market com todas as fontes', () => {
  it('os símbolos são únicos e cada um vai para a sua fonte', async () => {
    // Sem rede: as bolsas ficam com as listas de recurso.
    const offline = (async () => {
      throw new Error('sem rede');
    }) as unknown as typeof fetch;
    const market = new Market(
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
    const symbols = await market.symbols();
    const names = symbols.map((s) => s.symbol);
    expect(new Set(names).size).toBe(names.length);
    expect((await market.providerFor('BTCUSDT')).id).toBe('binance');
    expect((await market.providerFor('BYBIT:BTCUSDT')).id).toBe('bybit');
    expect((await market.providerFor('OKX:BTC-USDT')).id).toBe('okx');
    expect((await market.providerFor('COINBASE:BTC-USD')).id).toBe('coinbase');
    expect((await market.providerFor('AAPL')).id).toBe('yahoo');
    expect((await market.providerFor('^GSPC')).id).toBe('yahoo');
    // Fora da lista, mas com o prefixo da bolsa.
    expect((await market.providerFor('BYBIT:ADAUSDT')).id).toBe('bybit');
    await expect(market.providerFor('NADA')).rejects.toThrow(/desconhecido/);
    for (const s of symbols.filter((x) => x.provider === 'yahoo')) expect(s.timezone).toBeTruthy();
    market.close();
  });

  it('cada fonte tem a sua descrição e os campos de credenciais', () => {
    expect(PROVIDERS.map((p) => p.id)).toEqual([
      'simulator', 'binance', 'bybit', 'okx', 'coinbase', 'yahoo', 'eastmoney', 'mexc', 'bitget', 'bitstamp', 'hyperliquid', 'biquote', 'oanda', 'tqsdk',
    ]);
    expect(PROVIDERS.find((p) => p.id === 'okx')!.credentialFields).toEqual(['key', 'secret', 'passphrase']);
    // Só a OANDA e a Shinnytech precisam de conta para os dados; as outras são públicas.
    expect(PROVIDERS.filter((p) => p.needsKey).map((p) => p.id)).toEqual(['oanda', 'tqsdk']);
    expect(createProviders().size).toBe(PROVIDERS.length);
  });
});
