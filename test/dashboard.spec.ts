import 'reflect-metadata';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { jest } from '@jest/globals';
import { UserError } from '../src/common/errors.js';
import {
  DashboardController,
  isAuthorizedDashboardRequest,
} from '../src/dashboard/dashboard.controller.js';
import {
  dueTodoReminderSlot,
  type DashboardResponse,
  type DashboardService,
} from '../src/dashboard/dashboard.js';
import {
  classifyChannelPost,
  scoreSoftwareEngineerJob,
} from '../src/dashboard/swe-scorer.js';
import { makeConfig } from './helpers.js';

describe('scoreSoftwareEngineerJob', () => {
  test('scores matching Software Engineer vacancies high and extracts up to 5 tags', () => {
    const res = scoreSoftwareEngineerJob(
      'Senior Backend Software Engineer (TypeScript, NestJS, PostgreSQL, Docker) - Remote Tashkent',
    );
    expect(res.isSoftwareEngineer).toBe(true);
    expect(res.score).toBeGreaterThanOrEqual(75);
    expect(res.score).toBeLessThanOrEqual(100);
    expect(res.tags.length).toBeGreaterThan(0);
    expect(res.tags.length).toBeLessThanOrEqual(5);
    expect(res.tags).toContain('software engineer');
    expect(res.tags).toContain('backend');
  });

  test('applies owner CareerPreference bonuses', () => {
    const base = scoreSoftwareEngineerJob('Python Odoo Developer');
    const tailored = scoreSoftwareEngineerJob('Python Odoo Developer', {
      targetRoles: ['Odoo Developer'],
      skills: ['Python', 'Odoo'],
      locations: ['Tashkent'],
    });
    expect(tailored.score).toBeGreaterThan(base.score);
  });

  test('penalizes non-SWE roles and avoids substring false positives', () => {
    const driver = scoreSoftwareEngineerJob(
      'Driver and Courier needed in Tashkent (international logistics, good pay, square route)',
    );
    expect(driver.score).toBe(0);
    expect(driver.isSoftwareEngineer).toBe(false);

    const cashier = scoreSoftwareEngineerJob('Sales Manager / Cashier');
    expect(cashier.score).toBe(0);
    expect(cashier.isSoftwareEngineer).toBe(false);
  });

  test('recognizes Russian and Uzbek developer titles', () => {
    expect(
      scoreSoftwareEngineerJob('Middle Python разработчик').isSoftwareEngineer,
    ).toBe(true);
    expect(
      scoreSoftwareEngineerJob('Frontend dasturchi (React, TypeScript)')
        .isSoftwareEngineer,
    ).toBe(true);
  });
});

describe('classifyChannelPost', () => {
  test('classifies known job channels and vacancy text as job', () => {
    expect(classifyChannelPost('uzdev_jobs', 'Middle Node.js developer')).toBe(
      'job',
    );
    expect(
      classifyChannelPost(
        'random_channel',
        'Vakansiya: Backend developer required, maosh: $2000',
      ),
    ).toBe('job');
  });

  test('classifies known tech channels and AI/tech posts as tech', () => {
    expect(classifyChannelPost('pivotuzbekistan', 'Weekly startup recap')).toBe(
      'tech',
    );
    expect(
      classifyChannelPost(
        'other_chan',
        'New open source LLM benchmark compares Claude and DeepSeek',
      ),
    ).toBe('tech');
  });

  test('classifies personal growth and life posts as life', () => {
    expect(
      classifyChannelPost(
        'margulanseissembai',
        'How to protect morning focus and build durable daily habits',
      ),
    ).toBe('life');
    expect(
      classifyChannelPost('', 'Notes on Stoicism, deep focus, and journaling'),
    ).toBe('life');
  });
});

describe('isAuthorizedDashboardRequest & DashboardController', () => {
  test('enforces loopback-only access without proxy headers when token is empty', () => {
    expect(
      isAuthorizedDashboardRequest(
        { socket: { remoteAddress: '127.0.0.1' }, headers: {} },
        '',
      ),
    ).toBe(true);
    expect(
      isAuthorizedDashboardRequest(
        { socket: { remoteAddress: '::1' }, headers: {} },
        '',
      ),
    ).toBe(true);
    expect(
      isAuthorizedDashboardRequest(
        { socket: { remoteAddress: '::ffff:127.0.0.1' }, headers: {} },
        '',
      ),
    ).toBe(true);
    expect(
      isAuthorizedDashboardRequest(
        { socket: { remoteAddress: '192.168.1.55' }, headers: {} },
        '',
      ),
    ).toBe(false);
    expect(
      isAuthorizedDashboardRequest(
        {
          socket: { remoteAddress: '127.0.0.1' },
          headers: { 'x-forwarded-for': '203.0.113.9' },
        },
        '',
      ),
    ).toBe(false);
  });

  test('requires timing-safe Bearer or query token when DASHBOARD_TOKEN is set', () => {
    const token = 'secret-dashboard-token-123';
    expect(
      isAuthorizedDashboardRequest(
        { socket: { remoteAddress: '127.0.0.1' }, headers: {} },
        token,
      ),
    ).toBe(false);
    expect(
      isAuthorizedDashboardRequest(
        {
          socket: { remoteAddress: '10.0.0.5' },
          headers: { authorization: `Bearer ${token}` },
        },
        token,
      ),
    ).toBe(true);
    expect(
      isAuthorizedDashboardRequest(
        {
          socket: { remoteAddress: '10.0.0.5' },
          headers: {},
          query: { token },
        },
        token,
      ),
    ).toBe(true);
    expect(
      isAuthorizedDashboardRequest(
        {
          socket: { remoteAddress: '127.0.0.1' },
          headers: { authorization: 'Bearer wrong-token' },
        },
        token,
      ),
    ).toBe(false);
  });

  test('DashboardController rejects unauthorized calls and rate-limits manual refresh', async () => {
    const sample = { ownerReady: true } as unknown as DashboardResponse;
    const mockService = {
      getDashboard: jest.fn(async () => sample),
      refreshHourly: jest.fn(async () => sample),
    } as unknown as DashboardService;
    const controller = new DashboardController(
      makeConfig({ DASHBOARD_TOKEN: 'tok-xyz-123' }),
      mockService,
    );

    await expect(
      controller.get({ socket: { remoteAddress: '127.0.0.1' }, headers: {} }),
    ).rejects.toThrow(ForbiddenException);

    const authReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: 'Bearer tok-xyz-123' },
    };
    await expect(controller.get(authReq)).resolves.toBe(sample);
    await expect(controller.refresh(authReq)).resolves.toBe(sample);
    await expect(controller.refresh(authReq)).rejects.toThrow(HttpException);
  });

  test('DashboardController createTodo & toggleTodo enforce auth, validation, and UserError mapping', async () => {
    const sample = { ownerReady: true } as unknown as DashboardResponse;
    const createTodo = jest.fn(async () => sample);
    const toggleTodo = jest.fn(async () => sample);
    const mockService = {
      getDashboard: jest.fn(async () => sample),
      refreshHourly: jest.fn(async () => sample),
      createTodo,
      toggleTodo,
    } as unknown as DashboardService;

    const token = 'tok-xyz-123';
    const tokenController = new DashboardController(
      makeConfig({ DASHBOARD_TOKEN: token }),
      mockService,
    );
    const loopbackController = new DashboardController(
      makeConfig({ DASHBOARD_TOKEN: '' }),
      mockService,
    );

    const noAuthReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: {},
    };
    const wrongTokenReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: 'Bearer wrong-token' },
    };
    const remoteIpReq = {
      socket: { remoteAddress: '192.168.1.50' },
      headers: {},
    };
    const authReq = {
      socket: { remoteAddress: '127.0.0.1' },
      headers: { authorization: `Bearer ${token}` },
    };

    // Auth failures -> 403
    await expect(
      tokenController.createTodo(noAuthReq, { title: 'Test' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      tokenController.createTodo(wrongTokenReq, { title: 'Test' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      loopbackController.createTodo(remoteIpReq, { title: 'Test' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(tokenController.toggleTodo(noAuthReq, '1')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      tokenController.toggleTodo(wrongTokenReq, '1'),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      loopbackController.toggleTodo(remoteIpReq, '1'),
    ).rejects.toThrow(ForbiddenException);

    // Validation failures -> 400
    await expect(
      tokenController.createTodo(authReq, { title: '' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      tokenController.createTodo(authReq, { title: '   ' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      tokenController.createTodo(authReq, { title: 'a'.repeat(301) }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      tokenController.createTodo(authReq, undefined),
    ).rejects.toThrow(BadRequestException);

    for (const badNum of ['0', '-1', 'abc', '2147483648', '1.5']) {
      await expect(tokenController.toggleTodo(authReq, badNum)).rejects.toThrow(
        BadRequestException,
      );
    }

    // Valid calls
    await expect(
      tokenController.createTodo(authReq, { title: 'Buy coffee' }),
    ).resolves.toBe(sample);
    expect(createTodo).toHaveBeenCalledWith('Buy coffee');

    await expect(tokenController.toggleTodo(authReq, '42')).resolves.toBe(
      sample,
    );
    expect(toggleTodo).toHaveBeenCalledWith(42);

    // UserError mapping
    createTodo.mockRejectedValueOnce(
      new UserError('INVALID_TITLE', 'Bad title'),
    );
    await expect(
      tokenController.createTodo(authReq, { title: 'valid len' }),
    ).rejects.toThrow(BadRequestException);

    toggleTodo.mockRejectedValueOnce(
      new UserError('NOT_FOUND', 'Task not found.'),
    );
    await expect(tokenController.toggleTodo(authReq, '999')).rejects.toThrow(
      NotFoundException,
    );

    toggleTodo.mockRejectedValueOnce(
      new UserError('FORBIDDEN', 'Owner unavailable'),
    );
    await expect(tokenController.toggleTodo(authReq, '1')).rejects.toThrow(
      ForbiddenException,
    );
  });
});

describe('dueTodoReminderSlot', () => {
  test('matches morning (09:00-11:00) and evening (18:00-20:00) Asia/Tashkent windows', () => {
    expect(
      dueTodoReminderSlot(new Date('2026-12-16T04:15:00Z'), 'Asia/Tashkent'),
    ).toEqual({ slot: 'morning', date: '2026-12-16' });
    expect(
      dueTodoReminderSlot(new Date('2026-12-16T13:30:00Z'), 'Asia/Tashkent'),
    ).toEqual({ slot: 'evening', date: '2026-12-16' });
    expect(
      dueTodoReminderSlot(new Date('2026-12-16T08:00:00Z'), 'Asia/Tashkent'),
    ).toBeNull();
  });
});
