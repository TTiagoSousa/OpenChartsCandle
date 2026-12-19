import type { Credentials, MarketSymbol, ProviderId } from '../types';
import { BinanceProvider, type BinanceOptions } from './binance';
import { BybitProvider, type BybitOptions } from './bybit';
import { CoinbaseProvider, type CoinbaseOptions } from './coinbase';
import { OkxProvider, type OkxOptions } from './okx';
import type { ListCache, MarketProvider } from './provider';
import { isPerpetual, type DerivativesSource } from './derivatives';
import { DEPTH_MAX_LEVELS, type DepthEvent } from './depth';
import { SimulatorProvider, type SimulatorOptions } from './simulator';
import { YahooProvider, type YahooOptions } from './yahoo';
import { EastmoneyProvider, type EastmoneyOptions } from './eastmoney';
import { MexcProvider, type MexcOptions } from './mexc';
import { BitgetProvider, type BitgetOptions } from './bitget';
import { BitstampProvider, type BitstampOptions } from './bitstamp';
import { HyperliquidProvider, type HyperliquidOptions } from './hyperliquid';
import { TqsdkProvider, type TqsdkOptions } from './tqsdk';
import { OandaProvider, type OandaOptions } from './oanda';
import { BiquoteProvider, type BiquoteOptions } from './biquote';
import { resolveProviderSettings, type ProviderSettingDef, type ProviderSettingValues } from './settings';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  description: string;
  /** Que campos de credenciais a fonte aceita. */
  credentialFields: ('key' | 'secret' | 'passphrase')[];
  /** Nomes próprios dos campos, quando não são "chave/segredo/frase" (por exemplo utilizador e palavra-passe). */
  credentialLabels?: Partial<Record<'key' | 'secret' | 'passphrase', string>>;
  /** As credenciais são precisas para os dados de mercado? */
  needsKey: boolean;
  /** As definições desta fonte (sessões, ajuste dos preços…), se tiver. */
  settings?: ProviderSettingDef[];
}

/** As definições do Yahoo: as mesmas do OpenBar (sessão das ações, ajuste, sessão dos futuros). */
const YAHOO_SETTINGS: ProviderSettingDef[] = [
  {
    id: 'stockSession',
    label: 'Sessão das ações dos EUA',
    hint: 'Nos intervalos intradiários.',
    options: [
      { value: 'rth', label: 'Só a sessão normal (9:30–16:00)' },
      { value: 'eth', label: 'Com pré e pós-mercado (4:00–20:00)' },
    ],
    default: 'rth',
  },
  {
    id: 'adjustment',
    label: 'Ajuste dos preços',
    hint: 'Nas velas diárias e semanais das ações e ETFs.',
    options: [
      { value: 'splits', label: 'Só desdobramentos (como o TradingView)' },
      { value: 'all', label: 'Desdobramentos e dividendos' },
    ],
    default: 'splits',
  },
  {
    id: 'futuresSession',
    label: 'Sessão dos futuros da CME',
    hint: 'Nos intervalos intradiários.',
    options: [
      { value: 'eth', label: 'Sessão eletrónica completa' },
      { value: 'rth', label: 'Só o horário normal (9:30–16:15)' },
    ],
    default: 'eth',
  },
];

/** As definições da Shinnytech: a sessão noturna dos futuros da China. */
const TQSDK_SETTINGS: ProviderSettingDef[] = [
  {
    id: 'nightSession',
    label: 'Sessão noturna',
    hint: 'Nos intervalos intradiários; as velas diárias são as da bolsa.',
    options: [
      { value: 'include', label: 'Incluir (21:00 até ao fecho)' },
      { value: 'exclude', label: 'Só a sessão de dia' },
    ],
    default: 'include',
  },
];

/** As fontes que existem. */
export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'simulator',
    name: 'Simulador',
    description: 'Mercado simulado da demo da biblioteca: 8 ativos, sempre disponível.',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'binance',
    name: 'Binance',
    description:
      'Binance pelos dados públicos: todos os pares spot em negociação (BTCUSDT) e todos os perpétuos USDⓈ-M (BTCUSDT.P). A chave só serve para confirmar a conta.',
    credentialFields: ['key', 'secret'],
    needsKey: false,
  },
  {
    id: 'bybit',
    name: 'Bybit',
    description:
      'Bybit pelos dados públicos: todos os pares spot (BYBIT:BTCUSDT) e todos os perpétuos lineares (BYBIT:BTCUSDT.P). A chave só serve para confirmar a conta.',
    credentialFields: ['key', 'secret'],
    needsKey: false,
  },
  {
    id: 'okx',
    name: 'OKX',
    description:
      'OKX pelos dados públicos: todos os pares spot (OKX:BTC-USDT) e todos os perpétuos com margem em USDT (OKX:BTC-USDT-SWAP). A chave, com segredo e frase-passe, só serve para confirmar a conta.',
    credentialFields: ['key', 'secret', 'passphrase'],
    needsKey: false,
  },
  {
    id: 'coinbase',
    name: 'Coinbase',
    description: 'Coinbase Exchange pelos dados públicos: todos os pares spot em negociação (COINBASE:BTC-USD, COINBASE:ETH-EUR…), sem chave.',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'yahoo',
    name: 'Yahoo Finance',
    description:
      'Ações e ETFs dos EUA (a lista toda da Nasdaq: NASDAQ:AAPL, AMEX:SPY), da Índia (NSE:RELIANCE), da Coreia (KRX:005930), do Japão (TSE:7203) e do Brasil, índices (SP:SPX, CBOE:VIX, TVC:NI225), 18 pares de forex (FX:EURUSD) e futuros da CME (CME_MINI:NQ1!, COMEX:GC1!) pelo Yahoo Finance, sem chave. Se o Yahoo falhar, o Sina e o Naver servem de reserva. Tempo real por consulta a cada 5 s; 1 min só nos últimos 30 dias.',
    credentialFields: [],
    needsKey: false,
    settings: YAHOO_SETTINGS,
  },
  {
    id: 'eastmoney',
    name: 'Eastmoney (China e Hong Kong)',
    description:
      'Ações A de Xangai e Shenzhen (SSE:600519, SZSE:000001), índices principais (SSE:000001, SZSE:399006, HKEX:HSI, HKEX:HSTECH), ETF e ações de Hong Kong (HKEX:00700) pelo Eastmoney, com o Tencent de reserva automática. Sem chave; preços ajustados; tempo real por consulta a cada 5 s.',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'mexc',
    name: 'MEXC',
    description: 'MEXC pelos dados públicos: todos os pares spot (MEXC:BTCUSDT) e todos os perpétuos USDT (MEXC:BTCUSDT.P), sem chave.',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'bitget',
    name: 'Bitget',
    description: 'Bitget pelos dados públicos: todos os pares spot (BITGET:BTCUSDT) e todos os perpétuos USDT (BITGET:BTCUSDT.P), sem chave.',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'bitstamp',
    name: 'Bitstamp',
    description:
      'Bitstamp pelos dados públicos: todos os pares spot (BITSTAMP:BTCUSD) e perpétuos (BITSTAMP:BTCUSD.P), histórico desde 2011, sem chave. Sem fluxo de velas: as mais recentes atualizam a cada 2 s.',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'hyperliquid',
    name: 'Hyperliquid',
    description:
      'Hyperliquid pelos dados públicos: todos os perpétuos (HYPERLIQUID:BTCUSDC.P), incluindo as ações, índices e matérias-primas dos mercados HIP-3, em tempo real, sem chave. Guarda só as últimas 5000 velas de cada intervalo.',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'biquote',
    name: 'Biquote',
    description:
      'Forex, índices e matérias-primas (ouro, prata, petróleo) pelo Biquote, sem chave (BIQUOTE:EURUSD, BIQUOTE:XAUUSD, BIQUOTE:US500…). Tempo real; histórico curto (~5 h de 1 min, ~9 dias de 1 h, ~500 dias).',
    credentialFields: [],
    needsKey: false,
  },
  {
    id: 'oanda',
    name: 'OANDA',
    description:
      'Forex, metais e CFD da tua conta OANDA (OANDA:EURUSD, OANDA:XAUUSD, OANDA:SPX500USD…), em tempo real. Precisa do token da API; o ID da conta é opcional e o ambiente é practice ou live (vazio = descobre sozinho).',
    credentialFields: ['key', 'secret', 'passphrase'],
    credentialLabels: { key: 'Token da API', secret: 'ID da conta (opcional)', passphrase: 'Ambiente: practice ou live (opcional)' },
    needsKey: true,
  },
  {
    id: 'tqsdk',
    name: 'Shinnytech (快期)',
    description:
      'Futuros da China (SHFE, DCE, CZCE, CFFEX, INE, GFEX: 77 produtos, contrato principal e meses, com sessão noturna) pelos dados da Shinnytech (TqSdk). Precisa de uma conta 快期 gratuita.',
    credentialFields: ['key', 'secret'],
    credentialLabels: { key: 'Utilizador', secret: 'Palavra-passe' },
    needsKey: true,
    settings: TQSDK_SETTINGS,
  },
];

export const providerInfo = (id: string): ProviderInfo | undefined => PROVIDERS.find((p) => p.id === id);
export const isProviderId = (id: unknown): id is ProviderId => typeof id === 'string' && PROVIDERS.some((p) => p.id === id);

/** Os valores completos das definições de uma fonte (os guardados, e os por omissão no resto). */
export const providerSettings = (id: ProviderId, raw?: unknown): ProviderSettingValues => resolveProviderSettings(providerInfo(id)?.settings, raw);

/** As definições do Yahoo nas opções da fonte. */
export function yahooSettings(values: ProviderSettingValues): Pick<YahooOptions, 'stockSession' | 'adjustment' | 'futuresSession'> {
  return {
    stockSession: values.stockSession === 'eth' ? 'eth' : 'rth',
    adjustment: values.adjustment === 'all' ? 'all' : 'splits',
    futuresSession: values.futuresSession === 'rth' ? 'rth' : 'eth',
  };
}

/** As definições da Shinnytech nas opções da fonte. */
export function tqsdkSettings(values: ProviderSettingValues): Pick<TqsdkOptions, 'nightSession'> {
  return { nightSession: values.nightSession === 'exclude' ? 'exclude' : 'include' };
}

export interface ProvidersOptions {
  simulator?: SimulatorOptions;
  binance?: BinanceOptions;
  bybit?: BybitOptions;
  okx?: OkxOptions;
  coinbase?: CoinbaseOptions;
  yahoo?: YahooOptions;
  eastmoney?: EastmoneyOptions;
  mexc?: MexcOptions;
  bitget?: BitgetOptions;
  bitstamp?: BitstampOptions;
  hyperliquid?: HyperliquidOptions;
  biquote?: BiquoteOptions;
  oanda?: OandaOptions;
  tqsdk?: TqsdkOptions;
  /** As credenciais guardadas de cada fonte (as fontes que precisam delas leem-nas quando ligam). */
  credentials?: (id: ProviderId) => Credentials | null;
  /** Onde as fontes guardam as listas lentas entre arranques (o servidor e a app usam o disco). */
  listCache?: ListCache;
  /** As definições guardadas de cada fonte (sessões, ajuste…); as opções explícitas acima ganham. */
  settings?: (id: ProviderId) => unknown;
}

export function createProviders(options: ProvidersOptions = {}): Map<ProviderId, MarketProvider> {
  const creds = (id: ProviderId) => () => options.credentials?.(id) ?? null;
  const settings = (id: ProviderId) => providerSettings(id, options.settings?.(id));
  return new Map<ProviderId, MarketProvider>([
    ['simulator', new SimulatorProvider(options.simulator)],
    ['binance', new BinanceProvider(options.binance)],
    ['bybit', new BybitProvider({ sign: options.binance?.sign, ...options.bybit })],
    ['okx', new OkxProvider({ sign: options.binance?.sign, ...options.okx })],
    ['coinbase', new CoinbaseProvider(options.coinbase)],
    ['yahoo', new YahooProvider({ ...yahooSettings(settings('yahoo')), ...options.yahoo })],
    ['eastmoney', new EastmoneyProvider({ listCache: options.listCache, ...options.eastmoney })],
    ['mexc', new MexcProvider(options.mexc)],
    ['bitget', new BitgetProvider(options.bitget)],
    ['bitstamp', new BitstampProvider(options.bitstamp)],
    ['hyperliquid', new HyperliquidProvider(options.hyperliquid)],
    ['biquote', new BiquoteProvider(options.biquote)],
    ['oanda', new OandaProvider({ credentials: creds('oanda'), ...options.oanda })],
    ['tqsdk', new TqsdkProvider({ credentials: creds('tqsdk'), ...tqsdkSettings(settings('tqsdk')), ...options.tqsdk })],
  ]);
}

/**
 * Junta as fontes ativas num só mercado: a lista de símbolos de todas e, para cada símbolo,
 * a fonte que o serve. Os símbolos são únicos entre fontes: os do simulador têm SIM no nome, os
 * da Bybit, da OKX e da Coinbase o prefixo da bolsa (BYBIT:BTCUSDT, BYBIT:BTCUSDT.P,
 * OKX:BTC-USDT, OKX:BTC-USDT-SWAP, COINBASE:BTC-USD); os da Binance e do Yahoo ficam como a bolsa
 * os escreve, porque não chocam (os perpétuos da Binance com o sufixo .P: BTCUSDT.P).
 *
 * As listas das bolsas têm milhares de símbolos: pedem-se às fontes ao mesmo tempo e, enquanto
 * nenhuma mudar (as fontes guardam-nas 6 h), devolve-se a mesma lista sem refazer o índice.
 */
export class Market {
  private symbolIndex = new Map<string, ProviderId>();
  /** A última lista junta e as listas de cada fonte de onde veio. */
  private cache: { ids: ProviderId[]; lists: (MarketSymbol[] | null)[]; out: MarketSymbol[] } | null = null;

  constructor(
    private readonly providers: Map<ProviderId, MarketProvider>,
    private readonly isEnabled: (id: ProviderId) => boolean = () => true,
  ) {}

  async symbols(): Promise<MarketSymbol[]> {
    const active = [...this.providers].filter(([id]) => this.isEnabled(id));
    // Uma fonte em baixo não tira os símbolos às outras.
    const lists = await Promise.all(active.map(([, p]) => p.symbols().catch(() => null)));
    const ids = active.map(([id]) => id);
    const cached = this.cache;
    if (cached && cached.ids.length === ids.length && ids.every((id, i) => cached.ids[i] === id && cached.lists[i] === lists[i])) {
      return cached.out;
    }
    const out: MarketSymbol[] = [];
    lists.forEach((list, i) => {
      if (!list) return;
      for (const s of list) {
        this.symbolIndex.set(s.symbol, ids[i]);
        out.push(s);
      }
    });
    this.cache = { ids, lists, out };
    return out;
  }

  /** A fonte de um símbolo, se estiver ativa. */
  async providerFor(symbol: string): Promise<MarketProvider> {
    if (!this.symbolIndex.has(symbol)) await this.symbols();
    // Um símbolo fora das listas, mas com o prefixo de uma bolsa (BYBIT:ADAUSDT), vai para essa fonte.
    const id = this.symbolIndex.get(symbol) ?? [...this.providers.values()].find((p) => p.owns?.(symbol))?.id;
    if (!id) throw new Error(`Símbolo desconhecido: ${symbol}`);
    if (!this.isEnabled(id)) throw new Error(`A fonte ${id} está desligada`);
    const provider = this.providers.get(id);
    if (!provider) throw new Error(`Fonte em falta: ${id}`);
    return provider;
  }

  /**
   * A fonte de funding, posições em aberto e liquidações de um perpétuo; null se não for um
   * perpétuo ou se a bolsa dele não tiver estes dados (ex.: Bitstamp).
   */
  async derivativesFor(symbol: string): Promise<{ provider: ProviderId; source: DerivativesSource } | null> {
    if (!isPerpetual(symbol)) return null;
    const provider = await this.providerFor(symbol);
    return provider.derivatives ? { provider: provider.id, source: provider.derivatives } : null;
  }

  /** A fonte do livro de ordens de um símbolo, ou null se a bolsa dele não tem livro. */
  async depthProviderFor(symbol: string): Promise<MarketProvider | null> {
    const provider = await this.providerFor(symbol);
    return provider.subscribeDepth ? provider : null;
  }

  /**
   * O livro de ordens de um símbolo (os `levels` melhores de cada lado, até 4 vezes por segundo).
   * Um símbolo desconhecido ou sem livro chega como evento de erro, para a app o dizer.
   */
  subscribeDepth(symbol: string, levels: number, emit: (event: DepthEvent) => void): () => void {
    const n = Math.min(DEPTH_MAX_LEVELS, Math.max(1, Math.floor(levels) || 50));
    let stop: (() => void) | null = null;
    let closed = false;
    this.depthProviderFor(symbol).then(
      (provider) => {
        if (closed) return;
        if (!provider?.subscribeDepth) return emit({ type: 'error', message: `Sem livro de ordens para ${symbol}` });
        stop = provider.subscribeDepth(symbol, n, (depth) => emit({ type: 'depth', depth }));
      },
      (error: unknown) => {
        if (!closed) emit({ type: 'error', message: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      closed = true;
      stop?.();
    };
  }

  provider(id: ProviderId): MarketProvider | undefined {
    return this.providers.get(id);
  }

  /** As credenciais de uma fonte mudaram: as que estão ligadas voltam a entrar com as novas. */
  credentialsChanged(id: ProviderId): void {
    this.providers.get(id)?.credentialsChanged?.();
  }

  /**
   * As definições de uma fonte mudaram: a fonte passa a usá-las e os gráficos abertos voltam a
   * pedir o histórico (`onResync`). Os valores em falta ficam com o valor por omissão.
   */
  settingsChanged(id: ProviderId, values: unknown): void {
    this.providers.get(id)?.settingsChanged?.(providerSettings(id, values));
  }

  all(): MarketProvider[] {
    return [...this.providers.values()];
  }

  close(): void {
    for (const p of this.providers.values()) p.close?.();
  }
}
