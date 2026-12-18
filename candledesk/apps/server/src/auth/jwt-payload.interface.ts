import { Role } from 'src/generated/prisma/client/client';

/** O utilizador do pedido (req.user), com o dispositivo quando vem da app. */
export interface JwtPayload {
  id: string;
  username: string;
  role: Role;
  deviceId?: string;
}

export type AuthedRequest = import('express').Request & { user: JwtPayload };
