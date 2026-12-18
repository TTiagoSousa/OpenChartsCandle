import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class SetEnabledDto {
  @IsBoolean()
  enabled: boolean;
}

export class CredentialsDto {
  @IsString()
  @MinLength(4)
  @MaxLength(500)
  key: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  secret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  passphrase?: string;
}

export class HistoryQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(168)
  hours?: number;
}
