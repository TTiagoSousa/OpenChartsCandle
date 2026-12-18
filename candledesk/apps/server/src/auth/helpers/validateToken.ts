import { UnauthorizedException } from '@nestjs/common';
import { Role } from 'src/generated/prisma/client/client';
import { JwtPayload } from '../jwt-payload.interface';
import { SESSION_ABSOLUTE_MS } from '../session-cookie';
import { DESKTOP_AUDIENCE, SESSION_AUDIENCE } from '../token-audience';

export interface TokenPayload {
  sub?: unknown;
  username?: unknown;
  role?: unknown;
  ver?: unknown;
  aud?: unknown;
  iat?: unknown;
  /** A hora do login (segundos), nas sessões do admin. */
  at?: unknown;
  /** O dispositivo, nos tokens da app. */
  dev?: unknown;
}

export interface TokenLookups {
  findUser(id: string): Promise<{ id: string; username: string; role: Role; tokenVersion: number } | null>;
  /** O dispositivo existe e é deste utilizador? */
  deviceBelongsTo(deviceId: string, userId: string): Promise<boolean>;
}

const ROLES = Object.values(Role) as string[];

const hasAudience = (aud: unknown, wanted: string) => (Array.isArray(aud) ? aud.includes(wanted) : aud === wanted);

export function isDesktopToken(payload: TokenPayload): boolean {
  return hasAudience(payload.aud, DESKTOP_AUDIENCE);
}

/**
 * O que o JwtStrategy faz a cada pedido: o token tem de ser de sessão ou da app, o utilizador
 * tem de existir com o mesmo tokenVersion e, na app, o dispositivo tem de existir. O role vem
 * da base de dados e não do token: um utilizador despromovido perde logo o acesso ao admin.
 */
export async function validateToken(payload: TokenPayload, lookups: TokenLookups, now = Date.now()): Promise<JwtPayload> {
  const desktop = isDesktopToken(payload);
  if (
    (!desktop && !hasAudience(payload.aud, SESSION_AUDIENCE)) ||
    typeof payload.sub !== 'string' ||
    !payload.sub ||
    typeof payload.role !== 'string' ||
    !ROLES.includes(payload.role) ||
    typeof payload.ver !== 'number'
  ) {
    throw new UnauthorizedException('Sessão inválida. Volta a entrar.');
  }

  if (!desktop) {
    const authTime = typeof payload.at === 'number' ? payload.at : typeof payload.iat === 'number' ? payload.iat : null;
    if (authTime !== null && now - authTime * 1000 > SESSION_ABSOLUTE_MS) {
      throw new UnauthorizedException('A sessão terminou. Volta a entrar.');
    }
  }

  const user = await lookups.findUser(payload.sub);
  if (!user || user.tokenVersion !== payload.ver) {
    throw new UnauthorizedException('A sessão terminou. Volta a entrar.');
  }

  if (desktop) {
    if (typeof payload.dev !== 'string' || !(await lookups.deviceBelongsTo(payload.dev, user.id))) {
      throw new UnauthorizedException('Este dispositivo foi desligado do servidor. Volta a entrar.');
    }
    return { id: user.id, username: user.username, role: user.role, deviceId: payload.dev };
  }
  return { id: user.id, username: user.username, role: user.role };
}
