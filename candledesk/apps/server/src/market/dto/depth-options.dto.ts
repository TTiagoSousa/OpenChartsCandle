import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { DEPTH_MAX_LEVELS, OPTIONS_CURRENCIES, type OptionsCurrency } from '@candledesk/shared';
import { SYMBOL_MAX_LENGTH, SYMBOL_PATTERN } from './symbol';

export class DepthQueryDto {
  @IsString()
  @MaxLength(SYMBOL_MAX_LENGTH)
  @Matches(SYMBOL_PATTERN)
  symbol: string;

  /** Níveis de cada lado (por omissão 100). */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(DEPTH_MAX_LEVELS)
  levels?: number;
}

export class OptionsQueryDto {
  @IsIn(OPTIONS_CURRENCIES)
  currency: OptionsCurrency;
}
