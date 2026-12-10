// Share 버튼으로 복사한 URL에서 ?s= 뒤 문자열을 shareCode에 붙여 넣으세요.
// 완성 스쿼드는 autoBuildOnLoad: false, 자동 완성이 필요한 앵커 스쿼드는 true로 설정합니다.
// 초기 샘플은 DB별 카드 ID 차이를 피하는 빈 예산/포메이션 템플릿이며 로드 후 자동 완성합니다.
export interface SquadPreset {
  id: string; labelKo: string; labelEn: string; tag: string;
  shareCode: string; autoBuildOnLoad?: boolean;
}
export const squadPresets: SquadPreset[] = [
  { id: '1', labelKo: '🔥파블로비치 4-3-1-2⚡', labelEn: '🔥Pavlovic 4-3-1-2⚡', tag: '200K', shareCode: 'djF8NC0zLTEtMnwyMDE1MywyMDgyMiw2NiwyMDcwNywyMDg0NS4xLDE5OTUwLDM3NywyMDM4NCwyMDI5Nyw1NDAsNDguMXw0LDJ8MzAwMDAw', autoBuildOnLoad: false },
  { id: '2', labelKo: '🔥말렌 4-3-1-2⚡', labelEn: '🔥Malen 4-3-1-2⚡', tag: '300K', shareCode: 'djF8NC0zLTEtMnwyMDcwNCwyMDg0OC4xLDIwODE5LjEsMjAzNzQsMjA0OTEsMjAyMzgsNjk1LDg2LDIwODI1LDU0MCw0OC4xfDMsMjB8MzAwMDAw', autoBuildOnLoad: false },
  { id: '3', labelKo: '🔥알라바 4-3-1-2⚡', labelEn: '🔥Alaba 4-3-1-2⚡', tag: '300k', shareCode: 'djF8NC0zLTEtMnwyMDYxNS4xLDIwNTY0LDE5OTAyLDEzLDIwMTgwLDIwMzc0LDU4LDIwNzMyLjEsMjUsMzQsNTB8bGVhZ3VlJTNBbmFtZSUzQU5vdCUyMFNldCwyMXwzMDAwMDA', autoBuildOnLoad: false }, 
];
