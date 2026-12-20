import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { OPEN_INTEREST_PERIODS, type OpenInterestPeriod } from '@candledesk/shared';
import { SYMBOL_MAX_LENGTH, SYMBOL_PATTERN } from './symbol';

export class DerivativesQueryDto {
  @IsString()
  @MaxLength(SYMBOL_MAX_LENGTH)
  @Matches(SYMBOL_PATTERN)
  symbol: string;
}

export class FundingHistoryQueryDto extends DerivativesQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class OpenInterestHistoryQueryDto extends FundingHistoryQueryDto {
  @IsIn(OPEN_INTEREST_PERIODS)
  period: OpenInterestPeriod;
}
