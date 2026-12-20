export interface ShippingLastPrefs {
  platform?: 'yunyang' | 'kuaidi100';
  carrierCode?: string;
  payMode?: 'online' | 'offline';
  printMode?: 'kuaimai' | 'browser' | 'none';
}

const STORAGE_KEY = 'jiffoo_shipping_last_prefs_v1';

export function readShippingPrefs(): ShippingLastPrefs {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const prefs: ShippingLastPrefs = {};
    if (parsed.platform === 'yunyang' || parsed.platform === 'kuaidi100') {
      prefs.platform = parsed.platform;
    }
    if (typeof parsed.carrierCode === 'string' && parsed.carrierCode.trim()) {
      prefs.carrierCode = parsed.carrierCode.trim();
    }
    if (parsed.payMode === 'online' || parsed.payMode === 'offline') {
      prefs.payMode = parsed.payMode;
    }
    if (parsed.printMode === 'kuaimai' || parsed.printMode === 'browser' || parsed.printMode === 'none') {
      prefs.printMode = parsed.printMode;
    }
    return prefs;
  } catch {
    return {};
  }
}

export function saveShippingPrefs(patch: ShippingLastPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    const current = readShippingPrefs();
    const next: ShippingLastPrefs = { ...current, ...patch };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
}
