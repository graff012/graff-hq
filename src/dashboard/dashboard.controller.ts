import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { UserError } from '../common/errors.js';
import { AppConfig } from '../config/config.js';
import { DashboardService, type DashboardResponse } from './dashboard.js';

export interface DashboardAuthRequest {
  ip?: string;
  socket?: { remoteAddress?: string };
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, unknown>;
}

const LOOPBACK_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const REFRESH_COOLDOWN_MS = 30_000;

function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

function headerFirst(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === name.toLowerCase()) {
      return Array.isArray(value) ? value[0] : value;
    }
  }
  return undefined;
}

export function isAuthorizedDashboardRequest(
  req: DashboardAuthRequest,
  token: string,
): boolean {
  if (token) {
    const authHeader = headerFirst(req.headers, 'authorization');
    if (authHeader) {
      const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
      if (match && safeEqualString(match[1]!, token)) return true;
    }
    const queryToken = req.query?.token;
    if (typeof queryToken === 'string' && safeEqualString(queryToken, token)) {
      return true;
    }
    return false;
  }

  const forwarded = headerFirst(req.headers, 'x-forwarded-for');
  if (forwarded !== undefined && forwarded !== '') {
    return false;
  }

  const remote = req.socket?.remoteAddress || req.ip || '';
  return LOOPBACK_ADDRS.has(remote);
}

@Controller('api/dashboard')
export class DashboardController {
  private lastManualRefreshAt = 0;

  constructor(
    private readonly config: AppConfig,
    private readonly dashboard: DashboardService,
  ) {}

  private assertAuthorized(req: DashboardAuthRequest): void {
    if (
      !isAuthorizedDashboardRequest(req, this.config.values.DASHBOARD_TOKEN)
    ) {
      throw new ForbiddenException('Dashboard access denied');
    }
    if (!this.config.values.DASHBOARD_ENABLED) {
      throw new ForbiddenException('Dashboard is disabled');
    }
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async get(@Req() req: DashboardAuthRequest): Promise<DashboardResponse> {
    this.assertAuthorized(req);
    return this.dashboard.getDashboard();
  }

  @Post('refresh')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async refresh(@Req() req: DashboardAuthRequest): Promise<DashboardResponse> {
    this.assertAuthorized(req);
    const now = Date.now();
    if (now - this.lastManualRefreshAt < REFRESH_COOLDOWN_MS) {
      throw new HttpException(
        'Refresh is rate-limited to once every 30 seconds.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    this.lastManualRefreshAt = now;
    const result = await this.dashboard.refreshHourly({ force: true });
    return result ?? this.dashboard.getDashboard();
  }

  @Post('todos')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async createTodo(
    @Req() req: DashboardAuthRequest,
    @Body() body: { title?: unknown } | undefined,
  ): Promise<DashboardResponse> {
    this.assertAuthorized(req);
    if (
      typeof body?.title !== 'string' ||
      body.title.trim().length < 1 ||
      body.title.trim().length > 300
    ) {
      throw new BadRequestException(
        'Todo title must be between 1 and 300 characters.',
      );
    }
    try {
      return await this.dashboard.createTodo(body.title);
    } catch (error) {
      if (error instanceof UserError) {
        if (error.code === 'INVALID_TITLE' || error.code === 'INVALID_TASK') {
          throw new BadRequestException(error.friendly);
        }
        if (error.code === 'FORBIDDEN') {
          throw new ForbiddenException(error.friendly);
        }
      }
      throw error;
    }
  }

  @Post('todos/:number/toggle')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async toggleTodo(
    @Req() req: DashboardAuthRequest,
    @Param('number') rawNumber: string,
  ): Promise<DashboardResponse> {
    this.assertAuthorized(req);
    if (!/^[1-9]\d{0,9}$/.test(rawNumber) || Number(rawNumber) > 2147483647) {
      throw new BadRequestException('Invalid task number.');
    }
    try {
      return await this.dashboard.toggleTodo(Number(rawNumber));
    } catch (error) {
      if (error instanceof UserError) {
        if (error.code === 'NOT_FOUND') {
          throw new NotFoundException(error.friendly);
        }
        if (error.code === 'FORBIDDEN') {
          throw new ForbiddenException(error.friendly);
        }
        if (error.code === 'INVALID_ID') {
          throw new BadRequestException(error.friendly);
        }
      }
      throw error;
    }
  }
}
