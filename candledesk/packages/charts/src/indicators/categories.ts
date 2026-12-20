/** As secções do diálogo dos indicadores, como as do TradingView. */
export type IndicatorCategory = 'ma' | 'trend' | 'osc' | 'volume' | 'volatility' | 'bands' | 'profile';

export const INDICATOR_CATEGORY_LABELS: Record<IndicatorCategory, string> = {
  ma: 'Médias móveis',
  trend: 'Tendência',
  osc: 'Osciladores',
  volume: 'Volume',
  volatility: 'Volatilidade',
  bands: 'Bandas e canais',
  profile: 'Perfis de volume',
};

const BY_CATEGORY: Record<IndicatorCategory, string[]> = {
  ma: ['sma', 'ema', 'wma', 'vwma', 'hma', 'dema', 'tema', 'smma', 'mgd', 'alma', 'lsma'],
  trend: ['supertrend', 'sar', 'dmi', 'adx', 'aroon', 'ichimoku', 'alligator', 'vortex', 'chop'],
  osc: ['rsi', 'macd', 'stoch', 'stochrsi', 'cci', 'willr', 'mfi', 'mom', 'roc', 'ao', 'uo', 'trix', 'tsi', 'cmo', 'dpo', 'coppock', 'fisher', 'rvi', 'bop'],
  volume: ['volume', 'vwap', 'obv', 'cmf', 'ad', 'chaikinosc', 'efi', 'eom', 'pvt'],
  volatility: ['atr', 'hv', 'bbw', 'bbr'],
  bands: ['bb', 'kc', 'dc', 'env'],
  profile: ['svp', 'vrvp'],
};

const CATEGORY_OF = new Map<string, IndicatorCategory>();
for (const [cat, types] of Object.entries(BY_CATEGORY) as [IndicatorCategory, string[]][]) for (const t of types) CATEGORY_OF.set(t, cat);

/** Junta categorias de outros ficheiros de indicadores. */
export function addIndicatorCategories(map: Record<string, IndicatorCategory>): void {
  for (const [t, c] of Object.entries(map)) CATEGORY_OF.set(t, c);
}

/** A secção de um indicador; os que não estão em nenhuma ficam só em "Todos". */
export function indicatorCategory(type: string): IndicatorCategory | null {
  return CATEGORY_OF.get(type) ?? null;
}
