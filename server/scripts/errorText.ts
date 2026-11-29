function describe(value: unknown): string {
  if (!(value instanceof Error)) return String(value);
  const code = (value as { code?: unknown }).code;
  return typeof code === 'string' ? `${value.message} (${code})` : value.message;
}

export function errorText(err: unknown): string {
  const lines = [describe(err)];
  let cause = err instanceof Error ? err.cause : undefined;
  while (cause !== undefined && lines.length < 10) {
    lines.push(`caused by: ${describe(cause)}`);
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join('\n');
}
