import React from 'react';
import { pickCopy } from '../site';
import { CardOnPodium } from './CardArt';

/**
 * The hero's picture: the Bluetooth card standing on its black-and-gold podium, drawn in code (CardArt) at
 * the card's printed proportions; around it there is only light — the gold field behind and the shadow the
 * podium casts (see the "Home stage" block of the stylesheet).
 */
export const HomeStage = React.memo(function HomeStage({ locale }: { locale?: string }) {
  const alt = pickCopy(locale, {
    en: 'The BOKMOO Bluetooth eSIM card standing on a black and gold podium',
    hans: 'BOKMOO 蓝牙 eSIM 卡立在黑金圆台上',
    hant: 'BOKMOO 藍牙 eSIM 卡立在黑金圓台上',
    ja: '黒と金の台座に立つ BOKMOO Bluetooth eSIM カード',
    ko: '블랙과 골드 받침대에 세워진 BOKMOO 블루투스 eSIM 카드',
    fr: 'La carte eSIM Bluetooth BOKMOO debout sur un podium noir et or',
    de: 'Die BOKMOO Bluetooth-eSIM-Karte auf einem schwarz-goldenen Podest',
  });

  return (
    <div className="bokmoo-stage" data-purpose="hero-card">
      <div aria-hidden="true" className="bokmoo-stage-glow" />
      <div aria-hidden="true" className="bokmoo-stage-floor" />
      <CardOnPodium className="bokmoo-stage-card" kind="bluetooth" label={alt} />
    </div>
  );
});
