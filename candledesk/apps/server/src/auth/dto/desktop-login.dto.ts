import { IsOptional, IsString, MaxLength } from 'class-validator';

/** O login da app: as credenciais e a identificação da instalação. */
export class DesktopLoginDto {
  @IsString()
  username: string;

  @IsString()
  password: string;

  @IsString()
  @MaxLength(80)
  deviceName: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  platform?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  appVersion?: string;
}
