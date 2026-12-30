import type { BrokerProfile, CardRewardRule, LedgerState } from '../types/ledger.ts';
import { createUniqueId } from './money.ts';

export interface PublicCatalogPayload {
  schemaVersion: number;
  version: string;
  brokers?: Array<Partial<BrokerProfile> & { id: string }>;
  cardTemplates?: Array<{
    name: string;
    fxFeeRate?: number;
    baseRate?: number;
    hkdPerMile?: number;
    rules?: Array<Omit<CardRewardRule, 'id'>>;
  }>;
}

export interface PublicCatalogSyncResult {
  ok: boolean;
  version?: string;
  updatedBrokers: number;
  updatedCards: number;
  error?: string;
}

const DEFAULT_CATALOG_URL = './rules/hk_catalog_v1.json';

/**
 * Fetches and strictly validates the public read-only HK broker fees & credit card rules bundle.
 * Never overwrites user custom brokers or deletes user custom rules.
 */
export async function syncPublicCatalogRules(
  state: LedgerState,
  url = DEFAULT_CATALOG_URL,
  fetchImpl: typeof fetch = globalThis.fetch
): Promise<PublicCatalogSyncResult> {
  if (typeof fetchImpl !== 'function') {
    return { ok: false, updatedBrokers: 0, updatedCards: 0, error: '目前環境不支援網絡請求' };
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 7000) : null;
  try {
    const res = await fetchImpl(url, controller ? { signal: controller.signal, cache: 'no-store' } : undefined);
    if (!res.ok) {
      return { ok: false, updatedBrokers: 0, updatedCards: 0, error: `未能下載公開範本（HTTP ${res.status}）` };
    }
    const data = (await res.json()) as PublicCatalogPayload;
    if (!data || data.schemaVersion !== 1 || typeof data.version !== 'string') {
      return { ok: false, updatedBrokers: 0, updatedCards: 0, error: '範本 JSON 格式無效或版本不相容' };
    }

    let updatedBrokers = 0;
    for (const incoming of data.brokers || []) {
      if (!incoming?.id) continue;
      const existing = state.brokers.find((b) => b.id === incoming.id);
      if (!existing) continue;
      if (typeof incoming.platformFee === 'number' && incoming.platformFee >= 0) existing.platformFee = incoming.platformFee;
      if (typeof incoming.minComm === 'number' && incoming.minComm >= 0) existing.minComm = incoming.minComm;
      if (typeof incoming.commRate === 'number' && incoming.commRate >= 0) existing.commRate = incoming.commRate;
      if (typeof incoming.stampRate === 'number' && incoming.stampRate >= 0) existing.stampRate = incoming.stampRate;
      if (typeof incoming.levyRate === 'number' && incoming.levyRate >= 0) existing.levyRate = incoming.levyRate;
      if (incoming.usFeeProfile && typeof incoming.usFeeProfile === 'object') {
        existing.usFeeProfile = { ...(existing.usFeeProfile || {}), ...incoming.usFeeProfile };
      }
      if (incoming.marketFeeProfiles && typeof incoming.marketFeeProfiles === 'object') {
        existing.marketFeeProfiles = { ...(existing.marketFeeProfiles || {}) };
        for (const [mkt, profile] of Object.entries(incoming.marketFeeProfiles)) {
          if (profile && typeof profile === 'object') {
            existing.marketFeeProfiles[mkt] = { ...(existing.marketFeeProfiles[mkt] || {}), ...profile };
          }
        }
      }
      updatedBrokers++;
    }

    let updatedCards = 0;
    const nowIso = new Date().toISOString();
    for (const tpl of data.cardTemplates || []) {
      if (!tpl?.name) continue;
      const matchingCards = state.creditCards.filter(
        (c) => c.name.trim().toLowerCase() === tpl.name.trim().toLowerCase()
      );
      for (const card of matchingCards) {
        if (typeof tpl.fxFeeRate === 'number' && tpl.fxFeeRate >= 0) card.fxFeeRate = tpl.fxFeeRate;
        if (typeof tpl.baseRate === 'number' && tpl.baseRate >= 0 && card.rewardUnit !== '飛行里數') {
          card.baseRate = tpl.baseRate;
        }
        if (typeof tpl.hkdPerMile === 'number' && tpl.hkdPerMile > 0 && card.rewardUnit === '飛行里數') {
          card.hkdPerMile = tpl.hkdPerMile;
        }
        for (const r of tpl.rules || []) {
          const exists = card.rules.find((cr) => cr.name === r.name);
          if (exists) {
            if (r.rate != null) exists.rate = r.rate;
            if (r.hkdPerMile != null) exists.hkdPerMile = r.hkdPerMile;
            if (r.monthlyCap != null) exists.monthlyCap = r.monthlyCap;
            if (r.merchantKeywords) exists.merchantKeywords = [...r.merchantKeywords];
          } else {
            card.rules.push({ ...r, id: createUniqueId('rule') });
          }
        }
        card.updatedAt = nowIso;
        updatedCards++;
      }
    }

    state.brokersVersion = data.version;
    if (updatedBrokers > 0 || updatedCards > 0) {
      state.cloudSync = state.cloudSync || { provider: 'none', autoRemindDays: 14, unsyncedChangesCount: 0 };
      state.cloudSync.unsyncedChangesCount = Number(state.cloudSync.unsyncedChangesCount || 0) + 1;
    }
    return { ok: true, version: data.version, updatedBrokers, updatedCards };
  } catch {
    return { ok: false, updatedBrokers: 0, updatedCards: 0, error: '連線逾時或網絡中斷，暫未能更新公開範本' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
