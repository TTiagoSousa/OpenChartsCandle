import type { MarketSymbol } from '../types';
import { timeoutSignal } from './provider';

/**
 * As listas de instrumentos das bolsas (todos os pares spot e perpétuos, como na pesquisa do
 * TradingView), carregadas em tempo de execução e guardadas em memória. Cada lista tem uma de
 * recurso (a estática): se a bolsa não responder, fica a última boa ou a de recurso, por isso
 * `symbols()` nunca falha e a app abre sem rede.
 */

/** De quanto em quanto tempo se voltam a pedir as listas. */
export const CATALOG_TTL_MS = 6 * 3600_000;
/** Depois de uma falha, espera-se isto antes de tentar outra vez. */
const RETRY_MS = 60_000;
/** O tempo máximo para carregar uma lista (a da Binance spot tem alguns MB). */
const LOAD_TIMEOUT_MS = 20_000;

/** Os nomes das moedas como o TradingView os escreve ("Bitcoin / TetherUS"). Pela ordem de relevância. */
export const COIN_NAMES: Record<string, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  USDT: 'TetherUS',
  SOL: 'Solana',
  XRP: 'XRP',
  BNB: 'Binance Coin',
  USDC: 'USD Coin',
  DOGE: 'Dogecoin',
  ADA: 'Cardano',
  TRX: 'TRON',
  AVAX: 'Avalanche',
  LINK: 'Chainlink',
  TON: 'Toncoin',
  DOT: 'Polkadot',
  SHIB: 'Shiba Inu',
  LTC: 'Litecoin',
  BCH: 'Bitcoin Cash',
  SUI: 'Sui',
  NEAR: 'NEAR Protocol',
  UNI: 'Uniswap',
  APT: 'Aptos',
  XLM: 'Stellar',
  ATOM: 'Cosmos',
  ETC: 'Ethereum Classic',
  HBAR: 'Hedera',
  FIL: 'Filecoin',
  ARB: 'Arbitrum',
  OP: 'Optimism',
  ICP: 'Internet Computer',
  INJ: 'Injective',
  AAVE: 'Aave',
  PEPE: 'Pepe',
  WIF: 'dogwifhat',
  BONK: 'Bonk',
  RENDER: 'Render',
  FET: 'Fetch.ai',
  TAO: 'Bittensor',
  SEI: 'Sei',
  TIA: 'Celestia',
  STX: 'Stacks',
  IMX: 'Immutable',
  MKR: 'Maker',
  LDO: 'Lido DAO',
  GRT: 'The Graph',
  ALGO: 'Algorand',
  VET: 'VeChain',
  XMR: 'Monero',
  EOS: 'EOS',
  XTZ: 'Tezos',
  SAND: 'The Sandbox',
  MANA: 'Decentraland',
  AXS: 'Axie Infinity',
  CRV: 'Curve DAO',
  POL: 'Polygon',
  MATIC: 'Polygon',
  JUP: 'Jupiter',
  ENA: 'Ethena',
  ONDO: 'Ondo',
  HYPE: 'Hyperliquid',
  TRUMP: 'Official Trump',
  WLD: 'Worldcoin',
  KAS: 'Kaspa',
  // Stablecoins e moedas fiduciárias (do lado da cotação).
  USD: 'U.S. Dollar',
  FDUSD: 'First Digital USD',
  DAI: 'Dai',
  TUSD: 'TrueUSD',
  USDE: 'Ethena USDe',
  PYUSD: 'PayPal USD',
  BUSD: 'Binance USD',
  EUR: 'Euro',
  GBP: 'British Pound',
  JPY: 'Japanese Yen',
  TRY: 'Turkish Lira',
  BRL: 'Brazilian Real',
  AUD: 'Australian Dollar',
  CAD: 'Canadian Dollar',
  CHF: 'Swiss Franc',
  MXN: 'Mexican Peso',
  ARS: 'Argentine Peso',
  PLN: 'Polish Zloty',
  ZAR: 'South African Rand',
  UAH: 'Ukrainian Hryvnia',
  RON: 'Romanian Leu',
  CZK: 'Czech Koruna',
  COP: 'Colombian Peso',
  IDR: 'Indonesian Rupiah',
  SGD: 'Singapore Dollar',
  HKD: 'Hong Kong Dollar',
  KRW: 'South Korean Won',
};

const RANK = new Map(Object.keys(COIN_NAMES).map((k, i) => [k, i]));
/** As cotações mais usadas primeiro (BTCUSDT antes de BTCTRY). */
const QUOTE_RANK = new Map(['USDT', 'USD', 'USDC', 'FDUSD', 'EUR', 'BTC', 'ETH'].map((k, i) => [k, i]));

/** "Bitcoin / TetherUS" (e "… Perpetual" nos perpétuos); as moedas que não estão no mapa ficam como a bolsa as escreve. */
export function pairName(base: string, quote: string, perpetual = false): string {
  const b = COIN_NAMES[base.toUpperCase()] ?? base;
  const q = COIN_NAMES[quote.toUpperCase()] ?? quote;
  return `${b} / ${q}${perpetual ? ' Perpetual' : ''}`;
}

/**
 * Um par já no formato das fontes. `type` é 'crypto' no spot e 'futures' nos perpétuos;
 * `currency` é a moeda da cotação.
 */
export function pairSymbol(
  provider: MarketSymbol['provider'],
  exchange: string,
  symbol: string,
  base: string,
  quote: string,
  precision: number,
  perpetual = false,
): MarketSymbol & { base: string } {
  return {
    symbol,
    name: pairName(base, quote, perpetual),
    exchange,
    type: perpetual ? 'futures' : 'crypto',
    precision,
    currency: quote.toUpperCase(),
    timezone: 'Etc/UTC',
    provider,
    base: base.toUpperCase(),
  };
}

/** Ordena como uma pesquisa: as moedas conhecidas primeiro, e dentro delas as cotações mais usadas. */
export function sortPairs<T extends MarketSymbol & { base?: string }>(list: T[]): MarketSymbol[] {
  const key = (s: T) => [RANK.get(s.base ?? '') ?? 10_000, QUOTE_RANK.get(s.currency ?? '') ?? 100] as const;
  return list
    .map((s) => ({ s, k: key(s) }))
    .sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1] || (a.s.symbol < b.s.symbol ? -1 : a.s.symbol > b.s.symbol ? 1 : 0))
    .map(({ s }) => {
      // O `base` só serve para ordenar: não vai para a app.
      const { base: _base, ...rest } = s;
      return rest;
    });
}

/** Uma parte do catálogo (por exemplo, o spot ou os perpétuos de uma bolsa). */
export interface CatalogPart {
  load: (signal: AbortSignal) => Promise<MarketSymbol[]>;
  /** A lista de recurso, enquanto não houver uma boa. */
  fallback: MarketSymbol[];
}

export interface CatalogOptions {
  ttlMs?: number;
  retryMs?: number;
  timeoutMs?: number;
  /** Para os testes: outro relógio (ms). */
  now?: () => number;
}

interface PartState {
  list: MarketSymbol[];
  good: boolean;
  loadedAt: number;
  failedAt: number;
  pending: Promise<void> | null;
}

export class SymbolCatalog {
  private states: PartState[];
  private merged: MarketSymbol[] = [];
  private index = new Map<string, MarketSymbol>();
  private ready: Promise<void> | null = null;
  private loaded = false;
  private ttl: number;
  private retry: number;
  private timeout: number;
  private now: () => number;

  constructor(
    private readonly parts: CatalogPart[],
    options: CatalogOptions = {},
  ) {
    this.ttl = options.ttlMs ?? CATALOG_TTL_MS;
    this.retry = options.retryMs ?? RETRY_MS;
    this.timeout = options.timeoutMs ?? LOAD_TIMEOUT_MS;
    this.now = options.now ?? Date.now;
    this.states = parts.map((p) => ({ list: p.fallback, good: false, loadedAt: -Infinity, failedAt: -Infinity, pending: null }));
    this.rebuild();
  }

  /**
   * A lista completa. Na primeira vez espera pelas bolsas; depois devolve logo a que tem e, se
   * já passou o prazo, atualiza-a em fundo. Carregamentos ao mesmo tempo partilham o pedido.
   */
  async list(): Promise<MarketSymbol[]> {
    const refresh = this.refresh();
    if (!this.loaded) {
      this.ready ??= refresh.then(() => {
        this.loaded = true;
      });
      await this.ready;
    }
    return this.merged;
  }

  /** A lista que já se tem, sem pedir nada. */
  current(): MarketSymbol[] {
    return this.merged;
  }

  has(symbol: string): boolean {
    return this.index.has(symbol);
  }

  get(symbol: string): MarketSymbol | undefined {
    return this.index.get(symbol);
  }

  private refresh(): Promise<void> {
    return Promise.all(this.parts.map((_, i) => this.refreshPart(i))).then(() => undefined);
  }

  private refreshPart(i: number): Promise<void> {
    const s = this.states[i];
    if (s.pending) return s.pending;
    const now = this.now();
    const due = s.good ? now - s.loadedAt >= this.ttl : now - s.failedAt >= this.retry;
    if (!due) return Promise.resolve();
    s.pending = (async () => {
      try {
        const list = await this.parts[i].load(timeoutSignal(this.timeout));
        if (!list.length) throw new Error('Lista vazia');
        s.list = list;
        s.good = true;
        s.loadedAt = this.now();
        this.rebuild();
      } catch {
        // Fica a última boa (ou a de recurso) e tenta-se outra vez mais tarde.
        s.failedAt = this.now();
      } finally {
        s.pending = null;
      }
    })();
    return s.pending;
  }

  /** Junta as partes numa lista nova (outra referência: o `Market` vê que mudou). */
  private rebuild(): void {
    const index = new Map<string, MarketSymbol>();
    const merged: MarketSymbol[] = [];
    for (const s of this.states) {
      for (const sym of s.list) {
        if (index.has(sym.symbol)) continue;
        index.set(sym.symbol, sym);
        merged.push(sym);
      }
    }
    this.index = index;
    this.merged = merged;
  }
}
