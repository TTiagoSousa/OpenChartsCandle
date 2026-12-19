import { afterEach, describe, expect, it } from 'vitest';
import {
  annualizedFunding,
  BinanceDerivatives,
  BitgetDerivatives,
  BybitDerivatives,
  DerivativesHub,
  HyperliquidDerivatives,
  isPerpetual,
  MexcDerivatives,
  OkxDerivatives,
  parseBinanceForceOrder,
  parseBybitLiquidations,
  parseOkxLiquidations,
  type DerivativesSource,
  type Liquidation,
} from './providers/derivatives';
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
  closed = false;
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
    this.closed = true;
  }
}
const WS = FakeSocket as unknown as typeof WebSocket;

const tick = () => new Promise((r) => setTimeout(r, 5));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Um `fetch` falso que responde pelo caminho (o primeiro prefixo que bate). Nunca vai à rede. */
function router(routes: Record<string, (u: URL, init?: RequestInit) => unknown>, calls: string[] = []): typeof fetch {
  return (async (url: string, init?: RequestInit) => {
    calls.push(url);
    const u = new URL(url);
    const key = Object.keys(routes).find((k) => (u.host + u.pathname).startsWith(k) || u.pathname.startsWith(k));
    if (!key) return json({ msg: 'NotFound' }, 404);
    const body = routes[key](u, init);
    return body instanceof Response ? body : json(body);
  }) as typeof fetch;
}

afterEach(() => {
  FakeSocket.all = [];
  resetRests();
});

describe('derivados: ajudas', () => {
  it('reconhece os perpétuos e anualiza o funding', () => {
    expect(isPerpetual('BTCUSDT.P')).toBe(true);
    expect(isPerpetual('OKX:BTC-USDT-SWAP')).toBe(true);
    expect(isPerpetual('HYPERLIQUID:BTCUSDC.P')).toBe(true);
    expect(isPerpetual('BTCUSDT')).toBe(false);
    expect(isPerpetual('OKX:BTC-USDT')).toBe(false);
    expect(annualizedFunding(0.0001, 8)).toBeCloseTo(0.1095, 6);
    expect(annualizedFunding(0.0001, 1)).toBeCloseTo(0.876, 6);
  });

  it('lê as liquidações dos streams', () => {
    const b = parseBinanceForceOrder({ e: 'forceOrder', E: 1, o: { s: 'BTCUSDT', S: 'SELL', p: '100', ap: '101', q: '2', z: '1.5', T: 1700000000000 } }, 'BTCUSDT.P');
    expect(b).toEqual({ symbol: 'BTCUSDT.P', time: 1700000000000, side: 'long', price: 101, quantity: 1.5, value: 151.5 });
    expect(parseBinanceForceOrder({ e: 'aggTrade' }, 'BTCUSDT.P')).toBeNull();

    const y = parseBybitLiquidations({ topic: 'allLiquidation.BTCUSDT', data: [{ T: 5, s: 'BTCUSDT', S: 'Sell', v: '0.5', p: '200' }] }, 'BYBIT:BTCUSDT.P');
    expect(y).toEqual([{ symbol: 'BYBIT:BTCUSDT.P', time: 5, side: 'short', price: 200, quantity: 0.5, value: 100 }]);

    const msg = {
      arg: { channel: 'liquidation-orders', instType: 'SWAP' },
      data: [
        { instId: 'ETH-USDT-SWAP', details: [{ side: 'buy', posSide: 'short', bkPx: '1', sz: '1', ts: '1' }] },
        { instId: 'BTC-USDT-SWAP', details: [{ side: 'sell', posSide: 'net', bkPx: '100', sz: '30', ts: '9' }] },
      ],
    };
    expect(parseOkxLiquidations(msg, 'BTC-USDT-SWAP', 'OKX:BTC-USDT-SWAP', 0.01)).toEqual([
      { symbol: 'OKX:BTC-USDT-SWAP', time: 9, side: 'long', price: 100, quantity: 0.3, value: 30 },
    ]);
  });
});

describe('Binance', () => {
  const routes = {
    'fapi.binance.com/fapi/v1/premiumIndex': (u: URL) => ({
      symbol: u.searchParams.get('symbol'),
      markPrice: '50000',
      indexPrice: '50010',
      lastFundingRate: '0.00010000',
      nextFundingTime: 1700028800000,
      time: 1700000000000,
    }),
    'fapi.binance.com/fapi/v1/fundingInfo': () => [{ symbol: 'ETHUSDT', fundingIntervalHours: 4 }],
    'fapi.binance.com/fapi/v1/fundingRate': () => [
      { fundingTime: 2, fundingRate: '0.0002' },
      { fundingTime: 1, fundingRate: '0.0001' },
    ],
    'fapi.binance.com/fapi/v1/openInterest': () => ({ openInterest: '100.5', time: 1700000000001 }),
    'fapi.binance.com/futures/data/openInterestHist': () => [
      { sumOpenInterest: '10', sumOpenInterestValue: '500000', timestamp: 1 },
      { sumOpenInterest: '0', sumOpenInterestValue: '0', timestamp: 2 },
      { sumOpenInterest: '11', sumOpenInterestValue: '550000', timestamp: 3 },
    ],
  };

  it('funding, intervalo, histórico e posições em aberto', async () => {
    const calls: string[] = [];
    const d = new BinanceDerivatives({ fetch: router(routes, calls), WebSocket: WS });
    const f = await d.funding('BTCUSDT.P');
    expect(f).toMatchObject({ symbol: 'BTCUSDT.P', rate: 0.0001, nextFundingTime: 1700028800000, intervalHours: 8, markPrice: 50000, indexPrice: 50010 });
    expect(calls[0]).toContain('symbol=BTCUSDT');
    expect((await d.funding('ETHUSDT.P')).intervalHours).toBe(4);
    // A lista dos intervalos pede-se uma vez só.
    expect(calls.filter((c) => c.includes('fundingInfo'))).toHaveLength(1);

    expect(await d.fundingHistory('BTCUSDT.P', 2)).toEqual([
      { time: 1, rate: 0.0001 },
      { time: 2, rate: 0.0002 },
    ]);
    expect(await d.openInterest('BTCUSDT.P')).toEqual({ time: 1700000000001, openInterest: 100.5, value: null });
    const hist = await d.openInterestHistory('BTCUSDT.P', '1h', 3);
    expect(hist.map((p) => p.openInterest)).toEqual([10, 11]);
    expect(calls.at(-1)).toContain('period=1h');
  });

  it('liquidações pelo stream forceOrder', async () => {
    const d = new BinanceDerivatives({ fetch: router({}), WebSocket: WS });
    const got: Liquidation[] = [];
    const off = d.subscribeLiquidations('BTCUSDT.P', (l) => got.push(l));
    await tick();
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://fstream.binance.com/market/ws/btcusdt@forceOrder');
    ws.deliver({ e: 'forceOrder', o: { s: 'BTCUSDT', S: 'BUY', p: '10', ap: '0', q: '3', z: '0', T: 7 } });
    expect(got).toEqual([{ symbol: 'BTCUSDT.P', time: 7, side: 'short', price: 10, quantity: 3, value: 30 }]);
    off();
    expect(ws.closed).toBe(true);
  });
});

describe('Bybit', () => {
  const ticker = {
    symbol: 'BTCUSDT',
    markPrice: '50000',
    indexPrice: '50001',
    fundingRate: '-0.0002',
    nextFundingTime: '1700028800000',
    fundingIntervalHour: '4',
    openInterest: '200',
    openInterestValue: '10000000',
    singleOpenInterest: '100',
    singleOpenInterestValue: '5000000',
  };
  const ok = (result: unknown) => ({ retCode: 0, retMsg: 'OK', result });

  it('funding e posições em aberto do mesmo ticker (um só pedido)', async () => {
    const calls: string[] = [];
    const d = new BybitDerivatives({ fetch: router({ '/v5/market/tickers': () => ok({ list: [ticker] }) }, calls), WebSocket: WS });
    const [f, oi] = await Promise.all([d.funding('BYBIT:BTCUSDT.P'), d.openInterest('BYBIT:BTCUSDT.P')]);
    expect(f).toMatchObject({ rate: -0.0002, nextFundingTime: 1700028800000, intervalHours: 4, markPrice: 50000 });
    expect(oi).toMatchObject({ openInterest: 100, value: 5000000 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('category=linear&symbol=BTCUSDT');
  });

  it('históricos, do mais antigo para o mais recente', async () => {
    const d = new BybitDerivatives({
      fetch: router({
        '/v5/market/funding/history': () => ok({ list: [{ fundingRate: '0.0002', fundingRateTimestamp: '20' }, { fundingRate: '0.0001', fundingRateTimestamp: '10' }] }),
        '/v5/market/open-interest': (u) => {
          expect(u.searchParams.get('intervalTime')).toBe('15min');
          return ok({ list: [{ openInterest: '4', singleOpenInterest: '2', timestamp: '20' }, { openInterest: '2', timestamp: '10' }] });
        },
      }),
      WebSocket: WS,
    });
    expect(await d.fundingHistory('BYBIT:BTCUSDT.P', 2)).toEqual([
      { time: 10, rate: 0.0001 },
      { time: 20, rate: 0.0002 },
    ]);
    expect((await d.openInterestHistory('BYBIT:BTCUSDT.P', '15m', 2)).map((p) => [p.time, p.openInterest])).toEqual([
      [10, 2],
      [20, 2],
    ]);
  });

  it('subscreve allLiquidation', async () => {
    const d = new BybitDerivatives({ fetch: router({}), WebSocket: WS });
    const got: Liquidation[] = [];
    const off = d.subscribeLiquidations('BYBIT:ETHUSDT.P', (l) => got.push(l));
    await tick();
    const ws = FakeSocket.all[0];
    expect(ws.url).toBe('wss://stream.bybit.com/v5/public/linear');
    expect(JSON.parse(ws.sent[0])).toEqual({ op: 'subscribe', args: ['allLiquidation.ETHUSDT'] });
    ws.deliver({ topic: 'allLiquidation.ETHUSDT', data: [{ T: 1, s: 'ETHUSDT', S: 'Buy', v: '2', p: '3000' }] });
    expect(got[0]).toMatchObject({ side: 'long', value: 6000 });
    off();
  });
});

describe('OKX', () => {
  const ok = (data: unknown) => ({ code: '0', msg: '', data });

  it('funding, posições em aberto e históricos', async () => {
    const d = new OkxDerivatives({
      fetch: router({
        '/api/v5/public/funding-rate-history': () => ok([{ fundingRate: '0.0003', realizedRate: '0.00029', fundingTime: '5' }]),
        '/api/v5/public/funding-rate': () =>
          ok([{ fundingRate: '0.00005', fundingTime: String(8 * 3600_000 * 2), prevFundingTime: String(8 * 3600_000), nextFundingTime: String(8 * 3600_000 * 3) }]),
        '/api/v5/public/open-interest': () => ok([{ oi: '3000', oiCcy: '30', oiUsd: '1500000', ts: '9' }]),
        '/api/v5/rubik/stat/contracts/open-interest-history': (u) => {
          expect(u.searchParams.get('period')).toBe('1H');
          return ok([
            ['20', '200', '2', '100'],
            ['10', '100', '1', '50'],
          ]);
        },
      }),
      WebSocket: WS,
    });
    expect(await d.funding('OKX:BTC-USDT-SWAP')).toMatchObject({ rate: 0.00005, nextFundingTime: 8 * 3600_000 * 2, intervalHours: 8 });
    expect(await d.openInterest('OKX:BTC-USDT-SWAP')).toEqual({ time: 9, openInterest: 30, value: 1500000 });
    expect(await d.fundingHistory('OKX:BTC-USDT-SWAP', 10)).toEqual([{ time: 5, rate: 0.00029 }]);
    expect(await d.openInterestHistory('OKX:BTC-USDT-SWAP', '1h', 2)).toEqual([
      { time: 10, openInterest: 1, value: 50 },
      { time: 20, openInterest: 2, value: 100 },
    ]);
  });

  it('liquidações com o tamanho do contrato', async () => {
    const d = new OkxDerivatives({ fetch: router({ '/api/v5/public/instruments': () => ok([{ ctVal: '0.01' }]) }), WebSocket: WS });
    const got: Liquidation[] = [];
    const off = d.subscribeLiquidations('OKX:BTC-USDT-SWAP', (l) => got.push(l));
    await tick();
    await tick();
    const ws = FakeSocket.all[0];
    expect(JSON.parse(ws.sent[0])).toEqual({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] });
    ws.deliver({ arg: { channel: 'liquidation-orders' }, data: [{ instId: 'BTC-USDT-SWAP', details: [{ side: 'buy', posSide: 'short', bkPx: '100', sz: '100', ts: '3' }] }] });
    expect(got).toEqual([{ symbol: 'OKX:BTC-USDT-SWAP', time: 3, side: 'short', price: 100, quantity: 1, value: 100 }]);
    off();
  });
});

describe('Bitget, MEXC e Hyperliquid', () => {
  it('Bitget', async () => {
    const ok = (data: unknown) => ({ code: '00000', msg: 'success', data });
    const d = new BitgetDerivatives({
      fetch: router({
        '/api/v2/mix/market/current-fund-rate': () => ok([{ fundingRate: '0.000033', fundingRateInterval: '8', nextUpdate: '1700028800000' }]),
        '/api/v2/mix/market/ticker': () => ok([{ markPrice: '47164.7', indexPrice: '47185.7' }]),
        '/api/v2/mix/market/history-fund-rate': () => ok([{ fundingRate: '0.000017', fundingTime: '2' }, { fundingRate: '0.000024', fundingTime: '1' }]),
        '/api/v2/mix/market/open-interest': () => ok({ openInterestList: [{ symbol: 'BTCUSDT', size: '36924.9' }], ts: '7' }),
      }),
    });
    expect(await d.funding('BITGET:BTCUSDT.P')).toMatchObject({ rate: 0.000033, intervalHours: 8, nextFundingTime: 1700028800000, markPrice: 47164.7 });
    expect(await d.openInterest('BITGET:BTCUSDT.P')).toEqual({ time: 7, openInterest: 36924.9, value: null });
    expect((await d.fundingHistory('BITGET:BTCUSDT.P', 2)).map((p) => p.time)).toEqual([1, 2]);
  });

  it('MEXC: posições em aberto em contratos convertidas para a moeda', async () => {
    const calls: string[] = [];
    const ok = (data: unknown) => ({ success: true, code: 0, data });
    const d = new MexcDerivatives({
      fetch: router(
        {
          '/api/v1/contract/funding_rate/history': () => ok({ resultList: [{ fundingRate: 0.00004, settleTime: 3 }] }),
          '/api/v1/contract/funding_rate/': () => ok({ fundingRate: 0.000032, collectCycle: 8, nextSettleTime: 1700028800000, fairPrice: 50000, idxPrice: 50001 }),
          '/api/v1/contract/ticker': () => ok({ holdVol: 1000000, fairPrice: 50000, timestamp: 4 }),
          '/api/v1/contract/detail': () => ok({ contractSize: 0.0001 }),
        },
        calls,
      ),
    });
    expect(await d.funding('MEXC:BTCUSDT.P')).toMatchObject({ rate: 0.000032, intervalHours: 8, markPrice: 50000 });
    expect(calls[0]).toContain('/funding_rate/BTC_USDT');
    expect(await d.openInterest('MEXC:BTCUSDT.P')).toEqual({ time: 4, openInterest: 100, value: 5000000 });
    expect(await d.fundingHistory('MEXC:BTCUSDT.P', 5)).toEqual([{ time: 3, rate: 0.00004 }]);
  });

  it('Hyperliquid: funding de hora a hora e posições em aberto do mesmo pedido, nos dex HIP-3 também', async () => {
    const bodies: unknown[] = [];
    const d = new HyperliquidDerivatives({
      fetch: router({
        '/info': (_u, init) => {
          const body = JSON.parse(String(init?.body));
          bodies.push(body);
          if (body.type === 'fundingHistory') return [{ coin: body.coin, fundingRate: '0.0000125', time: 1 }];
          const names = body.dex ? ['xyz:XYZ100'] : ['ETH', 'BTC'];
          return [{ universe: names.map((name) => ({ name, szDecimals: 3 })) }, names.map((_, i) => ({ funding: `0.0000${i + 1}`, openInterest: '10', markPx: '100', oraclePx: '101' }))];
        },
      }),
    });
    const [f, oi] = await Promise.all([d.funding('HYPERLIQUID:BTCUSDC.P'), d.openInterest('HYPERLIQUID:BTCUSDC.P')]);
    expect(f).toMatchObject({ rate: 0.00002, intervalHours: 1, markPrice: 100, indexPrice: 101 });
    expect(f.nextFundingTime! % 3600_000).toBe(0);
    expect(oi).toMatchObject({ openInterest: 10, value: 1000 });
    expect(bodies).toHaveLength(1);
    expect((await d.funding('HYPERLIQUID:xyz:XYZ100USDC.P')).rate).toBe(0.00001);
    expect(bodies.at(-1)).toEqual({ type: 'metaAndAssetCtxs', dex: 'xyz' });
    expect(await d.fundingHistory('HYPERLIQUID:BTCUSDC.P', 10)).toEqual([{ time: 1, rate: 0.0000125 }]);
  });
});

describe('Market e DerivativesHub', () => {
  /** Uma fonte de derivados de mentira que conta os pedidos. */
  function fakeSource(): DerivativesSource & { calls: string[]; emit?: (l: Liquidation) => void; stops: number } {
    const s = {
      calls: [] as string[],
      stops: 0,
      emit: undefined as ((l: Liquidation) => void) | undefined,
      features: { fundingHistory: true, openInterestHistory: ['1h' as const], liquidations: true },
      async funding(symbol: string) {
        s.calls.push('funding');
        return { symbol, rate: 0.0001, nextFundingTime: 1, intervalHours: 8, markPrice: 10, indexPrice: null, time: 1 };
      },
      async openInterest() {
        s.calls.push('oi');
        return { time: 1, openInterest: 5, value: null };
      },
      async openInterestHistory() {
        s.calls.push('oiHist');
        return [{ time: 1, openInterest: 5, value: null }];
      },
      async fundingHistory() {
        throw new Error('sem histórico');
      },
      subscribeLiquidations(_symbol: string, cb: (l: Liquidation) => void) {
        s.emit = cb;
        return () => s.stops++;
      },
    };
    return s;
  }

  it('o Market encontra a fonte dos perpétuos e recusa o resto', async () => {
    const offline = (async () => {
      throw new Error('sem rede');
    }) as unknown as typeof fetch;
    const market = new Market(
      createProviders({
        simulator: { historyDays: 1 },
        binance: { fetch: offline, WebSocket: WS },
        bybit: { fetch: offline, WebSocket: WS },
        okx: { fetch: offline, WebSocket: WS },
        bitget: { fetch: offline, WebSocket: WS },
        mexc: { fetch: offline, WebSocket: WS },
        hyperliquid: { fetch: offline, WebSocket: WS },
        bitstamp: { fetch: offline },
        coinbase: { fetch: offline },
        yahoo: { fetch: offline },
        eastmoney: { fetch: offline },
        biquote: { fetch: offline },
        oanda: { fetch: offline },
        tqsdk: { fetch: offline },
      }),
    );
    expect((await market.derivativesFor('BTCUSDT.P'))?.provider).toBe('binance');
    expect((await market.derivativesFor('BYBIT:BTCUSDT.P'))?.provider).toBe('bybit');
    expect((await market.derivativesFor('OKX:BTC-USDT-SWAP'))?.provider).toBe('okx');
    expect((await market.derivativesFor('BITGET:BTCUSDT.P'))?.provider).toBe('bitget');
    expect((await market.derivativesFor('MEXC:BTCUSDT.P'))?.provider).toBe('mexc');
    expect((await market.derivativesFor('HYPERLIQUID:BTCUSDC.P'))?.provider).toBe('hyperliquid');
    expect(await market.derivativesFor('BTCUSDT')).toBeNull();
    market.close();
  });

  it('o hub junta pedidos, calcula o valor e partilha as liquidações', async () => {
    const source = fakeSource();
    const hub = new DerivativesHub({ derivativesFor: async (s) => (s === 'BITSTAMP:BTCUSD.P' ? null : { provider: 'binance', source }) });

    const [a, b] = await Promise.all([hub.snapshot('BTCUSDT.P'), hub.snapshot('BTCUSDT.P')]);
    expect(a).toBe(b);
    expect(source.calls).toEqual(['funding', 'oi']);
    expect(a.supported).toBe(true);
    expect(a.openInterest?.value).toBe(50); // 5 × preço de marca 10

    expect((await hub.snapshot('BTCUSDT')).supported).toBe(false);
    expect((await hub.snapshot('BITSTAMP:BTCUSD.P')).supported).toBe(false);

    expect(await hub.openInterestHistory('BTCUSDT.P', '1h')).toHaveLength(1);
    expect(await hub.openInterestHistory('BTCUSDT.P', '5m')).toEqual([]); // período que a fonte não tem
    await expect(hub.fundingHistory('BTCUSDT.P')).rejects.toThrow('sem histórico');

    const one: Liquidation[] = [];
    const two: Liquidation[] = [];
    const off1 = hub.subscribeLiquidations('BTCUSDT.P', (l) => one.push(l));
    const off2 = hub.subscribeLiquidations('BTCUSDT.P', (l) => two.push(l));
    await tick();
    const liq: Liquidation = { symbol: 'BTCUSDT.P', time: 1, side: 'long', price: 1, quantity: 1, value: 1 };
    source.emit?.(liq);
    expect(one).toEqual([liq]);
    expect(two).toEqual([liq]);
    off1();
    expect(source.stops).toBe(0);
    off2();
    expect(source.stops).toBe(1);
  });
});
