# VideoMerger PWA

Swift Playgrounds **VideoMerger v45**의 모든 핵심 기능을 브라우저(100% 클라이언트 사이드, 서버 업로드 0)로 이식한 정적 PWA입니다.
`index.html`부터 모든 내부 경로가 **상대경로(`./...`)** 라서 GitHub Pages의 하위 경로(예: `https://junos7777-beep.github.io/vm/`)에 그대로 올려도 동작합니다.

## 구성 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 앱 화면(헤더·요약·그리드·진행·저장 바·기록 시트·모달·SVG 아이콘 스프라이트) |
| `styles.css` | `#5C6BF5` 테마, 다크/라이트 자동(`prefers-color-scheme`) + 수동 토글, iPhone/iPad 반응형(1~3열), 상단 `env(safe-area-inset-top)` + iPad 여유 패딩 |
| `app.js` | 대기 리스트·정렬·드래그 정렬·병합 흐름·파일명 편집·저장/공유·기록 UI |
| `merger.js` | ffmpeg.wasm 엔진 로더 + 패스스루/재인코딩 병합 + Canvas+MediaRecorder 폴백 |
| `history.js` | IndexedDB 기록/영상 캐시, BackupBundle v2 JSON 내보내기/가져오기 |
| `sw.js` | 앱 셸 오프라인 캐시 + ffmpeg CDN 런타임 캐시 |
| `manifest.json` | `display: standalone`, `start_url: ./`, `scope: ./`, 테마색 `#5C6BF5` |
| `icons/` | `icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`(180), `apple-touch-icon-152.png`, `favicon-32.png`, `favicon-64.png` |
| `README.md` | 이 문서 |

## 실행 / 배포

- **로컬 테스트**: `python3 -m http.server 8000` 후 `http://localhost:8000/` (Service Worker는 HTTPS 또는 localhost에서만 동작)
- **GitHub Pages**: 저장소의 `vm/` 폴더에 이 폴더의 파일을 그대로 올리면 `https://<user>.github.io/vm/` 로 열립니다. (예: `junos7777-beep.github.io` 저장소 → `vm/` 폴더)
- **아이폰/아이패드 설치**: Safari에서 열고 공유 → **홈 화면에 추가**. 단독(standalone) 앱처럼 실행됩니다.

## 기능 (원본 v45 대비)

- **영상 추가**: `사진첩`(사진 보관함/카메라/파일 선택 시트), `파일`, 화면으로 **드래그앤드롭**, 카드의 `＋` 버튼으로 **특정 클립 뒤에 끼워 넣기**
- **클립 카드**: 썸네일 자동 생성(캔버스), 파일명, 길이 `00:00 (0.0초)`, `0.00 MB`, `해상도`, 번호
- **조작**: 복제, 위/아래(맨 앞·한 칸 앞·한 칸 뒤·맨 뒤), **그립(⠿)을 끌어 순서 변경**(터치·마우스 모두), **즉시 삭제(확인 없음)**, 썸네일 탭 → 재생 모달
- **정렬**: 이름순/역순, 재생시간 짧은/긴 순, 파일용량 작은/큰 순, **추가한 순서** (정렬한 순서 그대로 병합)
- **합계 바**: 영상 수 · 재생시간 · 원본 용량 · 합치기 예상 용량
- **병합**
  - **패스스루 병합**(무손실): `-f concat -safe 0 -c copy -movflags +faststart`. 병합 전에 입력 클립을 ffmpeg 로그로 프로빙해 코덱·해상도·회전·픽셀 형식·오디오 코덱이 다른 경우 사유를 안내하고 **자동으로 재인코딩으로 전환**
  - **하나로 합치기**(재인코딩): 해상도 프리셋 `720p (1280x720)` / `1080p (1920x1080)` / `세로형 (1080x1920)`, aspect-fit 레터박스/필러박스 패딩, 30fps, `libx264 -preset ultrafast -crf 23` + `aac 128k` + `+faststart`. 소리 트랙이 없는 클립은 무음(`anullsrc`)으로 채워 넣음
  - **엔진**: `@ffmpeg/ffmpeg@0.12.15` 워커 + `@ffmpeg/core@0.12.10` **single-thread**(SharedArrayBuffer/COOP·COEP 불필요 → GitHub Pages·iOS Safari 단독 PWA에서 동작). jsDelivr → unpkg 폴백, 첫 로딩 시 약 **30.8 MB** 다운로드(진행률 MB 표시), Service Worker가 런타임 캐시에 저장해 이후 즉시 로드·오프라인에서도 사용 가능
  - **폴백**: FFmpeg 엔진을 불러오거나 실행할 수 없으면 **Canvas + MediaRecorder** 실시간 재인코딩으로 자동 전환(안내 표시). 영상 길이만큼 걸리며 화면을 켜 둬야 함
- **진행 UI**: 진행률 바·%, 경과 시간, 남은 시간, `처리 MB / 예상 총 MB`, 모드 라벨(패스스루(무손실)/재인코딩 합치기/브라우저 내장 인코더/FFmpeg 엔진 로딩)
- **저장 바**: 파일명 편집(`.mp4` 확장자 보호, 이름 중간 점 유지, `/ : \` 정리), 빠른 칩(`끝에 - 추가`, `날짜 추가`, `공백 → _`, `숫자 +1`), 미리보기, **저장(다운로드)**, **공유(Web Share API 파일 지원 시 공유 시트, 미지원 시 다운로드 대체)**
- **기록(히스토리)**: IndexedDB에 병합 기록 저장(제한 없음), **영상 파일 캐시 On/Off**(병합 시 원본을 IndexedDB에 복사), 캐시 사용량 표시·비우기, **백업 JSON 생성/내보내기/가져오기**(원본 `BackupBundle` **schemaVersion 2** 호환, 레코드 배열·Swift 날짜 숫자 형식도 수용), 기록 **리스트로 불러오기**, 캐시가 없으면 **원본 누락 배너 + 원본 파일 연결(파일명 우선 매칭 → 남은 파일은 순서대로 자동 연결)**
- **테마**: 시스템(자동)/라이트/다크 순환 버튼, `theme-color` 메타 갱신
- **PWA**: 매니페스트, 오프라인 앱 셸, PNG 아이콘 세트, Apple 메타 태그

## 알려진 한계 (솔직하게)

1. **첫 병합 시 엔진 다운로드**: ffmpeg.wasm 약 30.8 MB를 한 번 내려받습니다(이후엔 캐시). 오프라인이고 아직 한 번도 받은 적이 없으면 재인코딩은 내장 인코더(MediaRecorder) 폴백으로만 가능합니다(패스스루는 FFmpeg가 필요).
2. **메모리 한계**: ffmpeg.wasm은 입력/출력 파일을 메모리(가상 FS)에 두므로 총 원본 용량이 수백 MB~1 GB를 넘거나 4K 장시간 영상이면 실패하거나 느려질 수 있습니다(모바일 Safari는 더 제한적). 실패 시 오류 메시지를 보여줍니다.
3. **iOS 사진첩 직접 접근 불가**: 웹 제약상 사진 앱 보관함을 직접 읽지 못하고, `<input type="file" accept="video/*">` 선택기(사진 보관함/촬영/파일)를 통해 추가합니다. 원본 폴더 즐겨찾기(iOS 보안 스코프 북마크)도 웹에서는 지원되지 않습니다.
4. **브라우저 디코딩 의존**: 목록 추가 시 `<video>`로 메타데이터·썸네일을 만들기 때문에 그 브라우저가 읽지 못하는 형식(예: 데스크톱 크롬의 HEVC, 일부 MKV)은 "분석 실패"로 안내됩니다. Safari(iPhone/iPad)는 HEVC를 기본 지원합니다.
5. **MediaRecorder 폴백의 한계**: 실시간 재생 속도로 녹화하므로 영상 길이만큼 시간이 걸리고, 탭이 백그라운드로 가거나 화면이 꺼지면 중단될 수 있습니다. 컨테이너/코덱은 브라우저가 지원하는 조합(Chrome: MP4 H.264+Opus 또는 WebM, Safari: MP4 H.264+AAC)으로 저장되며 확장자도 그에 맞게 바뀝니다.
6. **백그라운드 병합 불가**: iOS Safari는 화면이 꺼지거나 앱이 백그라운드로 가면 페이지 실행이 멈출 수 있어, 큰 병합은 화면을 켜 두고 진행해야 합니다.
7. **파일 공유**: Web Share API의 파일 공유는 지원 기기/브라우저에서만 열리며, 미지원 환경(데스크톱 등)에서는 다운로드로 대체됩니다. 백업 JSON 내보내기도 같은 방식입니다.
8. **캐시 저장 시 용량**: 캐시 On이면 병합할 때마다 원본 사본을 IndexedDB에 보관해 기기 저장 공간을 씁니다(같은 파일을 다시 쓰면 재사용). 기록을 삭제하거나 "캐시 파일만 비우기"로 정리할 수 있습니다.

## 디버그 팁

- 콘솔에 `[VM] …` 경고가 찍히면 CDN 로드 실패 사유·폴백 전환 사유를 확인할 수 있습니다.
- Service Worker 캐시 이름: 앱 셸 `videomerger-shell-v1`, FFmpeg CDN `videomerger-cdn-v1`.
