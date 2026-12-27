import type { AccountType, Holding, LedgerState } from '../types/ledger.ts';
import { financeMoney, getCurrencyRate } from './money.ts';
import { getTickerInfo, normalizeTicker } from './stocks.ts';
import { rebuildFinanceState, registerBaseHolding } from './ledger.ts';

export interface AccountPresetOption {
  id: string;
  label: string;
  name: string;
  type: AccountType;
  defaultCurrency?: string;
  brokerId?: string;
}

export interface AccountPresetGroup {
  label: string;
  options: AccountPresetOption[];
}

export const HK_ACCOUNT_PRESET_GROUPS: AccountPresetGroup[] = [
  {
    label: '香港傳統及商業銀行（按 HKICL 官方編號排列）',
    options: [
      { id: 'bank_003', label: '(003) 渣打銀行（香港） Standard Chartered', name: '渣打銀行（香港） Standard Chartered', type: 'bank' },
      { id: 'bank_004', label: '(004) 香港上海滙豐銀行 HSBC', name: '香港上海滙豐銀行 HSBC', type: 'bank' },
      { id: 'bank_006', label: '(006) 花旗銀行 Citibank N.A.', name: '花旗銀行 Citibank N.A.', type: 'bank' },
      { id: 'bank_009', label: '(009) 中國建設銀行（亞洲） CCB Asia', name: '中國建設銀行（亞洲） CCB Asia', type: 'bank' },
      { id: 'bank_012', label: '(012) 中國銀行（香港） BOCHK', name: '中國銀行（香港） BOCHK', type: 'bank' },
      { id: 'bank_015', label: '(015) 東亞銀行 BEA', name: '東亞銀行 BEA', type: 'bank' },
      { id: 'bank_016', label: '(016) 星展銀行（香港） DBS', name: '星展銀行（香港） DBS', type: 'bank' },
      { id: 'bank_018', label: '(018) 中信銀行（國際） CNCBI', name: '中信銀行（國際） CNCBI', type: 'bank' },
      { id: 'bank_020', label: '(020) 招商永隆銀行 CMB Wing Lung', name: '招商永隆銀行 CMB Wing Lung', type: 'bank' },
      { id: 'bank_024', label: '(024) 恒生銀行 Hang Seng Bank', name: '恒生銀行 Hang Seng Bank', type: 'bank' },
      { id: 'bank_025', label: '(025) 上海商業銀行 Shanghai Commercial Bank', name: '上海商業銀行 Shanghai Commercial Bank', type: 'bank' },
      { id: 'bank_027', label: '(027) 交通銀行（香港分行） Bank of Communications (HK Branch)', name: '交通銀行（香港分行） Bank of Communications (HK Branch)', type: 'bank' },
      { id: 'bank_028', label: '(028) 大眾銀行（香港） Public Bank', name: '大眾銀行（香港） Public Bank', type: 'bank' },
      { id: 'bank_035', label: '(035) 華僑銀行（香港） OCBC', name: '華僑銀行（香港） OCBC', type: 'bank' },
      { id: 'bank_038', label: '(038) 大有銀行 Tai Yau Bank', name: '大有銀行 Tai Yau Bank', type: 'bank' },
      { id: 'bank_039', label: '(039) 集友銀行 Chiyu Bank', name: '集友銀行 Chiyu Bank', type: 'bank' },
      { id: 'bank_040', label: '(040) 大新銀行 Dah Sing Bank', name: '大新銀行 Dah Sing Bank', type: 'bank' },
      { id: 'bank_041', label: '(041) 創興銀行 Chong Hing Bank', name: '創興銀行 Chong Hing Bank', type: 'bank' },
      { id: 'bank_043', label: '(043) 南洋商業銀行 NCB', name: '南洋商業銀行 NCB', type: 'bank' },
      { id: 'bank_061', label: '(061) 大生銀行 Tai Sang Bank', name: '大生銀行 Tai Sang Bank', type: 'bank' },
      { id: 'bank_072', label: '(072) 中國工商銀行（亞洲） ICBC Asia', name: '中國工商銀行（亞洲） ICBC Asia', type: 'bank' },
      { id: 'bank_128', label: '(128) 富邦銀行（香港） Fubon Bank', name: '富邦銀行（香港） Fubon Bank', type: 'bank' },
      { id: 'bank_222', label: '(222) 中國農業銀行（香港分行） Agricultural Bank of China (HK)', name: '中國農業銀行（香港分行） Agricultural Bank of China (HK)', type: 'bank' },
      { id: 'bank_238', label: '(238) 招商銀行（香港分行） China Merchants Bank (HK)', name: '招商銀行（香港分行） China Merchants Bank (HK)', type: 'bank' },
      { id: 'bank_250', label: '(250) 花旗銀行（香港） Citibank HK', name: '花旗銀行（香港） Citibank HK', type: 'bank' },
      { id: 'bank_345', label: '(345) 上海浦東發展銀行（香港） SPD Bank (HK)', name: '上海浦東發展銀行（香港） SPD Bank (HK)', type: 'bank' },
      { id: 'bank_353', label: '(353) 中國民生銀行（香港） CMBC (HK)', name: '中國民生銀行（香港） CMBC (HK)', type: 'bank' },
      { id: 'bank_368', label: '(368) 中國光大銀行（香港） China Everbright Bank (HK)', name: '中國光大銀行（香港） China Everbright Bank (HK)', type: 'bank' },
      { id: 'bank_377', label: '(377) 興業銀行（香港分行） Industrial Bank (HK)', name: '興業銀行（香港分行） Industrial Bank (HK)', type: 'bank' },
      { id: 'bank_382', label: '(382) 交通銀行（香港）有限公司 Bank of Communications (HK)', name: '交通銀行（香港）有限公司 Bank of Communications (HK)', type: 'bank' },
      { id: 'bank_385', label: '(385) 平安銀行（香港分行） Ping An Bank (HK)', name: '平安銀行（香港分行） Ping An Bank (HK)', type: 'bank' },
    ],
  },
  {
    label: '香港數字／虛擬銀行（按 HKICL 官方編號排列）',
    options: [
      { id: 'vbank_387', label: '(387) 眾安銀行 ZA Bank', name: '眾安銀行 ZA Bank', type: 'bank' },
      { id: 'vbank_388', label: '(388) Livi Bank', name: 'Livi Bank', type: 'bank' },
      { id: 'vbank_389', label: '(389) Mox Bank', name: 'Mox Bank', type: 'bank' },
      { id: 'vbank_390', label: '(390) WeLab Bank', name: 'WeLab Bank', type: 'bank' },
      { id: 'vbank_391', label: '(391) 富融銀行 Fusion Bank', name: '富融銀行 Fusion Bank', type: 'bank' },
      { id: 'vbank_392', label: '(392) Ping An Digital Bank (原 PAObank)', name: 'Ping An Digital Bank (原 PAObank)', type: 'bank' },
      { id: 'vbank_393', label: '(393) 螞蟻銀行 Ant Bank', name: '螞蟻銀行 Ant Bank', type: 'bank' },
      { id: 'vbank_395', label: '(395) ELE Bank (原 天星銀行 airstar)', name: 'ELE Bank (原 天星銀行 airstar)', type: 'bank' },
    ],
  },
  {
    label: '電子錢包（香港常用）',
    options: [
      { id: 'ew_alipay', label: '支付寶 AlipayHK', name: 'AlipayHK 支付寶', type: 'wallet' },
      { id: 'ew_octopus', label: '八達通 Octopus', name: '八達通 Octopus', type: 'wallet' },
      { id: 'ew_octwallet', label: '八達通銀包 Octopus Wallet', name: '八達通銀包 Octopus Wallet', type: 'wallet' },
      { id: 'ew_payme', label: 'PayMe', name: 'PayMe', type: 'wallet' },
      { id: 'ew_tapngo', label: '拍住賞 Tap & Go', name: 'Tap & Go 拍住賞', type: 'wallet' },
      { id: 'ew_wechat', label: '微信支付 WeChat Pay HK', name: 'WeChat Pay HK 微信支付', type: 'wallet' },
    ],
  },
  {
    label: '常用證券商（自動連動費率）',
    options: [
      { id: 'brk_futu', label: '富途證券 Futu', name: '富途證券 Futu', type: 'broker', brokerId: 'futu' },
      { id: 'brk_ibkr', label: '盈透證券 Interactive Brokers (IBKR)', name: '盈透證券 Interactive Brokers (IBKR)', type: 'broker', defaultCurrency: 'USD', brokerId: 'ibkr' },
      { id: 'brk_hsbc', label: '滙豐投資 HSBC', name: '滙豐投資 HSBC', type: 'broker', brokerId: 'hsbc' },
      { id: 'brk_sofi', label: 'SoFi HK', name: 'SoFi HK', type: 'broker', brokerId: 'sofi' },
      { id: 'brk_chief', label: '致富證券 Chief', name: '致富證券 Chief', type: 'broker', brokerId: 'chief' },
      { id: 'brk_longbridge', label: '長橋證券 Longbridge', name: '長橋證券 Longbridge', type: 'broker', brokerId: 'longbridge' },
      { id: 'brk_tiger', label: '老虎證券 Tiger Brokers', name: '老虎證券 Tiger Brokers', type: 'broker', brokerId: 'tiger' },
      { id: 'brk_webull', label: '微牛證券 Webull', name: '微牛證券 Webull', type: 'broker', brokerId: 'webull' },
      { id: 'brk_brightsmart', label: '耀才證券 Bright Smart', name: '耀才證券 Bright Smart', type: 'broker', brokerId: 'futu' },
    ],
  },
  {
    label: '現金與貸款',
    options: [
      { id: 'cash_wallet', label: '現金錢包（銀包紙幣）', name: '現金錢包', type: 'cash' },
      { id: 'loan_personal', label: '私人分期貸款 / 稅貸', name: '私人分期貸款', type: 'loan' },
      { id: 'loan_mortgage', label: '物業按揭貸款', name: '物業按揭貸款', type: 'loan' },
    ],
  },
];

export const COMMON_STOCK_NAMES: Record<string, string> = {
  '0001.HK': '長和',
  '0002.HK': '中電控股',
  '0003.HK': '香港中華煤氣',
  '0005.HK': '滙豐控股',
  '0006.HK': '電能實業',
  '0011.HK': '恒生銀行',
  '0012.HK': '恒基地產',
  '0016.HK': '新鴻基地產',
  '0388.HK': '香港交易所',
  '0700.HK': '騰訊控股',
  '0823.HK': '領展房產基金',
  '0939.HK': '建設銀行',
  '0941.HK': '中國移動',
  '1211.HK': '比亞迪股份',
  '1299.HK': '友邦保險',
  '1810.HK': '小米集團-W',
  '2388.HK': '中銀香港',
  '2800.HK': '盈富基金',
  '2828.HK': '恒生中國企業',
  '3033.HK': '南方恒生科技',
  '3110.HK': 'GX 恒生高股息率',
  '3416.HK': 'A GX 國指備兌',
  '3690.HK': '美團-W',
  '9988.HK': '阿里巴巴-W',
  AAPL: 'Apple',
  MSFT: 'Microsoft',
  NVDA: 'NVIDIA',
  AMZN: 'Amazon',
  GOOGL: 'Alphabet',
  META: 'Meta Platforms',
  TSLA: 'Tesla',
  BRK: 'Berkshire Hathaway',
  VOO: 'Vanguard S&P 500 ETF',
  QQQ: 'Invesco QQQ',
  SPY: 'SPDR S&P 500 ETF',
  SCHD: 'Schwab US Dividend ETF',
  VT: 'Vanguard Total World ETF',
  VWRA: 'Vanguard FTSE All-World',
};

export function findAccountPresetById(id: string): AccountPresetOption | undefined {
  for (const grp of HK_ACCOUNT_PRESET_GROUPS) {
    const found = grp.options.find((o) => o.id === id);
    if (found) return found;
  }
  return undefined;
}

export function lookupCommonStockName(rawTicker: string): string {
  const norm = normalizeTicker(rawTicker);
  return COMMON_STOCK_NAMES[norm] || norm;
}

export interface InitialHoldingInput {
  ticker: string;
  name?: string;
  shares: number;
  avgCost: number;
  currentPrice?: number;
}

/**
 * Registers existing stock positions as base holdings on a broker account without deducting cash
 * or fabricating buy transactions, then rebuilds ledger state so net worth & P&L update cleanly.
 */
export function addInitialHoldingsToBrokerAccount(
  state: LedgerState,
  accountId: string,
  entries: InitialHoldingInput[]
): { added: number; skipped: number } {
  let added = 0;
  let skipped = 0;

  for (const item of entries) {
    const ticker = normalizeTicker(item.ticker || '');
    const shares = Number(item.shares || 0);
    const avgCost = Number(item.avgCost || 0);
    if (!ticker || !(shares > 0) || !(avgCost > 0)) {
      skipped++;
      continue;
    }
    const alreadyExists = state.financeEngine.base.holdings.some(
      (h) => normalizeTicker(h.ticker) === ticker && h.accountId === accountId
    );
    if (alreadyExists) {
      skipped++;
      continue;
    }

    const info = getTickerInfo(ticker);
    const fx = getCurrencyRate(info.currency, state.fxRates, state.fxManualOverrides) || 1;
    const currentPrice = Number(item.currentPrice || 0) > 0 ? Number(item.currentPrice) : avgCost;
    const costOrig = financeMoney(shares * avgCost);
    const costHKD = financeMoney(costOrig * fx);
    const stockName = String(item.name || '').trim() || lookupCommonStockName(ticker);

    const holding: Holding = {
      ticker,
      name: stockName,
      shares,
      avgCost,
      weightedAvgCost: avgCost,
      dilutedCostBasisOrig: costOrig,
      dilutedBreakevenPrice: avgCost,
      currentPrice,
      currency: info.currency,
      accountId,
      costBasisHKD: costHKD,
      dilutedCostBasisHKD: costHKD,
      costBasisFxRate: fx,
      costBasisSource: 'initial_base',
      dividendTotalHKD: 0,
    };

    state.holdings.push(holding);
    registerBaseHolding(state, holding);
    added++;
  }

  if (added > 0) {
    rebuildFinanceState(state);
  }

  return { added, skipped };
}
