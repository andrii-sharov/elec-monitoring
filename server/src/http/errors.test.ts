import request from 'supertest';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { RecordingApiErrors } from '../../test/fakes.ts';
import { testApp } from '../../test/app.ts';
import type { ApiErrorRecorder } from '../admin/apiErrors.ts';
import { HttpError } from './errors.ts';

function appThrowing(err: Error, apiErrors: ApiErrorRecorder) {
  return testApp({
    apiErrors,
    routes: (app) => {
      app.get('/boom', () => {
        throw err;
      });
    },
  });
}

describe('errorHandler', () => {
  test('records an unexpected error once and answers 500', async () => {
    const apiErrors = new RecordingApiErrors();
    const res = await request(appThrowing(new Error(), apiErrors)).get('/boom');
    expect(res.status).toBe(500);
    expect(apiErrors.calls).toBe(1);
  });

  test('does not record an HttpError', async () => {
    const apiErrors = new RecordingApiErrors();
    const res = await request(appThrowing(new HttpError(404, 'not_found', 'Nope'), apiErrors)).get(
      '/boom',
    );
    expect(res.status).toBe(404);
    expect(apiErrors.calls).toBe(0);
  });

  test('does not record a ZodError', async () => {
    const apiErrors = new RecordingApiErrors();
    const zodError = z.string().safeParse(1).error!;
    const res = await request(appThrowing(zodError, apiErrors)).get('/boom');
    expect(res.status).toBe(400);
    expect(apiErrors.calls).toBe(0);
  });

  test('answers 500 while the recorder never settles', async () => {
    const hanging: ApiErrorRecorder = { record: () => new Promise<void>(() => {}) };
    const res = await request(appThrowing(new Error(), hanging)).get('/boom');
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { code: 'internal', message: 'Internal error' } });
  });
});
