import { hostname } from 'node:os';

export type Instance = { id: string; startedAt: Date };

export function instanceId(): string {
  return `${hostname()}:${process.pid}`;
}
