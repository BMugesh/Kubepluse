/**
 * Bounded insertion-ordered deduplication cache to guarantee idempotent
 * Kubernetes watch/event handling without unbounded memory growth.
 */
export class BoundedDeduplicationCache {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly maxEntries = 2000,
    private readonly ttlMs = 15 * 60 * 1000
  ) {}

  /**
   * Returns true if the key has not been seen (or expired), recording it now.
   * Returns false if the key was already seen within the TTL window.
   */
  markIfNew(key: string, nowMs = Date.now()): boolean {
    const existing = this.seen.get(key);
    if (existing !== undefined && nowMs - existing < this.ttlMs) {
      return false;
    }

    if (existing !== undefined) {
      this.seen.delete(key);
    }
    this.seen.set(key, nowMs);
    this.evictIfNeeded(nowMs);
    return true;
  }

  has(key: string, nowMs = Date.now()): boolean {
    const existing = this.seen.get(key);
    if (existing === undefined) {
      return false;
    }
    if (nowMs - existing >= this.ttlMs) {
      this.seen.delete(key);
      return false;
    }
    return true;
  }

  size(): number {
    return this.seen.size;
  }

  clear(): void {
    this.seen.clear();
  }

  private evictIfNeeded(nowMs: number): void {
    if (this.seen.size <= this.maxEntries) {
      return;
    }
    for (const [key, ts] of this.seen) {
      if (nowMs - ts >= this.ttlMs || this.seen.size > this.maxEntries) {
        this.seen.delete(key);
      }
      if (this.seen.size <= this.maxEntries) {
        break;
      }
    }
  }
}
