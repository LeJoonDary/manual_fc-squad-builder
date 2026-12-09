// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { emptySlotRecommendationBadge, createRecommendationControls } from './RecommendationControls';
import { setLanguage } from '../src/i18n/languageStore';
import { readFileSync, existsSync } from 'node:fs';
test('removed guide has no navigation, mount or unused component',()=>{
  expect(readFileSync('index.html','utf8')).not.toContain('guide-control');
  expect(readFileSync('main.js','utf8')).not.toContain('mountGuideControl');
  expect(existsSync('components/GuideModal.jsx')).toBe(false);
});
test('global meta badges distinguish neutral, linked and new league states in both languages',()=>{
  setLanguage('en',false);
  expect(emptySlotRecommendationBadge({leagueLabel:'ICON',chemDelta:3},0)).toEqual({text:'ICON',tone:'is-neutral'});
  expect(emptySlotRecommendationBadge({newLeagueWarning:true},1)).toEqual({text:'New League ⚠️',tone:'is-negative'});
  expect(emptySlotRecommendationBadge({linkName:'LALIGA',chemDelta:0},1).text).toBe('LALIGA 🔗');
  expect(emptySlotRecommendationBadge({leagueLabel:'Bundesliga'},1).text).toBe('Bundesliga');
  setLanguage('ko',false);
  expect(emptySlotRecommendationBadge({newLeagueWarning:true},1).text).toBe('새 리그 ⚠️');
  expect(emptySlotRecommendationBadge({chemDelta:2},1).text).toBe('+2 케미 🔥');
});
test('Best Chem badge shows the full squad chemistry delta in either language',()=>{
  setLanguage('en',false);
  expect(emptySlotRecommendationBadge({chemDelta:5},2,'chem_boost').text).toBe('+5 Chem 🔥');
  expect(emptySlotRecommendationBadge({chemDelta:0},2,'chem_boost').text).toBe('0 Chem');
  expect(emptySlotRecommendationBadge({chemDelta:-1},2,'chem_boost')).toEqual({text:'-1 Chem ⚠️',tone:'is-negative'});
  setLanguage('ko',false);
  expect(emptySlotRecommendationBadge({chemDelta:5},2,'chem_boost').text).toBe('+5 케미 🔥');
});
test('replacement retains exactly two enabled tabs regardless of lock count',()=>{
  setLanguage('en',false);
  const control=createRecommendationControls({mode:'replace',lockedCount:0,sort:'maintain_chem',onPrice:()=>{},onSort:()=>{}});
  const tabs=[...control.element.querySelectorAll('.recommendation-tabs button')];
  expect(tabs).toHaveLength(2);expect(tabs.every(button=>!button.disabled)).toBe(true);
  expect(tabs.map(button=>button.textContent)).toEqual(['✅ Maintain / Boost Chem','🌍 All Meta']);
  setLanguage('ko',false);
  const korean=createRecommendationControls({mode:'replace',lockedCount:0,sort:'maintain_chem',onPrice:()=>{},onSort:()=>{}});
  expect([...korean.element.querySelectorAll('.recommendation-tabs button')].map(button=>button.textContent))
    .toEqual(['✅ 케미 유지/상승','🌍 전체 메타']);
  setLanguage('en',false);
});
test('Player Select exposes All Meta and Best Chem in both languages',()=>{
  setLanguage('en',false);
  const english=createRecommendationControls({mode:'empty',lockedCount:1,sort:'all_meta',onPrice:()=>{},onSort:()=>{}});
  expect([...english.element.querySelectorAll('.recommendation-tabs button')].map(button=>button.textContent))
    .toEqual(['🌍 All Meta','🔗 Best Chem']);
  setLanguage('ko',false);
  const korean=createRecommendationControls({mode:'empty',lockedCount:1,sort:'all_meta',onPrice:()=>{},onSort:()=>{}});
  expect([...korean.element.querySelectorAll('.recommendation-tabs button')].map(button=>button.textContent))
    .toEqual(['🌍 전체 메타','🔗 케미 우선']);
  setLanguage('en',false);
});
