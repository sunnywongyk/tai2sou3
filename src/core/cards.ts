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
    name: 'Visa Signature',
    rewardUnit: '現金回贈',
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-red',
    defaultRules: [
      { name: '最紅自主獎賞指定類別 3.6%', category: '飲食', rate: 0.036 },
    ],
  },
  {
    bank: '滙豐銀行 HSBC',
    name: 'Red 信用卡',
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
    name: 'EveryMile',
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
    bank: '恒生銀行 Hang Seng',
    name: 'enJoy Card',
    rewardUnit: '現金回贈',
    baseRate: 0.005,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-emerald',
    defaultRules: [
      { name: '特約餐飲商戶 2%', category: '飲食', merchantKeywords: ['美心', 'starbucks', 'kfc', 'pizza hut'], rate: 0.02 },
      { name: '特約超市／萬寧／7-11 1.5%', category: '日常', merchantKeywords: ['惠康', 'wellcome', '萬寧', 'mannings', '7-eleven', 'ikea'], rate: 0.015 },
    ],
  },
  {
    bank: '渣打銀行 Standard Chartered',
    name: 'Smart Card',
    rewardUnit: '現金回贈',
    baseRate: 0.0056,
    hkdPerMile: 0,
    fxFeeRate: 0,
    theme: 'card-teal',
    defaultRules: [
      { name: '特約商戶 5%（百佳／屈臣氏／HKTVmall 等）', merchantKeywords: ['百佳', 'parknshop', '屈臣氏', 'watsons', 'hktvmall', '759', 'donki', 'netflix', 'spotify'], rate: 0.05 },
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
    name: '國泰 Mastercard',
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
    bank: '中銀香港 BOCHK',
    name: 'SOGO Visa Signature',
    rewardUnit: '現金回贈',
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-red',
    defaultRules: [
      { name: '手機支付 5%（Apple Pay / Google Pay）', merchantKeywords: ['sogo', '崇光'], rate: 0.05 },
    ],
  },
  {
    bank: '中銀香港 BOCHK',
    name: 'Chill Card',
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
    bank: '花旗銀行 Citibank',
    name: 'Cash Back',
    rewardUnit: '現金回贈',
    baseRate: 0.01,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-indigo',
    defaultRules: [
      { name: '本地食肆／酒店 2%', category: '飲食', rate: 0.02 },
    ],
  },
  {
    bank: '信銀國際 CNCBI',
    name: 'Motion 信用卡',
    rewardUnit: '現金回贈',
    baseRate: 0.005,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-red',
    defaultRules: [
      { name: '網上／食肆簽帳 6%', category: '飲食', rate: 0.06, monthlyCap: 3636 },
    ],
  },
  {
    bank: '星展銀行 DBS',
    name: 'Eminent Card',
    rewardUnit: '現金回贈',
    baseRate: 0.01,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-midnight',
    defaultRules: [
      { name: '餐飲／健身／醫療 5%', category: '飲食', rate: 0.05, monthlyCap: 8000 },
    ],
  },
  {
    bank: '安信 PrimeCredit',
    name: 'EarnMORE 銀聯信用卡',
    rewardUnit: '現金回贈',
    baseRate: 0.02,
    hkdPerMile: 0,
    fxFeeRate: 0,
    theme: 'card-amber',
    defaultRules: [],
  },
  {
    bank: 'Mox Bank',
    name: 'Credit',
    rewardUnit: '現金回贈',
    baseRate: 0.01,
    hkdPerMile: 0,
    fxFeeRate: 0.0195,
    theme: 'card-teal',
    defaultRules: [
      { name: '指定超市／商戶 CashBack 3%', category: '日常', merchantKeywords: ['百佳', '惠康', 'donki', '萬寧'], rate: 0.03 },
    ],
  },
  {
    bank: '東亞銀行 BEA',
    name: '銀聯雙幣白金卡',
    rewardUnit: '現金回贈',
    baseRate: 0.004,
    hkdPerMile: 0,
    fxFeeRate: 0,
    theme: 'card-amber',
    defaultRules: [],
  },
];

/**
 * Strip a redundant leading bank name when rendering a card tile whose issuer bank
 * is already displayed right above the card title (works for both new and existing cards).
 */
export function stripBankPrefixFromCardName(bank: string, name: string): string {
  const trimmedName = String(name || '').trim();
  const trimmedBank = String(bank || '').trim();
  if (!trimmedName || !trimmedBank) return trimmedName;

  const candidates = new Set<string>([trimmedBank]);
  const parts = trimmedBank.split(/[\s/／（）()]+/).filter(Boolean);
  for (const part of parts) {
    candidates.add(part);
    if (part.endsWith('銀行') && part.length > 2) candidates.add(part.slice(0, -2));
    if (part.endsWith('香港') && part.length > 2) candidates.add(part.slice(0, -2));
    if (part.toLowerCase() === 'citibank') candidates.add('Citi');
    if (part.toLowerCase() === 'bank') continue;
  }
  // Multi-word English bank names like "Hang Seng" or "Standard Chartered"
  const engMatch = trimmedBank.match(/[A-Za-z][A-Za-z\s.&-]+$/);
  if (engMatch) {
    const engFull = engMatch[0].trim();
    candidates.add(engFull);
    if (engFull.toLowerCase().endsWith(' bank')) {
      candidates.add(engFull.slice(0, -5).trim());
    }
  }

  // Sort longest first so "滙豐銀行" matches before "滙豐"
  const sorted = [...candidates].filter((c) => c.length >= 2).sort((a, b) => b.length - a.length);
  const lowerName = trimmedName.toLowerCase();
  for (const prefix of sorted) {
    const lowerPrefix = prefix.toLowerCase();
    if (!lowerName.startsWith(lowerPrefix)) continue;
    const rest = trimmedName.slice(prefix.length).replace(/^[\s·\-—–]+/, '').trim();
    if (rest.length > 0) return rest;
  }
  return trimmedName;
}

export interface CardRewardResult {
  rebate: number;
  unit: RewardUnit;
  ruleId: string | null;
  ruleName: string;
  isPromo: boolean;
  netAfterFxFeeHKD: number;
}

function computeMonthlyRuleUsedHKD(
  cardId: string,
  ruleId: string,
  monthPrefix: string,
  allTransactions: Transaction[],
  excludeTxId?: string
): number {
  const refundedByOrigId = new Map<string, number>();
  for (const r of allTransactions) {
    if (r.type === 'income' && r.refundOfTxId) {
      refundedByOrigId.set(
        r.refundOfTxId,
        financeMoney((refundedByOrigId.get(r.refundOfTxId) || 0) + Math.max(0, Number(r.amountHKD || 0)))
      );
    }
  }
  let used = 0;
  for (const tx of allTransactions) {
    if (
      tx.id === excludeTxId ||
      tx.excludeFromStats ||
      tx.type !== 'expense' ||
      tx.accountRef !== `card:${cardId}` ||
      tx.rebateRuleId !== ruleId ||
      String(tx.date || '').slice(0, 7) !== monthPrefix
    ) {
      continue;
    }
    const refunded = refundedByOrigId.get(tx.id) || 0;
    used += Math.max(0, financeMoney(Number(tx.amountHKD || 0) - refunded));
  }
  return financeMoney(used);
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
    const expIso = rule.expiryDate ? safeDateISO(rule.expiryDate, '') : '';
    if (expIso && expIso < safeDateISO(dateISO)) continue;
    const catMatch = !rule.category || rule.category.trim().toLowerCase() === mainCat;
    const kwList = (rule.merchantKeywords || []).map((k) => k.trim().toLowerCase()).filter(Boolean);
    const kwMatch = kwList.length === 0 || kwList.some((kw) => merchLower.includes(kw));
    if (!catMatch && kwList.length === 0) continue;
    if (rule.category && kwList.length > 0 && !catMatch && !kwMatch) continue;
    if (!rule.category && kwList.length > 0 && !kwMatch) continue;
    if (rule.category && kwList.length === 0 && !catMatch) continue;

    let eligibleAmt = amt;
    if (Number(rule.monthlyCap || 0) > 0) {
      const usedThisMonth = computeMonthlyRuleUsedHKD(card.id, rule.id, monthPrefix, allTransactions, excludeTxId);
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
      bestIsPromo = rule.isPromo !== false;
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
  const dueDay = Math.min(31, Math.max(1, Number(card.dueDay || 12)));
  const thisMonthLastDay = new Date(y, m, 0).getDate();
  const thisMonthDue = Math.min(dueDay, thisMonthLastDay);
  let targetYear = y;
  let targetMonth = m;
  if (d > thisMonthDue) {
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

export interface CardRecommendationItem {
  card: CreditCard;
  grossHKD: number;
  fxFeeHKD: number;
  rewardAmount: number;
  rewardUnit: RewardUnit;
  rewardValueHKD: number;
  netBenefitHKD: number;
  effectiveNetRatePct: number;
  ruleName: string;
  isPromo: boolean;
  capNote?: string;
}

/**
 * Ranks all user credit cards for a prospective spend (amount + currency + category + merchant),
 * deducting each card's foreign currency fee and respecting remaining monthly reward caps.
 */
export function recommendBestCards(
  cards: CreditCard[],
  allTransactions: Transaction[],
  input: {
    amountOrig: number;
    currency: string;
    fxRateToHKD: number;
    category: string;
    merchant?: string;
    dateISO?: string;
    hkdPerMileValuation?: number;
  }
): CardRecommendationItem[] {
  const amtOrig = Math.max(0, Number(input.amountOrig || 0));
  const ccy = String(input.currency || 'HKD').trim().toUpperCase();
  const fx = ccy === 'HKD' ? 1 : Math.max(0.0001, Number(input.fxRateToHKD || 1));
  const baseHKD = financeMoney(amtOrig * fx);
  const dateISO = safeDateISO(input.dateISO);
  const mileVal = Math.max(0.01, Number(input.hkdPerMileValuation || 0.1));

  return (cards || [])
    .map((card) => {
      const fxFeeHKD = ccy !== 'HKD' && Number(card.fxFeeRate || 0) > 0 ? financeMoney(baseHKD * Number(card.fxFeeRate)) : 0;
      const chargedHKD = financeMoney(baseHKD + fxFeeHKD);
      const rw = computeCardRebate(
        card,
        chargedHKD,
        input.category,
        input.merchant || '',
        dateISO,
        allTransactions,
        undefined,
        fxFeeHKD
      );
      const rewardValueHKD =
        rw.unit === '現金回贈' ? financeMoney(rw.rebate) : financeMoney(rw.rebate * mileVal);
      const netBenefitHKD = financeMoney(rewardValueHKD - fxFeeHKD);
      const effectiveNetRatePct = baseHKD > 0 ? Number(((netBenefitHKD / baseHKD) * 100).toFixed(2)) : 0;

      let capNote: string | undefined;
      if (rw.ruleId) {
        const matchedRule = (card.rules || []).find((r) => r.id === rw.ruleId);
        if (matchedRule && Number(matchedRule.monthlyCap || 0) > 0) {
          const monthPrefix = dateISO.slice(0, 7);
          const used = computeMonthlyRuleUsedHKD(card.id, matchedRule.id, monthPrefix, allTransactions);
          const remaining = Math.max(0, financeMoney(Number(matchedRule.monthlyCap) - used));
          capNote = remaining >= chargedHKD
            ? `本月上限尚餘 $${remaining.toFixed(0)}`
            : `本月上限僅餘 $${remaining.toFixed(0)}（超額按基本率計）`;
        }
      }

      return {
        card,
        grossHKD: chargedHKD,
        fxFeeHKD,
        rewardAmount: rw.rebate,
        rewardUnit: rw.unit,
        rewardValueHKD,
        netBenefitHKD,
        effectiveNetRatePct,
        ruleName: rw.ruleName,
        isPromo: rw.isPromo,
        capNote,
      };
    })
    .sort((a, b) => b.netBenefitHKD - a.netBenefitHKD || a.fxFeeHKD - b.fxFeeHKD);
}

/**
 * Safely reorder creditCards according to user-specified orderedIds,
 * preserving any cards not listed in orderedIds in their relative order.
 */
export function reorderCreditCards(cards: CreditCard[], orderedIds: string[]): CreditCard[] {
  const byId = new Map(cards.map((c) => [c.id, c]));
  const result: CreditCard[] = [];
  const seen = new Set<string>();
  for (const id of orderedIds) {
    if (seen.has(id)) continue;
    const card = byId.get(id);
    if (card) {
      result.push(card);
      seen.add(id);
    }
  }
  for (const card of cards) {
    if (!seen.has(card.id)) result.push(card);
  }
  return result;
}

