import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { Quote, SymbolInfo, Terminal } from '@candledesk/charts';
import { datafeed } from '../Service/datafeed';

interface ChartsApi {
  symbols: SymbolInfo[];
  symbolInfo: (symbol: string) => SymbolInfo | undefined;
  activePane: string | null;
  activeSymbol: string | null;
  activeTimeframe: string | null;
  focusPane: (paneId: string) => void;
  register: (paneId: string, terminal: Terminal) => void;
  unregister: (paneId: string) => void;
  notifySymbol: (paneId: string, symbol: string) => void;
  notifyTimeframe: (paneId: string, timeframe: string) => void;
  activeTerminal: () => Terminal | null;
  /** O terminal de um gráfico (para responder a um pedido vindo dele). */
  terminalOf: (paneId: string) => Terminal | null;
  /** Abre o símbolo no gráfico ativo. */
  openSymbol: (symbol: string) => void;
  maximized: string | null;
  toggleMaximize: () => void;
}

const ChartsContext = createContext<ChartsApi | null>(null);

export function ChartsProvider({ children }: { children: ReactNode }) {
  const terminals = useRef(new Map<string, Terminal>());
  const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
  const [activePane, setActivePane] = useState<string | null>(null);
  const [activeSymbol, setActiveSymbol] = useState<string | null>(null);
  const [activeTimeframe, setActiveTimeframe] = useState<string | null>(null);
  const [maximized, setMaximized] = useState<string | null>(null);
  const activeRef = useRef<string | null>(null);

  useEffect(() => {
    void Promise.resolve(datafeed.getSymbols()).then(setSymbols, () => undefined);
  }, []);

  const syncActive = useCallback((paneId: string | null) => {
    activeRef.current = paneId;
    setActivePane(paneId);
    const t = paneId ? terminals.current.get(paneId) : undefined;
    setActiveSymbol(t ? t.chart.symbol.symbol : null);
    setActiveTimeframe(t ? t.timeframe.id : null);
  }, []);

  // Milhares de símbolos: procurar por id num Map, não com find em cada linha das listas.
  const byId = useMemo(() => new Map(symbols.map((s) => [s.symbol, s])), [symbols]);

  const api = useMemo<ChartsApi>(
    () => ({
      symbols,
      symbolInfo: (symbol) => byId.get(symbol),
      activePane,
      activeSymbol,
      activeTimeframe,
      focusPane: (paneId) => {
        if (activeRef.current !== paneId) syncActive(paneId);
      },
      register: (paneId, terminal) => {
        terminals.current.set(paneId, terminal);
        if (!activeRef.current || !terminals.current.has(activeRef.current) || activeRef.current === paneId) syncActive(paneId);
      },
      unregister: (paneId) => {
        terminals.current.delete(paneId);
        if (activeRef.current === paneId) syncActive(terminals.current.keys().next().value ?? null);
      },
      notifySymbol: (paneId, symbol) => {
        if (paneId === activeRef.current) setActiveSymbol(symbol);
      },
      notifyTimeframe: (paneId, timeframe) => {
        if (paneId === activeRef.current) setActiveTimeframe(timeframe);
      },
      activeTerminal: () => (activeRef.current ? (terminals.current.get(activeRef.current) ?? null) : null),
      terminalOf: (paneId) => terminals.current.get(paneId) ?? null,
      openSymbol: (symbol) => {
        const t = activeRef.current ? terminals.current.get(activeRef.current) : undefined;
        if (t) void t.setSymbol(symbol).catch(() => undefined);
      },
      maximized,
      toggleMaximize: () => setMaximized((m) => (m ? null : activeRef.current)),
    }),
    [symbols, activePane, activeSymbol, activeTimeframe, maximized, syncActive],
  );

  return <ChartsContext.Provider value={api}>{children}</ChartsContext.Provider>;
}

export function useCharts(): ChartsApi {
  const ctx = useContext(ChartsContext);
  if (!ctx) throw new Error('useCharts fora do ChartsProvider');
  return ctx;
}

/** Cotações em tempo real de uma lista de símbolos (para a watchlist e o detalhe). */
export function useQuotes(symbols: string[]): Record<string, Quote> {
  const [quotes, setQuotes] = useState<Record<string, Quote>>({});
  const key = [...new Set(symbols)].sort().join(',');
  useEffect(() => {
    if (!key || !datafeed.subscribeQuotes) return;
    let pending: Record<string, Quote> = {};
    let timer: number | null = null;
    const unsub = datafeed.subscribeQuotes(key.split(','), (q) => {
      pending[q.symbol] = q;
      timer ??= window.setTimeout(() => {
        const batch = pending;
        pending = {};
        timer = null;
        setQuotes((prev) => ({ ...prev, ...batch }));
      }, 250);
    });
    return () => {
      unsub();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [key]);
  return quotes;
}
