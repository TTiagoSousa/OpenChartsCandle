import { ChevronDown, Clock, Link2, Maximize2, Minimize2, PanelRight, Settings, Star } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CHART_TYPES, type ChartType } from '@candledesk/charts';
import type { ConnectionInfo } from '../../../../preload/api';
import { useWorkspace } from '../../Contexts/Workspace_Context';
import { useCharts, useQuotes } from '../../Contexts/Charts_Context';
import { useTools } from '../../Contexts/Tools_Context';
import { useActiveChart } from '../../Hooks/useActiveChart';
import { useUpdates } from '../../Hooks/useUpdates';
import { formatPrice, formatSigned } from '../../Service/format';
import Popover from '../../Components/Popover/Popover';
import Layout_Picker from '../../Components/Layout_Picker/Layout_Picker';
import Svg_Icon from '../../Components/Svg_Icon/Svg_Icon';
import Symbol_Logo from '../../Components/Symbol_Logo/Symbol_Logo';
import './Header_Toolbar.scss';

interface Props {
  connection: ConnectionInfo | null;
  onSearch: () => void;
  onAlert: () => void;
  onSettings: () => void;
}

/** O nome curto do símbolo, como no TradingView: sem o prefixo da fonte e com a moeda à parte. */
export const splitSymbol = (symbol: string): { base: string; quote: string; perp: boolean } => {
  const bare = symbol.replace(/^(?:[A-Z0-9_]+:)+/i, '');
  const perp = /\.P$|-SWAP$/.test(bare);
  const core = bare.replace(/\.P$|-SWAP$/, '');
  const m = /^(.+?)[-/]?(USDT|USDC|FDUSD|USD|EUR|GBP|BTC|ETH)$/.exec(core);
  return m && !core.includes('=') && !core.startsWith('^') ? { base: m[1], quote: m[2], perp } : { base: core, quote: '', perp };
};

const Header_Toolbar = ({ connection, onSearch, onAlert, onSettings }: Props) => {
  const { t } = useTranslation();
  const ws = useWorkspace();
  const charts = useCharts();
  const tools = useTools();
  const chart = useActiveChart();
  const update = useUpdates();
  const term = chart.terminal;
  const quotes = useQuotes(chart.symbol ? [chart.symbol] : []);
  const quote = chart.symbol ? quotes[chart.symbol] : undefined;
  const info = chart.symbol ? charts.symbolInfo(chart.symbol) : undefined;
  const multi = ws.tab.panes.length > 1;
  const name = chart.symbol ? splitSymbol(chart.symbol) : null;
  const allTimeframes = term?.availableTimeframes ?? [];
  const favorites = chart.favoriteTimeframes.length ? chart.favoriteTimeframes : ['1', '5', '15', '60', '240', '1D', '1W'];
  const typeIcon = (id: ChartType | null) => id ?? 'candles';

  const status = connection?.status ?? 'local';
  const statusText =
    status === 'local'
      ? t('connection.local')
      : status === 'online'
        ? t('connection.online', { url: connection?.server?.url ?? '' })
        : status === 'offline'
          ? t('connection.offline')
          : `${t('connection.expired')}. ${t('connection.expiredHint')}`;

  const toggleFavorite = (id: string) => {
    if (!term) return;
    const next = favorites.includes(id) ? favorites.filter((f) => f !== id) : [...favorites, id];
    const order = allTimeframes.map((tf) => tf.id);
    term.setFavoriteTimeframes(next.sort((a, b) => order.indexOf(a) - order.indexOf(b)));
  };

  return (
    <div className="header-toolbar" role="toolbar">
      <button className="hb symbol-btn" onClick={onSearch} title={t('search.title')}>
        {chart.symbol ? <Symbol_Logo symbol={chart.symbol} info={info} size={22} withExchange /> : <span className="sym-badge">?</span>}
        <strong>{name?.base ?? '—'}</strong>
        {name?.quote && <span className="sym-quote">/{name.quote}</span>}
        {name?.perp && <span className="sym-perp">{t('search.perp')}</span>}
      </button>
      {quote && (
        <span className="hb-quote">
          <span className="hb-last">{formatPrice(quote.last, info?.precision)}</span>
          <span className={quote.changePct >= 0 ? 'up' : 'down'}>{formatSigned(quote.changePct, 2)}%</span>
        </span>
      )}
      <button className="hb icon" onClick={() => term?.openCompare()} disabled={!term} title={t('toolbar.compare')}>
        <Svg_Icon name="compare" size={22} />
      </button>
      <span className="hb-sep" />

      {favorites.map((id) => {
        const tf = allTimeframes.find((x) => x.id === id);
        if (!tf) return null;
        return (
          <button key={id} className={`hb tf ${chart.timeframe === id ? 'on' : ''}`} onClick={() => void term?.setTimeframe(id)} title={tf.label}>
            {tf.short ?? tf.label}
          </button>
        );
      })}
      <Popover
        button={(open, toggle) => (
          <button className={`hb icon narrow ${open ? 'open' : ''}`} onClick={toggle} title={t('toolbar.timeframes')} disabled={!term}>
            <ChevronDown size={14} />
          </button>
        )}
      >
        {(close) => (
          <div className="tf-menu">
            {allTimeframes.map((tf) => (
              <div key={tf.id} className={`menu-item tf-row ${chart.timeframe === tf.id ? 'selected' : ''}`}>
                <button
                  className="tf-name"
                  onClick={() => {
                    void term?.setTimeframe(tf.id);
                    close();
                  }}
                >
                  {tf.label}
                </button>
                <button className={`tf-star ${favorites.includes(tf.id) ? 'on' : ''}`} onClick={() => toggleFavorite(tf.id)} aria-label={t('toolbar.favorite')}>
                  <Star size={14} />
                </button>
              </div>
            ))}
          </div>
        )}
      </Popover>
      <span className="hb-sep" />

      <Popover
        button={(open, toggle) => (
          <button className={`hb icon ${open ? 'open' : ''}`} onClick={toggle} disabled={!term} title={t('toolbar.chartType')}>
            <Svg_Icon name={typeIcon(chart.chartType)} size={24} />
          </button>
        )}
      >
        {(close) => (
          <div className="type-menu">
            {CHART_TYPES.map((ct) => (
              <button
                key={ct.id}
                className={`menu-item ${chart.chartType === ct.id ? 'selected' : ''}`}
                onClick={() => {
                  term?.setChartType(ct.id);
                  close();
                }}
              >
                <Svg_Icon name={ct.id} size={22} />
                {t(`chartTypes.${ct.id}`, { defaultValue: ct.label })}
              </button>
            ))}
          </div>
        )}
      </Popover>
      <button className="hb labeled" onClick={() => term?.openIndicators()} disabled={!term} title={t('toolbar.indicators')}>
        <Svg_Icon name="indicators" size={22} />
        <span>{t('toolbar.indicators')}</span>
      </button>
      <Popover
        button={(open, toggle) => (
          <button className={`hb icon ${open ? 'open' : ''}`} onClick={toggle} disabled={!term} title={t('toolbar.favoriteIndicators')}>
            <Star size={16} />
          </button>
        )}
      >
        {(close) => (
          <div className="type-menu">
            {chart.favoriteIndicators.length === 0 && <p className="menu-empty">{t('toolbar.noFavoriteIndicators')}</p>}
            {chart.favoriteIndicators.map((f) => (
              <button
                key={f.id}
                className="menu-item"
                onClick={() => {
                  term?.addIndicatorById(f.id);
                  close();
                }}
              >
                <Svg_Icon name={f.id.startsWith('tool:') ? f.id.slice(5) : 'indicators'} size={22} />
                {f.name}
              </button>
            ))}
          </div>
        )}
      </Popover>
      <button className="hb labeled" onClick={onAlert} disabled={!chart.symbol} title={`${t('toolbar.alert')} (Alt+A)`}>
        <Svg_Icon name="alert" size={22} />
        <span>{t('toolbar.alert')}</span>
      </button>
      <button
        className={`hb labeled ${chart.replay ? 'on' : ''}`}
        onClick={() => (chart.replay ? term?.exitReplay() : term?.startReplay())}
        disabled={!term}
        title={t('toolbar.replay')}
      >
        <Svg_Icon name="replay" size={22} />
        <span>{t('toolbar.replay')}</span>
      </button>
      <span className="hb-sep" />
      <Layout_Picker value={ws.tab.layout} onChange={ws.setLayout} />
      {multi && (
        <>
          <button
            className={`hb icon ${ws.tab.sync.symbol ? 'on' : ''}`}
            onClick={() => ws.setSync({ symbol: !ws.tab.sync.symbol })}
            title={t('layout.syncSymbol')}
            aria-pressed={ws.tab.sync.symbol}
          >
            <Link2 size={17} />
          </button>
          <button
            className={`hb icon ${ws.tab.sync.timeframe ? 'on' : ''}`}
            onClick={() => ws.setSync({ timeframe: !ws.tab.sync.timeframe })}
            title={t('layout.syncTimeframe')}
            aria-pressed={ws.tab.sync.timeframe}
          >
            <Clock size={17} />
          </button>
          <button className={`hb icon ${charts.maximized ? 'on' : ''}`} onClick={charts.toggleMaximize} title={`${t('layout.maximize')} (Alt+Enter)`}>
            {charts.maximized ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </>
      )}
      <button className="hb icon" onClick={() => term?.undo()} disabled={!chart.canUndo} title={`${t('toolbar.undo')} (Ctrl+Z)`}>
        <Svg_Icon name="undo" size={22} />
      </button>
      <button className="hb icon" onClick={() => term?.redo()} disabled={!chart.canRedo} title={`${t('toolbar.redo')} (Ctrl+Y)`}>
        <Svg_Icon name="redo" size={22} />
      </button>

      <span className="hb-fill" />

      {update?.status === 'ready' && (
        <button className="hb update-ready" onClick={() => void window.candledesk.updates.install()}>
          {t('toolbar.updateReady', { version: update.version })}
        </button>
      )}

      <Popover
        align="right"
        button={(open, toggle) => (
          <button className={`hb icon ${open ? 'open' : ''}`} onClick={toggle} disabled={!term} title={t('toolbar.screenshot')}>
            <Svg_Icon name="camera" size={22} />
          </button>
        )}
      >
        {(close) => (
          <div>
            <button className="menu-item" onClick={() => (term?.screenshot('download'), close())}>
              <Svg_Icon name="download" size={20} />
              {t('toolbar.saveImage')}
            </button>
            <button className="menu-item" onClick={() => (term?.screenshot('copy'), close())}>
              <Svg_Icon name="copy" size={20} />
              {t('toolbar.copyImage')}
            </button>
            <div className="menu-sep" />
            <button
              className="menu-item"
              onClick={() => {
                const csv = term?.exportCsv();
                if (csv) {
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
                  a.download = `${(chart.symbol ?? 'chart').replace(/[^\w.-]+/g, '_')}_${chart.timeframe ?? ''}.csv`;
                  a.click();
                  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                }
                close();
              }}
            >
              <Svg_Icon name="download" size={20} />
              {t('toolbar.exportCsv')}
            </button>
          </div>
        )}
      </Popover>
      <button className="hb icon" onClick={() => term?.toggleFullscreen(document.documentElement)} disabled={!term} title={t('toolbar.fullscreen')}>
        <Svg_Icon name="fullscreen" size={22} />
      </button>
      <button
        className={`hb icon ${tools.sidebar.open ? 'on' : ''}`}
        onClick={() => tools.setSidebar({ open: !tools.sidebar.open })}
        title={`${t('toolbar.sidebar')} (Alt+W)`}
      >
        <PanelRight size={18} />
      </button>
      <button className="hb icon" onClick={onSettings} title={t('settings.title')}>
        <Settings size={18} />
      </button>
      <span className={`hb-live ${status}`} title={statusText}>
        <span className="dot" />
        {status === 'online' ? t('toolbar.server') : status === 'local' ? t('toolbar.live') : t('toolbar.offline')}
      </span>
    </div>
  );
};

export default Header_Toolbar;
