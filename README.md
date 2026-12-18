# 생성 완료 알림 for Higgsfield (Gen Done Alert)

Higgsfield(higgsfield.ai)에서 이미지·영상 생성이 끝나면 PC 알림, 소리, 탭 표시로 알려 주는 크롬 확장 프로그램입니다.

> 비공식 확장이며 Higgsfield와 제휴하거나 승인받지 않았습니다.

## 기능

- 생성 완료·실패 시 PC 알림 (누르면 해당 탭으로 이동)
- 완료된 탭으로 자동 이동
- 알림 소리, 탭 제목 ✅/❌ 표시, 작업표시줄 깜빡임 (각각 켜고 끄기)
- 팝업에서 지금 생성 중인 작업 수를 실시간으로 표시
- 여러 탭 지원: 같은 작업은 한 번만 알리고, 생성 버튼을 누른 탭으로 연결
- 설치·업데이트 직후 이미 열려 있던 Higgsfield 탭에도 자동 연결
- 10개 언어: 한국어, English, 日本語, 简体中文, 繁體中文, Español, Français, Deutsch, Italiano, Português (Brasil)

## 설치 (개발자 모드)

1. 이 저장소를 내려받습니다.
2. 크롬 주소창에 `chrome://extensions`를 입력하고 오른쪽 위 "개발자 모드"를 켭니다.
3. "압축해제된 확장 프로그램 로드"를 누르고 `extension` 폴더를 선택합니다.

## 동작 방식

`extension/page-hook.js`가 Higgsfield 페이지가 이미 받고 있는 작업 상태 응답의 복사본을 읽어
작업 id와 상태(queued → in_progress → completed / failed)만 확인합니다.
로그인 요청은 읽지 않으며, 어떤 데이터도 외부로 보내지 않습니다. 자세한 내용은 [PRIVACY.md](PRIVACY.md)를 보세요.

## 구조

| 파일 | 역할 |
| --- | --- |
| `manifest.json` | 확장 설정 (Manifest V3) |
| `page-hook.js` | 페이지 안에서 작업 상태 응답을 읽음 |
| `content.js` | 탭별 작업 상태 추적, 완료 순간 감지 |
| `background.js` | 알림, 소리, 탭 이동, 중복 방지 |
| `popup.*`, `options.*`, `ui.css` | 팝업과 환경설정 화면 |
| `lib/i18n.js` | 언어 선택 (10개 언어) |
| `_locales/` | 언어별 문구 |
