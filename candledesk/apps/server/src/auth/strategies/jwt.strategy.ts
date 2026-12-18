import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Request } from 'express';
import { JwtPayload } from '../jwt-payload.interface';
import { SESSION_COOKIE, SESSION_MAX_AGE_MS, SESSION_RENEW_AFTER_MS, sessionCookieOptions } from '../session-cookie';
import { DESKTOP_AUDIENCE, SESSION_AUDIENCE } from '../token-audience';
import { TokenPayload, isDesktopToken, validateToken } from '../helpers/validateToken';
import { signSession } from '../helpers/signTokens';
import { UserRepository } from 'src/user/user.repository';
import { DeviceService } from 'src/device/device.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly users: UserRepository,
    private readonly devices: DeviceService,
    private readonly jwt: JwtService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        (req: Request) => (req?.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE] ?? null,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: config.get<string>('JWT_SECRET')!,
      audience: [SESSION_AUDIENCE, DESKTOP_AUDIENCE],
      algorithms: ['HS256'],
      passReqToCallback: true,
    });
  }

  /**
   * Valida o token. Nas sessões do admin com mais de uma hora manda um cookie renovado: quem usa
   * o admin não sai ao fim de SESSION_IDLE_MS; quem o deixa parado, sai. Na app, regista a hora a
   * que o dispositivo foi visto (para a lista de dispositivos).
   */
  async validate(req: Request, payload: TokenPayload): Promise<JwtPayload> {
    const user = await validateToken(payload, {
      findUser: (id) => this.users.findSessionById(id),
      deviceBelongsTo: (deviceId, userId) => this.devices.belongsTo(deviceId, userId),
    });

    if (isDesktopToken(payload)) {
      void this.devices.touch(user.deviceId!, req.ip ?? null);
      return user;
    }

    if (typeof payload.iat === 'number' && typeof payload.ver === 'number' && Date.now() - payload.iat * 1000 >= SESSION_RENEW_AFTER_MS) {
      const authTime = typeof payload.at === 'number' ? payload.at : payload.iat;
      const renewed = signSession({ ...user, tokenVersion: payload.ver }, this.jwt, authTime);
      if (req.res && !req.res.headersSent) {
        req.res.cookie(SESSION_COOKIE, renewed, { ...sessionCookieOptions(req), maxAge: SESSION_MAX_AGE_MS });
      }
    }
    return user;
  }
}
