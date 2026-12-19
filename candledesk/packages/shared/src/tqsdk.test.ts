import { afterEach, describe, expect, it } from 'vitest';
import {
  CN_FUTURES,
  CN_FUTURE_SYMBOLS,
  cnContract,
  cnFutureOf,
  cnFutureSymbol,
  cnMinutes,
  cnSessionStart,
  cnTradingDay,
  isCnNight,
  tqSymbol,
} from './providers/cn-futures';
import { resetRests } from './providers/http';
import { mergeDiff, TQ_NEEDS_ACCOUNT, TQ_REFUSED, TqsdkProvider } from './providers/tqsdk';
import type { Bar, Credentials, Quote } from './types';

/** Uma hora de Xangai (UTC+8), em segundos UTC. */
const cn = (y: number, mo: number, d: number, h = 0, m = 0) => Date.UTC(y, mo - 1, d, h - 8, m) / 1000;
const product = (id: string) => cnFutureOf(id)!.product;

describe('futuros da China: lista e ids', () => {
  it('tem os 77 produtos do OpenBar, como futuros de Xangai em CNY', () => {
    expect(CN_FUTURES).toHaveLength(77);
    expect(CN_FUTURE_SYMBOLS).toHaveLength(77);
    expect(new Set(CN_FUTURE_SYMBOLS.map((s) => s.symbol)).size).toBe(77);
    expect(CN_FUTURE_SYMBOLS.find((s) => s.symbol === 'SHFE:au')).toEqual({
      symbol: 'SHFE:au',
      name: 'Gold 黄金',
      exchange: 'SHFE',
      type: 'futures',
      precision: 2,
      currency: 'CNY',
      timezone: 'Asia/Shanghai',
      provider: 'tqsdk',
    });
    expect(CN_FUTURE_SYMBOLS.find((s) => s.symbol === 'CFFEX:TS')?.precision).toBe(3);
    expect(CN_FUTURE_SYMBOLS.find((s) => s.symbol === 'GFEX:lc')?.precision).toBe(0);
  });

  it('dá o símbolo do TqSdk: o principal segue o KQ.m, Zhengzhou com um algarismo do ano', () => {
    const want: Record<string, string> = {
      'SHFE:au': 'KQ.m@SHFE.au',
      'SHFE:au2606': 'SHFE.au2606',
      'DCE:i2609': 'DCE.i2609',
      'CZCE:SR605': 'CZCE.SR605',
      'CZCE:SR2605': 'CZCE.SR605',
      'CFFEX:IF2606': 'CFFEX.IF2606',
      'CFFEX:T2609': 'CFFEX.T2609',
      'INE:sc': 'KQ.m@INE.sc',
      'GFEX:si': 'KQ.m@GFEX.si',
    };
    for (const [id, tq] of Object.entries(want)) expect(tqSymbol(id), id).toBe(tq);
    for (const id of ['SHFE:xx', 'SHFE:au26', 'SHFE:au2606x', 'SHFE:AU', 'CME:NQ', 'SSE:600000', 'BTCUSDT']) expect(tqSymbol(id), id).toBeNull();
    expect(cnFutureSymbol('SHFE:au2606')).toMatchObject({ symbol: 'SHFE:au2606', name: 'Gold 黄金 2606', precision: 2 });
  });

  it('a pesquisa encontra meses em qualquer caixa, com ou sem bolsa', () => {
    expect(cnContract('au2606')?.id).toBe('SHFE:au2606');
    expect(cnContract('shfe:AU2606')?.id).toBe('SHFE:au2606');
    expect(cnContract('sr2605')).toMatchObject({ id: 'CZCE:SR605', tq: 'CZCE.SR605' });
    expect(cnContract('DCE:au2606')).toBeNull();
    expect(cnContract('au')).toBeNull();
  });
});

describe('futuros da China: sessões', () => {
  it('conta os minutos de cada dia, a noite incluída', () => {
    expect(cnMinutes(product('SHFE:au'))).toBe(225 + 330);
    expect(cnMinutes(product('SHFE:cu2607'))).toBe(225 + 240);
    expect(cnMinutes(product('SHFE:rb'))).toBe(225 + 120);
    expect(cnMinutes(product('CZCE:AP'))).toBe(225);
    expect(cnMinutes(product('CFFEX:IF'))).toBe(240);
    expect(cnMinutes(product('CFFEX:T'))).toBe(255);
  });

  it('a noite é do dia de negociação seguinte: sexta à noite, a madrugada de sábado e a segunda começam às 21:00 de sexta', () => {
    const au = product('SHFE:au');
    const friday = cn(2026, 6, 5, 21);
    for (const t of [friday, cn(2026, 6, 5, 21, 1), cn(2026, 6, 5, 23, 59), cn(2026, 6, 6), cn(2026, 6, 6, 2, 30), cn(2026, 6, 8), cn(2026, 6, 8, 9, 5), cn(2026, 6, 8, 15)]) {
      expect(cnSessionStart(au, t)).toBe(friday);
    }
    expect(cnSessionStart(au, cn(2026, 6, 8, 21))).toBe(cn(2026, 6, 8, 21));
    // Segunda, 1 de junho: começa sexta, 29 de maio, às 21:00.
    expect(cnSessionStart(au, cn(2026, 6, 1))).toBe(cn(2026, 5, 29, 21));
  });

  it('sem noite, o dia começa à abertura (9:00, ou 9:30 nos financeiros)', () => {
    const monday = cn(2026, 6, 1);
    for (const [id, opens] of [
      ['CZCE:AP', cn(2026, 6, 1, 9)],
      ['CFFEX:IF', cn(2026, 6, 1, 9, 30)],
    ] as const) {
      for (const t of [monday, opens, opens + 3 * 3600, opens + 5 * 3600]) expect(cnSessionStart(product(id), t)).toBe(opens);
    }
  });

  it('à volta de um feriado, cada dia é um dia', () => {
    const au = product('SHFE:au');
    const keys = [cn(2026, 9, 30, 15), cn(2026, 10, 8, 9), cn(2026, 10, 9, 9)].map((t) => cnSessionStart(au, t));
    expect(new Set(keys).size).toBe(3);
    expect(cnSessionStart(au, cn(2026, 10, 9, 14, 59))).toBe(cn(2026, 10, 8, 21));
  });

  it('o dia de negociação: meia-noite do próprio dia, ou o dia útil seguinte depois das 18:00', () => {
    const monday = Date.UTC(2026, 5, 8) / 1000;
    expect(cnTradingDay(cn(2026, 6, 8))).toBe(monday); // vela diária marcada à meia-noite
    expect(cnTradingDay(cn(2026, 6, 5, 21))).toBe(monday); // sexta à noite
    expect(cnTradingDay(cn(2026, 6, 6, 1))).toBe(monday); // madrugada de sábado
    expect(cnTradingDay(cn(2026, 6, 8, 14))).toBe(monday);
  });
});

describe('DIFF', () => {
  it('junta alterações: substitui, apaga com null e recria sem os campos antigos', () => {
    const doc: Record<string, unknown> = {};
    mergeDiff(doc, { quotes: { gold: { last_price: 550.5, pre_close: 548 } } });
    mergeDiff(doc, { quotes: { gold: { last_price: '-' } } });
    expect(doc).toEqual({ quotes: { gold: { last_price: '-', pre_close: 548 } } });
    mergeDiff(doc, { quotes: { gold: null } });
    expect(doc).toEqual({ quotes: {} });
    mergeDiff(doc, { quotes: { gold: { last_price: 551 } } });
    expect(doc).toEqual({ quotes: { gold: { last_price: 551 } } });
  });
});

// ---- uma Shinnytech falsa: o início de sessão, o serviço de nomes e o WebSocket DIFF ----

interface NBar {
  /** ms */
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

const ACCOUNTS: Record<string, string> = { me: 'secret', other: 'pass2' };

function fakeTq(bars: Record<string, NBar[]>, opts: { nfmd?: boolean } = {}) {
  const state = {
    logins: [] as string[],
    nsCalls: 0,
    sockets: [] as FakeMd[],
    tokens: new Set<string>(),
    /** O que se mandou a todos os sockets, por ordem. */
    sent: [] as Record<string, unknown>[],
  };

  const fetchFn = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (u.pathname === '/token') {
      const form = new URLSearchParams(String(init?.body));
      const user = form.get('username') ?? '';
      if (form.get('client_id') !== 'shinny_tq' || form.get('grant_type') !== 'password' || ACCOUNTS[user] !== form.get('password')) {
        return new Response('{"error":"invalid_grant","error_description":"Invalid user credentials"}', { status: 403 });
      }
      state.logins.push(user);
      const token = `tok-${user}-${state.logins.length}`;
      state.tokens.add(token);
      return Response.json({ access_token: token });
    }
    if (u.pathname === '/ns') {
      state.nsCalls++;
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      if (!state.tokens.has(auth.replace('Bearer ', ''))) return new Response('', { status: 401 });
      return Response.json({ mdurl: opts.nfmd ? 'wss://free-api.fake/t/nfmd/front/mobile' : 'wss://md.fake/md' });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;

  class FakeMd {
    readyState = 0;
    onopen: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    sent: Record<string, unknown>[] = [];
    pending: Record<string, unknown>[] = [];
    peeked = false;
    closedByClient = false;
    constructor(
      public url: string,
      public options?: { headers?: Record<string, string> },
    ) {
      state.sockets.push(this);
      const auth = options?.headers?.Authorization ?? '';
      setTimeout(() => {
        if (!state.tokens.has(auth.replace('Bearer ', ''))) return this.serverClose();
        this.readyState = 1;
        this.onopen?.();
      }, 0);
    }
    send(raw: string) {
      const m = JSON.parse(raw) as Record<string, unknown>;
      this.sent.push(m);
      state.sent.push(m);
      if (m.aid === 'peek_message') this.peeked = true;
      else if (m.aid === 'set_chart') {
        if (opts.nfmd && m.focus_datetime !== undefined) return this.serverClose();
        this.pending.push(...chart(m));
      } else if (m.aid === 'subscribe_quote') {
        const q: Record<string, unknown> = {};
        for (const s of String(m.ins_list).split(',').filter(Boolean)) q[s] = { last_price: '-', pre_settlement: '-' };
        this.pending.push({ quotes: q });
      }
      this.flush();
    }
    push(d: Record<string, unknown>) {
      this.pending.push(d);
      this.flush();
    }
    flush() {
      if (!this.peeked || !this.pending.length || this.readyState !== 1) return;
      const data = this.pending;
      this.pending = [];
      this.peeked = false;
      setTimeout(() => this.onmessage?.({ data: JSON.stringify({ aid: 'rtn_data', data }) }), 0);
    }
    serverClose() {
      this.readyState = 3;
      setTimeout(() => this.onclose?.(), 0);
    }
    close() {
      this.closedByClient = true;
      this.readyState = 3;
    }
  }

  /** O que um set_chart muda: as velas da vista numa alteração, o gráfico pronto na seguinte. */
  function chart(m: Record<string, unknown>): Record<string, unknown>[] {
    const id = String(m.chart_id);
    const sym = String(m.ins_list ?? '');
    if (!sym) return [{ charts: { [id]: null } }];
    const dur = String(m.duration);
    const list = bars[`${sym}/${dur}`] ?? [];
    const width = Number(m.view_width);
    let right = list.length - 1;
    if (typeof m.focus_datetime === 'number') {
      let i = 0;
      while (i < list.length && list[i].t * 1e6 < m.focus_datetime) i++;
      right = i - Number(m.focus_position) + width - 1;
    }
    right = Math.min(right, list.length - 1);
    let left = right - width + 1;
    const rows: Record<string, unknown> = {};
    for (let i = Math.max(left, 0); i <= right; i++) {
      const b = list[i];
      rows[String(i)] = { datetime: b.t * 1e6, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v, open_oi: 1, close_oi: 1 };
    }
    if (!list.length) left = right = -1;
    return [
      {
        charts: { [id]: { left_id: left, right_id: right, ready: false, more_data: true } },
        klines: { [sym]: { [dur]: { last_id: list.length - 1, data: rows } } },
        mdhis_more_data: true,
      },
      { charts: { [id]: { left_id: left, right_id: right, ready: true, more_data: false, state: m } }, mdhis_more_data: false },
    ];
  }

  return { state, fetch: fetchFn, WebSocket: FakeMd as unknown as typeof WebSocket, last: () => state.sockets[state.sockets.length - 1] };
}

const H = 3_600_000;
const DUR_H = String(3600e9);
const DUR_D = String(86400e9);

/** Velas de hora a partir de 1 de junho de 2026 às 9:00 em Xangai. */
function hourBars(n: number): NBar[] {
  const start = cn(2026, 6, 1, 9) * 1000;
  return Array.from({ length: n }, (_, i) => ({ t: start + i * H, o: 500 + i, h: 502 + i, l: 499 + i, c: 501 + i, v: 10 }));
}

/** Dias úteis a partir de segunda, 1 de junho de 2026, marcados à meia-noite de Xangai, como o TqSdk. */
function dayBars(n: number): NBar[] {
  const out: NBar[] = [];
  for (let d = 0; out.length < n; d++) {
    const t = Date.UTC(2026, 5, 1 + d) - 8 * H;
    const wd = new Date(t + 8 * H).getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const p = 600 + out.length;
    out.push({ t, o: p, h: p + 5, l: p - 5, c: p + 1, v: 100 });
  }
  return out;
}

const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('não aconteceu a tempo');
    await tick();
  }
}

const opened: TqsdkProvider[] = [];
function provider(fake: ReturnType<typeof fakeTq>, creds: () => Credentials | null = () => ({ key: 'me', secret: 'secret' })) {
  const p = new TqsdkProvider({
    credentials: creds,
    fetch: fake.fetch,
    WebSocket: fake.WebSocket,
    authUrl: 'https://auth.fake/token',
    nameServiceUrl: 'https://api.fake/ns',
    historyTimeoutMs: 2000,
  });
  opened.push(p);
  return p;
}

afterEach(() => {
  for (const p of opened.splice(0)) p.close();
  resetRests();
});

const FAR = Math.floor(Date.now() / 1000) + 86400; // "agora"

describe('tqsdk: conta', () => {
  it('sem conta: a lista aparece, mas o histórico pede a conta e a verificação fica por configurar', async () => {
    const fake = fakeTq({});
    const p = provider(fake, () => null);
    expect(p.needsKey).toBe(true);
    expect(await p.symbols()).toHaveLength(77);
    expect(p.owns('SHFE:au2606')).toBe(true);
    expect(p.owns('BINANCE:BTCUSDT')).toBe(false);
    await expect(p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 10 })).rejects.toThrow(TQ_NEEDS_ACCOUNT);
    const checks = await p.probe(null);
    expect(checks.map((c) => [c.id, c.status])).toEqual([
      ['tqsdk.login', 'unconfigured'],
      ['tqsdk.md', 'unconfigured'],
    ]);
    expect(fake.state.logins).toEqual([]);
  });

  it('palavra-passe errada: erro claro, sem a palavra-passe, e não se repete logo', async () => {
    const fake = fakeTq({});
    const p = provider(fake, () => ({ key: 'me', secret: 'wrong-pw-123' }));
    const err = await p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 10 }).catch((e: Error) => e);
    expect((err as Error).message).toBe(TQ_REFUSED);
    expect((err as Error).message).not.toContain('wrong-pw-123');
    await expect(p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 10 })).rejects.toThrow(TQ_REFUSED);
    const checks = await p.probe({ key: 'me', secret: 'wrong-pw-123' });
    expect(checks[0]).toMatchObject({ id: 'tqsdk.login', status: 'key_rejected' });
    expect(checks[1]).toMatchObject({ id: 'tqsdk.md', status: 'offline' });
    expect(JSON.stringify(checks)).not.toContain('wrong-pw-123');
  });

  it('a verificação entra, pede o endereço e abre o WebSocket com o token', async () => {
    const fake = fakeTq({});
    const p = provider(fake);
    const checks = await p.probe({ key: 'me', secret: 'secret' });
    expect(checks.map((c) => c.status)).toEqual(['online', 'online']);
    expect(fake.last().options?.headers?.Authorization).toBe('Bearer tok-me-1');
    expect(JSON.stringify(checks)).not.toContain('tok-me');
  });
});

describe('tqsdk: histórico', () => {
  it('as velas mais recentes num gráfico, e as anteriores com foco antes de `to`', async () => {
    const hours = hourBars(100);
    const fake = fakeTq({ [`KQ.m@SHFE.au/${DUR_H}`]: hours });
    const p = provider(fake);
    const latest = await p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 10 });
    expect(latest.bars.map((b) => b.time)).toEqual(hours.slice(90).map((b) => b.t / 1000));
    expect(latest.bars[0]).toEqual({ time: hours[90].t / 1000, open: 590, high: 592, low: 589, close: 591, volume: 10 });
    expect(latest.noMore).toBe(false);

    const to = hours[50].t / 1000;
    const older = await p.bars({ symbol: 'SHFE:au', tf: 3600, to, countBack: 10 });
    expect(older.bars.map((b) => b.time)).toEqual(hours.slice(40, 50).map((b) => b.t / 1000));
    const focused = fake.state.sent.find((m) => m.aid === 'set_chart' && m.focus_datetime !== undefined);
    expect(focused).toMatchObject({ ins_list: 'KQ.m@SHFE.au', duration: 3600e9, view_width: 10, focus_position: 10 });

    const first = await p.bars({ symbol: 'SHFE:au', tf: 3600, to: hours[5].t / 1000, countBack: 10 });
    expect(first.bars).toHaveLength(5);
    expect(first.noMore).toBe(true);
    // Uma só sessão para os três pedidos, e os gráficos libertados no fim.
    expect(fake.state.logins).toEqual(['me']);
    const freed = fake.state.sent.filter((m) => m.aid === 'set_chart' && m.ins_list === '');
    expect(freed).toHaveLength(3);
  });

  it('dias com a hora do dia de negociação e semanas a começar à segunda', async () => {
    const days = dayBars(15); // 1 a 19 de junho de 2026: três semanas
    const fake = fakeTq({ [`SHFE.au2608/${DUR_D}`]: days });
    const p = provider(fake);
    const d = await p.bars({ symbol: 'SHFE:au2608', tf: 86400, to: FAR, countBack: 3 });
    expect(d.bars.map((b) => b.time)).toEqual([Date.UTC(2026, 5, 17), Date.UTC(2026, 5, 18), Date.UTC(2026, 5, 19)].map((t) => t / 1000));
    expect(d.bars[2].close).toBe(615);

    const w = await p.bars({ symbol: 'SHFE:au2608', tf: 604800, to: FAR, countBack: 10 });
    expect(w.noMore).toBe(true);
    expect(w.bars.map((b) => b.time)).toEqual([Date.UTC(2026, 5, 1), Date.UTC(2026, 5, 8), Date.UTC(2026, 5, 15)].map((t) => t / 1000));
    expect(w.bars[0]).toEqual({ time: Date.UTC(2026, 5, 1) / 1000, open: 600, high: 609, low: 595, close: 605, volume: 500 });
  });

  it('no nfmd do free-api não se manda foco: pede-se o máximo e corta-se', async () => {
    const hours = hourBars(100);
    const fake = fakeTq({ [`KQ.m@SHFE.au/${DUR_H}`]: hours }, { nfmd: true });
    const p = provider(fake);
    const older = await p.bars({ symbol: 'SHFE:au', tf: 3600, to: hours[50].t / 1000, countBack: 10 });
    expect(older.bars.map((b) => b.time)).toEqual(hours.slice(40, 50).map((b) => b.t / 1000));
    expect(fake.state.sent.some((m) => m.focus_datetime !== undefined)).toBe(false);
    expect(fake.state.sent.find((m) => m.aid === 'set_chart')).toMatchObject({ view_width: 10000 });
    expect(fake.state.sockets).toHaveLength(1); // a ligação não caiu
  });

  it('recusa intervalos que não tem', async () => {
    const p = provider(fakeTq({}));
    await expect(p.bars({ symbol: 'SHFE:au', tf: 2 * 86400, to: FAR, countBack: 10 })).rejects.toThrow(/Intervalo não suportado/);
    await expect(p.bars({ symbol: 'NOPE:x', tf: 60, to: FAR, countBack: 10 })).rejects.toThrow(/desconhecido/);
  });
});

describe('tqsdk: tempo real', () => {
  it('segue a vela atual e a nova, e as cotações contam da liquidação da véspera', async () => {
    const hours = hourBars(100);
    const fake = fakeTq({ [`KQ.m@SHFE.au/${DUR_H}`]: hours });
    const p = provider(fake);
    const got: Bar[] = [];
    const quotes: Quote[] = [];
    const stopBars = p.subscribeBars('SHFE:au', 3600, (b) => got.push(b));
    const stopQuotes = p.subscribeQuotes(['SHFE:au', 'CZCE:SR2605', 'BINANCE:BTCUSDT'], (q) => quotes.push(q));
    await until(() => got.length >= 2);
    expect(got.map((b) => b.time)).toEqual([hours[98].t / 1000, hours[99].t / 1000]);
    expect(fake.state.sent.find((m) => m.aid === 'subscribe_quote')).toEqual({ aid: 'subscribe_quote', ins_list: 'CZCE.SR605,KQ.m@SHFE.au' });

    const dur = DUR_H;
    const row = (i: number, c: number) => ({ datetime: hours[0].t * 1e6 + i * H * 1e6, open: 600, high: 610, low: 590, close: c, volume: 5 });
    fake.last().push({ klines: { 'KQ.m@SHFE.au': { [dur]: { data: { '99': row(99, 605) } } } } });
    await until(() => got.length >= 3);
    expect(got[2]).toMatchObject({ time: hours[99].t / 1000, close: 605 });

    const chartId = String(fake.state.sent.find((m) => m.aid === 'set_chart')!.chart_id);
    fake.last().push({ klines: { 'KQ.m@SHFE.au': { [dur]: { last_id: 100, data: { '100': row(100, 606) } } } }, charts: { [chartId]: { left_id: 99, right_id: 100 } } });
    await until(() => got.length >= 4);
    expect(got[3]).toMatchObject({ time: hours[99].t / 1000 + 3600, close: 606 });

    fake.last().push({ quotes: { 'KQ.m@SHFE.au': { last_price: 561, pre_settlement: 550, pre_close: 549, highest: 562, lowest: 548, volume: 1200, open: 551 } } });
    fake.last().push({ quotes: { 'CZCE.SR605': { last_price: 5500, pre_settlement: '-', pre_close: 5450 } } });
    await until(() => quotes.length >= 2);
    expect(quotes.find((q) => q.symbol === 'SHFE:au')).toEqual({ symbol: 'SHFE:au', last: 561, change: 11, changePct: 2, open: 551, high: 562, low: 548, volume: 1200 });
    expect(quotes.find((q) => q.symbol === 'CZCE:SR2605')).toMatchObject({ last: 5500, change: 50 });

    stopQuotes();
    stopBars();
    const lastSent = fake.state.sent.slice(-2);
    expect(lastSent).toEqual(
      expect.arrayContaining([
        { aid: 'subscribe_quote', ins_list: '' },
        expect.objectContaining({ aid: 'set_chart', chart_id: chartId, ins_list: '' }),
      ]),
    );
  });

  it('a semana em tempo real junta os dias da semana', async () => {
    const days = dayBars(8); // de segunda 1 a quarta 10 de junho
    const fake = fakeTq({ [`KQ.m@DCE.i/${DUR_D}`]: days });
    const p = provider(fake);
    const got: Bar[] = [];
    p.subscribeBars('DCE:i', 604800, (b) => got.push(b));
    await until(() => got.length >= 2);
    expect(fake.state.sent.find((m) => m.aid === 'set_chart')).toMatchObject({ duration: 86400e9, view_width: 7 });
    expect(got[got.length - 1]).toMatchObject({ time: Date.UTC(2026, 5, 8) / 1000, open: 605, close: 608, volume: 300 });
  });

  it('quando a ligação cai, volta a entrar, repõe gráficos e cotações e pede resync', async () => {
    const fake = fakeTq({ [`KQ.m@SHFE.au/${DUR_H}`]: hourBars(10) });
    const p = provider(fake);
    const got: Bar[] = [];
    let resyncs = 0;
    p.subscribeBars('SHFE:au', 3600, (b) => got.push(b), () => resyncs++);
    p.subscribeQuotes(['SHFE:au'], () => {});
    await until(() => got.length >= 2);
    fake.state.sockets[0].serverClose();
    await until(() => fake.state.logins.length === 2 && resyncs === 1);
    const second = fake.state.sockets[1];
    await until(() => second.sent.some((m) => m.aid === 'set_chart') && second.sent.some((m) => m.aid === 'subscribe_quote'));
    expect(second.sent[0]).toEqual({ aid: 'peek_message' });
    await until(() => got.length >= 4); // as velas voltam a chegar
  });

  it('sem conta, as subscrições esperam; com outra conta, volta a entrar com ela', async () => {
    const fake = fakeTq({ [`KQ.m@SHFE.au/${DUR_H}`]: hourBars(10) });
    let creds: Credentials | null = { key: 'me', secret: 'secret' };
    const p = provider(fake, () => creds);
    await p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 5 });
    creds = { key: 'other', secret: 'pass2' };
    await p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 5 });
    expect(fake.state.logins).toEqual(['me', 'other']);
    expect(fake.state.sockets[0].closedByClient).toBe(true);
  });
});

describe('tqsdk: sessão noturna', () => {
  it('a noite vai das 18:00 às 8:00 de Xangai', () => {
    expect(isCnNight(cn(2026, 6, 1, 21))).toBe(true);
    expect(isCnNight(cn(2026, 6, 2, 1, 30))).toBe(true);
    expect(isCnNight(cn(2026, 6, 2, 9))).toBe(false);
    expect(isCnNight(cn(2026, 6, 2, 14, 59))).toBe(false);
  });

  it('só a sessão de dia: tira as velas da noite do histórico, e volta a pô-las quando a definição muda', async () => {
    const hours = hourBars(48);
    const fake = fakeTq({ [`KQ.m@SHFE.au/${DUR_H}`]: hours });
    const p = provider(fake);
    const all = await p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 48 });
    expect(all.bars).toHaveLength(48);
    p.settingsChanged({ nightSession: 'exclude' });
    const day = await p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 48 });
    expect(day.bars.length).toBeGreaterThan(0);
    expect(day.bars.length).toBeLessThan(48);
    expect(day.bars.every((b) => !isCnNight(b.time))).toBe(true);
    p.settingsChanged({ nightSession: 'include' });
    expect((await p.bars({ symbol: 'SHFE:au', tf: 3600, to: FAR, countBack: 48 })).bars).toHaveLength(48);
  });

  it('mudar a definição pede resync aos gráficos abertos', async () => {
    const fake = fakeTq({ [`KQ.m@SHFE.au/${DUR_H}`]: hourBars(5) });
    const p = provider(fake);
    let resyncs = 0;
    const off = p.subscribeBars('SHFE:au', 3600, () => undefined, () => resyncs++);
    p.settingsChanged({ nightSession: 'exclude' });
    p.settingsChanged({ nightSession: 'exclude' }); // o mesmo valor: nada a fazer
    expect(resyncs).toBe(1);
    off();
  });
});
