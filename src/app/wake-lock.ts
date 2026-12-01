/**
 * Safe Screen Wake Lock helper (`navigator.wakeLock`) to prevent the device
 * from sleeping during long offline audiobook exports (e.g. pre-flight full-PDF
 * MP3 generation) or continuous listening sessions.
 *
 * Silently degrades on unsupported browsers and re-acquires automatically when
 * the tab becomes visible again while still active.
 */

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener?(type: 'release', listener: () => void): void;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: 'screen'): Promise<WakeLockSentinelLike>;
  };
}

export class ScreenWakeLockGuard {
  private sentinel: WakeLockSentinelLike | null = null;
  private wanted = false;
  private onStatusChange?: (active: boolean) => void;
  private visibilityListener: (() => void) | null = null;

  constructor(onStatusChange?: (active: boolean) => void) {
    this.onStatusChange = onStatusChange;
  }

  get isActive(): boolean {
    return Boolean(this.sentinel && !this.sentinel.released);
  }

  async setActive(active: boolean): Promise<void> {
    this.wanted = active;
    if (!active) {
      this.detachVisibility();
      await this.releaseNow();
      return;
    }
    this.attachVisibility();
    await this.acquireNow();
  }

  private attachVisibility(): void {
    if (this.visibilityListener || typeof document === 'undefined') return;
    this.visibilityListener = () => {
      if (this.wanted && document.visibilityState === 'visible' && !this.isActive) {
        void this.acquireNow();
      }
    };
    document.addEventListener('visibilitychange', this.visibilityListener);
  }

  private detachVisibility(): void {
    if (this.visibilityListener && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityListener);
      this.visibilityListener = null;
    }
  }

  private async acquireNow(): Promise<void> {
    if (!this.wanted || this.isActive) return;
    const nav = typeof navigator !== 'undefined' ? (navigator as unknown as NavigatorWithWakeLock) : null;
    if (!nav?.wakeLock?.request) return;
    try {
      const sentinel = await nav.wakeLock.request('screen');
      if (!this.wanted) {
        await sentinel.release().catch(() => {});
        return;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener?.('release', () => {
        if (this.sentinel === sentinel) {
          this.sentinel = null;
          this.onStatusChange?.(false);
        }
      });
      this.onStatusChange?.(true);
    } catch {
      this.onStatusChange?.(false);
    }
  }

  private async releaseNow(): Promise<void> {
    const s = this.sentinel;
    this.sentinel = null;
    if (s && !s.released) {
      await s.release().catch(() => {});
    }
    this.onStatusChange?.(false);
  }

  dispose(): void {
    this.wanted = false;
    this.detachVisibility();
    void this.releaseNow();
  }
}
