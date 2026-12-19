import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { OPEN_INTEREST_PERIODS, type OpenInterestPeriod } from '@candledesk/shared';

export class DerivativesQueryDto {
  @IsString()
  @MaxLength(40)
  @Matches(/^[A-Z0-9._:^=-]+$/i)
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
