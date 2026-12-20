import { Chart, CursorMode } from '../core/chart';
import { Theme, resolveTheme } from '../core/theme';
import type { HistorySource } from '../core/history';
import type { TradeColors, TradeDisplay } from '../core/trades';
import { TIMEZONES, TimeZone, TimeZoneId, checkTimeZone, zonedTime } from '../core/timezone';
import { Bar, ChartType, Quote, SymbolInfo, TIMEFRAMES, Timeframe, parseTimeframe } from '../core/types';
import { Emitter, formatNumber, formatPrice, formatVolume, pad2, storageGet, storageSet, uid } from '../core/utils';
import type { Datafeed } from '../datafeed';
import type { Drawing, LineDash } from '../drawings/base';
import { MagnetMode, localDrawingStorage } from '../drawings/manager';
import { TOOL_GROUPS, ToolGroup, toolById } from '../drawings/registry';
import { INDICATORS, Indicator, Params, Visibility, checkIndicatorParams, createIndicator } from '../indicators/indicators';
import { INDICATOR_CATEGORY_LABELS, indicatorCategory } from '../indicators/categories';
import { AlertLayer, ChartAlert } from '../overlays/alerts';
import { colorPicker } from './color-picker';
import { DERIVED_LABELS, alertDialog, derivedSettingsDialog, goToDateDialog } from './dialogs-extra';
import { objectTree } from './object-tree';
import { chartToCsv } from '../core/csv';
import { DerivedSettings, isDerivedType } from '../core/transforms';
import { Replay } from './replay';
import { Compare } from './compare';
import { drawingSettings, editText, indicatorSettings, indicatorsDialog, symbolSearch } from './dialogs';
import { MenuItem, closePopover, h, menu, setPortalTheme, showPopover, tooltip } from './dom';
import { icon } from './icons';
import { Legend } from './legend';
import { TradeList, TradeListOptions } from './trade-list';

interface SavedState {
  symbol: string;
  tf: string;
  chartType: ChartType;
  indicators: { type: string; params: Params; visible: boolean; visibility?: Visibility }[];
  magnet: MagnetMode;
  stay: boolean;
  favorites: string[];
  groupTools: Record<string, string>;
  toolbarPos: { x: number; y: number } | null;
  showWatchlist: boolean;
  timezone?: TimeZoneId;
  /** Símbolos comparados (CandleDesk). */
  compare?: string[];
  /** Definições de Renko, Line Break, Kagi e Ponto e Figura (CandleDesk). */
  derived?: Partial<DerivedSettings>;
  /** Ferramentas de desenho favoritas (CandleDesk). */
  favoriteTools?: string[];
}

const DEFAULT_STATE: SavedState = {
  symbol: '',
  tf: '5',
  chartType: 'candles',
  indicators: [{ type: 'sma', params: { length: 50, color: '#2962ff' }, visible: true }],
  magnet: 'off',
  stay: false,
  favorites: ['1', '5', '15', '60', '240', '1D', '1W'],
  groupTools: {},
  toolbarPos: null,
  showWatchlist: true,
};

/** Tipos de gráfico com nome (o ícone é `icon(id)`). */
export const CHART_TYPES: { id: ChartType; label: string }[] = [
  { id: 'bars', label: 'Barras' },
  { id: 'candles', label: 'Velas' },
  { id: 'hollow', label: 'Velas ocas' },
  { id: 'heikin', label: 'Heikin Ashi' },
  { id: 'line', label: 'Linha' },
  { id: 'step', label: 'Linha em degraus' },
  { id: 'area', label: 'Área' },
  { id: 'baseline', label: 'Linha de base' },
  { id: 'renko', label: 'Renko' },
  { id: 'linebreak', label: 'Line Break' },
  { id: 'kagi', label: 'Kagi' },
  { id: 'pnf', label: 'Ponto e Figura' },
];

/** Botões de período da barra de baixo (`terminal.setRange(id)`). */
export interface RangeDef {
  id: string;
  label: string;
  /** Intervalo usado. */
  tf: string;
  bars: number | 'ytd' | 'all';
  tip: string;
}

export const RANGES: RangeDef[] = [
  { id: '1D', label: '1D', tf: '1', bars: 1440, tip: '1 dia em intervalos de 1 minuto' },
  { id: '5D', label: '5D', tf: '5', bars: 1440, tip: '5 dias em intervalos de 5 minutos' },
  { id: '1M', label: '1M', tf: '30', bars: 1440, tip: '1 mês em intervalos de 30 minutos' },
  { id: '3M', label: '3M', tf: '60', bars: 2160, tip: '3 meses em intervalos de 1 hora' },
  { id: 'YTD', label: 'YTD', tf: '1D', bars: 'ytd', tip: 'Desde o início do ano' },
  { id: 'ALL', label: 'Tudo', tf: '1D', bars: 'all', tip: 'Todo o histórico' },
];

/** Estado das ferramentas e escalas (para barras de ferramentas da aplicação). */
export interface TerminalToolState {
  tool: string | null;
  cursorMode: CursorMode;
  magnet: MagnetMode;
  stayInDrawingMode: boolean;
  drawingsLocked: boolean;
  drawingsHidden: boolean;
  logScale: boolean;
  percentScale: boolean;
  autoScale: boolean;
  chartType: ChartType;
}

export const CURSORS: { id: CursorMode; label: string; icon: string }[] = [
  { id: 'cross', label: 'Cruz', icon: 'cross' },
  { id: 'dot', label: 'Ponto', icon: 'dot' },
  { id: 'arrow', label: 'Seta', icon: 'arrowCursor' },
  { id: 'eraser', label: 'Borracha', icon: 'eraser' },
];

/**
 * An indicator used by a simulation, with its settings (`terminal.setSimulationIndicators`).
 *
 * ```ts
 * { id: 'rsi-entrada', type: 'rsi', label: 'RSI de entrada', params: { length: 14, upper: 70, lower: 30 } }
 * ```
 */
export interface SimulationIndicator {
  /** Stable key, unique in the list (e.g. 'rsi-entrada'): calling again with the same ids keeps what is on the chart. */
  id: string;
  /** 'sma', 'ema' or 'rsi' (see `INDICATORS`). */
  type: string;
  /** The settings, with the same keys as `createIndicator` (what is missing takes the default). */
  params?: Params;
  /** Name in the dialog. Default: the indicator's name. */
  label?: string;
  /** On the chart from the start. Default true. */
  visible?: boolean;
}

export interface TerminalOptions {
  /** Data source (history + realtime). Required. */
  datafeed: Datafeed;
  /** Initial symbol. Defaults to the last used one, or the first symbol of the datafeed. */
  symbol?: string;
  /** Initial timeframe id ("1", "5", "60", "1D"…). Default "5". */
  timeframe?: string;
  /**
   * Timeframes offered in the UI: `Timeframe` objects or strings ("1", "5", "15m", "1h", "4h", "1D", "1W").
   * A symbol's own `timeframes` (from `getSymbols`) take precedence. Default: TIMEFRAMES.
   */
  timeframes?: (Timeframe | string)[];
  /** Open the first symbol at this instant (unix seconds or ms) instead of the latest bars. */
  initialTime?: number;
  /** Bars asked per `getBars` request (datafeeds that serve blocks). Default 1000. */
  countBack?: number;
  /**
   * Time zone of the time axis, the crosshair and the clock: 'local' (the browser's, default), 'UTC', an IANA
   * name ('Europe/Lisbon', 'America/New_York'…) or 'exchange' (`SymbolInfo.timezone`). The clock in the bottom
   * bar opens a menu to change it (remembered with `storageKey`).
   */
  timezone?: TimeZoneId;
  /** Time zones in the clock menu. Default: TIMEZONES. */
  timezones?: { id: TimeZoneId; label: string }[];
  /** Spinner over the chart while the first bars of a symbol/timeframe load. Default true. */
  loadingIndicator?: boolean;
  /** Show the right panel (watchlist + symbol details). `string[]` limits the watchlist symbols. Default true. */
  watchlist?: boolean | string[];
  /** Show the top bar (symbol search, timeframes, chart type, indicators). Default true. */
  topbar?: boolean;
  /** Show the left drawing toolbar. Default true. */
  leftToolbar?: boolean;
  /** Show the bottom bar (ranges, clock, %/log/auto). Default true. */
  bottomBar?: boolean;
  /** Text shown at the right of the top bar. Default none. */
  brand?: string | null;
  /** Prefix for localStorage (UI state + drawings). `null` disables persistence. Default "openchartscandle". */
  storageKey?: string | null;
  /**
   * Prefix for what is shared by every chart (the favourite indicators). Default: `storageKey`. With several
   * charts on one page, give them all the same one.
   */
  sharedStorageKey?: string | null;
  /** Indicators added when there is no saved state. Default: SMA 50. */
  indicators?: { type: string; params?: Params }[];
  /**
   * Indicators of a simulation / strategy, with the settings it used. They show in the "Indicadores" dialog
   * under "Da simulação", each with a checkbox to show or hide it, and are not saved with the user's own.
   * Same as calling `setSimulationIndicators` after creating the terminal.
   */
  simulationIndicators?: SimulationIndicator[];
  /** Heading of that section of the dialog. Default "Da simulação". */
  simulationTitle?: string;
  /** Initial chart type when there is no saved state. */
  chartType?: ChartType;

  // ----- top bar items -----
  /** Symbol search button. Default true. */
  symbolSearch?: boolean;
  /**
   * Pesquisa de símbolo da app (CandleDesk). Se existir, o terminal chama-a em vez de abrir o
   * seu diálogo: ao escrever no gráfico, no botão do símbolo e em Comparar. A app abre a dela e
   * chama depois setSymbol ou addCompare.
   */
  onSymbolSearch?: (request: { query: string; purpose: 'symbol' | 'compare'; exclude: string[] }) => void;
  /**
   * Timeframe buttons + menu. `true` = all `timeframes`; `string[]` = only these ids (e.g. ['1','5','60','1D']); `false` hides.
   * Without the top bar (`minimal`) it is a small selector at the top right of the chart. Default true.
   */
  timeframeSelector?: boolean | string[];
  /** Chart type menu. `true` = all; `ChartType[]` = only these; `false` hides. Default true. */
  chartTypes?: boolean | ChartType[];
  /** "Indicadores" button. `true` = all built-in; `string[]` = only these types; `false` hides. Default true. */
  indicatorPicker?: boolean | string[];
  /** Undo / redo buttons. Default true. */
  undoRedo?: boolean;
  /** Screenshot button. Default true. */
  screenshot?: boolean;
  /** Fullscreen button. Default true. */
  fullscreen?: boolean;

  // ----- chart area -----
  /** Drawing tools in the left toolbar. `true` = all; `string[]` = only these tool ids. Default true. */
  drawingTools?: boolean | string[];
  /** Legend with OHLC and indicator values. Default true. */
  legend?: boolean;
  /** Range buttons (1D, 5D, 1M…) in the bottom bar. Default true. */
  rangeButtons?: boolean;

  // ----- look -----
  /** Colors of the chart AND the interface (background, grid, candles, borders, text…). */
  theme?: Partial<Theme>;
  /** Only the chart: turns off top bar, toolbars, bottom bar, watchlist and legend (each can be re-enabled). */
  minimal?: boolean;
  /** Smaller bars and buttons, for cards and small containers. */
  compact?: boolean;
  /** CSS border around the whole terminal, e.g. '1px solid #2a2e39'. */
  border?: string;
  /** Corner radius in px. */
  radius?: number;
  /** Price scale on the right. Default true. */
  priceAxis?: boolean;
  /** Time scale at the bottom. Default true. */
  timeAxis?: boolean;
  /** Crosshair. Default true. */
  crosshair?: boolean;
  /** Dotted line + label at the last price. Default true. */
  lastPriceLine?: boolean;
  /** Colors of trade entries/exits (`chart.setTrades`). */
  tradeColors?: Partial<TradeColors>;
  /** What is drawn for each trade: entries, exits and the line between them. Default all on. */
  tradeDisplay?: Partial<TradeDisplay>;
  /**
   * Panel under the chart with the list of trades, the Ambas / Entradas / Saídas buttons, the "Linha"
   * switch and a field to jump to a trade by id. `true` or options. Default false.
   */
  tradeList?: boolean | TradeListOptions;
  /** Height of the trade list panel in px. Default 200. */
  tradeListHeight?: number;
  /** Zoom/scroll with the mouse wheel. Set false inside scrollable pages. Default true. */
  mouseWheel?: boolean;
  /** Enable global keyboard shortcuts (Alt+T, Del, Ctrl+Z…). Default true. */
  keyboard?: boolean;

  // ----- CandleDesk -----
  /**
   * Alertas de preço no gráfico: linhas, botão "+" no eixo de preços, menu de contexto, Alt+A e botão "Alerta".
   * O terminal só mostra e edita; quem avalia é a aplicação (`alertRequested`, `alertChanged`, `alertRemoved`).
   * Default true.
   */
  alerts?: boolean;
  /** Botão "Replay" (Bar Replay com negociação simulada). Default true. */
  replay?: boolean;
  /**
   * Botão "Comparar": junta outros símbolos ao gráfico, normalizados em % desde a primeira barra visível
   * (a escala passa a percentagem enquanto houver comparações). Guardados no estado. Default true.
   */
  compare?: boolean;
  /** Definições iniciais de Renko / Line Break / Kagi / Ponto e Figura (as guardadas pelo utilizador ganham). */
  derivedSettings?: Partial<DerivedSettings>;
  /**
   * Escrever um intervalo no gráfico ativo ("3", "15", "3h", "2D", "1W"…) aceita também intervalos fora da
   * lista (pedidos ao datafeed como os outros), como no TradingView. `false`: só os da lista. Default true.
   */
  customTimeframes?: boolean;
  /** Árvore de objetos (Alt+O e botão na barra de cima). Default true. */
  objectTree?: boolean;
  /** "Ir para data" (Alt+G e menu da barra de cima). Default true. */
  goToDate?: boolean;
  /** "Exportar dados do gráfico (CSV)" no menu da barra de cima. Default true. */
  exportCsv?: boolean;
}

/** Terminais vivos e o último em que o utilizador mexeu: com vários, só esse responde ao teclado. */
const liveTerminals = new Set<Terminal>();
let activeTerminal: Terminal | null = null;

type Optional = 'derivedSettings' | 'timezone' | 'symbol' | 'chartType' | 'theme' | 'border' | 'radius' | 'tradeColors' | 'tradeDisplay' | 'tradeList' | 'tradeListHeight' | 'initialTime' | 'simulationIndicators' | 'simulationTitle' | 'onSymbolSearch' | 'sharedStorageKey';
type ResolvedOptions = Required<Omit<TerminalOptions, Optional>> & Pick<TerminalOptions, Optional>;

export class Terminal {
  readonly chart: Chart;
  readonly root: HTMLElement;
  /** The trade list panel (option `tradeList`), or null. */
  tradeList: TradeList | null = null;
  /** Resolves when the first symbol finished loading. */
  readonly ready: Promise<void>;
  /** The timeframe changed (selector, `setTimeframe`, or a symbol without the previous one). */
  readonly timeframeChanged = new Emitter<Timeframe>();
  /** Another symbol is shown. */
  readonly symbolChanged = new Emitter<SymbolInfo>();
  /** `getBars` requests in progress (true) or all finished (false). */
  readonly loadingChanged = new Emitter<boolean>();
  /** A `getBars` request failed. The library shows no message: show it in your app (and maybe `reload()`). */
  readonly error = new Emitter<unknown>();
  /** The time zone of the axis changed (clock menu or `setTimezone`). */
  readonly timezoneChanged = new Emitter<TimeZoneId>();
  /**
   * O utilizador pediu um alerta (botão "+", menu de contexto, Alt+A, botão "Alerta"). Sem ninguém a ouvir,
   * o terminal cria-o ele mesmo (condição "Cruzamento") e emite `alertChanged`.
   */
  readonly alertRequested = new Emitter<{ symbol: string; price: number }>();
  /** Um alerta mudou no gráfico (arrastado, editado, ativado/desativado) ou foi criado sem `alertRequested`. */
  readonly alertChanged = new Emitter<ChartAlert>();
  /** O utilizador removeu um alerta (× da etiqueta, árvore de objetos, diálogo). */
  readonly alertRemoved = new Emitter<ChartAlert>();
  private alertLayer!: AlertLayer;
  /** O Bar Replay começou (`active`), avançou (`time` = última barra mostrada) ou acabou. */
  readonly replayChanged = new Emitter<{ active: boolean; time: number | null }>();
  private replay!: Replay;
  /** O tipo de gráfico mudou. */
  readonly chartTypeChanged = new Emitter<ChartType>();
  /** A ferramenta de desenho (null = cursor) ou o modo do cursor mudou. */
  readonly toolChanged = new Emitter<{ tool: string | null; cursorMode: CursorMode }>();
  /** Desfazer / refazer ficou (in)disponível. */
  readonly undoChanged = new Emitter<{ canUndo: boolean; canRedo: boolean }>();
  /** Íman, bloquear/ocultar desenhos, manter desenho, escalas log/%/auto, tipo de gráfico, cursor. */
  readonly stateChanged = new Emitter<TerminalToolState>();
  /** Favoritos (intervalos ou ferramentas) mudaram. */
  readonly favoritesChanged = new Emitter<{ timeframes: string[]; tools: string[]; indicators: string[] }>();
  private lastToolState = '';
  private compare!: Compare;
  /** Escala em % antes da primeira comparação (repõe-se quando sai a última). */
  private percentBeforeCompare: boolean | null = null;
  private state: SavedState;
  private opts: ResolvedOptions;
  private datafeed: Datafeed;
  private symbols: SymbolInfo[] = [];
  private quotes = new Map<string, Quote>();
  private timeframes: Timeframe[];
  private tf: Timeframe;
  private els: Record<string, HTMLElement> = {};
  private watchRows = new Map<string, { row: HTMLElement; last: HTMLElement; chg: HTMLElement; pct: HTMLElement; prev: number }>();
  private floating!: HTMLElement;
  private legend: Legend | null = null;
  private loading!: HTMLElement;
  private tfTyping = '';
  private tfTypingEl: HTMLElement | null = null;
  private tfTypingTimer = 0;
  private pendingBars: Bar[] = [];
  private barsRaf = 0;
  /** Id do intervalo escrito à mão (fora da lista) em uso, ou null. */
  private customTf: string | null = null;
  private loadToken = 0;
  private firstLoad = true;
  private unsubBars: (() => void) | null = null;
  private unsubQuotes: (() => void) | null = null;
  private timers: number[] = [];
  private keyHandler = (e: KeyboardEvent): void => this.onKey(e);
  private toolGroups: ToolGroup[] = [];

  constructor(container: HTMLElement, options: TerminalOptions) {
    this.opts = {
      timeframe: '5',
      timeframes: TIMEFRAMES,
      watchlist: true,
      topbar: true,
      leftToolbar: true,
      bottomBar: true,
      brand: null,
      storageKey: 'openchartscandle',
      indicators: [{ type: 'sma', params: { length: 50, color: '#2962ff' } }],
      keyboard: true,
      symbolSearch: true,
      timeframeSelector: true,
      chartTypes: true,
      indicatorPicker: true,
      undoRedo: true,
      screenshot: true,
      fullscreen: true,
      drawingTools: true,
      legend: true,
      rangeButtons: true,
      minimal: false,
      compact: false,
      priceAxis: true,
      timeAxis: true,
      crosshair: true,
      lastPriceLine: true,
      mouseWheel: true,
      countBack: 1000,
      loadingIndicator: true,
      timezones: TIMEZONES,
      alerts: true,
      replay: true,
      compare: true,
      customTimeframes: true,
      objectTree: true,
      goToDate: true,
      exportCsv: true,
      // "minimal" switches the surrounding UI off; explicit options still win
      ...(options.minimal ? { topbar: false, leftToolbar: false, bottomBar: false, watchlist: false, legend: false } : {}),
      ...options,
    };
    this.datafeed = options.datafeed;
    this.timeframes = this.opts.timeframes.map((t) => (typeof t === 'string' ? parseTimeframe(t) : t)).filter((t): t is Timeframe => !!t);
    if (!this.timeframes.length) this.timeframes = TIMEFRAMES;
    const saved = this.opts.storageKey ? storageGet<Partial<SavedState> | null>(`${this.opts.storageKey}.state`, null) : null;
    this.state = {
      ...DEFAULT_STATE,
      tf: this.opts.timeframe,
      chartType: this.opts.chartType ?? DEFAULT_STATE.chartType,
      indicators: this.opts.indicators.map((i) => ({ type: i.type, params: i.params ?? {}, visible: true })),
      ...(saved ?? {}),
    };
    if (options.symbol) this.state.symbol = options.symbol;
    if (!this.state.timezone || !this.validZone(this.state.timezone)) this.state.timezone = this.opts.timezone ?? 'local';
    const selectable = this.selectableTimeframes();
    const custom = this.opts.customTimeframes && this.state.tf ? parseTimeframe(this.state.tf) : null;
    if (custom && !selectable.some((t) => t.id === custom.id)) this.customTf = custom.id;
    this.tf = selectable.find((t) => t.id === this.state.tf) ?? custom ?? selectable.find((t) => t.id === this.opts.timeframe) ?? selectable[0] ?? this.timeframes[0];
    this.root = container;
    this.chart = this.build();
    this.ready = this.start();
  }

  private save(): void {
    // the simulation's indicators come from code, not from the saved state
    this.state.indicators = this.chart.indicators.filter((i) => !i.origin).map((i) => i.toJSON());
    if (this.opts.storageKey) storageSet(`${this.opts.storageKey}.state`, this.state);
  }

  /** Remove the terminal, its listeners and subscriptions. */
  destroy(): void {
    this.replay?.pause();
    this.compare?.destroy();
    cancelAnimationFrame(this.barsRaf);
    this.unsubBars?.();
    this.unsubQuotes?.();
    this.timers.forEach((t) => clearInterval(t));
    document.removeEventListener('keydown', this.keyHandler);
    liveTerminals.delete(this);
    if (activeTerminal === this) activeTerminal = null;
    this.cancelTfTyping();
    closePopover();
    this.tradeList?.destroy();
    this.chart.destroy();
    this.root.innerHTML = '';
    this.root.classList.remove('tc-terminal');
  }

  // ======================= layout =======================

  private build(): Chart {
    const o = this.opts;
    this.root.classList.add('tc-terminal');
    this.root.classList.toggle('tc-compact', o.compact);
    this.root.classList.toggle('tc-minimal', o.minimal);
    if (o.border) this.root.style.border = o.border;
    if (o.radius !== undefined) this.root.style.borderRadius = `${o.radius}px`;
    this.applyCssTheme(resolveTheme(o.theme));
    this.root.addEventListener('pointerdown', () => { setPortalTheme(this.cssVars); activeTerminal = this; }, true);
    this.root.addEventListener('focusin', () => { setPortalTheme(this.cssVars); activeTerminal = this; });
    this.root.addEventListener('pointerenter', () => { if (!activeTerminal || !liveTerminals.has(activeTerminal)) activeTerminal = this; });
    if (o.keyboard) liveTerminals.add(this);
    const chartHost = h('div', { class: 'tc-chart-host' });
    const chartWrap = h('div', { class: 'tc-chart-wrap' }, chartHost);
    this.els.chartWrap = chartWrap;
    const center = h('div', { class: 'tc-center-col' }, chartWrap, o.bottomBar ? this.buildBottomBar() : null);
    const workspace = h(
      'div',
      { class: 'tc-workspace' },
      o.leftToolbar ? this.buildLeftToolbar() : null,
      center,
      o.watchlist !== false ? this.buildRightPanel() : null,
    );
    if (o.topbar) this.root.append(this.buildTopbar());
    this.root.append(workspace);

    const chart = new Chart(chartHost, {
      drawingStorage: o.storageKey ? localDrawingStorage(o.storageKey) : null,
      chartType: this.state.chartType,
      theme: o.theme,
      priceAxis: o.priceAxis,
      timeAxis: o.timeAxis,
      crosshair: o.crosshair,
      lastPriceLine: o.lastPriceLine,
      tradeColors: o.tradeColors,
      tradeDisplay: o.tradeDisplay,
      mouseWheel: o.mouseWheel,
      timezone: this.validZone(this.state.timezone!) ? this.state.timezone : 'local',
    });
    (this as { chart: Chart }).chart = chart;
    if (o.derivedSettings) chart.setDerivedSettings(o.derivedSettings);
    if (this.state.derived) chart.setDerivedSettings(this.state.derived);
    chart.timezoneChanged.on((tz) => {
      this.state.timezone = tz;
      this.save();
      if (this.els.clock) this.updateClock();
      this.timezoneChanged.emit(tz);
    });
    if (o.tradeList) {
      const panel = h('div', { class: 'tc-trades-panel' });
      if (o.tradeListHeight) panel.style.setProperty('--tc-trades-h', `${o.tradeListHeight}px`);
      center.insertBefore(panel, chartWrap.nextSibling);
      this.tradeList = new TradeList(panel, chart, o.tradeList === true ? {} : o.tradeList);
    }
    chart.drawings.magnet = this.state.magnet;
    chart.drawings.stayInDrawMode = this.state.stay;
    this.alertLayer = new AlertLayer(chart, {
      onChange: (a) => this.alertChanged.emit({ ...a }),
      onRemove: (a) => this.userRemoveAlert(a),
      onEdit: (a) => this.editAlert(a),
    });
    this.alertLayer.enabled = o.alerts;
    chart.addOverlay(this.alertLayer);
    chart.axisPlus = o.alerts;
    chart.axisPlusClick.on((e) => this.showPlusMenu(e.price, e.clientX, e.clientY));
    this.compare = new Compare({
      chart,
      datafeed: this.datafeed,
      timeframe: () => this.tf,
      countBack: () => this.opts.countBack,
      changed: (list) => this.onCompareChanged(list),
      error: (err) => this.emitError(err),
    });
    chart.addOverlay(this.compare);
    this.replay = new Replay({
      chart,
      wrap: chartWrap,
      fetchAfter: (after, count) => this.fetchAfter(after, count),
      exit: () => void this.load(this.chart.symbol),
      changed: (active, time) => {
        this.els.replay?.classList.toggle('is-active', active);
        this.root.classList.toggle('tc-replaying', active);
        this.replayChanged.emit({ active, time });
      },
    });

    if (o.legend) {
      this.legend = new Legend(chartWrap, chart, {
        onSettings: (ind) => indicatorSettings(this.chart, ind, () => { this.legend?.rebuild(); this.save(); }),
        onRemove: (ind) => this.removeIndicator(ind),
        onToggle: (ind) => { ind.visible = !ind.visible; this.chart.updateIndicator(ind); this.save(); },
        onSymbolClick: () => (o.symbolSearch ? this.openSymbolSearch() : undefined),
        compareRows: (index) =>
          this.compare.series.map((x) => {
            const pct = this.compare.percentAt(x, index ?? this.chart.bars.length - 1);
            return { symbol: x.symbol, color: x.color, text: pct === null ? '' : `${pct >= 0 ? '+' : '−'}${Math.abs(pct).toFixed(2)}%` };
          }),
        onCompareRemove: (sym) => this.removeCompare(sym),
      });
    }
    this.loading = h('div', { class: 'tc-loading' }, h('div', { class: 'tc-loading__spinner' }));
    chartWrap.append(this.loading);
    if (!o.topbar && o.timeframeSelector !== false) {
      this.els.tfFloat = h('div', { class: 'tc-tf-float' });
      chartWrap.append(this.els.tfFloat);
    }

    this.floating = h('div', { class: 'tc-floating-toolbar' });
    chartWrap.append(this.floating);
    const rtBtn = h('button', { class: 'tc-realtime-btn', html: icon('doubleRight'), onclick: () => this.chart.scrollToRealtime() });
    tooltip(rtBtn, 'Rolar para a barra mais recente');
    chartWrap.append(rtBtn);
    this.els.realtime = rtBtn;

    this.chart.viewChanged.on(() => {
      rtBtn.classList.toggle('is-visible', this.chart.isScrolledBack());
      this.syncBottomToggles();
      this.els.tfFloat?.style.setProperty('right', `${this.chart.priceAxisW + 8}px`);
    });
    this.chart.loadingChanged.on((loading) => {
      this.loading.classList.toggle('is-visible', loading && this.opts.loadingIndicator && (this.chart.bars.length === 0 || this.chart.isHolding));
      this.loadingChanged.emit(loading);
    });
    this.chart.historyError.on((err) => this.emitError(err));
    this.chart.drawings.selection.on((d) => this.renderFloating(d));
    this.chart.drawings.changed.on(() => this.renderFloating(this.chart.drawings.selected));
    this.chart.drawings.toolChanged.on(() => {
      this.syncLeftToolbar();
      this.toolChanged.emit({ tool: this.chart.drawings.tool, cursorMode: this.chart.cursorMode });
      this.emitToolState();
    });
    this.chart.drawings.historyChanged.on(() => {
      this.syncUndo();
      this.undoChanged.emit({ canUndo: this.canUndo, canRedo: this.canRedo });
    });
    this.chart.viewChanged.on(() => this.emitToolState());
    this.chart.drawings.textEdit.on((d) => editText(this.chart, d));
    this.chart.drawingDblClick.on((d) => (d.type === 'text' ? editText(this.chart, d) : drawingSettings(this.chart, d)));
    this.chart.contextMenu.on((e) => this.showContextMenu(e.clientX, e.clientY, e.drawing, e.price ?? null));
    this.chart.dataUpdated.on(() => this.renderDetails());
    if (o.keyboard) document.addEventListener('keydown', this.keyHandler);
    return chart;
  }

  private async start(): Promise<void> {
    this.symbols = await this.datafeed.getSymbols();
    if (!this.symbols.length) throw new Error('openchartscandle: datafeed.getSymbols() returned no symbols');
    const initial = this.symbols.find((x) => x.symbol === this.state.symbol) ?? this.symbols[0];
    for (const ind of this.state.indicators) {
      const i = this.builtinAllowed(ind.type) ? createIndicator(ind.type, ind.params) : null;
      if (!i) continue; // e.g. a type that no longer exists in a saved state
      i.visible = ind.visible;
      i.visibility = ind.visibility ?? null;
      this.chart.addIndicator(i);
    }
    if (this.opts.simulationIndicators && !this.sim.length) this.setSimulationIndicators(this.opts.simulationIndicators);
    this.buildWatchlistRows();
    this.syncLeftToolbar();
    this.syncUndo();
    await this.load(initial);
    if (this.opts.compare) for (const sym of this.state.compare ?? []) if (this.symbols.some((x) => x.symbol === sym)) this.compare.add(sym);

    if (this.opts.watchlist !== false && this.datafeed.subscribeQuotes) {
      this.unsubQuotes = this.datafeed.subscribeQuotes(this.watchlistSymbols().map((x) => x.symbol), (q) => {
        this.quotes.set(q.symbol, q);
        this.updateWatchRow(q);
        if (q.symbol === this.chart.symbol.symbol) this.renderDetails();
      });
    }
    if (this.opts.bottomBar) {
      this.updateClock();
      this.timers.push(window.setInterval(() => this.updateClock(), 1000));
    }
  }

  private emitError(err: unknown): void {
    if (this.error.size) this.error.emit(err);
    else console.error('openchartscandle: failed to load bars', err);
  }

  /**
   * Load (or reload) a symbol with the current timeframe. `time` keeps that instant in the view
   * (timeframe change); otherwise the chart opens on the latest bars.
   */
  private async load(info: SymbolInfo, time?: number): Promise<void> {
    const token = ++this.loadToken;
    this.pendingBars = [];
    // replay em curso (mudança de intervalo): continua no mesmo instante
    const replayAt = this.replay?.state === 'on' ? this.replay.time : null;
    if (replayAt !== null) {
      this.replay.suspend();
      time = replayAt;
    }
    this.unsubBars?.();
    this.unsubBars = null;
    if (this.chart.symbol.symbol !== info.symbol) {
      this.chart.setSymbol(info);
      this.symbolChanged.emit(info);
    }
    this.fitTimeframe(info);
    this.syncTopbar();
    this.updateWatchActive();
    const sym = info.symbol;
    const tf = this.tf;
    if (this.firstLoad) {
      this.firstLoad = false;
      time ??= this.opts.initialTime;
    }
    // indicators with their own timeframe get their bars from the same datafeed
    this.chart.setTimeframeFeed({
      getBars: (t, req) => this.datafeed.getBars(sym, t, req),
      subscribeBars: (t, onBar) => this.datafeed.subscribeBars(sym, t, onBar),
    });
    // the request carries `to` / `countBack` / `signal`; an old-style datafeed ignores it and returns everything
    const source: HistorySource = (req) => this.datafeed.getBars(sym, tf, req);
    const ok = await this.chart.setDataSource(source, tf.seconds, { time, countBack: this.opts.countBack });
    if (token !== this.loadToken) return;
    if (ok) {
      this.unsubBars = this.datafeed.subscribeBars(
        sym,
        tf,
        (bar) => {
          if (token !== this.loadToken) return;
          if (this.replay.state === 'on') this.replay.onRealtime(bar);
          else this.queueBar(bar, token);
        },
        () => {
          if (token === this.loadToken && this.replay.state !== 'on') this.chart.resync();
        },
      );
    }
    if (ok && replayAt !== null && this.replay.state === 'on') this.replay.cutAtTime(replayAt);
    if (ok && this.compare.series.length) this.compare.reload();
    this.legend?.rebuild();
    this.renderDetails();
  }

  /**
   * Ticks em tempo real juntos por frame: só a última versão de cada barra é aplicada (indicadores,
   * legenda e painel recalculam uma vez por frame, mesmo com muitos ticks por segundo).
   */
  private queueBar(bar: Bar, token: number): void {
    const q = this.pendingBars;
    const last = q[q.length - 1];
    if (last && last.time === bar.time) q[q.length - 1] = bar;
    else q.push(bar);
    if (this.barsRaf) return;
    this.barsRaf = requestAnimationFrame(() => {
      this.barsRaf = 0;
      const list = this.pendingBars;
      this.pendingBars = [];
      if (token !== this.loadToken) return;
      for (const b of list) this.chart.update(b);
    });
  }

  /** Barras depois de `after` (o replay a avançar para lá do que está carregado). */
  private async fetchAfter(after: number, count: number): Promise<Bar[]> {
    const tf = this.tf;
    const ctrl = new AbortController();
    const r = await this.datafeed.getBars(this.chart.symbol.symbol, tf, { to: after + (count + 1) * tf.seconds, countBack: count, signal: ctrl.signal, firstRequest: false });
    const bars = Array.isArray(r) ? r : r.bars;
    return bars
      .map((b) => ({ ...b, time: b.time > 1e11 ? Math.floor(b.time / 1000) : b.time }))
      .filter((b) => b.time > after)
      .sort((a, b) => a.time - b.time)
      .slice(0, count);
  }

  /** Começa o Bar Replay: escolher a barra de corte no gráfico. */
  startReplay(): void {
    if (this.opts.replay) this.replay.select();
  }

  /** Sai do Bar Replay (com relatório se houve operações) e volta ao tempo real. */
  stopReplay(): void {
    this.replay.exit();
  }

  /** O mesmo que `stopReplay`. */
  exitReplay(): void {
    this.replay.exit();
  }

  /** O Bar Replay está ativo (a escolher o início ou a reproduzir). */
  get replayActive(): boolean {
    return this.replay.active;
  }

  // ---------- comparar ----------

  private onCompareChanged(list: boolean): void {
    if (!list) {
      this.legend?.update();
      return;
    }
    const n = this.compare.series.length;
    if (n && this.percentBeforeCompare === null) {
      this.percentBeforeCompare = this.chart.percentMode;
      this.chart.setPercent(true);
    } else if (!n && this.percentBeforeCompare !== null) {
      this.chart.setPercent(this.percentBeforeCompare);
      this.percentBeforeCompare = null;
    }
    this.state.compare = this.compare.symbols;
    this.save();
    this.legend?.rebuild();
  }

  /** Abre a pesquisa para juntar um símbolo à comparação. */
  openCompare(): void {
    const exclude = [this.chart.symbol.symbol, ...this.compare.symbols];
    if (this.opts.onSymbolSearch) return this.opts.onSymbolSearch({ query: '', purpose: 'compare', exclude });
    symbolSearch(this.symbols, (x) => this.addCompare(x.symbol), { title: 'Comparar símbolo', exclude: [this.chart.symbol.symbol, ...this.compare.symbols] });
  }

  /** Junta um símbolo do datafeed à comparação (linha em %). */
  addCompare(symbol: string): void {
    if (!this.symbols.some((x) => x.symbol === symbol)) throw new Error(`openchartscandle: unknown symbol "${symbol}"`);
    this.compare.add(symbol);
  }

  /** Tira um símbolo da comparação. */
  removeCompare(symbol: string): void {
    this.compare.remove(symbol);
  }

  /** Os símbolos comparados. */
  get compareSymbols(): string[] {
    return this.compare.symbols;
  }

  /** Load the current symbol and timeframe again (e.g. after an `error`), keeping the instant in view. */
  reload(): Promise<void> {
    return this.load(this.chart.symbol, this.keepTime());
  }

  /** Instant to keep when the bars are replaced: the center of the view, unless it is on the latest bars. */
  private keepTime(): number | undefined {
    return this.chart.bars.length && this.chart.isScrolledBack() ? this.chart.centerTime() : undefined;
  }

  /** The symbol's own timeframes may not include the current one: take the closest. */
  private fitTimeframe(info: SymbolInfo): void {
    const list = this.selectableTimeframes(info);
    if (!list.length || list.some((t) => t.id === this.tf.id)) return;
    // intervalo escrito à mão: fica, a não ser que o símbolo tenha a sua própria lista
    if (this.opts.customTimeframes && !info.timeframes?.length && this.customTf === this.tf.id) return;
    const s = this.tf.seconds;
    const best = list.reduce((a, b) => (Math.abs(b.seconds - s) < Math.abs(a.seconds - s) ? b : a));
    this.tf = best;
    this.state.tf = best.id;
    this.save();
    this.timeframeChanged.emit(best);
  }

  // ---------- indicators ----------

  private builtinAllowed(type: string): boolean {
    const p = this.opts.indicatorPicker;
    return !Array.isArray(p) || p.includes(type);
  }

  /** Ferramentas de desenho que o diálogo dos indicadores também mostra (como no TradingView). */
  private static readonly DIALOG_TOOLS = [
    { id: 'frvp', name: 'Fixed Range Volume Profile', description: 'Perfil de volume de intervalo fixo: marca o início e o fim no gráfico', category: 'profile' },
    { id: 'avwap', name: 'Anchored VWAP', description: 'VWAP ancorado: marca a vela de início no gráfico', category: 'volume' },
  ];

  /** Os indicadores (e ferramentas) que o diálogo oferece. */
  private indicatorChoices(): { id: string; name: string; description: string; category: string | null; icon?: string }[] {
    const inds = INDICATORS.filter((e) => this.builtinAllowed(e.type)).map((e) => ({ id: e.type, name: e.name, description: e.description, category: indicatorCategory(e.type) }));
    // também sem a barra de desenho do terminal (a app tem a sua): a ferramenta marca-se no gráfico
    const tools = Terminal.DIALOG_TOOLS.filter((t) => !!toolById(t.id)).map((t) => ({ ...t, id: `tool:${t.id}`, icon: t.id }));
    return [...inds, ...tools].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Junta um indicador (ou ativa a ferramenta, para a marcar no gráfico). `true` se foi uma ferramenta. */
  addIndicatorById(id: string): boolean {
    if (id.startsWith('tool:')) {
      this.chart.drawings.setTool(id.slice(5));
      return true;
    }
    const ind = createIndicator(id);
    if (ind) {
      this.chart.addIndicator(ind);
      this.save();
    }
    return false;
  }

  private get favoritesKey(): string | null {
    const prefix = this.opts.sharedStorageKey ?? this.opts.storageKey;
    return prefix ? `${prefix}.indicatorFavorites` : null;
  }

  private memoryFavorites: string[] = [];

  /** Indicadores favoritos (ids; as ferramentas vêm como `tool:frvp`), partilhados por todos os gráficos. */
  get favoriteIndicators(): string[] {
    const key = this.favoritesKey;
    const list = key ? storageGet<unknown>(key, []) : this.memoryFavorites;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  }

  setFavoriteIndicators(ids: string[]): void {
    const clean = [...new Set(ids)].filter((id) => (id.startsWith('tool:') ? !!toolById(id.slice(5)) : INDICATORS.some((e) => e.type === id)));
    const key = this.favoritesKey;
    if (key) storageSet(key, clean);
    else this.memoryFavorites = clean;
    // os outros gráficos da página partilham a lista: avisa-os também
    for (const t of liveTerminals) if (t === this || (key && t.favoritesKey === key)) t.emitFavorites();
  }

  /** Os indicadores favoritos com nome, para um menu (ex.: o botão ao lado de "Indicadores"). */
  favoriteIndicatorChoices(): { id: string; name: string; description: string }[] {
    const all = this.indicatorChoices();
    return this.favoriteIndicators.map((id) => all.find((c) => c.id === id)).filter((c): c is NonNullable<typeof c> => !!c);
  }

  private emitFavorites(): void {
    this.favoritesChanged.emit({ timeframes: this.favoriteTimeframes, tools: this.favoriteTools, indicators: this.favoriteIndicators });
  }

  /** Abre o diálogo dos indicadores. */
  openIndicators(): void {
    const sim = this.sim.length
      ? {
          title: this.opts.simulationTitle ?? 'Da simulação',
          items: () => this.sim.map((x) => ({ id: x.def.id, name: x.def.label ?? x.ind.name, description: x.ind.title(), on: this.chart.indicators.includes(x.ind) })),
          onToggle: (id: string, on: boolean) => this.showSimulationIndicator(id, on),
        }
      : undefined;
    indicatorsDialog({
      choices: this.indicatorChoices(),
      categories: INDICATOR_CATEGORY_LABELS,
      onPick: (c) => this.addIndicatorById(c.id),
      favorites: {
        get: () => this.favoriteIndicators,
        toggle: (id) => {
          const cur = this.favoriteIndicators;
          this.setFavoriteIndicators(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
        },
      },
      sim,
    });
  }

  // ---------- simulation indicators ----------

  private sim: { def: SimulationIndicator; ind: Indicator }[] = [];

  /**
   * The indicators of a simulation, with its settings. They replace the previous simulation's; an indicator
   * with the same `id`, type and params keeps its place, visibility and any change made in its settings.
   * Returns the problems found (unknown type or keys, wrong values), also written to the console: an
   * indicator with an unknown type is left out, wrong keys are ignored and the rest is used.
   */
  setSimulationIndicators(list: SimulationIndicator[]): string[] {
    const problems: string[] = [];
    const old = new Map(this.sim.map((x) => [x.def.id, x]));
    const next: { def: SimulationIndicator; ind: Indicator }[] = [];
    const seen = new Set<string>();
    list.forEach((def, n) => {
      const where = `simulationIndicators[${n}]${def?.id ? ` (${def.id})` : ''}`;
      if (!def || typeof def.id !== 'string' || !def.id) {
        problems.push(`${where}: falta o 'id' (um texto único)`);
        return;
      }
      if (seen.has(def.id)) {
        problems.push(`${where}: o id '${def.id}' está repetido`);
        return;
      }
      seen.add(def.id);
      const issues = checkIndicatorParams(def.type, def.params ?? {});
      problems.push(...issues.map((m) => `${where}: ${m}`));
      const prev = old.get(def.id);
      if (prev && prev.def.type === def.type && JSON.stringify(prev.def.params ?? {}) === JSON.stringify(def.params ?? {})) {
        old.delete(def.id);
        next.push({ def, ind: prev.ind });
        return;
      }
      // keys that are not right are left out, so they don't end up in the settings
      const params = Object.fromEntries(Object.entries(def.params ?? {}).filter(([k]) => !issues.some((m) => m.startsWith(`'${k}'`))));
      const ind = createIndicator(def.type, params);
      if (!ind) return;
      ind.origin = def.id;
      if (def.visible !== false) this.chart.addIndicator(ind);
      next.push({ def, ind });
    });
    for (const x of old.values()) if (this.chart.indicators.includes(x.ind)) this.chart.removeIndicator(x.ind);
    this.sim = next;
    this.legend?.rebuild();
    if (problems.length) console.warn('openchartscandle: simulationIndicators\n- ' + problems.join('\n- '));
    return problems;
  }

  /** The simulation's indicators, with their current settings and whether each is on the chart. */
  getSimulationIndicators(): { id: string; type: string; label: string; params: Params; shown: boolean }[] {
    return this.sim.map((x) => ({ id: x.def.id, type: x.def.type, label: x.def.label ?? x.ind.name, params: { ...x.ind.params }, shown: this.chart.indicators.includes(x.ind) }));
  }

  /** Put a simulation indicator on the chart or take it off (its settings are kept for when it comes back). */
  showSimulationIndicator(id: string, on: boolean): void {
    const x = this.sim.find((s) => s.def.id === id);
    if (!x) return;
    const shown = this.chart.indicators.includes(x.ind);
    if (on && !shown) this.chart.addIndicator(x.ind);
    else if (!on && shown) this.chart.removeIndicator(x.ind);
    this.legend?.rebuild();
  }

  private removeIndicator(ind: Indicator): void {
    this.chart.removeIndicator(ind);
    this.save();
  }

  /** Change colors of the chart and the interface at runtime. */
  applyTheme(patch: Partial<Theme>): void {
    this.chart.applyTheme(patch);
    this.applyCssTheme(this.chart.theme);
    this.tradeList?.applyTheme();
  }

  private cssVars = '';

  private applyCssTheme(t: Theme): void {
    const vars: Record<string, string> = {
      '--tc-bg': t.bg,
      '--tc-app-bg': t.appBg,
      '--tc-border': t.border,
      '--tc-text': t.text,
      '--tc-text-strong': t.textStrong,
      '--tc-muted': t.muted,
      '--tc-accent': t.accent,
      '--tc-up': t.up,
      '--tc-down': t.down,
    };
    this.cssVars = Object.entries(vars).map(([k, v]) => `${k}:${v};`).join('');
    for (const [k, v] of Object.entries(vars)) this.root.style.setProperty(k, v);
  }

  /** Abre a pesquisa de símbolo (com um texto inicial, opcional). */
  openSymbolSearch(query?: string): void {
    if (this.opts.onSymbolSearch) return this.opts.onSymbolSearch({ query: query ?? '', purpose: 'symbol', exclude: [] });
    symbolSearch(this.symbols, (x) => this.setSymbol(x.symbol), { query });
  }

  // ======================= topbar =======================

  private chartTypeList(): { id: ChartType; label: string }[] {
    const c = this.opts.chartTypes;
    return Array.isArray(c) ? CHART_TYPES.filter((t) => c.includes(t.id)) : CHART_TYPES;
  }

  private buildTopbar(): HTMLElement {
    const o = this.opts;
    const groups: (HTMLElement | null)[][] = [];
    const btn = (iconName: string, tip: string, onclick: () => void, hotkey?: string): HTMLElement => {
      const b = h('button', { class: 'tc-tb-btn tc-tb-btn--icon', html: icon(iconName), onclick });
      tooltip(b, tip, hotkey);
      return b;
    };

    if (o.symbolSearch) {
      const sym = h('button', { class: 'tc-tb-btn tc-tb-symbol', onclick: () => this.openSymbolSearch() }, h('span', { class: 'tc-tb-symbol__icon', html: icon('search') }), h('span', { class: 'tc-tb-symbol__name' }));
      this.els.symbol = sym;
      tooltip(sym, 'Pesquisa de símbolo');
      groups.push([sym]);
    }
    if (o.timeframeSelector !== false) {
      const tfs = h('div', { class: 'tc-tb-group tc-tb-tfs' });
      this.els.tfs = tfs;
      const tfMore = h('button', { class: 'tc-tb-btn tc-tb-btn--icon tc-tb-caret', html: icon('chevronDown') });
      tfMore.addEventListener('click', () => this.showTimeframeMenu(tfMore));
      tooltip(tfMore, 'Intervalo de tempo');
      groups.push([tfs, this.selectableTimeframes().length > 1 ? tfMore : null]);
    }
    if (o.chartTypes !== false && this.chartTypeList().length > 1) {
      const ctype = h('button', { class: 'tc-tb-btn tc-tb-btn--icon' });
      ctype.addEventListener('click', () => {
        const items: MenuItem[] = this.chartTypeList().map((t) => ({ label: t.label, icon: icon(t.id), active: this.chart.chartType === t.id, action: () => this.applyChartType(t.id) }));
        const cur = this.chart.chartType;
        if (isDerivedType(cur)) items.push({ separator: true, label: '' }, { label: `Definições de ${DERIVED_LABELS[cur]}…`, icon: icon('settings'), action: () => this.openDerivedSettings() });
        showPopover(menu(items), ctype);
      });
      tooltip(ctype, 'Tipo de gráfico');
      this.els.ctype = ctype;
      groups.push([ctype]);
    }
    if (o.indicatorPicker !== false) {
      const favs = h('button', { class: 'tc-tb-btn tc-tb-btn--icon', html: icon('star') });
      favs.addEventListener('click', () => {
        const list = this.favoriteIndicatorChoices();
        const items: MenuItem[] = list.length
          ? list.map((c) => ({ label: c.name, icon: icon(c.id.startsWith('tool:') ? c.id.slice(5) : 'indicators'), action: () => void this.addIndicatorById(c.id) }))
          : [{ label: 'Sem favoritos: marca-os com a estrela no diálogo', action: () => this.openIndicators() }];
        showPopover(menu(items), favs);
      });
      tooltip(favs, 'Indicadores favoritos');
      groups.push([h('button', { class: 'tc-tb-btn tc-tb-btn--text', onclick: () => this.openIndicators() }, h('span', { html: icon('indicators') }), h('span', {}, 'Indicadores')), favs]);
    }
    const extra: HTMLElement[] = [];
    if (o.compare) {
      const b = h('button', { class: 'tc-tb-btn tc-tb-btn--text', onclick: () => this.openCompare() }, h('span', { html: icon('compare') }), h('span', { class: 'tc-tb-label' }, 'Comparar'));
      tooltip(b, 'Comparar ou adicionar símbolo');
      extra.push(b);
    }
    if (o.alerts) {
      const b = h('button', { class: 'tc-tb-btn tc-tb-btn--text', onclick: () => { const p = this.alertPrice(); if (p !== null) this.requestAlert(p); } }, h('span', { html: icon('alert') }), h('span', { class: 'tc-tb-label' }, 'Alerta'));
      tooltip(b, 'Criar alerta', 'Alt + A');
      extra.push(b);
    }
    if (o.replay) {
      const b = h('button', { class: 'tc-tb-btn tc-tb-btn--text', onclick: () => (this.replay.active ? this.replay.exit() : this.replay.select()) }, h('span', { html: icon('replay') }), h('span', { class: 'tc-tb-label' }, 'Replay'));
      tooltip(b, 'Bar Replay');
      this.els.replay = b;
      extra.push(b);
    }
    if (extra.length) groups.push(extra);
    if (o.undoRedo) {
      this.els.undo = btn('undo', 'Desfazer', () => this.chart.drawings.undo(), 'Ctrl + Z');
      this.els.redo = btn('redo', 'Refazer', () => this.chart.drawings.redo(), 'Ctrl + Y');
      groups.push([this.els.undo, this.els.redo]);
    }
    const left: HTMLElement[] = [];
    groups.forEach((g, i) => {
      if (i > 0) left.push(h('div', { class: 'tc-tb-sep' }));
      for (const el of g) if (el) left.push(el);
    });
    return h(
      'header',
      { class: 'tc-topbar' },
      h('div', { class: 'tc-topbar__logo', html: icon('logo') }),
      ...left,
      h('div', { class: 'tc-tb-spacer' }),
      o.brand ? h('div', { class: 'tc-tb-brand' }, o.brand) : null,
      o.objectTree ? btn('objectTree', 'Árvore de objetos', () => this.openObjectTree(), 'Alt + O') : null,
      o.goToDate || o.exportCsv ? this.buildMoreMenu() : null,
      o.screenshot ? btn('camera', 'Captura de ecrã', () => this.screenshot()) : null,
      o.fullscreen
        ? btn('fullscreen', 'Ecrã inteiro', () => (document.fullscreenElement ? document.exitFullscreen() : this.root.requestFullscreen()))
        : null,
      o.watchlist !== false ? btn('watchlist', 'Lista de observação', () => this.toggleWatchlist()) : null,
    );
  }

  private buildMoreMenu(): HTMLElement {
    const b = h('button', { class: 'tc-tb-btn tc-tb-btn--icon', html: icon('more') });
    b.addEventListener('click', () => {
      const items: MenuItem[] = [];
      if (this.opts.goToDate) items.push({ label: 'Ir para data…', icon: icon('calendar'), hotkey: 'Alt + G', action: () => this.openGoToDate() });
      if (this.opts.objectTree) items.push({ label: 'Árvore de objetos…', icon: icon('objectTree'), hotkey: 'Alt + O', action: () => this.openObjectTree() });
      if (this.opts.exportCsv) items.push({ label: 'Exportar dados do gráfico (CSV)', icon: icon('download'), action: () => this.downloadCsv() });
      showPopover(menu(items), b);
    });
    tooltip(b, 'Mais');
    return b;
  }

  /** Timeframes offered by the selector: the symbol's own list, or `timeframes` (respects `timeframeSelector: string[]`). */
  private selectableTimeframes(info: SymbolInfo | undefined = this.currentSymbolInfo()): Timeframe[] {
    const own = info?.timeframes?.map(parseTimeframe).filter((t): t is Timeframe => !!t);
    const base = own?.length ? own : this.timeframes;
    const sel = this.opts.timeframeSelector;
    if (!Array.isArray(sel)) return base;
    const ids = sel.map((x) => parseTimeframe(x)?.id ?? x);
    const picked = base.filter((t) => ids.includes(t.id));
    return picked.length ? picked : base;
  }

  private currentSymbolInfo(): SymbolInfo | undefined {
    const sym = this.chart?.symbol.symbol;
    return sym ? this.symbols.find((x) => x.symbol === sym) : undefined;
  }

  /** Small timeframe selector over the chart when there is no top bar. */
  private syncTfFloat(): void {
    const box = this.els.tfFloat;
    if (!box) return;
    box.innerHTML = '';
    const list = this.selectableTimeframes();
    if (list.length < 2) {
      box.style.display = 'none';
      return;
    }
    box.style.display = '';
    if (list.length <= 6) {
      for (const t of list) {
        const b = h('button', { class: `tc-tf-float__btn${t.id === this.tf.id ? ' is-active' : ''}`, onclick: () => void this.setTimeframe(t) }, t.short);
        tooltip(b, t.label);
        box.append(b);
      }
      return;
    }
    const b = h('button', { class: 'tc-tf-float__btn is-active' }, h('span', {}, this.tf.short), h('span', { class: 'tc-tf-float__caret', html: icon('chevronDown') }));
    b.addEventListener('click', () =>
      showPopover(menu(list.map((t) => ({ label: t.label, active: t.id === this.tf.id, action: () => void this.setTimeframe(t) }))), b),
    );
    tooltip(b, 'Intervalo de tempo');
    box.append(b);
  }

  private syncTopbar(): void {
    this.syncTfFloat();
    const info = this.chart.symbol;
    const name = this.els.symbol?.querySelector('.tc-tb-symbol__name');
    if (name) name.textContent = info.symbol;
    if (this.els.ctype) this.els.ctype.innerHTML = icon(this.chart.chartType);
    const tfs = this.els.tfs;
    if (!tfs) return;
    tfs.innerHTML = '';
    const restricted = Array.isArray(this.opts.timeframeSelector);
    const favs = this.selectableTimeframes().filter((t) => restricted || this.state.favorites.includes(t.id) || t.id === this.tf.id);
    if (!favs.some((t) => t.id === this.tf.id)) favs.push(this.tf); // intervalo escrito à mão (fora da lista)
    for (const t of favs) {
      const b = h('button', { class: `tc-tb-btn tc-tb-tf${t.id === this.tf.id ? ' is-active' : ''}`, onclick: () => this.setTimeframe(t) }, t.short);
      tooltip(b, t.label);
      tfs.append(b);
    }
    this.els.ctype.innerHTML = icon(this.chart.chartType);
  }

  private showTimeframeMenu(anchor: HTMLElement): void {
    const box = h('div', { class: 'tc-menu tc-tf-menu' });
    box.append(h('div', { class: 'tc-menu__title' }, 'Intervalos'));
    for (const t of this.selectableTimeframes()) {
      const fav = this.state.favorites.includes(t.id);
      const star = h('span', { class: `tc-tf-star${fav ? ' is-fav' : ''}`, text: '★' });
      star.addEventListener('click', (e) => {
        e.stopPropagation();
        this.state.favorites = fav ? this.state.favorites.filter((x) => x !== t.id) : [...this.state.favorites, t.id];
        this.save();
        this.syncTopbar();
        closePopover();
        this.showTimeframeMenu(anchor);
      });
      box.append(
        h(
          'button',
          { class: `tc-menu__item${t.id === this.tf.id ? ' is-active' : ''}`, onclick: () => { closePopover(); this.setTimeframe(t); } },
          h('span', { class: 'tc-menu__label' }, t.label),
          star,
        ),
      );
    }
    showPopover(box, anchor);
  }

  // ======================= left toolbar =======================

  private buildLeftToolbar(): HTMLElement {
    const bar = h('aside', { class: 'tc-left-toolbar' });
    this.els.left = bar;
    // cursor group
    bar.append(this.groupButton('cursor'));
    const allowed = this.opts.drawingTools;
    this.toolGroups = TOOL_GROUPS.map((g) => ({ ...g, tools: Array.isArray(allowed) ? g.tools.filter((t) => allowed.includes(t.id)) : g.tools })).filter(
      (g) => g.tools.length > 0 && allowed !== false,
    );
    for (const g of this.toolGroups) bar.append(this.groupButton(g.id));
    bar.append(h('div', { class: 'tc-lt-sep' }));

    const zoomIn = h('button', { class: 'tc-lt-btn', html: icon('zoomIn'), onclick: () => this.chart.zoomStep(1) });
    tooltip(zoomIn, 'Ampliar');
    bar.append(zoomIn);

    const magnet = h('div', { class: 'tc-lt-item' });
    const magnetBtn = h('button', { class: 'tc-lt-btn', onclick: () => this.setMagnet(this.chart.drawings.magnet === 'off' ? 'weak' : 'off') });
    const magnetArrow = h('button', { class: 'tc-lt-arrow', html: icon('chevronRight') });
    magnetArrow.addEventListener('click', () =>
      showPopover(
        menu([
          { label: 'Íman fraco', icon: icon('magnet'), active: this.chart.drawings.magnet === 'weak', action: () => this.setMagnet('weak') },
          { label: 'Íman forte', icon: icon('magnetStrong'), active: this.chart.drawings.magnet === 'strong', action: () => this.setMagnet('strong') },
        ]),
        magnetArrow,
        { side: 'right' },
      ),
    );
    tooltip(magnetBtn, 'Modo íman: ajusta os pontos ao OHLC');
    magnet.append(magnetBtn, magnetArrow);
    this.els.magnet = magnetBtn;
    bar.append(magnet);

    const stay = h('button', {
      class: 'tc-lt-btn',
      html: icon('stayDrawing'),
      onclick: () => {
        this.state.stay = !this.state.stay;
        this.chart.drawings.stayInDrawMode = this.state.stay;
        this.save();
        this.syncLeftToolbar();
      },
    });
    tooltip(stay, 'Manter o modo de desenho');
    this.els.stay = stay;
    const lock = h('button', {
      class: 'tc-lt-btn',
      onclick: () => {
        const dm = this.chart.drawings;
        dm.lockAll = !dm.lockAll;
        this.syncLeftToolbar();
        this.chart.requestRender();
      },
    });
    tooltip(lock, 'Bloquear todos os desenhos');
    this.els.lock = lock;
    const hide = h('button', {
      class: 'tc-lt-btn',
      onclick: () => {
        const dm = this.chart.drawings;
        dm.hideAll = !dm.hideAll;
        dm.select(null);
        this.syncLeftToolbar();
        this.chart.requestRender();
      },
    });
    tooltip(hide, 'Ocultar todos os desenhos');
    this.els.hide = hide;
    const del = h('button', { class: 'tc-lt-btn', html: icon('trash') });
    del.addEventListener('click', () =>
      showPopover(
        menu([
          { label: `Remover ${this.chart.drawings.drawings.length} desenho(s)`, icon: icon('trash'), action: () => this.chart.drawings.clearAll() },
          { label: `Remover ${this.chart.indicators.length} indicador(es)`, icon: icon('indicators'), action: () => this.removeAllIndicators() },
          { separator: true, label: '' },
          { label: 'Remover desenhos e indicadores', danger: true, action: () => { this.chart.drawings.clearAll(); this.removeAllIndicators(); } },
        ]),
        del,
        { side: 'right' },
      ),
    );
    tooltip(del, 'Remover objetos');
    bar.append(stay, lock, hide, h('div', { class: 'tc-lt-sep' }), del);
    return bar;
  }

  private groupButton(groupId: string): HTMLElement {
    const item = h('div', { class: 'tc-lt-item', 'data-group': groupId });
    const btn = h('button', { class: 'tc-lt-btn' });
    const arrow = h('button', { class: 'tc-lt-arrow', html: icon('chevronRight') });
    btn.addEventListener('click', () => {
      if (groupId === 'cursor') {
        this.chart.drawings.setTool(null);
        this.syncLeftToolbar();
        return;
      }
      const toolId = this.currentGroupTool(groupId);
      const dm = this.chart.drawings;
      dm.setTool(dm.tool === toolId ? null : toolId);
    });
    arrow.addEventListener('click', () => {
      let items: MenuItem[];
      if (groupId === 'cursor') {
        items = CURSORS.map((c) => ({
          label: c.label,
          icon: icon(c.icon),
          active: this.chart.cursorMode === c.id,
          action: () => {
            this.setCursorMode(c.id);
          },
        }));
      } else {
        const g = this.toolGroups.find((x) => x.id === groupId)!;
        items = g.tools.map((t) => ({
          label: t.title,
          icon: icon(t.icon),
          hotkey: t.hotkey,
          active: this.chart.drawings.tool === t.id,
          action: () => {
            this.state.groupTools[groupId] = t.id;
            this.save();
            this.chart.drawings.setTool(t.id);
          },
        }));
      }
      showPopover(menu(items), arrow, { side: 'right', className: 'tc-popover--tools' });
    });
    item.append(btn, arrow);
    const g = this.toolGroups.find((x) => x.id === groupId);
    tooltip(btn, groupId === 'cursor' ? 'Cursor' : g?.title ?? '');
    return item;
  }

  private toolAllowed(id: string): boolean {
    return this.toolGroups.some((g) => g.tools.some((t) => t.id === id));
  }

  private currentGroupTool(groupId: string): string {
    const g = this.toolGroups.find((x) => x.id === groupId)!;
    const saved = this.state.groupTools[groupId];
    return g.tools.some((t) => t.id === saved) ? saved : g.tools[0].id;
  }

  private syncLeftToolbar(): void {
    this.emitToolState();
    if (!this.els.left) return;
    const dm = this.chart.drawings;
    this.els.left.querySelectorAll<HTMLElement>('.tc-lt-item[data-group]').forEach((item) => {
      const gid = item.dataset.group!;
      const btn = item.querySelector('.tc-lt-btn') as HTMLElement;
      if (gid === 'cursor') {
        const c = CURSORS.find((x) => x.id === this.chart.cursorMode)!;
        btn.innerHTML = icon(c.icon);
        btn.classList.toggle('is-active', !dm.tool);
        return;
      }
      const g = this.toolGroups.find((x) => x.id === gid)!;
      const activeInGroup = g.tools.find((t) => t.id === dm.tool);
      if (activeInGroup) this.state.groupTools[gid] = activeInGroup.id;
      const t = toolById(this.currentGroupTool(gid))!;
      btn.innerHTML = icon(t.icon);
      btn.classList.toggle('is-active', !!activeInGroup);
    });
    const m = dm.magnet;
    this.els.magnet.innerHTML = icon(m === 'strong' ? 'magnetStrong' : 'magnet');
    this.els.magnet.classList.toggle('is-active', m !== 'off');
    this.els.stay.classList.toggle('is-active', dm.stayInDrawMode);
    this.els.lock.innerHTML = icon(dm.lockAll ? 'lock' : 'unlock');
    this.els.lock.classList.toggle('is-active', dm.lockAll);
    this.els.hide.innerHTML = icon(dm.hideAll ? 'eyeOff' : 'eye');
    this.els.hide.classList.toggle('is-active', dm.hideAll);
  }

  /** Íman dos desenhos: 'off', 'weak', 'strong'. */
  setMagnet(m: MagnetMode): void {
    this.chart.drawings.magnet = m;
    this.state.magnet = m;
    this.save();
    this.syncLeftToolbar();
  }

  // ======================= bottom bar =======================

  private buildBottomBar(): HTMLElement {
    const left = h('div', { class: 'tc-bb-group' });
    for (const r of this.opts.rangeButtons ? this.availableRanges() : []) {
      const b = h('button', { class: 'tc-bb-btn', onclick: () => void this.setRange(r.id) }, r.label);
      tooltip(b, r.tip);
      left.append(b);
    }
    const clock = h('button', { class: 'tc-bb-btn tc-bb-clock', onclick: () => this.openTimezoneMenu() });
    tooltip(clock, 'Fuso horário');
    this.els.clock = clock;
    const mk = (label: string, tip: string, fn: () => void): HTMLElement => {
      const b = h('button', { class: 'tc-bb-btn tc-bb-toggle', onclick: fn }, label);
      tooltip(b, tip);
      return b;
    };
    this.els.pct = mk('%', 'Escala de percentagem', () => this.chart.setPercent(!this.chart.percentMode));
    this.els.log = mk('log', 'Escala logarítmica', () => this.chart.setLog(!this.chart.mainPane.ps.log));
    this.els.auto = mk('auto', 'Escala automática', () => this.chart.setAutoScale(!this.chart.mainPane.ps.auto));
    return h('footer', { class: 'tc-bottombar' }, left, h('div', { class: 'tc-tb-spacer' }), clock, h('div', { class: 'tc-bb-sep' }), this.els.pct, this.els.log, this.els.auto);
  }

  private syncBottomToggles(): void {
    if (!this.chart || !this.els.pct) return;
    const ps = this.chart.mainPane.ps;
    this.els.pct.classList.toggle('is-active', this.chart.percentMode);
    this.els.log.classList.toggle('is-active', ps.log);
    this.els.auto.classList.toggle('is-active', ps.auto);
  }

  private updateClock(): void {
    const tz = this.chart.timeZone;
    const now = Date.now() / 1000;
    const d = tz.wall(now);
    const name = this.chart.timezone === 'local' ? '' : `${this.chart.timezone === 'exchange' ? tz.id : this.chart.timezone} `;
    this.els.clock.textContent = `${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())} (${name}${tz.label(now)})`;
  }

  private openTimezoneMenu(): void {
    const list = [...this.opts.timezones];
    const cur = this.chart.timezone;
    if (!list.some((z) => z.id === cur)) list.push({ id: cur, label: cur });
    const now = Date.now() / 1000;
    const items: MenuItem[] = list
      .filter((z) => this.validZone(z.id))
      .map((z) => {
        const off = z.id === 'exchange' ? this.chart.symbol.timezone || 'UTC' : z.id;
        let label = z.label;
        try {
          const zone = new TimeZone(off);
          label = `${z.label}  (${z.id === 'exchange' && off !== 'UTC' ? `${off} ` : ''}${zone.label(now)})`;
        } catch {
          /* listed but unknown: keep the plain label */
        }
        return { label, active: z.id === cur, action: () => this.setTimezone(z.id) };
      });
    showPopover(menu(items), this.els.clock, { side: 'top' });
  }

  private validZone(id: string): boolean {
    try {
      checkTimeZone(id);
      return true;
    } catch {
      return false;
    }
  }

  /** Time zone of the axis, the crosshair and the clock ('local', 'UTC', 'Europe/Lisbon', 'exchange'…). Throws a RangeError for an unknown name. */
  setTimezone(tz: TimeZoneId): void {
    this.chart.setTimezone(tz);
  }

  /** The chosen time zone. */
  get timezone(): TimeZoneId {
    return this.chart.timezone;
  }

  // ======================= right panel =======================

  private buildRightPanel(): HTMLElement {
    const list = h('div', { class: 'tc-wl-list' });
    this.els.wlList = list;
    const details = h('div', { class: 'tc-details' });
    this.els.details = details;
    const panel = h(
      'aside',
      { class: `tc-right-panel${this.state.showWatchlist ? '' : ' is-hidden'}` },
      h('div', { class: 'tc-rp-header' }, h('span', { class: 'tc-rp-title' }, 'Lista de observação')),
      h('div', { class: 'tc-wl-head' }, h('span', {}, 'Símbolo'), h('span', {}, 'Último'), h('span', {}, 'Var'), h('span', {}, 'Var%')),
      list,
      details,
    );
    this.els.right = panel;
    return panel;
  }

  private watchlistSymbols(): SymbolInfo[] {
    const w = this.opts.watchlist;
    if (Array.isArray(w)) return w.map((sym) => this.symbols.find((x) => x.symbol === sym)).filter((x): x is SymbolInfo => !!x);
    return this.symbols;
  }

  private buildWatchlistRows(): void {
    const list = this.els.wlList;
    if (!list) return;
    list.innerHTML = '';
    this.watchRows.clear();
    for (const sym of this.watchlistSymbols()) {
      const last = h('span', { class: 'tc-wl-num' }, '—');
      const chg = h('span', { class: 'tc-wl-num' }, '');
      const pct = h('span', { class: 'tc-wl-num' }, '');
      const row = h(
        'button',
        { class: 'tc-wl-row', onclick: () => this.setSymbol(sym.symbol) },
        h('span', { class: 'tc-wl-sym' }, h('span', { class: 'tc-sym-badge', 'data-type': sym.type ?? '' }, sym.symbol.slice(0, 1)), sym.symbol),
        last,
        chg,
        pct,
      );
      this.watchRows.set(sym.symbol, { row, last, chg, pct, prev: NaN });
      list.append(row);
    }
  }

  private toggleWatchlist(): void {
    if (!this.els.right) return;
    this.state.showWatchlist = !this.state.showWatchlist;
    this.els.right.classList.toggle('is-hidden', !this.state.showWatchlist);
    this.save();
  }

  private updateWatchActive(): void {
    for (const [sym, r] of this.watchRows) r.row.classList.toggle('is-active', this.chart.symbol.symbol === sym);
  }

  private precisionOf(symbol: string): number {
    return this.symbols.find((x) => x.symbol === symbol)?.precision ?? 2;
  }

  private updateWatchRow(q: Quote): void {
    const r = this.watchRows.get(q.symbol);
    if (!r) return;
    const p = this.precisionOf(q.symbol);
    r.last.textContent = formatPrice(q.last, p);
    r.chg.textContent = (q.change >= 0 ? '' : '−') + formatPrice(Math.abs(q.change), p);
    r.pct.textContent = (q.changePct >= 0 ? '+' : '−') + Math.abs(q.changePct).toFixed(2) + '%';
    const col = q.change >= 0 ? 'is-up' : 'is-down';
    r.chg.className = `tc-wl-num ${col}`;
    r.pct.className = `tc-wl-num ${col}`;
    if (isFinite(r.prev) && r.prev !== q.last) {
      r.last.classList.remove('flash-up', 'flash-down');
      void r.last.offsetWidth;
      r.last.classList.add(q.last > r.prev ? 'flash-up' : 'flash-down');
    }
    r.prev = q.last;
  }

  /** Quote of the active symbol: from the datafeed, or derived from the last 24h of loaded bars. */
  private activeQuote(): Quote | null {
    const sym = this.chart.symbol.symbol;
    const bars = this.chart.bars;
    const last = bars[bars.length - 1];
    if (!last) return this.quotes.get(sym) ?? null;
    const q = this.quotes.get(sym);
    if (q) return { ...q, last: last.close };
    const from = last.time - 86400;
    let i = bars.length - 1;
    let high = -Infinity;
    let low = Infinity;
    let volume = 0;
    while (i >= 0 && bars[i].time > from) {
      high = Math.max(high, bars[i].high);
      low = Math.min(low, bars[i].low);
      volume += bars[i].volume;
      i--;
    }
    const open = bars[Math.max(0, i + 1)].open;
    const change = last.close - open;
    return { symbol: sym, last: last.close, change, changePct: (change / open) * 100, open, high, low, volume };
  }

  private renderDetails(): void {
    const el = this.els.details;
    if (!el) return;
    const info = this.chart.symbol;
    const q = this.activeQuote();
    el.innerHTML = '';
    if (!q) return;
    const p = info.precision;
    const up = q.change >= 0;
    const f = (x: number | undefined): string => (x === undefined || !isFinite(x) ? '—' : formatNumber(x, p));
    el.append(
      h(
        'div',
        { class: 'tc-details__head' },
        h('span', { class: 'tc-sym-badge tc-sym-badge--lg', 'data-type': info.type ?? '' }, info.symbol.slice(0, 1)),
        h('div', {}, h('div', { class: 'tc-details__sym' }, info.symbol), h('div', { class: 'tc-details__name' }, [info.name, info.exchange].filter(Boolean).join(' · '))),
      ),
      h(
        'div',
        { class: 'tc-details__price' },
        h('span', { class: 'tc-details__last' }, f(q.last)),
        info.currency ? h('span', { class: 'tc-details__ccy' }, info.currency) : null,
        h('span', { class: `tc-details__chg ${up ? 'is-up' : 'is-down'}` }, `${up ? '+' : '−'}${formatNumber(Math.abs(q.change), p)}  ${up ? '+' : '−'}${Math.abs(q.changePct).toFixed(2)}%`),
      ),
      h('div', { class: 'tc-details__status' }, h('span', { class: 'tc-dot-live' }), 'Em tempo real'),
      h(
        'div',
        { class: 'tc-details__stats' },
        stat('Máx. 24h', f(q.high)),
        stat('Mín. 24h', f(q.low)),
        stat('Abertura 24h', f(q.open)),
        stat('Volume 24h', q.volume === undefined ? '—' : formatVolume(q.volume)),
      ),
    );
    if (q.high !== undefined && q.low !== undefined) el.append(rangeBar(q.low, q.high, q.last));
  }

  // ======================= floating drawing toolbar =======================

  private renderFloating(d: Drawing | null): void {
    const el = this.floating;
    el.innerHTML = '';
    if (!d) {
      el.classList.remove('is-visible');
      return;
    }
    const dm = this.chart.drawings;
    el.classList.add('is-visible');
    const grip = h('div', { class: 'tc-ft-grip' });
    this.makeDraggable(grip);
    el.append(grip);
    const fields = d.settings().map((f) => f.key);
    const hasLine = fields.includes('color');
    const hasFill = fields.includes('fill') || fields.includes('fillEnabled');
    if (hasLine) {
      const b = h('button', { class: 'tc-ft-btn tc-ft-color' }, h('span', { html: icon('trendline') }), h('span', { class: 'tc-ft-color__bar', style: `background:${d.opts.color}` }));
      b.addEventListener('click', () => showPopover(colorPicker(d.opts.color, (c) => dm.updateOptions(d, { color: c })), b));
      tooltip(b, 'Cor da linha');
      el.append(b);
    }
    if (hasFill) {
      const b = h('button', { class: 'tc-ft-btn tc-ft-color' }, h('span', { html: icon('rect') }), h('span', { class: 'tc-ft-color__bar', style: `background:${d.opts.fill}` }));
      b.addEventListener('click', () => showPopover(colorPicker(d.opts.fill, (c) => dm.updateOptions(d, { fill: c, fillEnabled: true })), b));
      tooltip(b, 'Cor de fundo');
      el.append(b);
    }
    if (d.type === 'text') {
      const b = h('button', { class: 'tc-ft-btn tc-ft-color' }, h('span', { html: icon('text') }), h('span', { class: 'tc-ft-color__bar', style: `background:${d.opts.textColor}` }));
      b.addEventListener('click', () => showPopover(colorPicker(d.opts.textColor, (c) => dm.updateOptions(d, { textColor: c })), b));
      el.append(b);
    }
    if (fields.includes('width')) {
      const b = h('button', { class: 'tc-ft-btn tc-ft-width' }, h('span', { class: 'tc-ft-width__line', style: `height:${d.opts.width}px` }), h('span', {}, `${d.opts.width}px`));
      b.addEventListener('click', () =>
        showPopover(
          menu([1, 2, 3, 4].map((w) => ({ label: `${w}px`, active: d.opts.width === w, icon: `<span class="w-sample" style="height:${w}px"></span>`, action: () => dm.updateOptions(d, { width: w }) }))),
          b,
        ),
      );
      tooltip(b, 'Espessura');
      el.append(b);
    }
    if (fields.includes('dash')) {
      const labels: Record<LineDash, string> = { solid: '———', dashed: '- - -', dotted: '·····' };
      const b = h('button', { class: 'tc-ft-btn tc-ft-dash' }, labels[d.opts.dash]);
      b.addEventListener('click', () =>
        showPopover(
          menu((['solid', 'dashed', 'dotted'] as LineDash[]).map((s) => ({ label: labels[s], active: d.opts.dash === s, action: () => dm.updateOptions(d, { dash: s }) }))),
          b,
        ),
      );
      tooltip(b, 'Estilo');
      el.append(b);
    }
    const settings = h('button', { class: 'tc-ft-btn', html: icon('settings'), onclick: () => (d.type === 'text' ? editText(this.chart, d) : drawingSettings(this.chart, d)) });
    tooltip(settings, 'Definições');
    const lock = h('button', {
      class: `tc-ft-btn${d.locked ? ' is-active' : ''}`,
      html: icon(d.locked ? 'lock' : 'unlock'),
      onclick: () => {
        dm.checkpoint();
        d.locked = !d.locked;
        dm.commit();
      },
    });
    tooltip(lock, d.locked ? 'Desbloquear' : 'Bloquear');
    const del = h('button', { class: 'tc-ft-btn', html: icon('trash'), onclick: () => dm.remove(d) });
    tooltip(del, 'Remover', 'Del');
    const more = h('button', { class: 'tc-ft-btn', html: icon('more') });
    more.addEventListener('click', () => showPopover(menu(this.drawingMenuItems(d)), more));
    el.append(settings, lock, del, more);
    this.positionFloating();
  }

  private makeDraggable(grip: HTMLElement): void {
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const el = this.floating;
      const parent = el.parentElement!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const ox = e.clientX - r.left;
      const oy = e.clientY - r.top;
      const move = (ev: PointerEvent): void => {
        const x = Math.max(0, Math.min(ev.clientX - parent.left - ox, parent.width - r.width));
        const y = Math.max(0, Math.min(ev.clientY - parent.top - oy, parent.height - r.height));
        this.state.toolbarPos = { x, y };
        el.style.left = `${x}px`;
        el.style.top = `${y}px`;
        el.style.transform = 'none';
      };
      const up = (): void => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        this.save();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  }

  private positionFloating(): void {
    const el = this.floating;
    const pos = this.state.toolbarPos;
    if (pos) {
      el.style.left = `${pos.x}px`;
      el.style.top = `${pos.y}px`;
      el.style.transform = 'none';
    } else {
      el.style.left = '50%';
      el.style.top = '40px';
      el.style.transform = 'translateX(-50%)';
    }
  }

  private drawingMenuItems(d: Drawing): MenuItem[] {
    const dm = this.chart.drawings;
    return [
      { label: 'Definições…', icon: icon('settings'), action: () => (d.type === 'text' ? editText(this.chart, d) : drawingSettings(this.chart, d)) },
      { label: 'Clonar', icon: icon('copy'), hotkey: 'Ctrl + C/V', action: () => dm.clone(d) },
      { separator: true, label: '' },
      { label: 'Trazer para a frente', icon: icon('front'), action: () => dm.bringToFront(d) },
      { label: 'Enviar para trás', icon: icon('back'), action: () => dm.sendToBack(d) },
      { label: d.locked ? 'Desbloquear' : 'Bloquear', icon: icon(d.locked ? 'unlock' : 'lock'), action: () => { dm.checkpoint(); d.locked = !d.locked; dm.commit(); } },
      { label: 'Ocultar', icon: icon('eyeOff'), action: () => { dm.checkpoint(); d.hidden = true; dm.select(null); dm.commit(); } },
      { separator: true, label: '' },
      { label: 'Remover', icon: icon('trash'), hotkey: 'Del', danger: true, action: () => dm.remove(d) },
    ];
  }

  private showContextMenu(x: number, y: number, d: Drawing | null, price: number | null = null): void {
    let items: MenuItem[];
    if (d) items = this.drawingMenuItems(d);
    else {
      const dm = this.chart.drawings;
      const p = price !== null && isFinite(price) ? this.roundPrice(price) : null;
      items = [
        { label: 'Repor vista do gráfico', icon: icon('fullscreen'), hotkey: 'Alt + R', action: () => this.chart.resetView() },
        { separator: true, label: '' },
        ...(this.opts.alerts && p !== null
          ? [{ label: `Adicionar alerta em ${this.chart.fmt(p)}`, icon: icon('alert'), hotkey: 'Alt + A', action: () => this.requestAlert(p) } as MenuItem, { separator: true, label: '' }]
          : []),
        { label: 'Adicionar indicador…', icon: icon('indicators'), action: () => this.openIndicators() },
        { label: 'Mostrar desenhos ocultos', icon: icon('eye'), action: () => { dm.checkpoint(); dm.drawings.forEach((x) => (x.hidden = false)); dm.hideAll = false; dm.commit(); this.syncLeftToolbar(); } },
        { separator: true, label: '' },
        { label: 'Remover todos os desenhos', icon: icon('trash'), danger: true, action: () => dm.clearAll() },
        { label: 'Remover todos os indicadores', icon: icon('trash'), danger: true, action: () => this.removeAllIndicators() },
      ];
    }
    showPopover(menu(items), { x, y });
  }

  // ======================= alertas =======================

  /** Os alertas mostrados (de todos os símbolos; só os do símbolo atual aparecem no gráfico). */
  get alerts(): ChartAlert[] {
    return this.alertLayer.alerts.map((a) => ({ ...a }));
  }

  /** Substitui os alertas mostrados. A aplicação é a dona: o terminal não os guarda. */
  setAlerts(alerts: ChartAlert[]): void {
    this.alertLayer.alerts = alerts.map((a) => ({ ...a }));
    this.chart.requestRender();
  }

  /** Junta (ou substitui, pelo `id`) um alerta. Sem `id` recebe um. Devolve o alerta guardado. */
  addAlert(alert: Partial<ChartAlert> & { price: number }): ChartAlert {
    const a: ChartAlert = {
      id: alert.id ?? uid('alert'),
      symbol: alert.symbol ?? this.chart.symbol.symbol,
      price: alert.price,
      condition: alert.condition ?? 'crossing',
      message: alert.message,
      color: alert.color,
      active: alert.active ?? true,
    };
    const list = this.alertLayer.alerts.filter((x) => x.id !== a.id);
    list.push(a);
    this.alertLayer.alerts = list;
    this.chart.requestRender();
    return { ...a };
  }

  /** Tira um alerta do gráfico (não emite `alertRemoved`: quem chama já sabe). */
  removeAlert(id: string): void {
    this.alertLayer.alerts = this.alertLayer.alerts.filter((a) => a.id !== id);
    this.chart.requestRender();
  }

  private roundPrice(p: number): number {
    const tick = Math.pow(10, -this.chart.symbol.precision);
    return Math.round(p / tick) * tick;
  }

  /** Pedido do utilizador: a aplicação decide (`alertRequested`); sem ouvintes cria um alerta simples. */
  private requestAlert(price: number): void {
    if (!this.opts.alerts || !this.chart.symbol.symbol || !isFinite(price)) return;
    const p = this.roundPrice(price);
    const symbol = this.chart.symbol.symbol;
    if (this.alertRequested.size) {
      this.alertRequested.emit({ symbol, price: p });
      return;
    }
    const a = this.addAlert({ symbol, price: p });
    this.alertChanged.emit(a);
  }

  private userRemoveAlert(a: ChartAlert): void {
    this.removeAlert(a.id);
    this.alertRemoved.emit({ ...a });
  }

  private editAlert(a: ChartAlert): void {
    alertDialog(a, this.chart.symbol.precision, (next) => {
      const cur = this.alertLayer.alerts.find((x) => x.id === a.id);
      if (!cur) return;
      Object.assign(cur, next);
      this.chart.requestRender();
      this.alertChanged.emit({ ...cur });
    }, () => this.userRemoveAlert(a));
  }

  /** Preço para Alt+A e o botão "Alerta": o do cursor se estiver no gráfico, senão o último. */
  private alertPrice(): number | null {
    const c = this.chart.crosshair;
    if (c.visible && c.pane?.main) return c.pane.ps.yToPrice(c.y - c.pane.rect.y);
    const last = this.chart.bars[this.chart.bars.length - 1];
    return last ? last.close : null;
  }

  /** Menu do botão "+" junto ao eixo de preços. */
  private showPlusMenu(price: number, x: number, y: number): void {
    const p = this.roundPrice(price);
    const f = this.chart.fmt(p);
    const items: MenuItem[] = [{ label: `Adicionar alerta em ${f}`, icon: icon('alert'), hotkey: 'Alt + A', action: () => this.requestAlert(p) }];
    if (this.toolAllowed('hline')) {
      items.push({
        label: `Desenhar linha horizontal em ${f}`,
        icon: icon('hline'),
        action: () => {
          const t = this.chart.bars[this.chart.bars.length - 1]?.time ?? 0;
          const d = this.chart.drawings.add('hline', [{ time: t, price: p }]);
          if (d) this.chart.drawings.select(d);
        },
      });
    }
    // depois do pointerdown atual (senão o próprio clique fecha o menu)
    setTimeout(() => showPopover(menu(items), { x, y }), 0);
  }

  // ======================= actions =======================

  /** Switch to another symbol of the datafeed. */
  async setSymbol(symbol: string): Promise<void> {
    if (this.chart.symbol.symbol === symbol) return;
    const info = this.symbols.find((x) => x.symbol === symbol);
    if (!info) throw new Error(`openchartscandle: unknown symbol "${symbol}"`);
    if (this.replay.active) this.replay.exit(); // o replay é de um símbolo
    this.state.symbol = symbol;
    this.save();
    await this.load(info);
  }

  /**
   * Switch timeframe by id or name ("1", "5", "60", "1h", "4h", "1D"…). The instant in the center of the
   * chart stays in the center (March 2022 on 1h → March 2022 on 4h), loading the bars needed to get there.
   */
  async setTimeframe(t: Timeframe | string): Promise<void> {
    const tf = typeof t === 'string' ? (this.selectableTimeframes().find((x) => x.id === t) ?? parseTimeframe(t)) : t;
    if (!tf || tf.id === this.tf.id) return;
    const keep = this.keepTime();
    this.tf = tf;
    this.state.tf = tf.id;
    this.save();
    this.timeframeChanged.emit(tf);
    await this.load(this.chart.symbol, keep);
  }

  /** Currently selected timeframe. */
  get timeframe(): Timeframe {
    return this.tf;
  }

  private applyChartType(t: ChartType): void {
    const changed = this.chart.chartType !== t;
    this.state.chartType = t;
    this.chart.setChartType(t);
    this.save();
    this.syncTopbar();
    this.legend?.update();
    if (changed) this.chartTypeChanged.emit(t);
    this.emitToolState();
  }

  /** Diálogo das definições do tipo atual (Renko, Line Break, Kagi, Ponto e Figura). */
  openDerivedSettings(): void {
    const t = this.chart.chartType;
    if (!isDerivedType(t)) return;
    derivedSettingsDialog(t, this.chart.derivedSettings, (patch) => {
      this.chart.setDerivedSettings(patch);
      this.state.derived = this.chart.derivedSettings;
      this.save();
    });
  }

  /** Muda o tipo de gráfico (inclui 'renko', 'linebreak', 'kagi', 'pnf'). */
  setChartType(t: ChartType): void {
    this.applyChartType(t);
  }

  // ---------- árvore de objetos, ir para data, CSV ----------

  /** Abre a árvore de objetos (indicadores, desenhos, alertas). */
  openObjectTree(): void {
    objectTree({
      chart: this.chart,
      alerts: () => this.alertLayer.alerts,
      toggleIndicator: (ind) => { ind.visible = !ind.visible; this.chart.updateIndicator(ind); this.legend?.rebuild(); this.save(); },
      removeIndicator: (ind) => { if (ind.origin) this.showSimulationIndicator(ind.origin, false); else this.removeIndicator(ind); },
      indicatorSettings: (ind) => indicatorSettings(this.chart, ind, () => { this.legend?.rebuild(); this.save(); }),
      setAlertActive: (a, active) => { a.active = active; this.chart.requestRender(); this.alertChanged.emit({ ...a }); },
      removeAlert: (a) => this.userRemoveAlert(a),
      editAlert: (a) => this.editAlert(a),
    });
  }

  /** Abre o diálogo "Ir para data". */
  openGoToDate(): void {
    goToDateDialog(this.chart, (t) => void this.goToTime(t));
  }

  /** Centra o gráfico num instante (unix segundos ou ms), carregando o histórico que faltar. */
  goToTime(time: number): Promise<boolean> {
    return this.chart.goToTime(time);
  }

  /** CSV das barras carregadas (OHLCV e os valores dos indicadores). */
  exportCsv(): string {
    return chartToCsv(this.chart);
  }

  private downloadCsv(): void {
    const blob = new Blob([this.exportCsv()], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${this.chart.symbol.symbol}_${this.tf.id}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  private removeAllIndicators(): void {
    for (const ind of [...this.chart.indicators]) this.removeIndicator(ind);
    this.save();
  }

  private syncUndo(): void {
    if (!this.els.undo) return;
    const dm = this.chart.drawings;
    this.els.undo.classList.toggle('is-disabled', !dm.canUndo());
    this.els.redo.classList.toggle('is-disabled', !dm.canRedo());
  }

  /**
   * Captura do gráfico. 'download' (por omissão, como o botão) grava um PNG, 'copy' copia para a área de
   * transferência, 'dataUrl' só devolve. Devolve sempre o data URL.
   */
  screenshot(action: 'download' | 'copy' | 'dataUrl' = 'download'): string {
    const url = this.chart.screenshot();
    if (action === 'dataUrl') return url;
    if (action === 'copy') {
      void fetch(url)
        .then((r) => r.blob())
        .then((blob) => navigator.clipboard?.write([new ClipboardItem({ 'image/png': blob })]))
        .catch((err) => console.warn('openchartscandle: copy screenshot failed', err));
      return url;
    }
    this.downloadPng(url);
    return url;
  }

  private downloadPng(url: string): void {
    const a = document.createElement('a');
    const d = new Date();
    a.href = url;
    a.download = `${this.chart.symbol.symbol}_${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}_${pad2(d.getHours())}-${pad2(d.getMinutes())}.png`;
    a.click();
  }

  // ======================= controlo de fora (barras de ferramentas da aplicação) =======================

  private emitToolState(): void {
    if (!this.chart) return;
    const st = this.toolState;
    const key = JSON.stringify(st);
    if (key === this.lastToolState) return;
    this.lastToolState = key;
    this.stateChanged.emit(st);
  }

  /** Estado atual das ferramentas e escalas. */
  get toolState(): TerminalToolState {
    const c = this.chart;
    const dm = c.drawings;
    return {
      tool: dm.tool,
      cursorMode: c.cursorMode,
      magnet: dm.magnet,
      stayInDrawingMode: dm.stayInDrawMode,
      drawingsLocked: dm.lockAll,
      drawingsHidden: dm.hideAll,
      logScale: c.mainPane.ps.log,
      percentScale: c.percentMode,
      autoScale: c.mainPane.ps.auto,
      chartType: c.chartType,
    };
  }

  /** O tipo de gráfico atual. */
  get chartType(): ChartType {
    return this.chart.chartType;
  }

  /** Escolhe uma ferramenta de desenho (ids de `ALL_TOOLS`), ou null para voltar ao cursor. */
  selectTool(id: string | null): void {
    if (id !== null && !toolById(id)) throw new Error(`openchartscandle: unknown drawing tool "${id}"`);
    this.chart.drawings.setTool(id);
    this.syncLeftToolbar();
  }

  /** A ferramenta de desenho ativa, ou null (cursor). */
  get activeTool(): string | null {
    return this.chart.drawings.tool;
  }

  /** Modo do cursor: 'cross', 'dot', 'arrow', 'eraser'. Larga a ferramenta de desenho. */
  setCursorMode(m: CursorMode): void {
    this.chart.cursorMode = m;
    this.chart.drawings.setTool(null);
    this.syncLeftToolbar();
    this.toolChanged.emit({ tool: null, cursorMode: m });
    this.chart.requestRender();
  }

  get cursorMode(): CursorMode {
    return this.chart.cursorMode;
  }

  get magnet(): MagnetMode {
    return this.chart.drawings.magnet;
  }

  /** Bloquear todos os desenhos. */
  lockDrawings(on: boolean): void {
    this.chart.drawings.lockAll = on;
    this.syncLeftToolbar();
    this.chart.requestRender();
  }

  get drawingsLocked(): boolean {
    return this.chart.drawings.lockAll;
  }

  /** Ocultar todos os desenhos. */
  hideDrawings(on: boolean): void {
    const dm = this.chart.drawings;
    dm.hideAll = on;
    if (on) dm.select(null);
    this.syncLeftToolbar();
    this.chart.requestRender();
  }

  get drawingsHidden(): boolean {
    return this.chart.drawings.hideAll;
  }

  /** Remove todos os desenhos do símbolo (pode desfazer-se). */
  removeAllDrawings(): void {
    this.chart.drawings.clearAll();
  }

  /** Remove todos os indicadores do utilizador. */
  removeAllIndicatorsFromChart(): void {
    this.removeAllIndicators();
  }

  /** Manter o modo de desenho depois de acabar um desenho. */
  setStayInDrawingMode(on: boolean): void {
    this.state.stay = on;
    this.chart.drawings.stayInDrawMode = on;
    this.save();
    this.syncLeftToolbar();
  }

  get stayInDrawingMode(): boolean {
    return this.chart.drawings.stayInDrawMode;
  }

  undo(): void {
    this.chart.drawings.undo();
  }

  redo(): void {
    this.chart.drawings.redo();
  }

  get canUndo(): boolean {
    return this.chart.drawings.canUndo();
  }

  get canRedo(): boolean {
    return this.chart.drawings.canRedo();
  }

  /** Ecrã inteiro do terminal (ou do elemento dado). */
  toggleFullscreen(el: HTMLElement = this.root): void {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void el.requestFullscreen();
  }

  /** Mostra / esconde o painel da direita (lista de observação), se existir. */
  toggleWatchlistPanel(): void {
    this.toggleWatchlist();
  }

  /** Os botões de período que fazem sentido com os intervalos deste terminal. */
  availableRanges(): RangeDef[] {
    const selectable = this.selectableTimeframes();
    return RANGES.filter((x) => selectable.some((t) => t.id === x.tf));
  }

  /** Período como os botões 1D / 5D / 1M / 3M / YTD / Tudo (ids de `RANGES`). */
  async setRange(id: string): Promise<void> {
    const r = RANGES.find((x) => x.id === id || x.label === id);
    if (!r) throw new Error(`openchartscandle: unknown range "${id}"`);
    await this.setTimeframe(r.tf);
    const tz = this.chart.timeZone;
    const jan1 = zonedTime(tz, tz.wall(Date.now() / 1000).getUTCFullYear(), 0, 1);
    if (r.bars === 'ytd') await this.chart.ensureHistory(jan1);
    else if (r.bars === 'all') {
      // load every block (daily bars: a few requests)
      for (let i = 0; i < 50 && !this.chart.history.noMoreBack; i++) if ((await this.chart.history.loadBack()) < 0) break;
    } else await this.chart.ensureHistory(this.chart.bars[this.chart.bars.length - 1]?.time - r.bars * this.tf.seconds);
    const n = this.chart.data.length;
    let count: number;
    if (r.bars === 'all') count = n;
    else if (r.bars === 'ytd') count = n - Math.max(0, this.chart.data.indexAt(jan1));
    else count = r.bars;
    this.chart.showLastBars(Math.min(n, count));
  }

  setLogScale(on: boolean): void {
    this.chart.setLog(on);
  }

  get logScale(): boolean {
    return this.chart.mainPane.ps.log;
  }

  setPercentScale(on: boolean): void {
    this.chart.setPercent(on);
  }

  get percentScale(): boolean {
    return this.chart.percentMode;
  }

  setAutoScale(on: boolean): void {
    this.chart.setAutoScale(on);
  }

  get autoScale(): boolean {
    return this.chart.mainPane.ps.auto;
  }

  /** Repõe a vista (como Alt+R). */
  resetView(): void {
    this.chart.resetView();
  }

  /** Volta à barra mais recente (botão ">>"). */
  scrollToRealtime(): void {
    this.chart.scrollToRealtime();
  }

  /** Os intervalos que o seletor oferece (para a barra de cima da aplicação). */
  get availableTimeframes(): Timeframe[] {
    return this.selectableTimeframes();
  }

  /** Intervalos favoritos (ids), os que aparecem como botões. */
  get favoriteTimeframes(): string[] {
    return [...this.state.favorites];
  }

  setFavoriteTimeframes(ids: string[]): void {
    this.state.favorites = [...ids];
    this.save();
    this.syncTopbar();
    this.emitFavorites();
  }

  /** Ferramentas de desenho favoritas (ids). */
  get favoriteTools(): string[] {
    return [...(this.state.favoriteTools ?? [])];
  }

  setFavoriteTools(ids: string[]): void {
    this.state.favoriteTools = ids.filter((id) => !!toolById(id));
    this.save();
    this.emitFavorites();
  }

  /** Última ferramenta escolhida em cada grupo da barra de desenho (para o ícone do grupo). */
  get groupTools(): Record<string, string> {
    return { ...this.state.groupTools };
  }

  private onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    if (document.querySelector('.tc-modal-backdrop')) return;
    // com vários terminais (painéis), só o último em que o utilizador mexeu responde
    if (liveTerminals.size > 1 && activeTerminal && activeTerminal !== this && liveTerminals.has(activeTerminal)) return;
    const dm = this.chart.drawings;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (ctrl && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      dm.undo();
      return;
    }
    if (ctrl && (key === 'y' || (key === 'z' && e.shiftKey))) {
      e.preventDefault();
      dm.redo();
      return;
    }
    if (ctrl && key === 'c') {
      dm.copySelected();
      return;
    }
    if (ctrl && key === 'v') {
      dm.paste(this.chart.mainView());
      return;
    }
    if (e.altKey && !ctrl) {
      const map: Record<string, string> = { t: 'trendline', h: 'hline', j: 'hray', v: 'vline', c: 'crossline', f: 'fib' };
      if (map[key] && this.toolAllowed(map[key])) {
        e.preventDefault();
        dm.setTool(map[key]);
        return;
      }
      if (key === 'r') {
        e.preventDefault();
        this.chart.resetView();
        return;
      }
      if (key === 'g' && this.opts.goToDate) {
        e.preventDefault();
        this.openGoToDate();
        return;
      }
      if (key === 'o' && this.opts.objectTree) {
        e.preventDefault();
        this.openObjectTree();
        return;
      }
      if (key === 'a' && this.opts.alerts) {
        e.preventDefault();
        const p = this.alertPrice();
        if (p !== null) this.requestAlert(p);
        return;
      }
    }
    switch (e.key) {
      case 'Delete':
      case 'Backspace':
        if (dm.selected) {
          e.preventDefault();
          dm.deleteSelected();
        }
        return;
      case 'Escape':
        closePopover();
        if (this.replay.active && !dm.creating && !dm.tool && !dm.selected) {
          this.replay.exit();
          return;
        }
        if (this.tfTypingEl) {
          this.cancelTfTyping();
          return;
        }
        if (dm.creating) dm.cancelCreation();
        else if (dm.tool) dm.setTool(null);
        else dm.select(null);
        return;
      case 'Enter':
        if (this.tfTypingEl) {
          this.applyTfTyping();
          return;
        }
        if (dm.creating) dm.finishCreation();
        return;
      case 'ArrowLeft':
        if (e.shiftKey && this.replay.state === 'on') {
          e.preventDefault();
          this.replay.prev();
          return;
        }
        this.chart.scrollBars(e.shiftKey ? 10 : 1);
        return;
      case 'ArrowRight':
        if (e.shiftKey && this.replay.state === 'on') {
          e.preventDefault();
          void this.replay.next();
          return;
        }
        this.chart.scrollBars(e.shiftKey ? -10 : -1);
        return;
      case 'ArrowUp':
        e.preventDefault();
        this.chart.zoomStep(1);
        return;
      case 'ArrowDown':
        e.preventDefault();
        if (e.shiftKey && this.replay.state === 'on') this.replay.toggle();
        else this.chart.zoomStep(-1);
        return;
    }
    if (!ctrl && !e.altKey && !e.metaKey && /^[0-9a-zA-Z]$/.test(e.key)) this.typingKey(e.key);
  }

  /**
   * Como no TradingView: um número abre "Alterar intervalo" ("15", "3h", "2D", "1W" + Enter); uma letra abre a
   * pesquisa de símbolo com essa letra. "D" e "W" sozinhos continuam a ser intervalos.
   */
  private typingKey(k: string): void {
    const tfOn = true; // escrever um intervalo funciona mesmo sem seletor (barras da aplicação)
    const search = this.opts.symbolSearch;
    if (!this.tfTypingEl) {
      if (/\d/.test(k) || (/[dwDW]/.test(k) && tfOn)) {
        if (tfOn) this.tfTypingKey(k);
        return;
      }
      if (search) this.openSymbolSearch(k);
      return;
    }
    const next = (this.tfTyping + k).toUpperCase();
    if (/^(\d+[SMHDW]?|[DW])$/.test(next)) {
      this.tfTypingKey(k);
      return;
    }
    // não é um intervalo: passa a ser uma pesquisa de símbolo com o que foi escrito
    const text = this.tfTyping + k;
    this.cancelTfTyping();
    if (search) this.openSymbolSearch(text);
  }

  /** TradingView-style: type "15" + Enter to switch interval, "4h", "D", "W". */
  private tfTypingKey(k: string): void {
    this.tfTyping += k.toUpperCase();
    if (!this.tfTypingEl) {
      this.tfTypingEl = h('div', { class: 'tc-tf-typing' });
      (this.els.chartWrap ?? this.root).append(this.tfTypingEl);
    }
    this.tfTypingEl.innerHTML = '';
    this.tfTypingEl.append(h('div', { class: 'tc-tf-typing__label' }, 'Alterar intervalo'), h('div', { class: 'tc-tf-typing__value' }, this.tfTyping));
    clearTimeout(this.tfTypingTimer);
    this.tfTypingTimer = window.setTimeout(() => this.applyTfTyping(), 2200);
  }

  private applyTfTyping(): void {
    const s = this.tfTyping;
    this.cancelTfTyping();
    const parsed = parseTimeframe(s);
    if (!parsed) return;
    const tf = this.selectableTimeframes().find((t) => t.id === parsed.id) ?? (this.opts.customTimeframes ? parsed : undefined);
    if (!tf) return;
    if (!this.selectableTimeframes().some((t) => t.id === tf.id)) this.customTf = tf.id;
    void this.setTimeframe(tf);
  }

  private cancelTfTyping(): void {
    clearTimeout(this.tfTypingTimer);
    this.tfTyping = '';
    this.tfTypingEl?.remove();
    this.tfTypingEl = null;
  }
}

function stat(label: string, value: string): HTMLElement {
  return h('div', { class: 'tc-stat' }, h('span', { class: 'tc-stat__label' }, label), h('span', { class: 'tc-stat__value' }, value));
}

function rangeBar(lo: number, hi: number, last: number): HTMLElement {
  const pct = hi > lo ? ((last - lo) / (hi - lo)) * 100 : 50;
  return h(
    'div',
    { class: 'tc-range-bar' },
    h('div', { class: 'tc-range-bar__label' }, 'Intervalo 24h'),
    h('div', { class: 'tc-range-bar__track' }, h('div', { class: 'tc-range-bar__marker', style: `left:${pct}%` })),
  );
}
