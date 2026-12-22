/**
 * A calculation that pauses every few milliseconds. The caller decides whether
 * to continue, which lets a worker notice newer work and abandon this one.
 */
export type Steps<T> = Generator<void, T, void>;

/** Runs a calculation straight through. */
export function finish<T>(steps: Steps<T>): T {
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}
