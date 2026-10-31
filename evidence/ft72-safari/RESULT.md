# FT-72-SAFARI 측정 결과 — 실행 환경 차단으로 미측정

2026-10-31 macOS에서 실제 Safari 측정을 시도했으나, 실행 샌드박스가 localhost 서버의 포트 열기를 차단하고 npm 레지스트리 DNS 조회가 실패하여 브라우저 측정 단계에 도달하지 못했다. **측정 0/6, 수락 기준 판정 불가**이다. UI 실패를 관찰한 결과가 아니다.

## 대상과 환경

| 항목 | 확인된 값 |
| --- | --- |
| 저장소 | `jinhologankim/fieldtest` |
| 작업 경로 | `/Users/logankim/code/fieldtest-wt/FT-72-SAFARI` |
| 증거 브랜치 | `FT-72-SAFARI` |
| HEAD | `18bcc07c193706faf29a5afc7fe9012f8746beed` — 요청된 PR #72 head |
| 운영체제 | macOS 26.6.2, 빌드 25G83, arm64 |
| 실제 Safari 설치 버전 | 26.6.2 (`21624.5.1.11.3`), `safaridriver --version` 출력 기준 |
| 브라우저 세션 | 생성하지 못함; Safari Remote Automation 활성화 여부도 확인하지 못함 |
| Safari UA | 미측정 |
| macOS Playwright WebKit 대체 경로 | Playwright 설치 및 WebKit 설치 명령에서 차단됨; 실행하지 못함 |
| WebKit 브라우저 버전·UA | 미측정 |
| Node / npm | v24.21.0 / 11.19.0 |
| 화면·테마 조건 | `/?t=QA-0003`, 1440×1000 및 390×844, `fieldtest-theme=dark`; 모두 측정 전 단계에서 차단 |

원본 환경 출력: [environment.txt](environment.txt). 설치된 Safari의 버전 확인은 브라우저 세션을 실행하거나 UA를 측정한 증거가 아니다.

## 명령과 종료 상태

아래 rc는 보관된 `.rc` 파일의 종료 상태이다. 최초 npm 설치는 DNS 실패 후 중단되어 rc 130을 기록했고, 재시도는 재시도 횟수 0·요청 제한 10초로 실행하여 실패를 확정했다.

| 실행 | rc | 결과 및 증거 |
| --- | ---: | --- |
| 최초 `npm --prefix web ci` | 130 | `registry.npmjs.org` DNS 조회 실패 후 중단. [로그](npm-ci-initial.log), [rc](npm-ci-initial.rc) |
| 제한 시간을 둔 `npm --prefix web ci` 재시도 | 1 | 필요한 의존성을 다운로드하지 못함 (`ENOTFOUND`). [로그](npm-ci.log), [rc](npm-ci.rc) |
| `npm --prefix web run build` | 127 | 설치 실패로 TypeScript 실행 파일 `tsc`가 없어 빌드 시작 불가. [로그](build.log), [rc](build.rc) |
| npm 레지스트리 연결 확인 | 6 | 호스트 이름을 해석하지 못함. [로그](registry-probe.log), [rc](registry-probe.rc) |
| `/System/Cryptexes/App/usr/bin/safaridriver --port 4740` | 1 | 출력 없이 종료. 원인은 출력만으로 특정할 수 없으며 Remote Automation 비활성으로 단정하지 않음. [로그](safaridriver.log), [rc](safaridriver.rc) |
| `node evidence/ft72-safari/serve.mjs "$FT72_REPO" plain 4721` | 1 | `127.0.0.1:4721` listen 권한 거부 (`EPERM`). [로그](serve-plain.log), [rc](serve-plain.rc) |
| `node evidence/ft72-safari/serve.mjs "$FT72_REPO" 거절 4722` | 1 | 거절 명령 접수 202 이후 listen 권한 거부. [로그](serve-reject.log), [rc](serve-reject.rc) |
| `node evidence/ft72-safari/serve.mjs "$FT72_REPO" 수정 4723` | 1 | 수정 명령 접수 202 이후 listen 권한 거부. [로그](serve-revise.log), [rc](serve-revise.rc) |
| Playwright npm 캐시 항목 조회 | 0 | 캐시 인덱스에 Playwright 1.58.2 항목이 있었으나 설치 가능성을 입증하지는 않음. [로그](cache-probe.log), [rc](cache-probe.rc) |
| Playwright 1.58.2 오프라인 설치 시도 | 1 | 설치에 필요한 캐시 응답이 없어 실패 (`ENOTCACHED`). [로그](playwright-install.log), [rc](playwright-install.rc) |
| `npx playwright install webkit` | 1 | Playwright CLI 확보 중 DNS 조회 실패 (`ENOTFOUND`). WebKit 브라우저 다운로드·실행 전 차단. [로그](webkit-install.log), [rc](webkit-install.rc) |

새 번들은 생성되지 않았다. 서버에서 생성한 기준 번들 `index-B3BryHiS.js`와 이름 또는 내용의 일치 여부를 비교할 수 없다.

실제 설치·빌드·실행 명령은 다음과 같다. 출력은 위 로그로, 종료 상태는 같은 이름의 `.rc`로 보관했다. 표의 `$FT72_REPO`는 아래 저장소 경로를 뜻한다.

```sh
cd /Users/logankim/code/fieldtest-wt/FT-72-SAFARI
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm_config_cache="$PWD/evidence/ft72-safari/npm-cache" npm --prefix web ci
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm_config_cache="$PWD/evidence/ft72-safari/npm-cache" npm_config_fetch_retries=0 npm_config_fetch_timeout=10000 npm --prefix web ci
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm --prefix web run build
curl --connect-timeout 5 --max-time 10 -I https://registry.npmjs.org/playwright
/System/Cryptexes/App/usr/bin/safaridriver --port 4740
PATH=/opt/homebrew/opt/node@24/bin:$PATH node evidence/ft72-safari/serve.mjs "$PWD" plain 4721
PATH=/opt/homebrew/opt/node@24/bin:$PATH node evidence/ft72-safari/serve.mjs "$PWD" 거절 4722
PATH=/opt/homebrew/opt/node@24/bin:$PATH node evidence/ft72-safari/serve.mjs "$PWD" 수정 4723
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm_config_cache=/Users/logankim/.npm npm_config_logs_dir="$PWD/evidence/ft72-safari/npm-logs" npm install --prefix evidence/ft72-safari/playwright --offline --ignore-scripts --no-audit --no-fund --package-lock=false playwright@1.58.2
cd evidence/ft72-safari
PATH=/opt/homebrew/opt/node@24/bin:$PATH npm_config_cache="$PWD/npm-cache" npm_config_fetch_retries=0 npm_config_fetch_timeout=10000 PLAYWRIGHT_BROWSERS_PATH="$PWD/browsers" npx playwright install webkit
```

## 상태 × 폭 수락 기준

공통 기대값은 다크 테마, 시트 안의 멈춘 이유 1회, 실제 요청 뷰포트 크기 일치, `document.documentElement.scrollWidth <= innerWidth`이다. 대기 상태에서는 `수정 지시를 주면` 문구가 없어야 한다.

- 그대로: 요약에 `판단이 필요한 이유` 노트가 없어야 한다.
- 거절 대기 둘째 줄: `거절 요청을 접수했습니다. watch가 처리할 때까지 다른 명령은 보낼 수 없습니다.`
- 수정 대기 둘째 줄: `수정 요청을 접수했습니다. watch가 처리할 때까지 다른 명령은 보낼 수 없습니다.`

| 상태 | 요청 폭×높이 | 기대 | 실제 | innerWidth×innerHeight | scrollWidth | 가로 넘침 | 판정 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 그대로 | 1440×1000 | 공통 조건, 이유 노트 없음 | 미측정 | N/A | N/A | N/A | 판정 불가 |
| 그대로 | 390×844 | 공통 조건, 이유 노트 없음 | 미측정 | N/A | N/A | N/A | 판정 불가 |
| 거절 대기 | 1440×1000 | 공통 조건, 거절 접수 둘째 줄, 수정 지시 문구 없음 | 미측정 | N/A | N/A | N/A | 판정 불가 |
| 거절 대기 | 390×844 | 공통 조건, 거절 접수 둘째 줄, 수정 지시 문구 없음 | 미측정 | N/A | N/A | N/A | 판정 불가 |
| 수정 대기 | 1440×1000 | 공통 조건, 수정 접수 둘째 줄, 수정 지시 문구 없음 | 미측정 | N/A | N/A | N/A | 판정 불가 |
| 수정 대기 | 390×844 | 공통 조건, 수정 접수 둘째 줄, 수정 지시 문구 없음 | 미측정 | N/A | N/A | N/A | 판정 불가 |

스크린샷 0/6, `[role=dialog]` innerText 0/6. UA, 이유 출현 횟수, 둘째 줄, 다크 테마 적용 여부, 가로 넘침은 실제 페이지에서 수집하지 못했다. 서버 측 큐 접수 202는 브라우저 화면 검증을 대신하지 않는다.

## 보관한 하네스와 변경 범위

- [serve.mjs](serve.mjs): 제공된 티켓 내용, 카드 내용, setup 완료, 큐 명령 및 접수 확인 동작을 유지했다. 경로 격리를 위해 `HOME`을 변경하는 대신 앱 동적 import 전에 `node:os`의 `homedir()`를 fixture home으로 지정하고 `syncBuiltinESMExports()`를 호출했다. home/data/approved는 모두 이 증거 폴더의 `runtime/` 아래에 생성한다. `FIELDTEST_INSTALL`은 fixture home의 존재하지 않는 파일로 고정하고, 상속된 `FIELDTEST_RECIPE`를 제거하여 실제 설치 설정이나 레시피를 참조하지 않게 했다.
- [shoot.mjs](shoot.mjs): Linux wrapper 대신 설치된 macOS 네이티브 Playwright WebKit을 사용하도록 준비했다. 390×844는 iPhone 13 설정에 터치·모바일 모드와 DPR 1을 적용한다. 실행 시 PNG, dialog text, 실제 뷰포트·넘침·UA·브라우저/Playwright 버전 및 각 조건 판정을 저장한다. 이번 시도에서는 실행 전제조건을 갖추지 못하여 실행하지 않았다.
- 두 스크립트의 `node --check`는 각각 rc 0으로 통과했다. `git diff --check`, 추적 파일 및 staged 변경 없음, 원래 HEAD·브랜치 유지를 [verification.log](verification.log)에 기록했다. 이는 구문·변경 범위 검증이며 브라우저 실행 검증이 아니다. 측정용 포트 4721·4722·4723·4740에 남은 listener도 없다.
- 제품 소스(`web/`, `lib/`, `test/` 등), PR #72 브랜치는 수정하지 않았다. 증거 파일만 추가했다. sudo, 시스템 설정 변경, 비밀 파일 읽기, 외부 발송, 커밋은 수행하지 않았다.

20분 전에 로컬 서버의 listen 권한 거부와 의존성 다운로드 실패가 확인되어 측정을 중단했다. 이 환경에서는 두 전제조건을 충족할 허용된 경로가 없다. 의존성을 다운로드하고 localhost 서버·브라우저 세션을 실행할 수 있는 macOS 환경에서 다시 측정해야 한다.

아래 완료 표기는 시도한 우선 대상이 Safari이고 실제 측정은 0건임을 나타내는 형식상 집계다. 성공한 브라우저 실행 또는 수락 기준 통과를 의미하지 않는다.

[완료] 브라우저=safari 0/6

[막힘] 실행 샌드박스의 localhost listen 차단과 npm DNS 실패 · 의존성 다운로드와 로컬 서버 실행이 허용된 macOS 측정 환경 필요
