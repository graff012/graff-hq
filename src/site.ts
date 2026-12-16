import { Controller, Get, Header, NotFoundException } from '@nestjs/common';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

@Controller()
export class SiteController {
  @Get()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async index(): Promise<string> {
    try {
      return await readFile(
        join(process.cwd(), 'web', 'dashboard.html'),
        'utf8',
      );
    } catch {
      throw new NotFoundException('Site unavailable');
    }
  }

  @Get('docs')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async docs(): Promise<string> {
    try {
      return await readFile(join(process.cwd(), 'web', 'index.html'), 'utf8');
    } catch {
      throw new NotFoundException('Site unavailable');
    }
  }
}
