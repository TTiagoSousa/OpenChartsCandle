import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Request, Response } from 'express';
import { Role } from 'src/generated/prisma/client/client';
import { DeviceService } from 'src/device/device.service';
import { AuthService, AuthUser } from './auth.service';
import { LocalAuthGuard } from './guards/local-auth.guard';
import { Authenticated } from './guards/admin.guard';
import { CurrentUser } from './decorators/current-user.decorator';
import { JwtPayload } from './jwt-payload.interface';
import { SESSION_COOKIE, SESSION_MAX_AGE_MS, sessionCookieOptions } from './session-cookie';
import { DesktopLoginDto } from './dto/desktop-login.dto';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly devices: DeviceService,
  ) {}

  /** O login do admin (cookie). Só administradores: os outros usam a app. */
  @UseGuards(LocalAuthGuard)
  @Post('login')
  @HttpCode(200)
  login(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const user = req.user as AuthUser;
    if (user.role !== Role.ADMIN) throw new ForbiddenException('Só os administradores entram no admin. Usa a app.');
    res.cookie(SESSION_COOKIE, this.auth.session(user), { ...sessionCookieOptions(req), maxAge: SESSION_MAX_AGE_MS });
    return { id: user.id, username: user.username, role: user.role };
  }

  @Authenticated()
  @Post('logout')
  @HttpCode(200)
  async logout(@CurrentUser() user: JwtPayload, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logoutEverywhere(user.id);
    res.clearCookie(SESSION_COOKIE, sessionCookieOptions(req));
    return { ok: true };
  }

  @Authenticated()
  @Get('me')
  me(@CurrentUser() user: JwtPayload) {
    return user;
  }

  /** O login da app: devolve um token (Bearer) ligado a este dispositivo. */
  @UseGuards(LocalAuthGuard)
  @Post('token')
  @HttpCode(200)
  token(@Req() req: Request, @Body() dto: DesktopLoginDto) {
    return this.auth.desktopLogin(req.user as AuthUser, dto, req.ip ?? null);
  }

  /** A app desliga-se: apaga o dispositivo, o token deixa logo de valer. */
  @Authenticated()
  @Delete('token')
  @HttpCode(200)
  async revoke(@CurrentUser() user: JwtPayload) {
    if (user.deviceId) await this.devices.remove(user.deviceId);
    return { ok: true };
  }
}
