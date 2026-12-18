import { Injectable, OnApplicationShutdown } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from 'src/generated/prisma/client/client';

@Injectable()
export class PrismaService extends PrismaClient implements OnApplicationShutdown {
  constructor() {
    const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL as string, max: 10 });
    super({ adapter });
  }

  /** Fecha as ligações ao Postgres no fim da paragem. */
  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
