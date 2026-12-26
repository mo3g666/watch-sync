export class Environment {
  private hasSavedSync = false;
  private savedSync: unknown;
  private contentRowsHooked = false;
  private suppressBuiltinRow = false;

  setActive(active: boolean): void {
    this.setCubSyncDisabled(active);
    this.setBuiltinRowSuppressed(active);
  }

  private lampaSettings(): Record<string, any> | null {
    const win = typeof window !== 'undefined' ? (window as any) : null;
    const settings = win && win.lampa_settings;
    return settings && typeof settings === 'object' ? settings as Record<string, any> : null;
  }

  private setCubSyncDisabled(active: boolean): void {
    const settings = this.lampaSettings();
    if (!settings) return;
    if (active) {
      if (!this.hasSavedSync) {
        this.savedSync = settings.account_sync;
        this.hasSavedSync = true;
      }
      settings.account_sync = false;
      return;
    }
    if (!this.hasSavedSync) return;
    settings.account_sync = this.savedSync;
    this.hasSavedSync = false;
  }

  private setBuiltinRowSuppressed(active: boolean): void {
    this.suppressBuiltinRow = active;
    if (!active || this.contentRowsHooked) return;
    if (typeof Lampa === 'undefined' || !Lampa || !Lampa.ContentRows
      || typeof Lampa.ContentRows.call !== 'function') return;
    const contentRows = Lampa.ContentRows;
    const original = contentRows.call;
    const self = this;
    contentRows.call = function (this: unknown, screen: unknown, params: unknown, calls: unknown): unknown {
      const result = original.apply(this, arguments);
      if (self.suppressBuiltinRow && screen === 'main' && Array.isArray(calls)) {
        for (let i = calls.length - 1; i >= 0; i -= 1) {
          const line = calls[i] as any;
          if (line && (typeof line === 'object' || typeof line === 'function')
            && line.row_name === 'continue_watch') {
            calls.splice(i, 1);
          }
        }
      }
      return result;
    };
    this.contentRowsHooked = true;
  }
}
