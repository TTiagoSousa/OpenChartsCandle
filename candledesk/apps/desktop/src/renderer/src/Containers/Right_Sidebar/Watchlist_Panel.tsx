import { useMemo, useState } from 'react';
import { ChevronDown, Copy, Flag as FlagIcon, FolderPlus, ListPlus, Pencil, Plus, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { FLAGS, type Flag, type WatchItem } from '../../../../preload/models';
import { useTools } from '../../Contexts/Tools_Context';
import { useCharts, useQuotes } from '../../Contexts/Charts_Context';
import { useDialog } from '../../Contexts/Dialog_Context';
import Popover from '../../Components/Popover/Popover';
import Symbol_Logo from '../../Components/Symbol_Logo/Symbol_Logo';
import { formatPrice, formatSigned, formatVolume } from '../../Service/format';

type SortKey = 'symbol' | 'last' | 'change' | 'changePct';

const Watchlist_Panel = ({ onAddSymbol }: { onAddSymbol: () => void }) => {
  const { t } = useTranslation();
  const tools = useTools();
  const charts = useCharts();
  const dialog = useDialog();
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const [flagFilter, setFlagFilter] = useState<Flag | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; index: number } | null>(null);
  const [drag, setDrag] = useState<number | null>(null);

  const items = tools.watchlist.items;
  const symbols = items.flatMap((i) => (i.kind === 'symbol' ? [i.symbol] : []));
  const detailSymbol = charts.activeSymbol;
  const quotes = useQuotes(detailSymbol ? [...symbols, detailSymbol] : symbols);

  const rows = useMemo(() => {
    const indexed = items.map((item, index) => ({ item, index }));
    let list = flagFilter ? indexed.filter((r) => r.item.kind === 'symbol' && r.item.flag === flagFilter) : indexed;
    if (sort) {
      list = list.filter((r) => r.item.kind === 'symbol');
      const value = (r: { item: WatchItem }) => {
        const sym = (r.item as { symbol: string }).symbol;
        const q = quotes[sym];
        return sort.key === 'symbol' ? sym : (q?.[sort.key] ?? -Infinity);
      };
      list = [...list].sort((a, b) => {
        const va = value(a);
        const vb = value(b);
        return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
      });
    }
    return list;
  }, [items, quotes, sort, flagFilter]);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (!s || s.key !== key ? { key, dir: key === 'symbol' ? 1 : -1 } : s.dir === (key === 'symbol' ? 1 : -1) ? { key, dir: s.dir === 1 ? -1 : 1 } : null));

  const header = (key: SortKey, label: string) => (
    <button className={`wl-col ${key} ${sort?.key === key ? 'sorted' : ''}`} onClick={() => toggleSort(key)}>
      {label}
      {sort?.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
    </button>
  );

  const renameList = async () => {
    const name = await dialog.prompt(t('tools.watchlist.name'), tools.watchlist.name);
    if (name) tools.renameWatchlist(tools.watchlist.id, name);
  };
  const newList = async (copy: boolean) => {
    const name = await dialog.prompt(t('tools.watchlist.name'), copy ? t('profiles.copyName', { name: tools.watchlist.name }) : t('tools.watchlist.newName'));
    if (name) tools.addWatchlist(name, copy ? tools.watchlist : undefined);
  };
  const deleteList = async () => {
    if (await dialog.confirm(t('tools.watchlist.confirmDelete', { name: tools.watchlist.name }))) tools.deleteWatchlist(tools.watchlist.id);
  };
  const addSection = async (at?: number) => {
    const title = await dialog.prompt(t('tools.watchlist.section'), t('tools.watchlist.sectionName'));
    if (title) tools.addSection(title.toUpperCase(), at);
  };

  const detail = detailSymbol ? quotes[detailSymbol] : undefined;
  const info = detailSymbol ? charts.symbolInfo(detailSymbol) : undefined;

  return (
    <div className="panel watchlist-panel" onClick={() => setMenu(null)}>
      <div className="panel-head">
        <Popover
          button={(open, toggle) => (
            <button className={`list-picker ${open ? 'on' : ''}`} onClick={toggle}>
              <span>{tools.watchlist.name}</span>
              <ChevronDown size={14} />
            </button>
          )}
        >
          {(close) => (
            <div>
              {tools.watchlists.lists.map((l) => (
                <button key={l.id} className={`menu-item ${l.id === tools.watchlist.id ? 'selected' : ''}`} onClick={() => (tools.selectWatchlist(l.id), close())}>
                  {l.name}
                </button>
              ))}
              <div className="menu-sep" />
              <button className="menu-item" onClick={() => (close(), void newList(false))}>
                <ListPlus size={14} />
                {t('tools.watchlist.new')}
              </button>
              <button className="menu-item" onClick={() => (close(), void newList(true))}>
                <Copy size={14} />
                {t('tools.watchlist.copy')}
              </button>
              <button className="menu-item" onClick={() => (close(), void renameList())}>
                <Pencil size={14} />
                {t('actions.rename')}
              </button>
              <button className="menu-item danger" disabled={tools.watchlists.lists.length < 2} onClick={() => (close(), void deleteList())}>
                <Trash2 size={14} />
                {t('actions.delete')}
              </button>
            </div>
          )}
        </Popover>
        <div className="panel-actions">
          <Popover
            align="right"
            button={(open, toggle) => (
              <button className={`icon-btn ${open || flagFilter ? 'on' : ''}`} onClick={toggle} title={t('tools.watchlist.filter')} aria-label={t('tools.watchlist.filter')}>
                <FlagIcon size={15} className={flagFilter ? `flag-${flagFilter}` : ''} />
              </button>
            )}
          >
            {(close) => (
              <div>
                <button className={`menu-item ${!flagFilter ? 'selected' : ''}`} onClick={() => (setFlagFilter(null), close())}>
                  {t('tools.watchlist.allFlags')}
                </button>
                {FLAGS.map((f) => (
                  <button key={f} className={`menu-item ${flagFilter === f ? 'selected' : ''}`} onClick={() => (setFlagFilter(f), close())}>
                    <span className={`flag-dot flag-${f}`} />
                    {t(`tools.flags.${f}`)}
                  </button>
                ))}
              </div>
            )}
          </Popover>
          <button className="icon-btn" onClick={() => void addSection()} title={t('tools.watchlist.addSection')} aria-label={t('tools.watchlist.addSection')}>
            <FolderPlus size={15} />
          </button>
          <button className="icon-btn" onClick={onAddSymbol} title={t('tools.watchlist.add')} aria-label={t('tools.watchlist.add')}>
            <Plus size={16} />
          </button>
        </div>
      </div>

      <div className="wl-header">
        {header('symbol', t('tools.watchlist.symbol'))}
        {header('last', t('tools.watchlist.last'))}
        {header('change', t('tools.watchlist.change'))}
        {header('changePct', t('tools.watchlist.changePct'))}
      </div>

      <div className="wl-rows" role="listbox" aria-label={tools.watchlist.name}>
        {rows.map(({ item, index }) =>
          item.kind === 'section' ? (
            <div
              key={item.id}
              className="wl-section"
              draggable={!sort}
              onDragStart={() => setDrag(index)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => drag !== null && tools.moveItem(drag, index)}
              onDoubleClick={async () => {
                const title = await dialog.prompt(t('tools.watchlist.section'), item.title);
                if (title) tools.renameSection(item.id, title.toUpperCase());
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ x: e.clientX, y: e.clientY, index });
              }}
            >
              {item.title}
            </div>
          ) : (
            <div
              key={item.symbol}
              role="option"
              aria-selected={item.symbol === detailSymbol}
              tabIndex={0}
              className={`wl-row ${item.symbol === detailSymbol ? 'active' : ''}`}
              draggable={!sort}
              onDragStart={() => setDrag(index)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={() => drag !== null && tools.moveItem(drag, index)}
              onClick={() => charts.openSymbol(item.symbol)}
              onKeyDown={(e) => {
                if (e.key === 'Delete') tools.removeItem(index);
                if (e.key === 'Enter') charts.openSymbol(item.symbol);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setMenu({ x: e.clientX, y: e.clientY, index });
              }}
            >
              <span className="wl-symbol">
                <span className={`flag-bar ${item.flag ? `flag-${item.flag}` : ''}`} />
                <Symbol_Logo symbol={item.symbol} size={18} withExchange />
                <span className="wl-name">{item.symbol.replace(/^(?:[A-Z0-9_]+:)+/i, '')}</span>
              </span>
              <span className="num">{quotes[item.symbol] ? formatPrice(quotes[item.symbol].last, charts.symbolInfo(item.symbol)?.precision) : '—'}</span>
              <span className={`num ${tone(quotes[item.symbol]?.change)}`}>
                {quotes[item.symbol] ? formatSigned(quotes[item.symbol].change, charts.symbolInfo(item.symbol)?.precision) : ''}
              </span>
              <span className={`num ${tone(quotes[item.symbol]?.change)}`}>{quotes[item.symbol] ? `${formatSigned(quotes[item.symbol].changePct, 2)}%` : ''}</span>
            </div>
          ),
        )}
        {!rows.length && <p className="muted empty">{t('tools.watchlist.empty')}</p>}
      </div>

      {menu && (
        <div className="context-menu" style={{ left: menu.x, top: menu.y }} onClick={(e) => e.stopPropagation()}>
          {items[menu.index]?.kind === 'symbol' && (
            <>
              <div className="flag-row">
                {FLAGS.map((f) => (
                  <button
                    key={f}
                    className={`flag-dot flag-${f}`}
                    title={t(`tools.flags.${f}`)}
                    aria-label={t(`tools.flags.${f}`)}
                    onClick={() => {
                      const it = items[menu.index] as { symbol: string; flag?: Flag };
                      tools.setFlag(it.symbol, it.flag === f ? undefined : f);
                      setMenu(null);
                    }}
                  />
                ))}
              </div>
              <div className="menu-sep" />
            </>
          )}
          <button className="menu-item" onClick={() => (setMenu(null), void addSection(menu.index))}>
            <FolderPlus size={14} />
            {t('tools.watchlist.addSectionAbove')}
          </button>
          <button className="menu-item danger" onClick={() => (tools.removeItem(menu.index), setMenu(null))}>
            <Trash2 size={14} />
            {t('tools.watchlist.remove')}
          </button>
        </div>
      )}

      {detailSymbol && (
        <div className="wl-detail">
          <div className="wl-detail-head">
            <Symbol_Logo symbol={detailSymbol} info={info} size={32} withExchange />
            <div className="wl-detail-title">
              <strong>{detailSymbol.replace(/^(?:[A-Z0-9_]+:)+/i, '')}</strong>
              <span className="muted">{[info?.name, info?.exchange].filter(Boolean).join(' · ')}</span>
            </div>
          </div>
          {detail && (
            <>
              <div className="wl-detail-price">
                <span className="big">{formatPrice(detail.last, info?.precision)}</span>
                <span className="muted">{info?.currency}</span>
                <span className={tone(detail.change)}>
                  {formatSigned(detail.change, info?.precision)} ({formatSigned(detail.changePct, 2)}%)
                </span>
              </div>
              <dl className="wl-stats">
                <dt>{t('tools.watchlist.high')}</dt>
                <dd>{detail.high !== undefined ? formatPrice(detail.high, info?.precision) : '—'}</dd>
                <dt>{t('tools.watchlist.low')}</dt>
                <dd>{detail.low !== undefined ? formatPrice(detail.low, info?.precision) : '—'}</dd>
                <dt>{t('tools.watchlist.open')}</dt>
                <dd>{detail.open !== undefined ? formatPrice(detail.open, info?.precision) : '—'}</dd>
                <dt>{t('tools.watchlist.volume')}</dt>
                <dd>{detail.volume !== undefined ? formatVolume(detail.volume) : '—'}</dd>
              </dl>
            </>
          )}
        </div>
      )}
    </div>
  );
};

const tone = (v: number | undefined) => (v === undefined || v === 0 ? '' : v > 0 ? 'up' : 'down');

export default Watchlist_Panel;
