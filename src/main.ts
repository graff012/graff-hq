import 'reflect-metadata';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { AppConfig } from './config/config.js';
import { JsonLogger } from './common/logger.js';
import type { INestApplication } from '@nestjs/common';

const logger = new JsonLogger();
let app: INestApplication | undefined;
try {
  app = await NestFactory.create(AppModule, { logger, abortOnError: false });
  app.enableShutdownHooks();
  const config = app.get(AppConfig).values;
  await app.listen(config.PORT, config.HOST);
  logger.log('application_started', { host: config.HOST, port: config.PORT });
} catch (error) {
  logger.diagnostic('startup_failed', error);
  await app?.close();
  process.exitCode = 1;
}
