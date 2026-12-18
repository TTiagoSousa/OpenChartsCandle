import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useCharts } from '../../Contexts/Charts_Context';
import './Symbol_Search.scss';

interface Props {
  initial?: string;
  mode: 'open' | 'add';
  onPick: (symbol: string, alsoAdd: boolean) => void;
  onClose: () => void;
}

const Symbol_Search = ({ initial = '', mode, onPick, onClose }: Props) => {
  const { t } = useTranslation();
  const { symbols } = useCharts();
  const [query, setQuery] = useState(initial);
  const [type, setType] = useState<string>('all');
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const types = useMemo(() => ['all', ...new Set(symbols.map((s) => s.type ?? 'other'))], [symbols]);
  const results = useMemo(() => {
    const q = query.trim().toUpperCase();
    return symbols
      .filter((s) => type === 'all' || (s.type ?? 'other') === type)
      .map((s) => {
        const sym = s.symbol.toUpperCase();
        const name = (s.name ?? '').toUpperCase();
        const score = !q ? 1 : sym === q ? 4 : sym.startsWith(q) ? 3 : sym.includes(q) ? 2 : name.includes(q) ? 1 : 0;
        return { s, score };
      })
      .filter((r) => r.score > 0)
      .sort((a, b) => b.score - a.score || a.s.symbol.localeCompare(b.s.symbol))
      .slice(0, 100)
      .map((r) => r.s);
  }, [symbols, query, type]);

  useEffect(() => setIndex(0), [query, type]);
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const pick = (i: number, alsoAdd: boolean) => {
    const s = results[i];
    if (s) onPick(s.symbol, alsoAdd);
  };

  return (
    <div className="search-backdrop" onMouseDown={onClose}>
      <div className="symbol-search" role="dialog" aria-modal="true" aria-label={t('search.title')} onMouseDown={(e) => e.stopPropagation()}>
        <div className="search-input">
          <Search size={16} />
          <input
            autoFocus
            value={query}
            placeholder={t('search.placeholder')}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') (e.preventDefault(), setIndex((i) => Math.min(results.length - 1, i + 1)));
              else if (e.key === 'ArrowUp') (e.preventDefault(), setIndex((i) => Math.max(0, i - 1)));
              else if (e.key === 'Enter') pick(index, e.shiftKey);
              else if (e.key === 'Escape') onClose();
            }}
          />
        </div>
        <div className="search-types">
          {types.map((ty) => (
            <button key={ty} className={type === ty ? 'on' : ''} onClick={() => setType(ty)}>
              {t(`search.types.${ty}`, { defaultValue: ty })}
            </button>
          ))}
        </div>
        <ul className="search-results" ref={list} role="listbox">
          {results.map((s, i) => (
            <li
              key={s.symbol}
              role="option"
              aria-selected={i === index}
              className={i === index ? 'on' : ''}
              onMouseEnter={() => setIndex(i)}
              onClick={(e) => pick(i, e.shiftKey)}
            >
              <span className="sym">{s.symbol}</span>
              <span className="name">{s.name}</span>
              <span className="exch">{s.exchange}</span>
            </li>
          ))}
          {!results.length && <li className="muted none">{t('search.none')}</li>}
        </ul>
        <div className="search-hint muted">{mode === 'open' ? t('search.hintOpen') : t('search.hintAdd')}</div>
      </div>
    </div>
  );
};

export default Symbol_Search;
