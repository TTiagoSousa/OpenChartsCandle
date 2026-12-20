import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { BarsQueryDto, QuotesQueryDto } from './market.dto';
import { DepthQueryDto } from './depth-options.dto';

/** Símbolos reais das fontes que a regra antiga recusava (os futuros não carregavam no modo servidor). */
const REAL = [
  'CME_MINI:ES1!',
  'CBOT:ZC1!',
  'NYMEX:CL1!',
  'NSE:ARE&M',
  'MEXC:GOLD(PAXG)USDT',
  '币安人生USDT',
  'BITGET:哈基米USDT.P',
  'BINANCE:BTCUSDT.P',
  '^GSPC',
  'EURUSD=X',
  'SSE:600519',
];

const errors = async <T extends object>(cls: new () => T, plain: object) => (await validate(plainToInstance(cls, plain))).map((e) => e.property);

describe('símbolos nos pedidos', () => {
  it.each(REAL)('aceita %s nas velas e no livro', async (symbol) => {
    expect(await errors(BarsQueryDto, { symbol, tf: '60', to: '1700000000', countBack: '300' })).toEqual([]);
    expect(await errors(DepthQueryDto, { symbol })).toEqual([]);
  });

  it('aceita a lista da watchlist com futuros e símbolos com &', async () => {
    expect(await errors(QuotesQueryDto, { symbols: REAL.join(',') })).toEqual([]);
  });

  it.each(['ES1!/../x', 'AAPL?x=1', 'A B', '<script>', 'A'.repeat(41)])('recusa %s', async (symbol) => {
    expect(await errors(BarsQueryDto, { symbol, tf: '60', to: '1700000000', countBack: '300' })).toEqual(['symbol']);
  });
});
