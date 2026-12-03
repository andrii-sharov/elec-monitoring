import { vi } from 'vitest';
import type { ApiErrorRecorder } from '../src/admin/apiErrors.ts';
import type { Clock } from '../src/clock.ts';
import type { GoogleClient, GoogleIdentity } from '../src/auth/google.ts';
import type { EmailMessage, EmailSender } from '../src/email/sender.ts';
import type { Tx } from '../src/db/client.ts';
import type { Logger } from '../src/logger.ts';
import type { NotificationQueue, OutageEvent } from '../src/notifications/queue.ts';
import type { SendResult, TelegramClient } from '../src/notifications/telegram.ts';
import type { RateDecision, RateLimiter, RateRule } from '../src/rateLimit/limiter.ts';
import type { WebhookRequest, WebhookResult, WebhookSender } from '../src/webhooks/sender.ts';
import { checkWebhookUrl } from '../src/webhooks/ssrf.ts';

export class FakeClock implements Clock {
  private current: Date;

  constructor(start: Date) {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current);
  }

  set(date: Date): void {
    this.current = new Date(date);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }
}

export class RecordingLimiter implements RateLimiter {
  hits: Array<{ key: string; rule: RateRule }> = [];
  allow = true;

  hit(key: string, rule: RateRule): Promise<RateDecision> {
    this.hits.push({ key, rule });
    return Promise.resolve(
      this.allow ? { allowed: true, retryAfterS: 0 } : { allowed: false, retryAfterS: 30 },
    );
  }
}

export function silentLogger(): Logger {
  return {
    info: vi.fn<Logger['info']>(),
    warn: vi.fn<Logger['warn']>(),
    error: vi.fn<Logger['error']>(),
  };
}

export class FakeEmailSender implements EmailSender {
  sent: EmailMessage[] = [];
  private failures = 0;

  failNext(): void {
    this.failures += 1;
  }

  send(message: EmailMessage): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error('fake email failure'));
    }
    this.sent.push(message);
    return Promise.resolve();
  }
}

export function linkFrom(message: EmailMessage): string {
  const match = /https?:\/\/\S+/.exec(message.text);
  if (!match) throw new Error('no link in email text');
  return match[0];
}

export const allowAllLimiter: RateLimiter = {
  hit: () => Promise.resolve({ allowed: true, retryAfterS: 0 }),
};

export class FakeGoogleClient implements GoogleClient {
  identity: GoogleIdentity = {
    sub: 'google-sub-1',
    email: 'john@example.com',
    emailVerified: true,
    name: 'John Google',
  };
  failExchange = false;
  lastCode?: string;

  authorizationUrl(state: string): URL {
    return new URL(`https://accounts.google.test/auth?state=${encodeURIComponent(state)}`);
  }

  exchange(code: string): Promise<GoogleIdentity> {
    this.lastCode = code;
    if (this.failExchange) return Promise.reject(new Error('fake google failure'));
    return Promise.resolve(this.identity);
  }
}

export type QueueCall = { kind: 'offAlert' | 'recovery' | 'summary' | 'powerBlip' } & OutageEvent;

export class RecordingNotificationQueue implements NotificationQueue {
  calls: QueueCall[] = [];

  offAlert(_tx: Tx, event: OutageEvent): Promise<void> {
    this.calls.push({ kind: 'offAlert', ...event });
    return Promise.resolve();
  }

  recovery(_tx: Tx, event: OutageEvent): Promise<void> {
    this.calls.push({ kind: 'recovery', ...event });
    return Promise.resolve();
  }

  summary(_tx: Tx, event: OutageEvent): Promise<void> {
    this.calls.push({ kind: 'summary', ...event });
    return Promise.resolve();
  }

  powerBlip(_tx: Tx, event: OutageEvent): Promise<void> {
    this.calls.push({ kind: 'powerBlip', ...event });
    return Promise.resolve();
  }
}

export class RecordingApiErrors implements ApiErrorRecorder {
  calls = 0;

  record(): Promise<void> {
    this.calls += 1;
    return Promise.resolve();
  }
}

export class FakeTelegramClient implements TelegramClient {
  sent: Array<{ chatId: bigint; text: string; silent: boolean; at: Date }> = [];
  private scripted: SendResult[] = [];

  constructor(private readonly clock: Clock) {}

  script(...results: SendResult[]): void {
    this.scripted.push(...results);
  }

  sendMessage(chatId: bigint, text: string, opts: { silent: boolean }): Promise<SendResult> {
    const result = this.scripted.shift() ?? { type: 'SENT' };
    if (result.type === 'SENT') {
      this.sent.push({ chatId, text, silent: opts.silent, at: this.clock.now() });
    }
    return Promise.resolve(result);
  }
}

export class FakeWebhookSender implements WebhookSender {
  sent: WebhookRequest[] = [];
  next: WebhookResult[] = [];
  blockedHosts = new Set<string>();

  send(req: WebhookRequest): Promise<WebhookResult> {
    this.sent.push(req);
    return Promise.resolve(this.next.shift() ?? { type: 'SENT', status: 200 });
  }

  async check(url: string): ReturnType<WebhookSender['check']> {
    const result = await checkWebhookUrl(url, () =>
      Promise.resolve([{ address: '93.184.215.14', family: 4 }]),
    );
    if (result.ok && this.blockedHosts.has(result.url.hostname)) {
      return { ok: false, reason: 'address' };
    }
    return result;
  }
}
