import { applyDecorators, UseGuards } from '@nestjs/common';
import { Role } from 'src/generated/prisma/client/client';
import { Roles } from '../decorators/roles.decorator';
import { JwtAuthGuard } from './jwt-auth.guard';
import { RolesGuard } from './roles.guard';

/** Só para administradores (as páginas do admin). */
export const AdminOnly = () => applyDecorators(UseGuards(JwtAuthGuard, RolesGuard), Roles(Role.ADMIN));

/** Qualquer utilizador autenticado (a app). */
export const Authenticated = () => applyDecorators(UseGuards(JwtAuthGuard));
