import { afterEach, describe, expect, it, vi } from 'vitest';
import { cnInstrument, groupBars, isTrading, parseLocalMinute, EASTMONEY_SYMBOLS } from './providers/cn-markets';
import { EastGate, EastmoneyProvider, EastmoneyRestingError, eastBars } from './providers/eastmoney';
import { resetRests } from './providers/http';
import { TencentSource } from './providers/tencent';
import type { Bar, Quote } from './types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const tick = () => new Promise((r) => setTimeout(r, 5));

type Route = (u: URL, init?: RequestInit) => unknown;
/** Um `fetch` falso que responde pelo host + caminho (o primeiro prefixo que bate). */
function router(routes: Record<string, Route>, calls: { url: string; init?: RequestInit }[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => (u.host + u.pathname).startsWith(k));
    if (!key) return json({ message: 'NotFound' }, 404);
    const body = await routes[key](u, init);
    return body instanceof Response ? body : json(body);
  }) as typeof fetch;
}

const fail: Route = () => {
  throw new Error('ligação recusada');
};

/** Horas de Pequim → segundos UTC. */
const bj = (s: string) => parseLocalMinute(s);
const day = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 1000;

const kline = (name: string, klines: string[]) => ({ rc: 0, data: { code: '600519', market: 1, name, klines } });

afterEach(() => {
  vi.useRealTimers();
  resetRests();
});

describe('símbolos da China e de Hong Kong', () => {
  it('lê os símbolos como o OpenBar', () => {
    expect(cnInstrument('SSE:600519')).toMatchObject({ secid: '1.600519', tencent: 'sh600519', kind: 'stock', currency: 'CNY', timezone: 'Asia/Shanghai' });
    expect(cnInstrument('SSE:000001')).toMatchObject({ secid: '1.000001', kind: 'index' });
    expect(cnInstrument('SZSE:000001')).toMatchObject({ secid: '0.000001', tencent: 'sz000001', kind: 'stock' });
    expect(cnInstrument('SZSE:399006')).toMatchObject({ secid: '0.399006', kind: 'index' });
    expect(cnInstrument('SZSE:159915')).toMatchObject({ kind: 'fund', precision: 3 });
    expect(cnInstrument('HKEX:700')).toMatchObject({ symbol: 'HKEX:00700', secid: '116.00700', tencent: 'hk00700', currency: 'HKD', precision: 3 });
    expect(cnInstrument('HKEX:HSI')).toMatchObject({ secid: '100.HSI', tencent: 'hkHSI', kind: 'index' });
    expect(cnInstrument('HKEX:HSTECH')).toMatchObject({ secid: '124.HSTECH' });
    expect(cnInstrument('NASDAQ:AAPL')).toBeNull();
    expect(cnInstrument('SSE:60051')).toBeNull();
    const p = new EastmoneyProvider({ symbols: [] });
    expect(p.owns('SSE:600519')).toBe(true);
    expect(p.owns('HKEX:00700')).toBe(true);
    expect(p.owns('BTCUSDT')).toBe(false);
  });

  it('a lista de recurso tem os índices principais primeiro, com nomes em inglês', () => {
    expect(EASTMONEY_SYMBOLS[0]).toEqual({
      symbol: 'SSE:000001',
      name: 'SSE Composite Index',
      exchange: 'SSE',
      type: 'index',
      precision: 2,
      currency: 'CNY',
      timezone: 'Asia/Shanghai',
      provider: 'eastmoney',
    });
    expect(EASTMONEY_SYMBOLS.find((s) => s.symbol === 'HKEX:02800')?.type).toBe('fund');
  });

  it('sabe quando o mercado negoceia (com a pausa do almoço)', () => {
    const a = cnInstrument('SSE:600519')!;
    const h = cnInstrument('HKEX:00700')!;
    expect(isTrading(a, bj('2026-12-18 10:00'))).toBe(true);
    expect(isTrading(a, bj('2026-12-18 12:00'))).toBe(false);
    expect(isTrading(h, bj('2026-12-18 12:10'))).toBe(true); // 15 min depois do fecho da manhã
    expect(isTrading(h, bj('2026-12-18 12:30'))).toBe(false);
    expect(isTrading(a, bj('2026-12-19 10:00'))).toBe(false); // sábado
  });
});

describe('velas do Eastmoney', () => {
  it('as velas de minutos começam no início do período; volumes das ações A em ações', () => {
    const a = cnInstrument('SSE:600519')!;
    const bars = eastBars(a, ['2026-12-18 09:31,1490.00,1492.03,1494.00,1486.60,1398', '2026-12-18 09:32,1491.57,1495.88,1495.88,1490.06,384'], 1);
    expect(bars[0]).toEqual({ time: bj('2026-12-18 09:30'), open: 1490, close: 1492.03, high: 1494, low: 1486.6, volume: 139800 });
    expect(bars[1].time).toBe(bj('2026-12-18 09:31'));
    const hk = eastBars(cnInstrument('HKEX:00700')!, ['2026-12-18 16:00,340.4,341,341,340.2,7355900'], 1);
    expect(hk[0]).toMatchObject({ time: bj('2026-12-18 15:59'), volume: 7355900 });
  });

  it('os dias à meia-noite UTC da data; as semanas à segunda-feira', () => {
    const i = cnInstrument('HKEX:HSI')!;
    expect(eastBars(i, ['2026-12-18,22043.61,22006.64,22194.42,21929.93,12970514176'], 101)[0].time).toBe(day('2026-12-18'));
    expect(eastBars(i, ['2026-12-18,3609.31,3552.74,3661.89,3493.01,6260300208'], 102)[0].time).toBe(day('2026-12-14'));
  });

  it('junta 5 min em horas a contar de cada abertura (a hora das 11:30 em Hong Kong acaba ao meio-dia)', () => {
    const h = cnInstrument('HKEX:00700')!;
    const fives: Bar[] = [];
    for (const [from, to] of [
      ['09:30', '12:00'],
      ['13:00', '16:00'],
    ]) {
      for (let t = bj(`2026-12-18 ${from}`); t < bj(`2026-12-18 ${to}`); t += 300) fives.push({ time: t, open: 1, high: 2, low: 0.5, close: 1, volume: 10 });
    }
    const hours = groupBars(h, fives, 3600);
    expect(hours.map((b) => b.time)).toEqual(['09:30', '10:30', '11:30', '13:00', '14:00', '15:00'].map((x) => bj(`2026-12-18 ${x}`)));
    expect(hours.map((b) => b.volume)).toEqual([120, 120, 60, 120, 120, 120]);
    // 2 h: de duas em duas horas da sessão (9:30, 11:30, 14:00), como no OpenBar.
    expect(groupBars(h, fives, 3600, 2).map((b) => b.time)).toEqual(['09:30', '11:30', '14:00'].map((x) => bj(`2026-12-18 ${x}`)));
    // Um grupo cortado no início da página fica de fora.
    expect(groupBars(h, fives.slice(3), 3600)[0].time).toBe(bj('2026-12-18 10:30'));
  });

  it('pede com o Referer do Eastmoney, ajustado (fqt=1), e pagina os dias com end/lmt', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const lines = Array.from({ length: 5 }, (_, i) => `2026-12-${String(14 + i).padStart(2, '0')},10,11,12,9,100`);
    const p = new EastmoneyProvider({
      symbols: [],
      gapMs: 0,
      fetch: router({ 'push2his.eastmoney.com/api/qt/stock/kline/get': () => kline('贵州茅台', lines) }, calls),
    });
    const block = await p.bars({ symbol: 'SSE:600519', tf: 86400, to: day('2026-12-18'), countBack: 3 });
    expect(block.bars.map((b) => b.time)).toEqual([day('2026-12-15'), day('2026-12-16'), day('2026-12-17')]);
    expect(block.noMore).toBe(false);
    const u = new URL(calls[0].url);
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ secid: '1.600519', klt: '101', fqt: '1', end: '20261217', lmt: '4' });
    expect((calls[0].init?.headers as Record<string, string>).Referer).toBe('https://quote.eastmoney.com/');
  });

  it('nas ações A, os minutos mais antigos do que os do Eastmoney vêm do Tencent', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const p = new EastmoneyProvider({
      symbols: [],
      gapMs: 0,
      fetch: router(
        {
          'push2his.eastmoney.com/api/qt/stock/kline/get': () => kline('贵州茅台', ['2026-12-18 09:31,1,1,1,1,1', '2026-12-18 09:32,2,2,2,2,2']),
          'ifzq.gtimg.cn/appstock/app/kline/mkline': () => ({
            code: 0,
            data: {
              sh600519: {
                m1: [
                  ['202612171459', '5', '5', '5', '5', '3.00'],
                  ['202612171500', '6', '6', '6', '6', '4.00'],
                ],
              },
            },
          }),
        },
        calls,
      ),
    });
    const block = await p.bars({ symbol: 'SSE:600519', tf: 60, to: bj('2026-12-18 09:40'), countBack: 10 });
    expect(block.bars.map((b) => b.time)).toEqual([bj('2026-12-17 14:58'), bj('2026-12-17 14:59'), bj('2026-12-18 09:30'), bj('2026-12-18 09:31')]);
    expect(block.bars[0].volume).toBe(300);
    expect(block.noMore).toBe(true);
    // O pedido ao Tencent é para antes da primeira vela do Eastmoney.
    expect(calls[1].url).toContain('param=sh600519,m1,202612180931,800');
  });
});

describe('a lista completa (clist)', () => {
  it('junta as páginas, tira as sem preço e devolve a mesma lista enquanto não mudar', async () => {
    const rows: Record<string, unknown[][]> = {
      'm:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23': [
        [{ f1: 2, f2: 1516.44, f12: '600519', f13: 1, f14: 'XD贵州茅' }, { f1: 2, f2: 5.4, f12: '600795', f13: 1, f14: '国电电力' }],
        [{ f1: 2, f2: 11.2, f12: '000001', f13: 0, f14: '平安银行' }, { f1: 2, f2: '-', f12: '000003', f13: 0, f14: 'PT金田A' }],
      ],
      'b:MK0021,b:MK0022,b:MK0023,b:MK0024': [[{ f1: 3, f2: 2.35, f12: '159915', f13: 0, f14: '创业板ETF易方达' }]],
      'm:128+t:3,m:128+t:4,m:128+t:1,m:128+t:2': [[{ f1: 3, f2: 341, f12: '00700', f13: 128, f14: '腾讯控股' }, { f1: 3, f2: 1.2, f12: '08001', f13: 128, f14: '东方汇财证券' }]],
    };
    const p = new EastmoneyProvider({
      gapMs: 0,
      listPageDelayMs: 0,
      fetch: router({
        'push2.eastmoney.com/api/qt/clist/get': (u) => {
          const pages = rows[u.searchParams.get('fs')!] ?? [];
          const pn = Number(u.searchParams.get('pn'));
          // Páginas de 100 no Eastmoney: aqui as que não são a última contam como cheias.
          const total = (pages.length - 1) * 100 + (pages.at(-1)?.length ?? 0);
          return { data: { total, diff: pages[pn - 1] ?? [] } };
        },
      }),
    });
    const list = await p.symbols();
    const get = (s: string) => list.find((x) => x.symbol === s);
    expect(get('SSE:600519')).toMatchObject({ name: 'Kweichow Moutai', type: 'stock', precision: 2 });
    expect(get('SSE:600795')).toMatchObject({ name: 'GD Power Development' });
    expect(get('SZSE:000001')).toMatchObject({ name: 'Ping An Bank', exchange: 'SZSE' });
    expect(get('SZSE:000003')).toBeUndefined();
    expect(get('SZSE:159915')).toMatchObject({ type: 'fund', precision: 3 });
    expect(get('HKEX:08001')).toMatchObject({ name: '东方汇财证券', exchange: 'HKEX', currency: 'HKD', timezone: 'Asia/Hong_Kong' });
    expect(list[0].symbol).toBe('SSE:000001');
    expect(await p.symbols()).toBe(list);
  });

  it('sem rede fica a lista de recurso', async () => {
    const p = new EastmoneyProvider({ gapMs: 0, fetch: router({ 'push2.eastmoney.com': fail }) });
    expect(await p.symbols()).toBe(EASTMONEY_SYMBOLS);
  });

  it('guarda a lista e no arranque seguinte começa com ela, sem esperar pelo Eastmoney', async () => {
    const store = new Map<string, { at: number; data: unknown }>();
    const cache = {
      read: async (k: string) => store.get(k) ?? null,
      write: async (k: string, data: unknown, at: number) => void store.set(k, { at, data: JSON.parse(JSON.stringify(data)) }),
    };
    const page = [{ f1: 2, f2: 1516.44, f12: '600519', f13: 1, f14: 'XD贵州茅' }];
    const calls: { url: string }[] = [];
    const ok = router({ 'push2.eastmoney.com/api/qt/clist/get': () => ({ data: { total: 1, diff: page } }) }, calls);
    const first = new EastmoneyProvider({ gapMs: 0, listPageDelayMs: 0, fetch: ok, listCache: cache });
    await first.symbols();
    await tick();
    expect(store.has('eastmoney-ashares')).toBe(true);

    // Novo arranque, com a lista guardada há 1 h (dentro das 6 h): as ações A não se pedem outra
    // vez (as partes que não ficaram guardadas pedem-se em fundo).
    for (const v of store.values()) v.at = Date.now() - 3600_000;
    calls.length = 0;
    const second = new EastmoneyProvider({ gapMs: 0, fetch: router({ 'push2.eastmoney.com': fail }, calls), listCache: cache });
    const list = await second.symbols();
    expect(list.find((s) => s.symbol === 'SSE:600519')).toMatchObject({ name: 'Kweichow Moutai' });
    expect(calls.filter((c) => decodeURIComponent(c.url).includes('m:0+t:6'))).toHaveLength(0);
  });

  it('uma cache estragada é ignorada', async () => {
    const cache = { read: async () => ({ at: Date.now(), data: [{ nada: 1 }, 'x'] }), write: async () => {} };
    const p = new EastmoneyProvider({ gapMs: 0, fetch: router({ 'push2.eastmoney.com': fail }), listCache: cache });
    expect((await p.symbols()).length).toBe(EASTMONEY_SYMBOLS.length);
  });
});

describe('reserva do Tencent', () => {
  const tencentDays = () => ({
    code: 0,
    data: {
      sh600519: {
        qfqday: [
          ['2026-12-16', '1495.51', '1488.42', '1503.25', '1478.28', '28209.000'],
          ['2026-12-17', '1482.40', '1486.40', '1498.50', '1480.46', '23910.000'],
        ],
        qt: { sh600519: ['1', '贵州茅台', '600519', '1516.44', '1486.40'] },
      },
    },
  });

  it('quando o push2his falha, as velas vêm do Tencent; o portão descansa e volta-se ao Eastmoney', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    let now = 1_000_000;
    let eastUp = false;
    const calls: { url: string }[] = [];
    const p = new EastmoneyProvider({
      symbols: [],
      gapMs: 0,
      restMs: 60_000,
      now: () => now,
      fetch: router(
        {
          'push2his.eastmoney.com': () => (eastUp ? kline('贵州茅台', ['2026-12-17,1,2,3,0.5,10']) : fail(new URL('http://x'))),
          'web.ifzq.gtimg.cn/appstock/app/fqkline/get': tencentDays,
        },
        calls,
      ),
    });
    const q = { symbol: 'SSE:600519', tf: 86400, to: day('2026-12-18'), countBack: 10 };
    const a = await p.bars(q);
    expect(a.bars.map((b) => [b.time, b.close, b.volume])).toEqual([
      [day('2026-12-16'), 1488.42, 2820900],
      [day('2026-12-17'), 1486.4, 2391000],
    ]);
    expect(p.failover.bars.active()).toBe('tencent');
    expect(p.gates.his.resting()).toBe(60_000);
    // Enquanto descansa, o Eastmoney não recebe pedidos.
    const before = calls.filter((c) => c.url.includes('eastmoney')).length;
    await p.bars(q);
    expect(calls.filter((c) => c.url.includes('eastmoney')).length).toBe(before);
    // O push2 (cotações) tem o seu portão: não descansa por causa do push2his.
    expect(p.gates.push.resting()).toBe(0);
    // Passado o descanso, volta-se ao Eastmoney.
    eastUp = true;
    now += 61_000;
    vi.setSystemTime(Date.now() + 61_000);
    const b = await p.bars(q);
    expect(b.bars).toEqual([{ time: day('2026-12-17'), open: 1, close: 2, high: 3, low: 0.5, volume: 1000 }]);
    expect(p.failover.bars.active()).toBe('eastmoney');
  });

  it('o descanso dobra a cada falha até 15 min e acaba com um pedido que passa', async () => {
    let now = 0;
    const g = new EastGate('push2.eastmoney.com', () => now, 0);
    const boom = () => Promise.reject(new Error('502'));
    await expect(g.run(boom)).rejects.toThrow('502');
    expect(g.resting()).toBe(60_000);
    await expect(g.run(boom)).rejects.toBeInstanceOf(EastmoneyRestingError);
    now += 60_000;
    await expect(g.run(boom)).rejects.toThrow('502');
    expect(g.resting()).toBe(120_000);
    for (let i = 0; i < 6; i++) {
      now += g.resting();
      await g.run(boom).catch(() => undefined);
    }
    expect(g.resting()).toBe(15 * 60_000);
    now += g.resting();
    await expect(g.run(async () => 'ok')).resolves.toBe('ok');
    expect(g.resting()).toBe(0);
  });

  it('cotações pelo Tencent em GBK (com um "~" no segundo byte de um carácter do nome)', async () => {
    const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
    // 0x81 0x7E é um carácter GBK cujo segundo byte é "~".
    const body = new Uint8Array([
      ...ascii('v_sh600795="1~'),
      0xb9,
      0xfa,
      0x81,
      0x7e,
      ...ascii('~600795~5.42~5.46~5.45~1000~'),
      ...ascii(Array.from({ length: 26 }, () => '0').join('~')),
      ...ascii('~5.50~5.40~";\nv_hkHSI="100~X~HSI~22006.640~21872.670~22043.610~21345656.4~'),
      ...ascii(Array.from({ length: 26 }, () => '0').join('~')),
      ...ascii('~22194.420~21929.930~";'),
    ]);
    const t = new TencentSource({ fetch: router({ 'qt.gtimg.cn': () => new Response(body) }) });
    const got = await t.quotes([cnInstrument('SSE:600795')!, cnInstrument('HKEX:HSI')!]);
    expect(got[0]).toMatchObject({ symbol: 'SSE:600795', last: 5.42, open: 5.45, high: 5.5, low: 5.4, volume: 100000 });
    expect(got[0].change).toBeCloseTo(-0.04);
    expect(got[1]).toMatchObject({ symbol: 'HKEX:HSI', last: 22006.64, high: 22194.42, volume: undefined });
  });

  it('em Hong Kong faz velas de 1 min com o preço de cada minuto (o leilão junta-se ao primeiro)', async () => {
    const t = new TencentSource({
      fetch: router({
        'web.ifzq.gtimg.cn/appstock/app/day/query': () => ({
          code: 0,
          data: {
            hk00700: {
              data: [
                { date: '20261218', data: ['0930 343.400 1000 0', '0931 346.400 1300 0', '0932 346.000 1400 0'] },
                { date: '20261217', data: ['1600 342.000 500 0'] },
              ],
            },
          },
        }),
      }),
    });
    const bars = await t.points(cnInstrument('HKEX:00700')!);
    expect(bars).toEqual([
      { time: bj('2026-12-17 15:59'), open: 342, high: 342, low: 342, close: 342, volume: 500 },
      { time: bj('2026-12-18 09:30'), open: 343.4, high: 346.4, low: 343.4, close: 346.4, volume: 1300 },
      { time: bj('2026-12-18 09:31'), open: 346.4, high: 346.4, low: 346, close: 346, volume: 100 },
    ]);
  });

  it('os dados de um símbolo pelo Tencent quando o push2 não responde', async () => {
    const p = new EastmoneyProvider({
      symbols: [],
      gapMs: 0,
      fetch: router({
        'push2.eastmoney.com': fail,
        'web.ifzq.gtimg.cn/appstock/app/hkfqkline/get': () => ({
          code: 0,
          data: { hk01234: { qfqday: [], qt: { hk01234: ['100', '中国利郎', '01234', '4.120', ...Array(42).fill('0'), 'CHINA LILANG'] } } },
        }),
      }),
    });
    expect(await p.lookup('HKEX:1234')).toMatchObject({ symbol: 'HKEX:01234', name: 'CHINA LILANG', precision: 3, currency: 'HKD' });
    expect(p.failover.quotes.active()).toBe('tencent');
  });

  it('estado: o Eastmoney em baixo com o Tencent a responder fica "degraded"', async () => {
    const p = new EastmoneyProvider({
      symbols: [],
      gapMs: 0,
      fetch: router({
        'push2.eastmoney.com': () => new Response('<html>502 Bad Gateway</html>', { status: 502 }),
        'push2his.eastmoney.com': () => kline('上证指数', ['2026-12-18,1,1,1,1,1']),
        'qt.gtimg.cn': () => new Response('v_sh000001="1~X~000001~3600.0~3590.0~3595.0~1~";'),
      }),
    });
    const checks = await p.probe();
    expect(checks.map((c) => [c.id, c.provider, c.status])).toEqual([
      ['eastmoney.quotes', 'eastmoney', 'degraded'],
      ['eastmoney.bars', 'eastmoney', 'online'],
      ['tencent.backup', 'eastmoney', 'online'],
    ]);
    expect(checks[0].error).toBe('push2.eastmoney.com: HTTP 502 — a servir pelo Tencent');
  });
});

describe('tempo real por consulta', () => {
  it('uma só consulta para todas as cotações; só manda as que mudaram', async () => {
    vi.useFakeTimers({ now: bj('2026-12-18 10:00') * 1000 });
    const calls: { url: string }[] = [];
    let price = 1516.44;
    const p = new EastmoneyProvider({
      symbols: [],
      gapMs: 0,
      pollMs: 1000,
      fetch: router(
        {
          'push2.eastmoney.com/api/qt/ulist.np/get': () => ({
            data: {
              diff: [
                { f2: price, f5: 33470, f12: '600519', f13: 1, f15: 1522, f16: 1486.6, f17: 1490, f18: 1486.4 },
                { f2: 341, f5: 100, f12: '00700', f13: 116, f15: 347.6, f16: 339, f17: 343.4, f18: 342 },
              ],
            },
          }),
        },
        calls,
      ),
    });
    const a: Quote[] = [];
    const b: Quote[] = [];
    const offA = p.subscribeQuotes(['SSE:600519', 'AAPL'], (q) => a.push(q));
    const offB = p.subscribeQuotes(['HKEX:700', 'SSE:600519'], (q) => b.push(q));
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).searchParams.get('secids')).toBe('1.600519,116.00700');
    expect(a).toEqual([{ symbol: 'SSE:600519', last: 1516.44, change: expect.closeTo(30.04), changePct: expect.closeTo(2.021, 2), open: 1490, high: 1522, low: 1486.6, volume: 3347000 }]);
    expect(b.map((q) => q.symbol)).toEqual(['SSE:600519', 'HKEX:00700']);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    expect(a).toHaveLength(1); // nada mudou
    price = 1520;
    await vi.advanceTimersByTimeAsync(1000);
    expect(a.map((q) => q.last)).toEqual([1516.44, 1520]);
    offA();
    offB();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(3);
    p.close();
  });

  it('velas: a primeira vez a em curso, depois as que mudam; pela reserva quando o Eastmoney falha', async () => {
    const p = new EastmoneyProvider({
      symbols: [],
      gapMs: 0,
      pollMs: 20,
      idlePollMs: 20,
      fetch: router({
        'push2his.eastmoney.com': fail,
        'ifzq.gtimg.cn/appstock/app/kline/mkline': () => ({
          code: 0,
          data: { sh600519: { m1: [['202612181459', '5', '5', '5', '5', '3.00'], ['202612181500', '6', '7', '7', '6', '4.00']] } },
        }),
      }),
    });
    const got: Bar[] = [];
    const off = p.subscribeBars('SSE:600519', 60, (bar) => got.push(bar));
    await tick();
    await new Promise((r) => setTimeout(r, 60));
    off();
    expect(got).toEqual([{ time: bj('2026-12-18 14:59'), open: 6, close: 7, high: 7, low: 6, volume: 400 }]);
    expect(p.failover.bars.active()).toBe('tencent');
    p.close();
  });
});
