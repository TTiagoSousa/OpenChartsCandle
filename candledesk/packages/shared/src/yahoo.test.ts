import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Bar } from './types';
import { resetRests } from './providers/http';
import { applySinaFactors, gbkFetch, jsonpBody, parseSinaFactors, sinaFactorAt, sinaQuote } from './providers/sina';
import { parseNseDirectory } from './providers/nse-directory';
import { parseUsDirectory } from './providers/us-directory';
import { YAHOO_LEGACY, YAHOO_STATIC, YahooProvider, yahooCanonical, yahooInstrument } from './providers/yahoo';
import { parseLocal, zonedTime } from './providers/yahoo-zone';

const NOW = Date.UTC(2026, 11, 18, 20) / 1000; // sexta, 15:00 em Nova Iorque
const NY = 'America/New_York';
const TYPES = new Set(['stock', 'fund', 'index', 'forex', 'futures', 'commodity']);

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Handler = (url: URL, init?: RequestInit) => Response | Promise<Response>;

/** Um `fetch` falso que responde por host e caminho, e regista os pedidos. */
const router = (calls: URL[], routes: [RegExp, Handler][]) =>
  (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(url);
    for (const [re, handler] of routes) if (re.test(url.host + url.pathname)) return handler(url, init);
    return new Response('não há', { status: 404 });
  }) as typeof fetch;

/** Um Yahoo falso de um mercado que negoceia 24 h. */
const fakeChart =
  (options: { tz?: string; down?: () => boolean; close?: number } = {}): Handler =>
  (url) => {
    if (options.down?.()) return new Response('', { status: 503 });
    if (url.pathname.endsWith('/NADA')) return json({ chart: { result: null, error: { code: 'Not Found', description: 'No data found' } } }, 404);
    const interval = url.searchParams.get('interval')!;
    const step = ({ '1m': 60, '5m': 300, '15m': 900, '30m': 1800, '60m': 3600, '1d': 86400 } as Record<string, number>)[interval];
    let p1 = Number(url.searchParams.get('period1'));
    let p2 = Number(url.searchParams.get('period2'));
    if (url.searchParams.get('range')) {
      p2 = NOW;
      p1 = NOW - 86400;
    }
    const ts: number[] = [];
    for (let t = Math.ceil(p1 / step) * step; t <= Math.min(p2, NOW); t += step) ts.push(t);
    const c = options.close ?? 10;
    return json({
      chart: {
        result: [
          {
            meta: { regularMarketPrice: c, chartPreviousClose: c - 2, exchangeTimezoneName: options.tz ?? NY, firstTradeDate: null },
            timestamp: ts,
            indicators: { quote: [{ open: ts.map(() => c), high: ts.map(() => c + 1), low: ts.map(() => c - 1), close: ts.map(() => c), volume: ts.map(() => 3) }] },
          },
        ],
        error: null,
      },
    });
  };

const nyClock = new Intl.DateTimeFormat('en-US', { timeZone: NY, hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
/** Os minutos desde a meia-noite em Nova Iorque. */
const nyMinutes = (t: number) => {
  const parts = nyClock.formatToParts(new Date(t * 1000));
  return Number(parts.find((p) => p.type === 'hour')!.value) * 60 + Number(parts.find((p) => p.type === 'minute')!.value);
};

beforeEach(() => resetRests());

describe('yahoo: ids e sinónimos', () => {
  it('os ids do TradingView e os códigos do Yahoo', () => {
    const cases: [string, string, string][] = [
      ['NASDAQ:AAPL', 'AAPL', 'us'],
      ['NYSE:BRK.B', 'BRK-B', 'us'],
      ['AMEX:SPY', 'SPY', 'us'],
      ['CME_MINI:NQ1!', 'NQ=F', 'future'],
      ['CBOT_MINI:YM1!', 'YM=F', 'future'],
      ['COMEX:GC1!', 'GC=F', 'future'],
      ['NYMEX:CL1!', 'CL=F', 'future'],
      ['CBOT:ZC1!', 'ZC=F', 'future'],
      ['FX:EURUSD', 'EURUSD=X', 'fx'],
      ['FX:EURSEK', 'EURSEK=X', 'fx'],
      ['SP:SPX', '^GSPC', 'index'],
      ['DJ:DJI', '^DJI', 'index'],
      ['CBOE:VIX', '^VIX', 'index'],
      ['TVC:NI225', '^N225', 'index'],
      ['XETR:DAX', '^GDAXI', 'index'],
      ['KRX:005930', '005930.KS', 'krx'],
      ['TSE:7203', '7203.T', 'tse'],
      ['TSE:130A', '130A.T', 'tse'],
      ['NSE:RELIANCE', 'RELIANCE.NS', 'nse'],
      ['NSE:M&M', 'M&M.NS', 'nse'],
      ['BMFBOVESPA:PETR4', 'PETR4.SA', 'b3'],
    ];
    for (const [id, ticker, kind] of cases) expect([id, yahooInstrument(id)?.ticker, yahooInstrument(id)?.kind]).toEqual([id, ticker, kind]);
    for (const id of ['BTCUSDT', 'BYBIT:BTCUSDT', 'NYSE:ABR$D', 'BMFBOVESPA:ABC', 'KRX:12345', 'TSE:0123']) expect([id, yahooInstrument(id)]).toEqual([id, undefined]);
  });

  it('os ids antigos continuam a servir', () => {
    expect(Object.keys(YAHOO_LEGACY).sort()).toEqual(['AAPL', 'EURUSD=X', 'GC=F', 'MSFT', 'NVDA', 'QQQ', 'SPY', 'TSLA', '^GSPC', '^IXIC'].sort());
    const y = new YahooProvider({ fetch: router([], []), directories: false });
    for (const [old, now] of Object.entries(YAHOO_LEGACY)) {
      expect(y.owns(old)).toBe(true);
      expect(yahooCanonical(old)).toBe(now);
      // O código antigo era o do Yahoo.
      expect(yahooInstrument(old)!.ticker).toBe(old);
      expect(yahooInstrument(old)!.symbol.symbol).toBe(now);
    }
    expect(y.owns('BTCUSDT')).toBe(false);
    expect(y.owns('NYSE:XYZ')).toBe(true);
    y.close();
  });

  it('a parte fixa: tipos, fusos, moedas e casas', () => {
    const ids = YAHOO_STATIC.map((s) => s.symbol);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of YAHOO_STATIC) {
      expect(TYPES.has(s.type!)).toBe(true);
      expect(() => new Intl.DateTimeFormat('en', { timeZone: s.timezone })).not.toThrow();
      expect(s.currency).toMatch(/^[A-Z]{3}$/);
      expect(s.provider).toBe('yahoo');
    }
    expect(YAHOO_STATIC.filter((s) => s.type === 'forex')).toHaveLength(18);
    const by = new Map(YAHOO_STATIC.map((s) => [s.symbol, s]));
    expect(by.get('FX:USDJPY')!.precision).toBe(3);
    expect(by.get('FX:EURUSD')!.precision).toBe(5);
    expect(by.get('COMEX:GC1!')).toMatchObject({ type: 'futures', exchange: 'COMEX', timezone: NY });
    expect(by.get('KRX:005930')).toMatchObject({ precision: 0, currency: 'KRW', timezone: 'Asia/Seoul' });
    expect(by.get('TSE:7203')).toMatchObject({ currency: 'JPY', timezone: 'Asia/Tokyo' });
  });
});

/** Uma lista da Nasdaq falsa, com o que se deve deitar fora. */
function nasdaqList(n = 1200): string {
  const head = 'Nasdaq Traded|Symbol|Security Name|Listing Exchange|Market Category|ETF|Round Lot Size|Test Issue|Financial Status|CQS Symbol|NASDAQ Symbol|NextShares';
  const rows: string[] = [];
  const code = (i: number) => 'Q' + String.fromCharCode(65 + (i % 26)) + String.fromCharCode(65 + (Math.floor(i / 26) % 26)) + String.fromCharCode(65 + Math.floor(i / 676));
  for (let i = 0; i < n; i++) rows.push(`Y|${code(i)}|Company ${i} Inc. - Class A Common Stock|Q|Q|N|100|N|N||${code(i)}|N`);
  rows.push(
    'Y|AAPL|Apple Inc. - Common Stock|Q|Q|N|100|N|N||AAPL|N',
    'Y|SPY|SPDR S&P 500 ETF Trust|P| |Y|100|N||SPY|SPY|N',
    'Y|BRK.B|Berkshire Hathaway Inc. New Common Stock|N| |N|100|N||BRK.B|BRK.B|N',
    'Y|ARKK|ARK Innovation ETF|Z| |Y|100|N||ARKK|ARKK|N',
    'Y|ACME.W|Acme Corp Warrant|N| |N|100|N||ACME.W|ACME.W|N',
    'Y|ACMEU|Acme Acquisition Corp Units|Q|G|N|100|N|N||ACMEU|N',
    'Y|ACMER|Acme Acquisition Corp Rights|Q|G|N|100|N|N||ACMER|N',
    'Y|ABR$D|Arbor Realty Preferred D|N| |N|100|N||ABR$D|ABR$D|N',
    'Y|ZZZT|Test Stock|Q|Q|N|100|Y|N||ZZZT|N',
    'File Creation Time: 1218202615:43|||||',
  );
  return [head, ...rows].join('\r\n');
}

function nseList(n = 1100): string {
  const rows = ['SYMBOL,NAME OF COMPANY, SERIES, DATE OF LISTING, PAID UP VALUE, MARKET LOT, ISIN NUMBER, FACE VALUE'];
  for (let i = 0; i < n; i++) rows.push(`CO${i},Company ${i} Limited,EQ,06-OCT-2008,5,1,INE144J01027,5`);
  rows.push('RELIANCE,"Reliance Industries Limited",EQ,29-NOV-1995,10,1,INE002A01018,10', 'M&M,Mahindra & Mahindra Limited,EQ,01-JAN-2000,5,1,X,5');
  return rows.join('\n');
}

describe('yahoo: listas da Nasdaq e da NSE', () => {
  it('lê a lista da Nasdaq como o OpenBar: sem warrants, units, direitos, preferenciais nem testes', () => {
    const list = parseUsDirectory(nasdaqList());
    const by = new Map(list.map((s) => [s.symbol, s]));
    expect(list).toHaveLength(1204);
    expect(by.get('NASDAQ:AAPL')).toMatchObject({ name: 'Apple Inc.', type: 'stock', exchange: 'NASDAQ', currency: 'USD', timezone: NY, precision: 2 });
    expect(by.get('AMEX:SPY')).toMatchObject({ type: 'fund', exchange: 'AMEX' });
    expect(by.get('NYSE:BRK.B')).toMatchObject({ name: 'Berkshire Hathaway Inc.' });
    expect(by.get('CBOE:ARKK')?.type).toBe('fund');
    for (const gone of ['NYSE:ACME.W', 'NASDAQ:ACMEU', 'NASDAQ:ACMER', 'NYSE:ABR$D', 'NASDAQ:ZZZT']) expect(by.has(gone)).toBe(false);
    expect(() => parseUsDirectory('<html>erro</html>')).toThrow(/Nasdaq/);
  });

  it('lê a lista da NSE', () => {
    const list = parseNseDirectory(nseList());
    expect(list).toHaveLength(1102);
    expect(list.find((s) => s.symbol === 'NSE:RELIANCE')).toMatchObject({ name: 'Reliance Industries Limited', currency: 'INR', timezone: 'Asia/Kolkata', type: 'stock' });
    expect(list.some((s) => s.symbol === 'NSE:M&M')).toBe(true);
  });

  it('descarrega as listas, guarda-as uma semana e devolve sempre a mesma enquanto não mudam', async () => {
    const calls: URL[] = [];
    let now = NOW * 1000;
    const y = new YahooProvider({
      now: () => now,
      fetch: router(calls, [
        [/nasdaqtrader\.com/, () => new Response(nasdaqList())],
        [/nseindia\.com/, () => new Response(nseList())],
      ]),
    });
    const a = await y.symbols();
    expect(await y.symbols()).toBe(a);
    const ids = a.map((s) => s.symbol);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ['SP:SPX', 'CME_MINI:NQ1!', 'FX:EURUSD', 'KRX:005930', 'NASDAQ:AAPL', 'AMEX:SPY', 'NSE:RELIANCE', 'NSE:CO5']) expect(ids).toContain(id);
    for (const s of a) expect(TYPES.has(s.type!)).toBe(true);
    // Os mais procurados à frente dos outros dos EUA.
    expect(ids.indexOf('NASDAQ:AAPL')).toBeLessThan(ids.indexOf('NASDAQ:QAAA'));
    expect(calls.filter((c) => c.host.includes('nasdaqtrader'))).toHaveLength(1);
    // Passados 6 dias ainda não se pede outra vez; passados 8, sim (em fundo).
    now += 6 * 86400_000;
    expect(await y.symbols()).toBe(a);
    now += 2 * 86400_000;
    await y.symbols();
    await new Promise((r) => setTimeout(r, 10));
    expect(calls.filter((c) => c.host.includes('nasdaqtrader'))).toHaveLength(2);
    const check = (await y.probe()).find((c) => c.id === 'yahoo.directory')!;
    expect(check.status).toBe('online');
    y.close();
  });

  it('sem rede ficam as listas de recurso', async () => {
    const offline = (async () => {
      throw new Error('sem rede');
    }) as unknown as typeof fetch;
    const y = new YahooProvider({ fetch: offline });
    const ids = (await y.symbols()).map((s) => s.symbol);
    for (const id of ['NASDAQ:AAPL', 'AMEX:SPY', 'NSE:RELIANCE', 'COMEX:GC1!', 'TSE:7203', 'BMFBOVESPA:PETR4']) expect(ids).toContain(id);
    const checks = await y.probe();
    expect(checks.find((c) => c.id === 'yahoo.directory')!.status).toBe('offline');
    expect(checks.find((c) => c.id === 'yahoo.backup.sina')!.status).toBe('offline');
    y.close();
  });
});

describe('yahoo: velas e sessões', () => {
  it('os ids antigos pedem o mesmo código ao Yahoo', async () => {
    const calls: URL[] = [];
    const y = new YahooProvider({ fetch: router(calls, [[/finance\.yahoo\.com/, fakeChart()]]), now: () => NOW * 1000, directories: false, pageDelayMs: 0 });
    for (const id of ['AAPL', 'GC=F', '^GSPC', 'NASDAQ:AAPL', 'COMEX:GC1!']) {
      const block = await y.bars({ symbol: id, tf: 86400, to: NOW, countBack: 5 });
      expect(block.bars).toHaveLength(5);
    }
    expect(calls.map((c) => c.pathname)).toEqual([
      '/v8/finance/chart/AAPL',
      '/v8/finance/chart/GC%3DF',
      '/v8/finance/chart/%5EGSPC',
      '/v8/finance/chart/AAPL',
      '/v8/finance/chart/GC%3DF',
    ]);
    y.close();
  });

  it('futuros: as 4 h contam-se das 18:00 de Nova Iorque (ETH)', async () => {
    const y = new YahooProvider({ fetch: router([], [[/finance\.yahoo\.com/, fakeChart()]]), now: () => NOW * 1000, directories: false, pageDelayMs: 0 });
    const block = await y.bars({ symbol: 'CME_MINI:NQ1!', tf: 14400, to: NOW, countBack: 12 });
    expect(block.bars).toHaveLength(12);
    for (const b of block.bars) expect([18, 22, 2, 6, 10, 14].map((h) => h * 60)).toContain(nyMinutes(b.time));
    // Os dias: o dia de negociação começa às 18:00 da véspera.
    const days = await y.bars({ symbol: 'CME_MINI:NQ1!', tf: 86400, to: NOW, countBack: 3 });
    expect(days.bars.map((b) => b.time % 86400)).toEqual([0, 0, 0]);
    y.close();
  });

  it('futuros em RTH: só das 9:30 às 16:15, horas a partir das 9:30', async () => {
    const calls: URL[] = [];
    const y = new YahooProvider({
      fetch: router(calls, [[/finance\.yahoo\.com/, fakeChart()]]),
      now: () => NOW * 1000,
      directories: false,
      pageDelayMs: 0,
      futuresSession: 'rth',
    });
    const block = await y.bars({ symbol: 'CME_MINI:ES1!', tf: 3600, to: NOW, countBack: 20 });
    expect(calls[0].searchParams.get('interval')).toBe('30m');
    expect(block.bars).toHaveLength(20);
    for (const b of block.bars) {
      const m = nyMinutes(b.time);
      expect(m >= 9 * 60 + 30 && m <= 15 * 60 + 30 && (m - 30) % 60 === 0).toBe(true);
    }
    y.close();
  });

  it('ações em ETH: pede o pré e o pós-mercado', async () => {
    const calls: URL[] = [];
    const y = new YahooProvider({ fetch: router(calls, [[/finance\.yahoo\.com/, fakeChart()]]), now: () => NOW * 1000, directories: false, pageDelayMs: 0, stockSession: 'eth' });
    await y.bars({ symbol: 'NASDAQ:AAPL', tf: 300, to: NOW, countBack: 10 });
    expect(calls[0].searchParams.get('includePrePost')).toBe('true');
    await y.bars({ symbol: 'NASDAQ:AAPL', tf: 3600, to: NOW, countBack: 10 });
    expect(calls[1].searchParams.get('interval')).toBe('30m');
    y.close();
  });
});

describe('yahoo: sina e naver', () => {
  it('JSONP, fatores de ajuste e cotações', () => {
    expect(jsonpBody('/*<script>location.href=\'//sina.com\';</script>*/\nvar _x=([{"d":"x"}]);')).toBe('[{"d":"x"}]');
    expect(() => jsonpBody('var _x=(null);')).toThrow();
    const factors = parseSinaFactors('var AAPL_qfq= {"total":2,"data":[{"d":"2026-11-12","f":"1","c":"0"},{"d":"2020-08-07","f":"0.25","c":"-6"}]};');
    expect(factors.map((f) => f.f)).toEqual([0.25, 1]);
    expect(sinaFactorAt(factors, Date.UTC(2019, 0, 1) / 1000).f).toBe(0.25); // antes da lista: o mais antigo
    expect(sinaFactorAt(factors, Date.UTC(2026, 11, 1) / 1000).f).toBe(1);
    const bars: Bar[] = [{ time: Date.UTC(2021, 0, 4) / 1000, open: 400, high: 400, low: 400, close: 400, volume: 1 }];
    applySinaFactors(bars, factors, 'splits');
    expect(bars[0].close).toBe(100);
    const all: Bar[] = [{ time: Date.UTC(2021, 0, 4) / 1000, open: 400, high: 400, low: 400, close: 400, volume: 1 }];
    applySinaFactors(all, factors, 'all');
    expect(all[0].close).toBe(94);
    const us = 'Apple,337.76,2.75,2026-12-19 05:51:33,9.03,331.72,338.80,326.33,360.83,242.35,145052575,0,0,0,0,0,0,0,0,0,0,0,0,0,x,y,328.73,0'.split(',');
    expect(sinaQuote('NASDAQ:AAPL', us)).toMatchObject({ last: 337.76, open: 331.72, high: 338.8, low: 326.33 });
    expect(sinaQuote('NASDAQ:AAPL', us)!.change).toBeCloseTo(9.03, 6);
    const fx = '05:59:32,1.066500,1.066700,1.066500,83,1.071900,1.074500,1.066200,1.066500,EURUSD,-0.540000,-0.005800,0.007743,,1.207800,1.066400,,2026-12-19'.split(',');
    expect(sinaQuote('FX:EURUSD', fx)).toMatchObject({ last: 1.0665, high: 1.0745, low: 1.0662 });
    expect(sinaQuote('FX:EURUSD', fx)!.change).toBeCloseTo(-0.0058, 9);
    expect(sinaQuote('X', '28118.29,,281,2,28200,28000,05:55,28000,28050,0,2,2,2026-12-19,纳指,0'.split(','))).toMatchObject({ last: 28118.29, change: 118.29000000000087 });
  });

  it('as horas locais em UTC e o GBK', async () => {
    expect(parseLocal('2026-12-01 15:20:00', NY)).toBe(Date.UTC(2026, 11, 1, 20, 20) / 1000);
    expect(parseLocal('2026-07-01 15:20:00', NY)).toBe(Date.UTC(2026, 6, 1, 19, 20) / 1000);
    expect(parseLocal('20261211090000', 'Asia/Seoul')).toBe(Date.UTC(2026, 11, 11, 0) / 1000);
    expect(zonedTime(2026, 3, 8, 3, 0, 0, NY)).toBe(Date.UTC(2026, 2, 8, 7) / 1000); // depois de mudar a hora
    const gbk = gbkFetch((async () => new Response(new Uint8Array([0xc6, 0xbb, 0xb9, 0xfb]))) as unknown as typeof fetch);
    expect(await (await gbk('https://hq.sinajs.cn/list=gb_aapl')).text()).toBe('苹果');
  });

  /** Um Sina falso: 5 dias de horas de AAPL, a 100, com um desdobramento de 2 para 1 a 17/12. */
  const sinaRoutes = (calls: URL[]): [RegExp, Handler][] => [
    [
      /stock\.finance\.sina\.com\.cn\/usstock\/api\/jsonp\.php/,
      (url, init) => {
        if ((init?.headers as Record<string, string>)?.Referer !== 'https://finance.sina.com.cn') return new Response('', { status: 403 });
        const rows: { d: string; o: string; h: string; l: string; c: string; v: string }[] = [];
        for (const day of [14, 15, 16, 17, 18])
          for (let h = 10; h <= 15; h++) rows.push({ d: `2026-12-${day} ${h}:30:00`, o: '100', h: '101', l: '99', c: '100', v: '10' });
        void url;
        return new Response(`/*<script>location.href='//sina.com';</script>*/\nvar _x=(${JSON.stringify(rows)});`);
      },
    ],
    [/finance\.sina\.com\.cn\/us_stock\/company\/reinstatement/, () => new Response('var AAPL_qfq= {"data":[{"d":"2026-12-17","f":"1","c":"0"},{"d":"2000-01-03","f":"0.5","c":"0"}]};')],
    [/hq\.sinajs\.cn/, () => new Response('var hq_str_gb_aapl="Apple,337.76,2.75,x,9.03,331.72,338.80,326.33,1,1,1,0,0,0,0,0,0,0,0,0,0,0,0,0,x,y,328.73,0";\n')],
    [/sina/, (url) => {
      calls.push(url);
      return new Response('', { status: 500 });
    }],
  ];

  it('com o Yahoo em baixo as velas vêm do Sina; acabado o descanso, volta-se ao Yahoo', async () => {
    const calls: URL[] = [];
    let down = true;
    const y = new YahooProvider({
      fetch: router(calls, [[/finance\.yahoo\.com/, fakeChart({ down: () => down, close: 7 })], ...sinaRoutes([])]),
      now: () => NOW * 1000,
      directories: false,
      pageDelayMs: 0,
      cooldownMs: 50,
    });
    const yahooCalls = () => calls.filter((c) => c.host.endsWith('finance.yahoo.com')).length;
    const block = await y.bars({ symbol: 'NASDAQ:AAPL', tf: 3600, to: NOW, countBack: 20 });
    expect(yahooCalls()).toBe(2); // os dois hosts falharam
    expect(block.bars).toHaveLength(20);
    // A hora do Sina é a do fim da vela: 10:30 → a vela das 9:30.
    expect(nyMinutes(block.bars[block.bars.length - 1].time)).toBe(14 * 60 + 30);
    // Antes de 17/12 o desdobramento divide os preços (só o fator multiplicativo, como no Yahoo).
    const mid = block.bars.find((b) => b.time < Date.UTC(2026, 11, 17) / 1000)!;
    expect(mid.close).toBe(50);
    expect(block.bars[block.bars.length - 1].close).toBe(100);
    // Durante o descanso nem se pergunta ao Yahoo.
    await y.bars({ symbol: 'NASDAQ:AAPL', tf: 3600, to: NOW, countBack: 10 });
    expect(yahooCalls()).toBe(2);
    // Um id antigo vai pelo mesmo caminho.
    await y.bars({ symbol: 'AAPL', tf: 3600, to: NOW, countBack: 5 });
    expect(yahooCalls()).toBe(2);
    // Acabado o descanso, o Yahoo outra vez.
    down = false;
    await new Promise((r) => setTimeout(r, 60));
    const back = await y.bars({ symbol: 'NASDAQ:AAPL', tf: 3600, to: NOW, countBack: 10 });
    expect(yahooCalls()).toBe(3);
    expect(back.bars[back.bars.length - 1].close).toBe(7);
    y.close();
  });

  it('um símbolo que não existe não passa para a reserva', async () => {
    const calls: URL[] = [];
    const y = new YahooProvider({ fetch: router(calls, [[/finance\.yahoo\.com/, fakeChart()], ...sinaRoutes([])]), now: () => NOW * 1000, directories: false });
    await expect(y.bars({ symbol: 'NASDAQ:NADA', tf: 86400, to: NOW, countBack: 5 })).rejects.toThrow(/desconhecido/);
    expect(calls.some((c) => c.host.includes('sina'))).toBe(false);
    y.close();
  });

  it('tempo real e cotações pela reserva', async () => {
    const y = new YahooProvider({
      fetch: router([], [[/finance\.yahoo\.com/, fakeChart({ down: () => true })], ...sinaRoutes([])]),
      now: () => NOW * 1000,
      directories: false,
      pollMs: 20,
      idlePollMs: 20,
    });
    const bars: Bar[] = [];
    const quotes: { symbol: string; last: number }[] = [];
    const offB = y.subscribeBars('NASDAQ:AAPL', 3600, (b) => bars.push(b));
    const offQ = y.subscribeQuotes(['AAPL'], (q) => quotes.push(q));
    await new Promise((r) => setTimeout(r, 80));
    offB();
    offQ();
    y.close();
    expect(bars.length).toBeGreaterThanOrEqual(1);
    expect(bars[0].close).toBe(100);
    expect(quotes[0]).toMatchObject({ symbol: 'AAPL', last: 337.76 });
  });

  it('Coreia e Japão pelo Naver quando o Yahoo falha', async () => {
    const calls: URL[] = [];
    const days = [
      { localDate: '20261216', openPrice: 100, highPrice: 110, lowPrice: 90, closePrice: 105, accumulatedTradingVolume: 7 },
      { localDate: '20261217', openPrice: 105, highPrice: 112, lowPrice: 101, closePrice: 111, accumulatedTradingVolume: 8 },
      { localDate: '20261218', openPrice: 111, highPrice: 115, lowPrice: 108, closePrice: 109, accumulatedTradingVolume: 9 },
    ];
    const y = new YahooProvider({
      fetch: router(calls, [
        [/finance\.yahoo\.com/, () => new Response('', { status: 429 })],
        [/api\.stock\.naver\.com\/chart\/(domestic|foreign)\/item\//, () => json(days)],
        [/polling\.finance\.naver\.com\/api\/realtime\/domestic\/stock\/005930/, () => json({ datas: [{ itemCode: '005930', closePrice: '177,800', compareToPreviousClosePrice: '-1,200' }] })],
      ]),
      now: () => NOW * 1000,
      directories: false,
    });
    const kr = await y.bars({ symbol: 'KRX:005930', tf: 86400, to: NOW + 86400, countBack: 10 });
    expect(kr.bars.map((b) => b.time)).toEqual([Date.UTC(2026, 11, 16) / 1000, Date.UTC(2026, 11, 17) / 1000, Date.UTC(2026, 11, 18) / 1000]);
    expect(kr.noMore).toBe(true);
    const jp = await y.bars({ symbol: 'TSE:7203', tf: 86400, to: NOW + 86400, countBack: 2 });
    expect(jp.bars).toHaveLength(2);
    expect(calls.some((c) => c.pathname.includes('/chart/foreign/item/7203.T/day'))).toBe(true);
    // O Naver não tem minutos das japonesas: sem reserva, o erro é o do Yahoo.
    await expect(y.bars({ symbol: 'TSE:7203', tf: 300, to: NOW, countBack: 2 })).rejects.toThrow(/429|descanso/);
    const checks = await y.probe();
    expect(checks.find((c) => c.id === 'yahoo.backup.naver')!.status).toBe('online');
    y.close();
  });
});

afterEach(() => resetRests());
