// Share 버튼으로 복사한 URL에서 ?s= 뒤 문자열을 shareCode에 붙여 넣으세요.
// 완성 스쿼드는 autoBuildOnLoad: false, 자동 완성이 필요한 앵커 스쿼드는 true로 설정합니다.
// 초기 샘플은 DB별 카드 ID 차이를 피하는 빈 예산/포메이션 템플릿이며 로드 후 자동 완성합니다.
export interface SquadPreset {
  id: string; labelKo: string; labelEn: string; tag: string;
  shareCode: string; autoBuildOnLoad?: boolean;
}
export const squadPresets: SquadPreset[] = [
  { id: '1', labelKo: '🔥모드리치 4-3-1-2⚡', labelEn: '🔥Modric 4-3-1-2⚡', tag: '250K', shareCode: 'djF8NC0zLTEtMnwyMDgwNywyMDgyMiwyMDcyOSwyMDY2OSwyMDk1OC4xLDIwMjM4LDMyMyw1ODUsMTk4OTUsMTE3LDI4fDIsMTV8MzAwMDAw', autoBuildOnLoad: false },
  { id: '2', labelKo: '🔥그리즈만 4-3-1-2⚡', labelEn: '🔥Griezmann 4-3-1-2⚡', tag: '250K', shareCode: 'djF8NC0zLTEtMnwyMDgwNywyMDk2Ni4xLDIwODg5LDIwNDE0LDgsMTEsMjAwNDcsMjA5NjIsNTg2LDY1LDk5fDEsMnwzMDAwMDA', autoBuildOnLoad: false },
  { id: '3', labelKo: '🔥X 4-3-1-2⚡', labelEn: '🔥X 4-3-1-2⚡', tag: '500k', shareCode: 'djF8NC0zLTEtMnwyMDU2NCwyMDgyMiwyMDYxMSwyMDQxNCwyMDk1OC4xLDIwODAzLDIwOTUyLjEsMjAyNDcsMjA4MjUsMjA5NDMsMjA5NjAuMXwzLDMyfDUwMDAwMA', autoBuildOnLoad: false }, 
];
