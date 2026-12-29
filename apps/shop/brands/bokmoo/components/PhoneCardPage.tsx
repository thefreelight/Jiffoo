import React from 'react';
import Image from 'next/image';
import { pickCopy } from '../site';
import appReaderImage from '../assets/app-reader.webp';

type Copy = { en: string; hans: string; hant: string; ja?: string; ko?: string; fr?: string; de?: string };

/** The app's installation steps, presented as an illustration. */
const DOWNLOAD_STEPS: Copy[] = [
  { en: 'Prepare the eSIM card', hans: '准备 eSIM 卡片', hant: '準備 eSIM 卡片', ja: 'eSIMカードを準備', ko: 'eSIM 카드 준비', fr: 'Préparer la carte eSIM', de: 'eSIM-Karte vorbereiten' },
  { en: 'Connect to the download server', hans: '连接下载服务器', hant: '連線下載伺服器', ja: 'ダウンロードサーバーに接続', ko: '다운로드 서버에 연결', fr: 'Se connecter au serveur de téléchargement', de: 'Mit dem Download-Server verbinden' },
  { en: 'Verify the card and server', hans: '验证卡片与服务器', hant: '驗證卡片與伺服器', ja: 'カードとサーバーを検証', ko: '카드와 서버 확인', fr: 'Vérifier la carte et le serveur', de: 'Karte und Server prüfen' },
  { en: 'Download the eSIM profile', hans: '下载 eSIM 配置', hant: '下載 eSIM 設定檔', ja: 'eSIMプロファイルをダウンロード', ko: 'eSIM 프로필 다운로드', fr: 'Télécharger le profil eSIM', de: 'eSIM-Profil herunterladen' },
  { en: 'Write and finish installing', hans: '写入并完成安装', hant: '寫入並完成安裝', ja: '書き込んでインストールを完了', ko: '쓰기 및 설치 완료', fr: 'Écrire et terminer l’installation', de: 'Schreiben und Installation abschließen' },
];

/**
 * The phone shows the app's card page as the app draws it: the Bluetooth card's panel, the eSIM list, and
 * the sheet that downloads an eSIM onto the card. It is a picture of the app, not a control — nothing in it
 * takes input. Sizes come from the app's 393-point screen (see the "Home stage" block of the stylesheet).
 */
export const PhoneCardPage = React.memo(function PhoneCardPage({ locale }: { locale?: string }) {
  const t = (copy: Copy) => pickCopy(locale, copy);

  return (
    <div
      className="bokmoo-phone"
      role="img"
      aria-label={t({
        en: 'Illustration of the eSIM installation steps in the BOKMOO app',
        hans: 'BOKMOO App 的 eSIM 安装步骤示意',
        hant: 'BOKMOO App 的 eSIM 安裝步驟示意',
      })}
    >
      <div className="bokmoo-phone-screen">
        <div aria-hidden="true" className="bokmoo-phone-island" />
        <div className="bokmoo-phone-ui">
          <div className="bokmoo-phone-status">
            <span>9:41</span>
            <div className="bokmoo-phone-status-icons">
              <svg fill="currentColor" viewBox="0 0 17 12" aria-hidden="true">
                <rect height="3.5" rx="0.75" width="2.5" x="0.5" y="8.5" />
                <rect height="6" rx="0.75" width="2.5" x="4.5" y="6" />
                <rect height="8.5" rx="0.75" width="2.5" x="8.5" y="3.5" />
                <rect height="11.5" rx="0.75" width="2.5" x="12.5" y="0.5" />
              </svg>
              <svg fill="currentColor" viewBox="0 0 16 12" aria-hidden="true">
                <path
                  clipRule="evenodd"
                  d="M8 9.5a1.5 1.5 0 100 3 1.5 1.5 0 000-3zm-3.626-2.54a5.13 5.13 0 017.252 0 .8.8 0 001.132-1.13 6.73 6.73 0 00-9.516 0 .8.8 0 001.132 1.13zm-2.83-2.83a9.13 9.13 0 0112.912 0 .8.8 0 001.132-1.132A10.73 10.73 0 00.412 2.998a.8.8 0 101.132 1.132z"
                  fillRule="evenodd"
                />
              </svg>
              <svg fill="none" stroke="#fff" viewBox="0 0 25 12" aria-hidden="true">
                <rect height="11" opacity="0.5" rx="3.5" width="21" x="0.5" y="0.5" />
                <rect fill="#fff" height="8" rx="2" stroke="none" width="16" x="2" y="2" />
                <path d="M23 4v4a2 2 0 000-4z" fill="#fff" opacity="0.5" stroke="none" />
              </svg>
            </div>
          </div>

          <div className="bokmoo-phone-nav">
            <svg
              className="bokmoo-phone-back"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="2.4"
              viewBox="0 0 24 24"
              aria-hidden="true"
            >
              <path d="M15 19l-7-7 7-7" />
            </svg>
            <span className="bokmoo-phone-nav-title">
              {t({ en: 'My eSIM Card', hans: '我的 eSIM 卡片', hant: '我的 eSIM 卡片', ja: '私のeSIMカード', ko: '내 eSIM 카드', fr: 'Ma carte eSIM', de: 'Meine eSIM-Karte' })}
            </span>
          </div>

          <div className="bokmoo-phone-panel">
            <div className="bokmoo-phone-panel-copy">
              <span className="bokmoo-phone-tag">
                {t({ en: 'Smart eSIM Card', hans: '智能 eSIM 卡', hant: '智慧 eSIM 卡', ja: 'スマート eSIM カード', ko: '스마트 eSIM 카드', fr: 'Carte eSIM intelligente', de: 'Smart eSIM-Karte' })}
              </span>
              <span className="bokmoo-phone-brand">BOKMOO</span>
              <span className="bokmoo-phone-state">
                {t({ en: 'App illustration', hans: '应用示意', hant: '應用示意' })}
              </span>
            </div>
            <Image
              alt=""
              className="bokmoo-phone-reader"
              decoding="async"
              draggable={false}
              height={414}
              src={appReaderImage}
              unoptimized
              width={416}
            />
            <div className="bokmoo-phone-panel-foot">
              <div className="bokmoo-phone-metric">
                <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 17.5a8 8 0 010-11" />
                  <path d="M8.5 14.6a4 4 0 010-5.2" />
                  <circle cx="14.5" cy="12" fill="currentColor" r="1.6" stroke="none" />
                </svg>
                <div>
                  <div className="bokmoo-phone-metric-label">
                    {t({ en: 'Reader', hans: '读卡器', hant: '讀卡器', ja: 'リーダー', ko: '리더기', fr: 'Lecteur', de: 'Lesegerät' })}
                  </div>
                </div>
              </div>
              <div className="bokmoo-phone-metric">
                <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M7 2h7l5 5v13a2 2 0 01-2 2H7a2 2 0 01-2-2V4a2 2 0 012-2z" />
                  <path d="M9 13h6v6H9zM9 16h6M12 13v6" />
                </svg>
                <div>
                  <div className="bokmoo-phone-metric-label">
                    {t({ en: 'Card plans', hans: '卡内套餐', hant: '卡內套餐', ja: 'カード内プラン', ko: '카드 내 플랜', fr: 'Forfaits de la carte', de: 'Karten-Tarife' })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="bokmoo-phone-list-head">
            <span className="bokmoo-phone-list-title">
              {t({ en: 'eSIM list', hans: 'eSIM 列表', hant: 'eSIM 列表' })}
            </span>
            <svg className="bokmoo-phone-refresh" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            <span className="bokmoo-phone-add">
              {t({ en: '+ Add eSIM', hans: '+ 添加 eSIM', hant: '+ 添加 eSIM', ja: '+ eSIMを追加', ko: '+ eSIM 추가', fr: '+ Ajouter une eSIM', de: '+ eSIM hinzufügen' })}
            </span>
          </div>

          <div className="bokmoo-phone-sheet">
            <div aria-hidden="true" className="bokmoo-phone-handle" />
            <span className="bokmoo-phone-close">
              {t({ en: 'Close', hans: '关闭', hant: '關閉', ja: '閉じる', ko: '닫기', fr: 'Fermer', de: 'Schließen' })}
            </span>
            <div className="bokmoo-phone-sheet-title">
              <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M7 2h7l5 5v13a2 2 0 01-2 2H7a2 2 0 01-2-2V4a2 2 0 012-2z" />
                <path d="M9 13h6v6H9zM9 16h6M12 13v6" />
              </svg>
              <span>
                {t({
                  en: 'Download eSIM to the Smart eSIM Card',
                  hans: '下载 eSIM 到智能 eSIM 卡',
                  hant: '下載 eSIM 到智慧 eSIM 卡',
                  ja: 'eSIMをスマート eSIM カードにダウンロード',
                  ko: 'eSIM을 스마트 eSIM 카드에 다운로드',
                  fr: 'Télécharger l’eSIM sur la carte eSIM intelligente',
                  de: 'eSIM auf die Smart eSIM-Karte laden',
                })}
              </span>
            </div>
            <ol className="bokmoo-phone-steps">
              {DOWNLOAD_STEPS.map((step, index) => (
                <li className="bokmoo-phone-step" key={step.en}>
                  <span className="bokmoo-phone-step-dot" aria-hidden="true">{index + 1}</span>
                  <span>{t(step)}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </div>
    </div>
  );
});
