import { Type } from 'class-transformer';
import { IsBoolean, IsInt, IsObject, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class SetEnabledDto {
  @IsBoolean()
  enabled: boolean;
}

/** As definições a mudar: id da definição → valor (o serviço valida contra o `registry.ts`). */
export class SetSettingsDto {
  @IsObject()
  values: Record<string, string>;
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
