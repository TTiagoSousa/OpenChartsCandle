import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { DEPTH_MAX_LEVELS, OPTIONS_CURRENCIES, type OptionsCurrency } from '@candledesk/shared';

export class DepthQueryDto {
  @IsString()
  @MaxLength(30)
  @Matches(/^[A-Z0-9._:^=-]+$/i)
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
