import type { CardInstallmentPlan, CreditCard, RewardUnit, Transaction } from '../types/ledger.ts';
import { financeMoney, safeDateISO } from './money.ts';

export interface HKCardTemplate {
  bank: string;
  name: string;
  rewardUnit: RewardUnit;
  baseRate: number;
  hkdPerMile: number;
  fxFeeRate: number;
  theme: string;
  defaultRules: Array<{
    name: string;
    category?: string;
    merchantKeywords?: string[];
    rate?: number;
    hkdPerMile?: number;
    monthlyCap?: number;
    isPromo?: boolean;
  }>;
}

export const HK_CARD_CATALOG: HKCardTemplate[] = [
  {
    bank: '滙豐銀行 HSBC',
    name: 'HSBC Red 信用卡',
    rewardUnit: '現金回贈',
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-red',
    defaultRules: [
      { name: '網上簽帳 4% 獎賞錢', category: '網購', merchantKeywords: ['hktvmall', 'amazon', 'taobao', 'apple'], rate: 0.04, monthlyCap: 10000 },
      { name: '本地超市 2%', category: '日常', merchantKeywords: ['百佳', '惠康', 'wellcome', 'parknshop', 'aeon'], rate: 0.02 },
    ],
  },
  {
    bank: '滙豐銀行 HSBC',
    name: 'HSBC EveryMile',
    rewardUnit: '飛行里數',
    baseRate: 0,
    hkdPerMile: 5,
    fxFeeRate: 0.0195,
    theme: 'card-midnight',
    defaultRules: [
      { name: '指定日常交通／咖啡 $2/里', category: '飲食', merchantKeywords: ['starbucks', 'pacific', 'uber', '港鐵'], hkdPerMile: 2 },
    ],
  },
  {
    bank: '渣打銀行 Standard Chartered',
    name: 'Simply Cash Visa',
    rewardUnit: '現金回贈',
    baseRate: 0.015,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-emerald',
    defaultRules: [],
  },
  {
    bank: '渣打銀行 Standard Chartered',
    name: '渣打國泰 Mastercard',
    rewardUnit: '飛行里數',
    baseRate: 0,
    hkdPerMile: 6,
    fxFeeRate: 0.0195,
    theme: 'card-teal',
    defaultRules: [
      { name: '食肆／酒店／海外 $4/里', category: '飲食', hkdPerMile: 4 },
    ],
  },
  {
    bank: '恒生銀行 Hang Seng',
    name: 'MMPOWER World Mastercard',
    rewardUnit: '現金回贈',
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-slate',
    defaultRules: [
      { name: '網上零售簽帳 5%', category: '網購', rate: 0.05, monthlyCap: 10000 },
    ],
  },
  {
    bank: '中銀香港 BOCHK',
    name: '中銀 Chill Card',
    rewardUnit: '現金回贈',
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-indigo',
    defaultRules: [
      { name: '指定商戶 10%', merchantKeywords: ['starbucks', 'netflix', 'spotify', 'apple', 'uniqlo'], rate: 0.1, monthlyCap: 1500 },
    ],
  },
  {
    bank: '東亞銀行 BEA',
    name: 'BEA 銀聯雙幣白金卡',
    rewardUnit: '現金回贈',
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0,
    theme: 'card-amber',
    defaultRules: [],
  },
];

export interface CardRewardResult {
  rebate: number;
  unit: RewardUnit;
  ruleId: string | null;
  ruleName: string;
  isPromo: boolean;
  netAfterFxFeeHKD: number;
}

export function computeCardRebate(
  card: CreditCard,
  amountHKD: number,
  category: string,
  merchant: string,
  dateISO: string,
  allTransactions: Transaction[],
  excludeTxId?: string,
  fxFeeHKD = 0
): CardRewardResult {
  const amt = Math.max(0, Number(amountHKD || 0));
  const unit: RewardUnit = card.rewardUnit || '現金回贈';
  const monthPrefix = safeDateISO(dateISO).slice(0, 7);
  const mainCat = String(category || '').split('·')[0].trim().toLowerCase();
  const merchLower = String(merchant || '').trim().toLowerCase();

  let bestReward = 0;
  let bestRuleId: string | null = null;
  let bestRuleName = unit === '飛行里數' ? `基本 $${Number(card.hkdPerMile || 5)}/里` : `基本 ${(Number(card.baseRate || 0) * 100).toFixed(2)}%`;
  let bestIsPromo = false;

  const baseReward =
    unit === '飛行里數'
      ? Number(card.hkdPerMile || 0) > 0
        ? financeMoney(amt / Number(card.hkdPerMile))
        : 0
      : financeMoney(amt * Math.max(0, Number(card.baseRate || 0)));
  bestReward = baseReward;

  for (const rule of card.rules || []) {
    if (rule.expiryDate && safeDateISO(rule.expiryDate, '') < safeDateISO(dateISO)) continue;
    const catMatch = !rule.category || rule.category.trim().toLowerCase() === mainCat;
    const kwList = (rule.merchantKeywords || []).map((k) => k.trim().toLowerCase()).filter(Boolean);
    const kwMatch = kwList.length === 0 || kwList.some((kw) => merchLower.includes(kw));
    if (!catMatch && kwList.length === 0) continue;
    if (rule.category && kwList.length > 0 && !catMatch && !kwMatch) continue;
    if (!rule.category && kwList.length > 0 && !kwMatch) continue;
    if (rule.category && kwList.length === 0 && !catMatch) continue;

    let eligibleAmt = amt;
    if (Number(rule.monthlyCap || 0) > 0) {
      const usedThisMonth = allTransactions
        .filter(
          (tx) =>
            tx.id !== excludeTxId &&
            tx.type === 'expense' &&
            tx.accountRef === `card:${card.id}` &&
            tx.rebateRuleId === rule.id &&
            String(tx.date || '').slice(0, 7) === monthPrefix
        )
        .reduce((sum, tx) => sum + Number(tx.amountHKD || 0), 0);
      eligibleAmt = Math.max(0, Math.min(amt, financeMoney(Number(rule.monthlyCap) - usedThisMonth)));
    }
    const overflowAmt = Math.max(0, financeMoney(amt - eligibleAmt));
    const promoPart =
      unit === '飛行里數'
        ? Number(rule.hkdPerMile || 0) > 0
          ? financeMoney(eligibleAmt / Number(rule.hkdPerMile))
          : 0
        : financeMoney(eligibleAmt * Math.max(0, Number(rule.rate || 0)));
    const baseOverflowPart =
      overflowAmt > 0
        ? unit === '飛行里數'
          ? Number(card.hkdPerMile || 0) > 0
            ? financeMoney(overflowAmt / Number(card.hkdPerMile))
            : 0
          : financeMoney(overflowAmt * Math.max(0, Number(card.baseRate || 0)))
        : 0;
    const totalCandidate = financeMoney(promoPart + baseOverflowPart);

    if (totalCandidate > bestReward) {
      bestReward = totalCandidate;
      bestRuleId = rule.id;
      bestRuleName = rule.name;
      bestIsPromo = !!rule.isPromo || true;
    }
  }

  const rebateValueHKD = unit === '現金回贈' ? bestReward : financeMoney(bestReward * 0.1);
  return {
    rebate: bestReward,
    unit,
    ruleId: bestRuleId,
    ruleName: bestRuleName,
    isPromo: bestIsPromo,
    netAfterFxFeeHKD: financeMoney(rebateValueHKD - Math.max(0, fxFeeHKD)),
  };
}

/**
 * Total credit limit reserved by active unpaid installment plans on a given card.
 */
export function getCardInstallmentReservedHKD(cardId: string, plans: CardInstallmentPlan[]): number {
  let reserved = 0;
  for (const p of plans || []) {
    if (!p.enabled || p.cardId !== cardId) continue;
    const remMonths = Math.max(0, p.totalMonths - p.postedMonths);
    if (remMonths <= 0) continue;
    const postedTotal = financeMoney(p.monthlyAmountHKD * p.postedMonths);
    reserved += Math.max(0, financeMoney(p.totalAmountHKD - postedTotal));
  }
  return financeMoney(reserved);
}

export function getCardAvailableLimitHKD(card: CreditCard, plans: CardInstallmentPlan[]): number {
  const usedDebt = Math.max(0, financeMoney(card.billedAmount + card.unbilledAmount));
  const reservedInstallment = getCardInstallmentReservedHKD(card.id, plans);
  return financeMoney(Math.max(0, card.limit - usedDebt - reservedInstallment + card.prepaidBalance));
}

export function computeNextDueDateISO(card: CreditCard, fromISO: string): string {
  const base = safeDateISO(fromISO);
  const [y, m, d] = base.split('-').map(Number);
  const dueDay = Math.min(28, Math.max(1, Number(card.dueDay || 12)));
  let targetYear = y;
  let targetMonth = m;
  if (d > dueDay) {
    targetMonth += 1;
    if (targetMonth > 12) {
      targetMonth = 1;
      targetYear += 1;
    }
  }
  const lastDay = new Date(targetYear, targetMonth, 0).getDate();
  const clamped = Math.min(dueDay, lastDay);
  return `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}
