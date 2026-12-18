import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { Role } from 'src/generated/prisma/client/client';
import { UserRepository } from './user.repository';
import { CreateUserDto, UpdateUserDto } from './dto/user.dto';

/** O mesmo custo que o create-admin.cjs do instalador. */
const BCRYPT_ROUNDS = 12;

@Injectable()
export class UserService {
  constructor(private readonly users: UserRepository) {}

  list() {
    return this.users.list();
  }

  async create(dto: CreateUserDto) {
    if (await this.users.findByUsername(dto.username)) throw new ConflictException('Já existe um utilizador com esse nome.');
    return this.users.create({
      username: dto.username,
      hashedPassword: await bcrypt.hash(dto.password, BCRYPT_ROUNDS),
      role: dto.role ?? Role.USER,
    });
  }

  /** Mudar a password ou o papel termina as sessões abertas desse utilizador. */
  async update(id: string, dto: UpdateUserDto, actingUserId: string) {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundException('Utilizador não encontrado.');
    if (dto.role && dto.role !== Role.ADMIN && user.role === Role.ADMIN) await this.keepOneAdmin(id, actingUserId);
    return this.users.update(id, {
      role: dto.role,
      hashedPassword: dto.password ? await bcrypt.hash(dto.password, BCRYPT_ROUNDS) : undefined,
      bumpToken: Boolean(dto.password || (dto.role && dto.role !== user.role)),
    });
  }

  async remove(id: string, actingUserId: string) {
    const user = await this.users.findById(id);
    if (!user) throw new NotFoundException('Utilizador não encontrado.');
    if (id === actingUserId) throw new BadRequestException('Não te podes apagar a ti próprio.');
    if (user.role === Role.ADMIN) await this.keepOneAdmin(id, actingUserId);
    await this.users.remove(id);
    return { ok: true };
  }

  /** Fica sempre pelo menos um administrador. */
  private async keepOneAdmin(id: string, actingUserId: string) {
    if ((await this.users.countAdmins()) <= 1) throw new BadRequestException('Tem de ficar pelo menos um administrador.');
    if (id === actingUserId) throw new BadRequestException('Não podes tirar a ti próprio o papel de administrador.');
  }
}
