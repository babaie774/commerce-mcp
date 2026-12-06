import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { Env } from './config/env.js';

export async function createApp(
  env: Env,
  opts: { logger?: boolean } = {},
): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule.forRoot(env),
    new FastifyAdapter({ bodyLimit: 256 * 1024 }),
    { logger: opts.logger === false ? false : ['log', 'warn', 'error'] },
  );
  app.enableShutdownHooks();
  return app;
}
