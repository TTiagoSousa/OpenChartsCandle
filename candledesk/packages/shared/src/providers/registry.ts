import type { MarketSymbol, ProviderId } from '../types';
import { BinanceProvider, type BinanceOptions } from './binance';
import { BybitProvider, type BybitOptions } from './bybit';
import { CoinbaseProvider, type CoinbaseOptions } from './coinbase';
import { OkxProvider, type OkxOptions } from './okx';
import type { MarketProvider } from './provider';
import { SimulatorProvider, type SimulatorOptions } from './simulator';
import { YahooProvider, type YahooOptions } from './yahoo';

export interface ProviderInfo {
  id: ProviderId;
  name: string;
  description: string;
  /** Que campos de credenciais a fonte aceita. */
  credentialFields: ('key' | 'secret' | 'passphrase')[];
  /** As credenciais são precisas para os dados de mercado? */
  needsKey: boolean;
}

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
    description: 'Ações, índices, forex e futuros pelo Yahoo Finance (AAPL, SPY, ^GSPC, EURUSD=X, GC=F…), sem chave. Tempo real por consulta a cada 5 s; 1 min só nos últimos 30 dias.',
    credentialFields: [],
    needsKey: false,
  },
];

export const providerInfo = (id: string): ProviderInfo | undefined => PROVIDERS.find((p) => p.id === id);
export const isProviderId = (id: unknown): id is ProviderId => typeof id === 'string' && PROVIDERS.some((p) => p.id === id);

export interface ProvidersOptions {
  simulator?: SimulatorOptions;
  binance?: BinanceOptions;
  bybit?: BybitOptions;
  okx?: OkxOptions;
  coinbase?: CoinbaseOptions;
  yahoo?: YahooOptions;
}

export function createProviders(options: ProvidersOptions = {}): Map<ProviderId, MarketProvider> {
  return new Map<ProviderId, MarketProvider>([
    ['simulator', new SimulatorProvider(options.simulator)],
    ['binance', new BinanceProvider(options.binance)],
    ['bybit', new BybitProvider({ sign: options.binance?.sign, ...options.bybit })],
    ['okx', new OkxProvider({ sign: options.binance?.sign, ...options.okx })],
    ['coinbase', new CoinbaseProvider(options.coinbase)],
    ['yahoo', new YahooProvider(options.yahoo)],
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

  provider(id: ProviderId): MarketProvider | undefined {
    return this.providers.get(id);
  }

  all(): MarketProvider[] {
    return [...this.providers.values()];
  }

  close(): void {
    for (const p of this.providers.values()) p.close?.();
  }
}
