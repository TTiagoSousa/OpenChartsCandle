import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { SymbolInfo } from '@candledesk/charts';
import { useCharts } from '../../Contexts/Charts_Context';
import { isLegacySymbol } from '../../Service/datafeed';
import Popover from '../Popover/Popover';
import Symbol_Logo, { Exchange_Badge } from '../Symbol_Logo/Symbol_Logo';
import './Symbol_Search.scss';

export type SearchMode = 'open' | 'add' | 'compare';

interface Props {
  initial?: string;
  mode: SearchMode;
  /** Símbolos que não aparecem (por exemplo, os que já estão a ser comparados). */
  exclude?: string[];
  onPick: (symbol: string, alsoAdd: boolean) => void;
  onClose: () => void;
}

/** Os tipos pela ordem dos separadores do TradingView. */
const TYPE_ORDER = ['crypto', 'futures', 'forex', 'stock', 'fund', 'index', 'commodity', 'other'];
/** As fontes principais primeiro (desempate na ordenação, como o TradingView faz com as bolsas maiores). */
const EXCHANGE_RANK: Record<string, number> = { BINANCE: 0, COINBASE: 1, BYBIT: 2, OKX: 3, BITGET: 4, MEXC: 5, BITSTAMP: 6, HYPERLIQUID: 7, NASDAQ: 0, NYSE: 1, AMEX: 2, CME: 0, CME_MINI: 0, COMEX: 1, NYMEX: 1, CBOT: 2, FX: 0, OANDA: 1 };
/** As moedas de cotação mais usadas primeiro: BTCUSDT antes de BTCTRY. */
const QUOTE_RANK: Record<string, number> = { USDT: 0, USD: 1, USDC: 2, EUR: 3, BTC: 4 };
const PAGE = 60;

interface Entry {
  s: SymbolInfo;
  /** Sem o prefixo da fonte e em maiúsculas: BYBIT:BTCUSDT.P → BTCUSDT.P */
  bare: string;
  /** Sem separadores: BTC-USD → BTCUSD */
  flat: string;
  base: string;
  name: string;
  type: string;
  exchange: string;
  rank: number;
}

const bareOf = (symbol: string) => symbol.replace(/^(?:[A-Z0-9_]+:)+/i, '').toUpperCase();

function baseOf(s: SymbolInfo, bare: string): string {
  const quote = (s.currency ?? '').toUpperCase();
  const core = bare.replace(/\.P$|-SWAP$/, '').replace(/[-/]/g, '');
  return quote && core.endsWith(quote) && core.length > quote.length ? core.slice(0, -quote.length) : core;
}

/** Realça a parte do texto que corresponde à pesquisa. */
function highlight(text: string, q: string): ReactNode {
  if (!q) return text;
  const i = text.toUpperCase().indexOf(q);
  if (i < 0) return text;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

const Symbol_Search = ({ initial = '', mode, exclude = [], onPick, onClose }: Props) => {
  const { t } = useTranslation();
  const { symbols } = useCharts();
  const [query, setQuery] = useState(initial);
  const [type, setType] = useState('all');
  const [source, setSource] = useState('all');
  const [index, setIndex] = useState(0);
  const [limit, setLimit] = useState(PAGE);
  const list = useRef<HTMLUListElement>(null);

  // Índice feito uma vez: com milhares de símbolos, cada tecla só filtra e ordena.
  const entries = useMemo<Entry[]>(() => {
    const skip = new Set(exclude);
    return symbols
      .filter((s) => !skip.has(s.symbol) && !isLegacySymbol(s.symbol))
      .map((s) => {
        const bare = bareOf(s.symbol);
        const exchange = (s.exchange ?? '').toUpperCase();
        const quote = (s.currency ?? '').toUpperCase();
        const type = s.type ?? 'other';
        // Primeiro à vista e depois perpétuos; dentro disso, por moeda de cotação e depois por bolsa,
        // para o mesmo par aparecer seguido nas várias corretoras (como no TradingView).
        const rank = (type === 'futures' ? 1000 : 0) + (QUOTE_RANK[quote] ?? 9) * 10 + (EXCHANGE_RANK[exchange] ?? 6);
        return { s, bare, flat: bare.replace(/[-/.]/g, ''), base: baseOf(s, bare), name: (s.name ?? '').toUpperCase(), type, exchange, rank };
      });
  }, [symbols, exclude.join(',')]);

  const types = useMemo(() => {
    const present = new Set(entries.map((e) => e.type));
    return ['all', ...TYPE_ORDER.filter((x) => present.has(x)), ...[...present].filter((x) => !TYPE_ORDER.includes(x))];
  }, [entries]);

  const sources = useMemo(() => {
    const count = new Map<string, number>();
    for (const e of entries) if (e.exchange) count.set(e.exchange, (count.get(e.exchange) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => (EXCHANGE_RANK[a[0]] ?? 9) - (EXCHANGE_RANK[b[0]] ?? 9) || a[0].localeCompare(b[0]));
  }, [entries]);

  // "HKEX:00700" ou "BYBIT:BTC": a bolsa escrita filtra por ela e o resto pesquisa-se como os outros.
  const typed = query.trim().toUpperCase();
  const qPrefix = /^([A-Z0-9_]+):/.exec(typed)?.[1] ?? '';
  const q = qPrefix ? typed.slice(qPrefix.length + 1) : typed;
  const qFlat = q.replace(/[-/.\s]/g, '');

  const results = useMemo(() => {
    const out: { e: Entry; score: number }[] = [];
    for (const e of entries) {
      if (type !== 'all' && e.type !== type) continue;
      if (source !== 'all' && e.exchange !== source) continue;
      if (qPrefix && !e.s.symbol.toUpperCase().startsWith(`${qPrefix}:`) && !e.exchange.startsWith(qPrefix)) continue;
      let score = 1;
      if (q) {
        if (e.bare === q || e.flat === qFlat) score = 100;
        else if (e.base === qFlat) score = 90;
        else if (e.flat.startsWith(qFlat)) score = 70;
        else if (e.base.startsWith(qFlat)) score = 60;
        else if (e.name.startsWith(q)) score = 50;
        else if (e.flat.includes(qFlat)) score = 30;
        else if (e.name.includes(q)) score = 20;
        else continue;
      }
      out.push({ e, score });
    }
    out.sort((a, b) => b.score - a.score || a.e.rank - b.e.rank || a.e.base.length - b.e.base.length || a.e.bare.localeCompare(b.e.bare));
    return out.map((r) => r.e);
  }, [entries, q, qFlat, qPrefix, type, source]);

  const shown = results.slice(0, limit);

  useEffect(() => {
    setIndex(0);
    setLimit(PAGE);
    list.current?.scrollTo({ top: 0 });
  }, [q, qPrefix, type, source]);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const pick = (i: number, alsoAdd: boolean) => {
    const e = shown[i];
    if (e) onPick(e.s.symbol, alsoAdd);
  };

  const title = mode === 'compare' ? t('search.compareTitle') : mode === 'add' ? t('search.addTitle') : t('search.title');
  const sourceLabel = source === 'all' ? t('search.allSources') : source;

  return (
    <div className="search-backdrop" onMouseDown={onClose}>
      <div className="symbol-search" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <div className="search-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label={t('actions.close')}>
            <X size={18} />
          </button>
        </div>
        <div className="search-input">
          <Search size={18} />
          <input
            autoFocus
            value={query}
            placeholder={t('search.placeholder')}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setIndex((i) => {
                  const next = Math.min(results.length - 1, i + 1);
                  if (next >= limit - 5) setLimit((l) => l + PAGE);
                  return next;
                });
              } else if (e.key === 'ArrowUp') (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)));
              else if (e.key === 'Enter') pick(index, e.shiftKey);
              else if (e.key === 'Escape') onClose();
            }}
          />
          {query && (
            <button className="icon-btn" onClick={() => setQuery('')} aria-label={t('search.clear')}>
              <X size={14} />
            </button>
          )}
        </div>
        <div className="search-filters">
          <div className="search-types">
            {types.map((ty) => (
              <button key={ty} className={type === ty ? 'on' : ''} onClick={() => setType(ty)}>
                {t(`search.types.${ty}`, { defaultValue: ty })}
              </button>
            ))}
          </div>
          <Popover
            align="right"
            button={(open, toggle) => (
              <button className={`source-btn ${open ? 'open' : ''} ${source !== 'all' ? 'on' : ''}`} onClick={toggle}>
                {sourceLabel}
                <ChevronDown size={14} />
              </button>
            )}
          >
            {(close) => (
              <div className="source-menu">
                <button className={`menu-item ${source === 'all' ? 'selected' : ''}`} onClick={() => (setSource('all'), close())}>
                  <span>{t('search.allSources')}</span>
                  <span className="count">{entries.length.toLocaleString()}</span>
                </button>
                {sources.map(([ex, n]) => (
                  <button key={ex} className={`menu-item ${source === ex ? 'selected' : ''}`} onClick={() => (setSource(ex), close())}>
                    <Exchange_Badge exchange={ex} size={18} />
                    <span>{ex}</span>
                    <span className="count">{n.toLocaleString()}</span>
                  </button>
                ))}
              </div>
            )}
          </Popover>
        </div>
        <ul
          className="search-results"
          ref={list}
          role="listbox"
          onScroll={(e) => {
            const el = e.currentTarget;
            if (el.scrollTop + el.clientHeight > el.scrollHeight - 200 && limit < results.length) setLimit((l) => l + PAGE);
          }}
        >
          {shown.map((e, i) => (
            <li
              key={e.s.symbol}
              role="option"
              aria-selected={i === index}
              className={i === index ? 'on' : ''}
              onMouseEnter={() => setIndex(i)}
              onClick={(ev) => pick(i, ev.shiftKey)}
            >
              <Symbol_Logo symbol={e.s.symbol} info={e.s} size={24} />
              <span className="sym">{highlight(e.bare, q)}</span>
              <span className="name">{highlight(e.s.name ?? '', q)}</span>
              <span className="kind">{t(`search.types.${e.type}`, { defaultValue: e.type })}</span>
              <span className="exch">
                {e.exchange}
                <Exchange_Badge exchange={e.exchange} size={16} />
              </span>
            </li>
          ))}
          {!results.length && <li className="muted none">{symbols.length ? t('search.none') : t('search.loading')}</li>}
        </ul>
        <div className="search-hint muted">
          <span>{mode === 'open' ? t('search.hintOpen') : mode === 'add' ? t('search.hintAdd') : t('search.hintCompare')}</span>
          <span>{t('search.count', { count: results.length, formatted: results.length.toLocaleString() })}</span>
        </div>
      </div>
    </div>
  );
};

export default Symbol_Search;
