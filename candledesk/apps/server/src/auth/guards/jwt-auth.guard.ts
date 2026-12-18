import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/** A sessão do admin (cookie) ou o token da app (Authorization: Bearer). */
@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {}
