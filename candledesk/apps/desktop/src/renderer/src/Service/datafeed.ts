import type { Bar, Datafeed, Quote, SymbolInfo } from '@candledesk/charts';
import { YAHOO_LEGACY, type StreamEvent } from '@candledesk/shared';

/** As velas e cotações chegam do processo principal por IPC; cada subscrição tem um id. */
type Handler = (event: StreamEvent) => void;
const handlers = new Map<string, Handler>();
let listening = false;
let counter = 0;

function listen(): void {
  if (listening) return;
  listening = true;
  window.candledesk.market.onEvent((subId, event) => handlers.get(subId)?.(event));
}

function open(start: (subId: string) => Promise<void>, handler: Handler): () => void {
  listen();
  const subId = `s${Date.now().toString(36)}${(counter++).toString(36)}`;
  handlers.set(subId, handler);
  void start(subId).catch(() => handlers.delete(subId));
  return () => {
    handlers.delete(subId);
    void window.candledesk.market.unsubscribe(subId);
  };
}

let symbolsCache: Promise<SymbolInfo[]> | null = null;

/** Os ids antigos do Yahoo (AAPL, ^GSPC, EURUSD=X…) guardados em gráficos e listas: mesma informação que os novos. */
export const isLegacySymbol = (symbol: string) => Object.hasOwn(YAHOO_LEGACY, symbol);

function withLegacy(list: SymbolInfo[]): SymbolInfo[] {
  const byId = new Map(list.map((s) => [s.symbol, s]));
  const extra: SymbolInfo[] = [];
  for (const [legacy, canonical] of Object.entries(YAHOO_LEGACY)) {
    const info = byId.get(canonical);
    if (info && !byId.has(legacy)) extra.push({ ...info, symbol: legacy });
  }
  return extra.length ? [...list, ...extra] : list;
}

/** Os símbolos mudam pouco: uma só lista para todos os gráficos da janela. */
function symbols(): Promise<SymbolInfo[]> {
  symbolsCache ??= window.candledesk.market
    .symbols()
    .then((list) => withLegacy(list.map(({ provider: _provider, ...info }) => info as SymbolInfo)))
    .catch((error: unknown) => {
      symbolsCache = null;
      throw error;
    });
  return symbolsCache;
}

/** O `Datafeed` da biblioteca, servido pela app (fontes locais ou o servidor). */
export const datafeed: Datafeed = {
  getSymbols: symbols,

  async getBars(symbol, timeframe, request) {
    const block = await window.candledesk.market.bars({ symbol, tf: timeframe.seconds, to: request.to, countBack: request.countBack });
    if (request.signal.aborted) return { bars: [], noMore: false };
    return block;
  },

  subscribeBars(symbol, timeframe, onBar: (bar: Bar) => void, onResync?: () => void) {
    return open(
      (subId) => window.candledesk.market.subscribe(subId, symbol, timeframe.seconds),
      (event) => {
        if (event.type === 'bar') onBar(event.bar);
        else if (event.type === 'resync') onResync?.();
      },
    );
  },

  subscribeQuotes(list: string[], onQuote: (quote: Quote) => void) {
    return open(
      (subId) => window.candledesk.market.quotes(subId, list),
      (event) => {
        if (event.type === 'quote') onQuote(event.quote);
      },
    );
  },
};

/** Os intervalos que as fontes servem (os mesmos da biblioteca). */
export const TIMEFRAME_IDS = ['1', '3', '5', '15', '30', '60', '120', '240', '1D', '1W'];
