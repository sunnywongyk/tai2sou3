import type { LedgerState } from '../types/ledger.ts';
import { DEFAULT_FX_RATES } from './money.ts';

export interface LiveFxSyncResult {
  ok: boolean;
  updatedCount: number;
  skippedLocked: string[];
  updatedAt?: string;
  error?: string;
}

const PRIMARY_FX_ENDPOINT = 'https://open.er-api.com/v6/latest/HKD';
const FALLBACK_FX_ENDPOINT = 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/hkd.json';

async function fetchRatesMap(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs = 5500
): Promise<Record<string, number> | null> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, controller ? { signal: controller.signal } : undefined);
    if (!res.ok) return null;
    const json = (await res.json()) as { rates?: Record<string, unknown>; hkd?: Record<string, unknown> };
    const raw = json?.rates || json?.hkd;
    if (!raw || typeof raw !== 'object') return null;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(raw)) {
      const num = Number(v);
      if (Number.isFinite(num) && num > 0) out[k.toUpperCase()] = num;
    }
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Safely fetches daily HKD-based reference FX rates with dual-provider fallback,
 * strict timeout & schema validation. Never overwrites currencies locked in `state.fxManualOverrides`.
 */
export async function fetchLiveFxRates(
  state: LedgerState,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<LiveFxSyncResult> {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, updatedCount: 0, skippedLocked: [], error: '目前環境不支援網絡請求' };
  }

  let ratesMap = await fetchRatesMap(PRIMARY_FX_ENDPOINT, fetchImpl);
  if (!ratesMap) {
    ratesMap = await fetchRatesMap(FALLBACK_FX_ENDPOINT, fetchImpl);
  }
  if (!ratesMap) {
    return {
      ok: false,
      updatedCount: 0,
      skippedLocked: [],
      error: '主備匯率服務暫時無法連線，已維持現有離線匯率',
    };
  }

  let updatedCount = 0;
  const skippedLocked: string[] = [];
  const knownCodes = new Set(Object.keys(DEFAULT_FX_RATES));

  for (const [upper, num] of Object.entries(ratesMap)) {
    if (upper === 'HKD' || !knownCodes.has(upper)) continue;
    // Convert 1 HKD = X Foreign -> 1 Foreign = (1 / X) HKD
    const hkdPerForeign = Number((1 / num).toFixed(6));
    if (!Number.isFinite(hkdPerForeign) || hkdPerForeign <= 0 || hkdPerForeign > 100_000) continue;

    if (Number(state.fxManualOverrides?.[upper] || 0) > 0) {
      skippedLocked.push(upper);
      continue;
    }
    state.fxRates[upper] = hkdPerForeign;
    updatedCount++;
  }

  state.fxUpdatedAt = new Date().toISOString();
  return { ok: true, updatedCount, skippedLocked, updatedAt: state.fxUpdatedAt };
}
