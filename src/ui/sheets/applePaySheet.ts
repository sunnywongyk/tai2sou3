import type { AppContext } from './sheetManager.ts';
import { escapeHtml } from '../../core/money.ts';
import { parsePaymentNotificationText } from '../../core/notificationParser.ts';
import { svgIcon } from '../icons.ts';
import { displayBankName, displayCardName, displayCategory, resolveLanguage, tr } from '../../core/i18n.ts';

export function openApplePayShortcutSheet(ctx: AppContext, initialStep = 1): void {
  const s = ctx.getState();
  const lang = resolveLanguage(s.generalSettings.language);
  const cardTag = tr(lang, '信用卡', 'Card');
  const accTag = tr(lang, '戶口', 'Account');
  const baseUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : 'https://sunnywongyk.github.io/tai2sou3/';
  const sources = [
    ...s.creditCards.map((c) => ({ ref: `card:${c.id}`, label: `[${cardTag}] ${displayCardName(c.name, lang)}` })),
    ...s.accounts
      .filter((a) => a.type !== 'loan' && a.type !== 'mpf')
      .map((a) => ({ ref: `acc:${a.id}`, label: `[${accTag}] ${a.name}` })),
  ];
  const defaultSource = sources[0]?.ref || 'card:HSBC';
  let currentStep = Math.min(5, Math.max(1, initialStep));
  let triggerMode: 'applepay' | 'notification' = 'applepay';
  let selectedSource = defaultSource;
  let autoCommitMode: '0' | '1' = '0';
  let sandboxText =
    lang === 'en'
      ? 'HSBC HK: Card ending 3941 spent HKD 48.00 at STARBUCKS COFFEE'
      : 'HSBC HK: 你的尾號 3941 信用卡於 STARBUCKS COFFEE 簽帳 HKD 48.00';

  const getTestedAt = () => {
    try {
      return localStorage.getItem('lookup_shortcut_tested_at') || '';
    } catch {
      return '';
    }
  };

  const buildShortcutUrl = () => {
    const src = encodeURIComponent(selectedSource || '');
    if (triggerMode === 'notification') {
      return `${baseUrl}?action=parse-text&text=NOTIFICATION_TEXT&source=${src}&auto=${autoCommitMode}`;
    }
    return `${baseUrl}?action=quick-add&amount=AMOUNT&title=MERCHANT&card=CARD&source=${src}&auto=${autoCommitMode}`;
  };

  const formatParsedMerchant = (merchant: string): string => {
    if (lang !== 'en') return merchant;
    if (merchant === '通知自動記帳') return 'Auto-Recorded Alert';
    if (merchant.endsWith(' 消費')) {
      const app = merchant.slice(0, -3).trim();
      const appEn = app === '八達通' ? 'Octopus' : displayBankName(app, lang);
      return `${appEn} Spend`;
    }
    return merchant;
  };

  const renderStep = (panel: HTMLElement) => {
    const body = panel.querySelector<HTMLElement>('[data-ap-wizard-body]');
    if (!body) return;
    const testedAt = getTestedAt();
    const dotsHtml = [1, 2, 3, 4, 5]
      .map(
        (n) =>
          `<span class="wizard-dot ${n === currentStep ? 'active' : n < currentStep ? 'done' : ''}" aria-hidden="true"></span>`
      )
      .join('');

    let stepContent = '';
    if (currentStep === 1) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '選擇自動記帳觸發方式', 'Choose Auto-Record Trigger')}</strong>
          <p class="muted" style="margin:0;font-size:12.5px">
            ${tr(lang, '支援兩種免交銀行密碼的 iPhone 捷徑觸發，可只設一種或兩者並用：', 'Supports two password-free iPhone Shortcuts triggers — set up either or both:')}
          </p>
          <div class="seg-tabs seg-tabs-full">
            <button type="button" class="seg-tab ${triggerMode === 'applepay' ? 'active' : ''}" data-ap-mode="applepay">${tr(lang, '① Apple Pay 拍卡', '1. Apple Pay Tap')}</button>
            <button type="button" class="seg-tab ${triggerMode === 'notification' ? 'active' : ''}" data-ap-mode="notification">${tr(lang, '② 銀行／八達通通知', '2. Bank / Octopus Alert')}</button>
          </div>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px">
            <div class="form-grid-2">
              <label class="field">
                <span class="field-label">${tr(lang, '預設付款卡／戶口', 'Default Card / Account')}</span>
                <select class="select" data-sc-source>
                  ${
                    sources.length
                      ? sources
                          .map(
                            (x) =>
                              `<option value="${escapeHtml(x.ref)}" ${x.ref === selectedSource ? 'selected' : ''}>${escapeHtml(x.label)}</option>`
                          )
                          .join('')
                      : `<option value="${escapeHtml(defaultSource)}">${tr(lang, '預設來源', 'Default Source')}</option>`
                  }
                </select>
              </label>
              <label class="field">
                <span class="field-label">${tr(lang, '開啟模式', 'Launch Mode')}</span>
                <select class="select" data-sc-auto>
                  <option value="0" ${autoCommitMode === '0' ? 'selected' : ''}>${tr(lang, '預填表單確認（建議）', 'Pre-fill Form for Review (Recommended)')}</option>
                  <option value="1" ${autoCommitMode === '1' ? 'selected' : ''}>${tr(lang, '直接自動入帳', 'Auto-Commit Immediately')}</option>
                </select>
              </label>
            </div>
            <label class="field">
              <span class="field-label">${
                triggerMode === 'applepay'
                  ? tr(lang, 'Apple Pay 捷徑網址範本', 'Apple Pay Shortcut URL Template')
                  : tr(lang, '銀行／八達通／PayMe 通知解析網址範本', 'Bank / Octopus / PayMe Alert Parser URL Template')
              }</span>
              <input class="input mono" data-sc-url readonly value="${escapeHtml(buildShortcutUrl())}" style="font-size:11px" />
            </label>
            <button type="button" class="btn btn-primary btn-sm btn-block" data-sc-copy>${svgIcon('copy', 'xs')}<span>${tr(lang, '複製此捷徑網址範本', 'Copy Shortcut URL Template')}</span></button>
          </div>
        </div>
      `;
    } else if (currentStep === 2) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '在「捷徑」建立動作', 'Build Actions in Apple Shortcuts')}</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px;font-size:12.5px;line-height:1.6">
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">1</span>
              <div>${tr(
                lang,
                '打開 iPhone「<strong>捷徑</strong>」App，於自動化或新捷徑中加入動作「<strong>URL</strong>」，貼上剛才複製的網址。',
                'Open the iPhone <strong>Shortcuts</strong> app, add the <strong>URL</strong> action to a new automation or shortcut, and paste the copied URL template.'
              )}</div>
            </div>
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">2</span>
              <div>
                ${
                  triggerMode === 'applepay'
                    ? tr(
                        lang,
                        '把網址中的 <code>AMOUNT</code> 換成「捷徑輸入 → <strong>金額</strong>」、<code>MERCHANT</code> 換成「<strong>商戶</strong>」、<code>CARD</code> 換成「<strong>卡片名稱</strong>」（先加一個「編碼 URL」動作效果更穩）。',
                        'Replace <code>AMOUNT</code> with <strong>Shortcut Input → Amount</strong>, <code>MERCHANT</code> with <strong>Merchant</strong>, and <code>CARD</code> with <strong>Card Name</strong> (add a "URL Encode" action first for best reliability).'
                      )
                    : tr(
                        lang,
                        '把網址中的 <code>NOTIFICATION_TEXT</code> 換成「<strong>編碼 URL（通知內容）</strong>」變數，LookUp$ 會自動抽出金額、幣種、商戶及卡尾 4 位。',
                        'Replace <code>NOTIFICATION_TEXT</code> with the <strong>URL Encoded (Notification Text)</strong> variable. LookUp$ automatically extracts amount, currency, merchant, and card last 4 digits.'
                      )
                }
              </div>
            </div>
            <div class="row-gap" style="align-items:flex-start;gap:8px">
              <span class="wizard-step-num">3</span>
              <div>${tr(
                lang,
                '再加入動作「<strong>打開 URL</strong>」（會開啟 LookUp$ 睇數並自動套用商戶分類與信用卡回贈）。',
                'Add the <strong>Open URLs</strong> action (launches LookUp$ with auto-matched category and credit card rebate).'
              )}</div>
            </div>
          </div>
          <div class="row-gap">
            <button type="button" class="btn btn-secondary btn-sm" style="flex:1" data-sc-copy>${svgIcon('copy', 'xs')}<span>${tr(lang, '再複製網址', 'Copy URL Again')}</span></button>
            <a class="btn btn-primary btn-sm" style="flex:1;text-align:center" href="shortcuts://">${tr(lang, '打開「捷徑」App', 'Open Shortcuts App')}</a>
          </div>
        </div>
      `;
    } else if (currentStep === 3) {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '開啟兩個自動化觸發', 'Enable Automation Triggers')}</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:12px;font-size:12.5px;line-height:1.55">
            <div>
              <strong>${tr(lang, '觸發 ①：Apple Pay 拍卡', 'Trigger 1: Apple Pay Tap')}</strong>
              <div class="muted" style="margin-top:2px">${tr(
                lang,
                '於「捷徑 → 自動化 → 新增」選擇「<strong>交易（點一下任何卡時）</strong>」，勾選常用信用卡並開啟「<strong>立即執行</strong>」。',
                'In <strong>Shortcuts → Automation → New</strong>, choose <strong>Transaction (When I tap any card)</strong>, select your cards, and enable <strong>Run Immediately</strong>.'
              )}</div>
            </div>
            <div style="padding-top:8px;border-top:1px solid var(--border-subtle)">
              <strong>${tr(lang, '觸發 ②：收到銀行／電子錢包通知時', 'Trigger 2: Bank / E-Wallet Notifications')}</strong>
              <div class="muted" style="margin-top:2px">
                ${tr(
                  lang,
                  '於支援通知觸發的 iOS 版本加入「<strong>收到來自…的通知時</strong>」，建議勾選：<strong>銀包</strong>（八達通付款通知是由「銀包」發出！）、<strong>八達通</strong>、<strong>HSBC HK</strong>、<strong>BOCHK 中銀香港</strong>、<strong>PayMe</strong>、<strong>AlipayHK</strong>。',
                  'On iOS versions supporting notification triggers, add <strong>When Receiving Notification From</strong> and select: <strong>Wallet</strong> (Octopus alerts come from Apple Wallet!), <strong>Octopus</strong>, <strong>HSBC HK</strong>, <strong>BOCHK</strong>, <strong>PayMe</strong>, and <strong>AlipayHK</strong>.'
                )}
              </div>
            </div>
            <div class="alert-banner warning" style="padding:8px 10px;font-size:12px">
              <div>${tr(
                lang,
                '<strong>重要提醒：</strong>切勿留下空白的「過濾條件（如 標題包含）」，如有空白篩選行請直接刪除，否則 iOS 不會觸發自動化。',
                '<strong>Important:</strong> Never leave an empty filter row (such as "Title Contains"). Delete any blank filter conditions or iOS will not trigger the automation.'
              )}</div>
            </div>
          </div>
          <a class="btn btn-primary btn-sm btn-block" style="text-align:center" href="shortcuts://">${tr(lang, '前往「捷徑」開啟自動化', 'Open Shortcuts Automation')}</a>
        </div>
      `;
    } else if (currentStep === 4) {
      const parsed = parsePaymentNotificationText(sandboxText, ctx.getState(), {
        fallbackSourceRef: selectedSource,
      });
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '實測香港通知自動解析引擎', 'Test HK Notification Parser Sandbox')}</strong>
          <p class="muted" style="margin:0;font-size:12px">${tr(lang, '點選下方香港常見銀行／錢包範例，或直接貼上你手機收到的真實通知，即時檢視辨識結果：', 'Tap an example HK bank/wallet alert below or paste a real notification to preview parsed fields:')}</p>
          <div class="row-gap" style="flex-wrap:wrap;gap:6px">
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="hsbc">${tr(lang, 'HSBC 簽帳', 'HSBC Card')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="octopus">${tr(lang, '八達通（銀包）', 'Octopus (Wallet)')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="payme">${tr(lang, 'PayMe 付款', 'PayMe')}</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="alipay">AlipayHK</button>
            <button type="button" class="btn btn-sm btn-secondary" data-sample-notif="jpy">${tr(lang, '日本旅行 JPY', 'Japan Travel JPY')}</button>
          </div>
          <textarea class="input" rows="2" data-sandbox-input style="font-size:12.5px;resize:vertical">${escapeHtml(sandboxText)}</textarea>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:11px 12px;font-size:12.5px">
            <div class="row-between">
              <span class="muted">${tr(lang, '辨識金額與類型', 'Detected Amount & Type')}</span>
              <strong class="tabular-nums">${
                parsed.amount > 0
                  ? `${parsed.txType === 'income' ? tr(lang, '收入 +', 'Income +') : tr(lang, '支出 -', 'Expense -')}${escapeHtml(parsed.currency)} ${parsed.amount.toFixed(2)}`
                  : tr(lang, '未偵測到金額', 'No amount detected')
              }</strong>
            </div>
            <div class="row-between">
              <span class="muted">${tr(lang, '商戶／摘要', 'Merchant / Summary')}</span>
              <strong>${escapeHtml(formatParsedMerchant(parsed.merchant))}</strong>
            </div>
            <div class="row-between">
              <span class="muted">${tr(lang, '自動配對付款工具', 'Matched Payment Source')}</span>
              <strong>${escapeHtml(
                parsed.matchedSourceLabel
                  ? displayCardName(parsed.matchedSourceLabel, lang)
                  : tr(lang, '將使用預設戶口／卡', 'Will use default account / card')
              )}</strong>
            </div>
            <div class="row-between">
              <span class="muted">${tr(lang, '預測分類', 'Predicted Category')}</span>
              <span class="badge positive">${escapeHtml(displayCategory(parsed.suggestedCategory, lang))}</span>
            </div>
          </div>
          <button type="button" class="btn btn-secondary btn-sm btn-block" data-sandbox-run>${tr(lang, '以這則通知開啟記帳預填測試', 'Test Pre-Fill Entry with This Alert')}</button>
        </div>
      `;
    } else {
      stepContent = `
        <div class="stack-sm">
          <strong style="font-size:16px">${tr(lang, '檢查捷徑連線設定', 'Verify Shortcut Connection')}</strong>
          <div class="card stack-sm" style="background:var(--bg-surface-muted);padding:13px">
            <div class="row-gap" style="gap:8px">
              <span class="settings-status-dot ${testedAt ? 'ok' : 'warn'}"></span>
              <strong style="font-size:13.5px">${
                testedAt
                  ? tr(
                      lang,
                      `已通過連線測試（${escapeHtml(testedAt.replace('T', ' ').slice(0, 16))}）`,
                      `Connection verified (${escapeHtml(testedAt.replace('T', ' ').slice(0, 16))})`
                    )
                  : tr(lang, '尚未確認捷徑連線', 'Shortcut connection not tested yet')
              }</strong>
            </div>
            <p class="muted" style="margin:0;font-size:12px">
              ${tr(
                lang,
                '按下「測試設定」會以真實 Deep-Link 呼叫 LookUp$ 睇數，確認此裝置的瀏覽器／PWA 能順利接手捷徑跳轉。',
                'Tap "Test Connection" to launch LookUp$ via a live Deep-Link and verify your browser/PWA handles Shortcuts handoff.'
              )}
            </p>
          </div>
          <button type="button" class="btn btn-primary btn-block" data-sc-test-conn>${tr(lang, '測試設定', 'Test Connection')}</button>
          <button type="button" class="btn btn-secondary btn-sm btn-block" data-sc-test-sample>${tr(lang, '模擬拍 Apple Pay（Starbucks $48）', 'Simulate Apple Pay Tap (Starbucks $48)')}</button>
          <div class="muted" style="font-size:11.5px;line-height:1.5;padding-top:4px">
            ${tr(
              lang,
              '提示：網頁 PWA 版觸發時會短暫開啟畫面寫入帳本；日後以 Capacitor 打包上架原生 iOS App 時，將升級為系統級 App Intent 實現鎖屏背景靜默全自動記帳。',
              'Tip: The web PWA briefly opens to save the entry. Native iOS builds with Capacitor upgrade this to system App Intents for silent background logging.'
            )}
          </div>
        </div>
      `;
    }

    body.innerHTML = `
      <div class="stack-md">
        <div class="wizard-header">
          <div class="wizard-dots">${dotsHtml}</div>
          <span class="muted tabular-nums" style="font-size:12px;font-weight:700">${tr(lang, `第 ${currentStep} 步，共 5 步`, `Step ${currentStep} of 5`)}</span>
        </div>
        ${stepContent}
        <div class="row-between" style="padding-top:8px;border-top:1px solid var(--border-subtle)">
          <button type="button" class="btn btn-ghost btn-sm" data-ap-prev ${currentStep === 1 ? 'disabled' : ''}>${tr(lang, '‹ 上一步', '‹ Back')}</button>
          ${
            currentStep < 5
              ? `<button type="button" class="btn btn-primary btn-sm" data-ap-next>${tr(lang, '下一步 ›', 'Next ›')}</button>`
              : `<button type="button" class="btn btn-secondary btn-sm" data-sheet-close>${tr(lang, '完成', 'Done')}</button>`
          }
        </div>
      </div>
    `;

    body.querySelectorAll<HTMLElement>('[data-ap-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        triggerMode = btn.dataset.apMode === 'notification' ? 'notification' : 'applepay';
        renderStep(panel);
      });
    });

    body.querySelector<HTMLSelectElement>('[data-sc-source]')?.addEventListener('change', (e) => {
      selectedSource = (e.target as HTMLSelectElement).value;
      const inp = body.querySelector<HTMLInputElement>('[data-sc-url]');
      if (inp) inp.value = buildShortcutUrl();
    });
    body.querySelector<HTMLSelectElement>('[data-sc-auto]')?.addEventListener('change', (e) => {
      autoCommitMode = (e.target as HTMLSelectElement).value === '1' ? '1' : '0';
      const inp = body.querySelector<HTMLInputElement>('[data-sc-url]');
      if (inp) inp.value = buildShortcutUrl();
    });

    body.querySelectorAll<HTMLElement>('[data-sc-copy]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const url = buildShortcutUrl();
        try {
          await navigator.clipboard.writeText(url);
          ctx.showToast(tr(lang, '已複製捷徑網址範本', 'Shortcut URL template copied'));
        } catch {
          ctx.showToast(tr(lang, '請長按上方網址欄位手動複製', 'Press and hold the URL field above to copy manually'));
        }
      });
    });

    const SAMPLES: Record<string, string> =
      lang === 'en'
        ? {
            hsbc: 'HSBC HK: Card ending 3941 spent HKD 48.00 at STARBUCKS COFFEE',
            octopus: 'Wallet · Octopus deducted HK$24.50 · MTR',
            payme: 'PayMe: You paid HK$68.00 to Cafe de Coral',
            alipay: 'AlipayHK: You paid HK$132.80 to PARKnSHOP Supermarket',
            jpy: 'HSBC HK: Card ending 2196 spent JPY 3,200 at DON QUIJOTE',
          }
        : {
            hsbc: 'HSBC HK: 你的尾號 3941 信用卡於 STARBUCKS COFFEE 簽帳 HKD 48.00',
            octopus: '銀包 · 八達通已扣除 HK$24.50 · 港鐵 MTR',
            payme: 'PayMe: 你已支付 HK$68.00 給 譚仔三哥',
            alipay: 'AlipayHK：你已成功付款 HK$132.80 予 百佳超級市場',
            jpy: 'HSBC HK: Card ending 2196 spent JPY 3,200 at DON QUIJOTE',
          };
    body.querySelectorAll<HTMLElement>('[data-sample-notif]').forEach((btn) => {
      btn.addEventListener('click', () => {
        sandboxText = SAMPLES[btn.dataset.sampleNotif || 'hsbc'] || sandboxText;
        renderStep(panel);
      });
    });
    body.querySelector<HTMLTextAreaElement>('[data-sandbox-input]')?.addEventListener('change', (e) => {
      sandboxText = (e.target as HTMLTextAreaElement).value;
      renderStep(panel);
    });
    body.querySelector('[data-sandbox-run]')?.addEventListener('click', () => {
      const inp = body.querySelector<HTMLTextAreaElement>('[data-sandbox-input]');
      const textVal = inp ? inp.value : sandboxText;
      const testUrl = `${baseUrl}?action=parse-text&text=${encodeURIComponent(textVal)}&source=${encodeURIComponent(selectedSource)}&auto=0`;
      window.location.href = testUrl;
    });

    body.querySelector('[data-sc-test-conn]')?.addEventListener('click', () => {
      window.location.href = `${baseUrl}?action=test-shortcut`;
    });
    body.querySelector('[data-sc-test-sample]')?.addEventListener('click', () => {
      window.location.href = `${baseUrl}?action=quick-add&amount=48&title=Starbucks&source=${encodeURIComponent(selectedSource)}&auto=0`;
    });

    body.querySelector('[data-ap-prev]')?.addEventListener('click', () => {
      if (currentStep > 1) {
        currentStep -= 1;
        renderStep(panel);
      }
    });
    body.querySelector('[data-ap-next]')?.addEventListener('click', () => {
      if (currentStep < 5) {
        currentStep += 1;
        renderStep(panel);
      }
    });
  };

  ctx.openSheet(
    tr(lang, 'iPhone 自動記帳設定指南', 'iPhone Auto-Record Setup Guide'),
    `<div data-ap-wizard-body></div>`,
    (panel) => {
      renderStep(panel);
    }
  );
}

