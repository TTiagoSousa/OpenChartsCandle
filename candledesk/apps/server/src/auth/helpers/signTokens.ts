import { JwtService } from '@nestjs/jwt';
import { Role } from 'src/generated/prisma/client/client';
import { DESKTOP_AUDIENCE, DESKTOP_TOKEN_DAYS, SESSION_AUDIENCE } from '../token-audience';

interface TokenUser {
  id: string;
  username: string;
  role: Role;
  tokenVersion: number;
}

/**
 * Assina o cookie de sessão do admin. O `ver` é o tokenVersion do utilizador neste momento:
 * sair (ou mudar a password) sobe-o e as sessões assinadas antes deixam de valer. O `at` é a
 * hora do login (segundos): as renovações guardam-na, para a sessão ter um fim absoluto.
 */
export function signSession(user: TokenUser, jwt: JwtService, authTime = Math.floor(Date.now() / 1000)): string {
  return jwt.sign(
    { sub: user.id, username: user.username, role: user.role, ver: user.tokenVersion, at: authTime },
    { audience: SESSION_AUDIENCE },
  );
}

/** O token de uma instalação da app, ligado ao dispositivo (`dev`). */
export function signDesktopToken(user: TokenUser, deviceId: string, jwt: JwtService): string {
  return jwt.sign(
    { sub: user.id, username: user.username, role: user.role, ver: user.tokenVersion, dev: deviceId },
    { audience: DESKTOP_AUDIENCE, expiresIn: DESKTOP_TOKEN_DAYS * 86400 },
  );
}
