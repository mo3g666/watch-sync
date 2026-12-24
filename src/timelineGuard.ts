let suppressed = false;

export function isTimelineSuppressed(): boolean {
  return suppressed;
}

export function setTimelineSuppressed(on: boolean): void {
  suppressed = on;
}

export function withTimelineSuppressed(fn: () => void): void {
  const previous = suppressed;
  suppressed = true;
  try {
    fn();
  } finally {
    suppressed = previous;
  }
}
