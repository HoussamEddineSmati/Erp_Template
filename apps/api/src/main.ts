import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import helmet from 'helmet';
import { AppModule } from './app.module';
import {
  EnvValidationError,
  parseCorsOrigins,
  parseTrustProxy,
  validateEnv,
} from './common/config/env';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';

async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');

  // Fail fast on unsafe / invalid configuration BEFORE touching the network or the database.
  let validation: ReturnType<typeof validateEnv>;
  try {
    validation = validateEnv();
  } catch (err) {
    if (err instanceof EnvValidationError) {
      logger.error(err.message);
      process.exit(1);
    }
    throw err;
  }
  for (const warning of validation.warnings) {
    logger.warn(`CONFIGURATION WARNING: ${warning}`);
  }

  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Needed for req.ip (rate limiting, audit) to be the real client behind a reverse proxy.
  // Off by default: trusting X-Forwarded-For without a proxy would let clients spoof their IP.
  app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));
  app.enableShutdownHooks();

  app.use(helmet());
  const allowedOrigins = parseCorsOrigins(process.env.CORS_ORIGINS);
  app.enableCors({
    // Explicit allow-list (never reflect arbitrary origins). Requests without an Origin header
    // (curl, server-to-server) are unaffected.
    origin: allowedOrigins,
    // Auth uses a bearer token in the Authorization header, not cookies.
    credentials: false,
  });

  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new AllExceptionsFilter());

  if (!validation.production || process.env.SWAGGER_ENABLED === '1') {
    const swaggerConfig = new DocumentBuilder()
      .setTitle('Reusable ERP Baseline API')
      .setDescription(
        'Modular Monolith ERP API (Platform Core, Master Data, Inventory, O2C/P2P, Accounting)',
      )
      .setVersion('1.0.0')
      .addBearerAuth()
      .build();
    const document = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, document);
  }

  const port = Number(process.env.API_PORT ?? 4000);
  await app.listen(port);
  logger.log(
    `API listening on :${port} (production=${validation.production}, corsOrigins=${allowedOrigins.join(',')})`,
  );
}

void bootstrap();
