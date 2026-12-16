import 'reflect-metadata';
import { NotFoundException } from '@nestjs/common';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SiteController } from '../src/site.js';

describe('SiteController', () => {
  test('serves self-contained GRAFF HQ HTML with accurate docs and zero secrets', async () => {
    const controller = new SiteController();
    const html = await controller.index();

    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toContain('<title>GRAFF HQ');
    expect(html).toContain('GRAFF HQ');
    expect(html).toContain('v0.3.0');

    for (const term of [
      'Odoo',
      'GitHub',
      '/budget',
      '/search',
      '/ask',
      '/hhalerts',
      '/plan',
      '/briefing',
      '/snoozereminder',
      '/ytaudio',
      '/channels',
      '/tg unread',
      '/tg read',
      '/tgsend',
      '/confirmsend',
      'MTProto Channels',
      'Telegram Commands (47)',
      'createTask',
      'askKnowledge',
      '23 Zod Tools',
      '13 Migrations',
      'Asia/Tashkent',
      'PostgreSQL',
    ]) {
      expect(html).toContain(term);
    }

    // Must not depend on external CDNs or use vh / height: 100% layout traps
    expect(html).not.toMatch(/https?:\/\/cdn\./i);
    expect(html).not.toMatch(/<\s*script[^>]+src=/i);
    expect(html).not.toMatch(/<\s*link[^>]+rel=["']stylesheet["']/i);
    expect(html).not.toMatch(/\d+\s*(?:d|s|l)?vh\b/i);
    expect(html).not.toMatch(/(?:html|body)\s*\{[^}]*height:\s*100%/i);

    // Must not contain credential patterns or runtime secret values
    expect(html).not.toMatch(/\bsk-[A-Za-z0-9_-]{16,}/);
    expect(html).not.toMatch(/\bghp_[A-Za-z0-9]{16,}/);
    expect(html).not.toMatch(/\bgithub_pat_[A-Za-z0-9_]{16,}/);
    expect(html).not.toMatch(/\bxai-[A-Za-z0-9_-]{16,}/);
    expect(html).not.toMatch(/\b\d{6,}:[A-Za-z0-9_-]{25,}/);

    const sensitiveKeys = [
      'TELEGRAM_BOT_TOKEN',
      'OPENAI_API_KEY',
      'DEEPSEEK_API_KEY',
      'GITHUB_TOKEN',
      'ODOO_API_KEY',
      'GOOGLE_CLIENT_SECRET',
      'GOOGLE_TOKEN_KEY',
      'XAI_API_KEY',
      'DATABASE_URL',
    ];
    for (const key of sensitiveKeys) {
      const value = process.env[key];
      if (value && value.length >= 8) {
        expect(html).not.toContain(value);
      }
    }
  });

  test('throws NotFoundException when web/index.html is missing', async () => {
    const controller = new SiteController();
    const originalCwd = process.cwd();
    const emptyDir = mkdtempSync(join(tmpdir(), 'graff-hq-site-missing-'));
    try {
      process.chdir(emptyDir);
      await expect(controller.index()).rejects.toThrow(NotFoundException);
    } finally {
      process.chdir(originalCwd);
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
