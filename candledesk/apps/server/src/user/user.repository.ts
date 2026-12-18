import { Injectable } from '@nestjs/common';
import { PrismaService } from 'src/prisma/prisma.service';
import { Role } from 'src/generated/prisma/client/client';

const PUBLIC_FIELDS = { id: true, username: true, role: true, createdAt: true, updatedAt: true } as const;

@Injectable()
export class UserRepository {
  constructor(private readonly prisma: PrismaService) {}

  findByUsername(username: string) {
    return this.prisma.user.findUnique({ where: { username } });
  }

  findSessionById(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: { id: true, username: true, role: true, tokenVersion: true } });
  }

  list() {
    return this.prisma.user.findMany({
      orderBy: { username: 'asc' },
      select: { ...PUBLIC_FIELDS, _count: { select: { devices: true, entries: true } } },
    });
  }

  findById(id: string) {
    return this.prisma.user.findUnique({ where: { id }, select: PUBLIC_FIELDS });
  }

  countAdmins() {
    return this.prisma.user.count({ where: { role: Role.ADMIN } });
  }

  create(data: { username: string; hashedPassword: string; role: Role }) {
    return this.prisma.user.create({ data, select: PUBLIC_FIELDS });
  }

  update(id: string, data: { role?: Role; hashedPassword?: string; bumpToken?: boolean }) {
    return this.prisma.user.update({
      where: { id },
      data: {
        role: data.role,
        hashedPassword: data.hashedPassword,
        ...(data.bumpToken ? { tokenVersion: { increment: 1 } } : {}),
      },
      select: PUBLIC_FIELDS,
    });
  }

  incrementTokenVersion(id: string) {
    return this.prisma.user.update({ where: { id }, data: { tokenVersion: { increment: 1 } } });
  }

  remove(id: string) {
    return this.prisma.user.delete({ where: { id } });
  }
}
