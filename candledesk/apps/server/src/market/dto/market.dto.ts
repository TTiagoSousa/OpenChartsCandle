import { Type } from 'class-transformer';
import { IsIn, IsInt, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { TIMEFRAME_SECONDS } from '@candledesk/shared';

const TF_VALUES = Object.values(TIMEFRAME_SECONDS);

export class StreamQueryDto {
  @IsString()
  @MaxLength(30)
  @Matches(/^[A-Z0-9._:^=-]+$/i)
  symbol: string;

  @Type(() => Number)
  @IsIn(TF_VALUES)
  tf: number;
}

export class BarsQueryDto extends StreamQueryDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  to: number;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5000)
  countBack: number;
}

export class QuotesQueryDto {
  /** Símbolos separados por vírgulas. */
  @IsString()
  @MaxLength(2000)
  @Matches(/^[A-Z0-9._:^=,-]+$/i)
  symbols: string;
}
