/**
 * Como pode ser um símbolo nos pedidos. As fontes usam mais do que letras e números: os futuros
 * contínuos acabam em `!` (CME_MINI:ES1!), a NSE tem `&` (NSE:ARE&M), a MEXC parênteses
 * (MEXC:GOLD(PAXG)USDT) e há moedas com nome em chinês (币安人生USDT). Um símbolo que não existe
 * é recusado depois, pela fonte.
 */
export const SYMBOL_PATTERN = /^[\p{L}\p{N}._:^=!&()-]+$/u;

/** Vários símbolos separados por vírgulas (as cotações da watchlist). */
export const SYMBOLS_PATTERN = /^[\p{L}\p{N}._:^=!&(),-]+$/u;

export const SYMBOL_MAX_LENGTH = 40;
