import type { ClaimRecord } from '../db/index.js';

export type ClaimEventListener = (claim: ClaimRecord) => void;

function topicKey(eventId: string, passId: string): string {
  return `${eventId}\0${passId}`;
}

/**
 * Lightweight in-memory pub/sub bus keyed by `(eventId, passId)` for live
 * runner claim status updates over SSE.
 */
export class ClaimEventBus {
  private readonly listeners = new Map<string, Set<ClaimEventListener>>();

  subscribe(eventId: string, passId: string, listener: ClaimEventListener): () => void {
    const key = topicKey(eventId, passId);
    let bucket = this.listeners.get(key);
    if (bucket === undefined) {
      bucket = new Set<ClaimEventListener>();
      this.listeners.set(key, bucket);
    }
    bucket.add(listener);

    let active = true;
    return (): void => {
      if (!active) {
        return;
      }
      active = false;
      const current = this.listeners.get(key);
      if (current === undefined) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(key);
      }
    };
  }

  publish(claim: ClaimRecord): void {
    const key = topicKey(claim.eventId, claim.passId);
    const bucket = this.listeners.get(key);
    if (bucket === undefined || bucket.size === 0) {
      return;
    }
    for (const listener of [...bucket]) {
      try {
        listener(claim);
      } catch {
        // Isolate subscriber errors so settlement and other listeners proceed.
      }
    }
  }

  subscriberCount(): number {
    let total = 0;
    for (const bucket of this.listeners.values()) {
      total += bucket.size;
    }
    return total;
  }

  clear(): void {
    this.listeners.clear();
  }
}
