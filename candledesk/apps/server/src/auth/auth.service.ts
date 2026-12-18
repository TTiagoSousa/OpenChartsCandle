import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { UserRepository } from 'src/user/user.repository';
import { DeviceService } from 'src/device/device.service';
import { Role } from 'src/generated/prisma/client/client';
import { signDesktopToken, signSession } from './helpers/signTokens';
import { DesktopLoginDto } from './dto/desktop-login.dto';

export interface AuthUser {
  id: string;
  username: string;
  role: Role;
  tokenVersion: number;
}

@Injectable()
export class AuthService {
  constructor(
    private readonly users: UserRepository,
    private readonly devices: DeviceService,
    private readonly jwt: JwtService,
  ) {}

  async validateUser(username: string, password: string): Promise<AuthUser | null> {
    const user = await this.users.findByUsername(username);
    if (!user) return null;
    if (!(await bcrypt.compare(password, user.hashedPassword))) return null;
    return { id: user.id, username: user.username, role: user.role, tokenVersion: user.tokenVersion };
  }

  session(user: AuthUser): string {
    return signSession(user, this.jwt);
  }

  /** O login da app: regista o dispositivo e devolve um token ligado a ele. */
  async desktopLogin(user: AuthUser, dto: DesktopLoginDto, ip: string | null) {
    const device = await this.devices.create({
      userId: user.id,
      name: dto.deviceName,
      platform: dto.platform ?? 'desconhecida',
      appVersion: dto.appVersion ?? '?',
      lastIp: ip,
    });
    return {
      token: signDesktopToken(user, device.id, this.jwt),
      deviceId: device.id,
      user: { id: user.id, username: user.username, role: user.role },
    };
  }

  /** Sair do admin sobe o tokenVersion: termina as sessões do admin e da app, em todo o lado. */
  async logoutEverywhere(userId: string) {
    await this.users.incrementTokenVersion(userId);
  }
}
