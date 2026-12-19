import 'dotenv/config';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger, ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import { AppModule } from './app.module';
import { trustedProxies } from './utils/trustedProxies';
import { PrismaExceptionFilter } from './prisma/prismaException.filter';
import { requestRateLimit } from './utils/rateLimit/requestRateLimit';
import { MAX_VALUE_BYTES } from '@candledesk/shared';
import { setDefaultAutoSelectFamilyAttemptTimeout } from 'node:net';

// Alguns servidores de mercado (Eastmoney na China) demoram mais de 250 ms a aceitar a ligação, o
// tempo que o Node dá a cada endereço por omissão: sem isto metade dos pedidos falhava.
setDefaultAutoSelectFamilyAttemptTimeout(1000);

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    // Ao parar, fecha as ligações abertas (os streams de velas da app): sem isto a paragem
    // ficava à espera delas até o systemd a matar à força.
    forceCloseConnections: true,
    bodyParser: false,
  });

  // No container os pedidos chegam pelo nginx local; confiar nele (loopback) faz o
  // req.secure refletir o https do Nginx Proxy Manager, que decide o cookie seguro.
  app.set('trust proxy', trustedProxies());

  // Antes de ler o corpo e os cookies: quem martela a API leva 429 logo à entrada.
  app.use(requestRateLimit());

  // Os desenhos de um símbolo podem ser grandes: o limite é o do armazenamento, com folga
  // para o JSON à volta.
  app.use(json({ limit: MAX_VALUE_BYTES * 2 }));
  app.use(cookieParser());

  app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true }));
  app.useGlobalFilters(new PrismaExceptionFilter(app.get(HttpAdapterHost).httpAdapter));

  // O admin (browser) usa o cookie; a app de desktop não é um browser e não passa pelo CORS.
  app.enableCors({ origin: process.env.FRONTEND_URL, credentials: true });

  // O systemd para o serviço com SIGTERM; sem isto o Nest não corre o onModuleDestroy e as
  // ligações ao Postgres e às bolsas ficam por fechar.
  app.enableShutdownHooks();

  const port = process.env.PORT ?? 3000;
  const host = process.env.HOST ?? '0.0.0.0';
  await app.listen(port, host);
  new Logger('Bootstrap').log(`CandleDesk server em http://${host}:${port}`);
}

process.on('unhandledRejection', (reason: unknown) => {
  new Logger('Process').error(
    `Promessa rejeitada sem tratamento: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
  );
});

void bootstrap();
