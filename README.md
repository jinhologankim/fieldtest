# fieldtest

웹·데스크톱 앱 레포를 24시간 직접 써 보며 결함을 찾고, 고치고, PR로 올리는 QA 에이전트다. 자기 서버에 설치해서
검사할 레포 하나를 연결한다. 설치를 여러 개 만들면 레포 여러 개를 따로 검사할 수 있다.

- 탐색: 사용 세션이 업무 목표를 정해 앱을 쓰고, 판정 세션이 어긋난 단계를 재현해 결함·개선·의도된 동작으로 가른다.
- 수정: 구현 세션이 재현 테스트를 먼저 쓰고 고친다. 실행기가 테스트 조작·변경 크기·레포 검사를 확인하고, Codex가 검토한다.
- 사람: 대시보드나 Slack에서 티켓마다 진행·거절·수정을 고른다. 진행하면 PR이 열리고, 서버의 Codex 리뷰와 CI를 거쳐 merge된다.
- 실행 지침: 처음 설치할 때 에이전트가 레포를 읽고 설치·실행·로그인·검사 방법을 정해 직접 돌려 본다. 깨지면 스스로 고친다.

## 준비물

| 무엇 | 쓰는 곳 |
| --- | --- |
| AWS 계정 (또는 Ubuntu 24.04 서버), macOS나 Linux 터미널 | 에이전트가 도는 서버. 기본 `c8g.2xlarge`, 디스크 100 GB |
| GitHub 계정 | 검사할 레포에 push 권한. PR과 merge가 이 계정 이름으로 남는다 |
| Claude 구독 | 탐색·판정·구현 세션 |
| ChatGPT 구독 (Codex) | 코드 검토와 PR 리뷰 |
| Slack 워크스페이스 (선택) | 사람이 결정할 티켓과 오류 알림 (DM). 없으면 대시보드에서만 본다 |

서버 비용은 내 AWS 계정에, AI 사용량은 내 구독에 청구된다.

## 설치

### 1. 서버 만들기와 접속

macOS나 Linux 터미널에서 실행한다. `shop` 자리에 설치 이름(영문 소문자·숫자·`-`)을 넣는다. 필요한 AWS CLI와
Session Manager plugin은 스크립트가 `~/.fieldtest/tools`에 설치하고(관리자 비밀번호 없음), AWS 로그인은 브라우저에서
콘솔 계정으로 한다(`aws login`). IAM 사용자는 `SignInLocalDevelopmentAccess` 정책이 있어야 한다.

```bash
curl -fsSL https://raw.githubusercontent.com/immensus-team/fieldtest/main/setup/launch.sh | bash -s -- --name shop
```

기본 VPC에 서버를 만들고(`fieldtest-shop` 스택), 단계마다 경과 시간과 서버에서 설치 중인 항목을 보여 준다. 설치가
끝나면(10분 안팎) 터널을 열어 브라우저에 설치 마법사를 띄운다(`http://127.0.0.1:4310`, 사용 중이면 다음 빈 포트).
터미널을 닫으면 연결이 끊긴다. 다시 열거나 지울 때도 같은 명령에 인자만 바꾼다.

```bash
curl -fsSL https://raw.githubusercontent.com/immensus-team/fieldtest/main/setup/launch.sh | bash -s -- connect --name shop  # 다시 열기
curl -fsSL https://raw.githubusercontent.com/immensus-team/fieldtest/main/setup/launch.sh | bash -s -- delete --name shop   # 서버 삭제
```

리전은 AWS CLI 기본 리전(없으면 서울)을 쓰고 `--region`으로 바꾼다. 서버 타입은 `--type`(기본 `c8g.2xlarge`).

콘솔에서 만들려면 [**Launch stack (서울 리전)**](https://console.aws.amazon.com/cloudformation/home?region=ap-northeast-2#/stacks/quickcreate?templateURL=https://fieldtest-templates-7ca67686.s3.ap-northeast-2.amazonaws.com/ec2.yaml&stackName=fieldtest-main&param_InstallName=main)
링크로 같은 템플릿([`setup/ec2.yaml`](setup/ec2.yaml))을 연다. VPC·서브넷을 고르고 IAM 확인란에 체크한 뒤, 스택 Outputs의
`ConnectCommand`를 내 컴퓨터에서 실행하고 `OpenUrl`을 연다. 인바운드 포트는 열지 않는다.

AWS가 아닌 Ubuntu 24.04 서버라면:

```bash
sudo git clone https://github.com/jinhologankim/fieldtest.git /srv/fieldtest/code
sudo git -C /srv/fieldtest/code checkout --detach "$(git -C /srv/fieldtest/code tag -l 'v*' --sort=-v:refname | head -1)"
sudo bash /srv/fieldtest/code/setup/install.sh base --name <설치 이름>
```

첫 설치 뒤 `/srv/fieldtest/code`는 사람 계정 소유라서 install.sh를 거기서 다시 실행하지 않는다(root가 사람 계정이
바꿀 수 있는 코드를 실행하게 된다. install.sh도 멈춘다). 관리자 계정에서 새로 clone해 그 사본으로 실행한다:

```bash
(umask 022 && git clone https://github.com/jinhologankim/fieldtest.git ~/fieldtest-install)
sudo bash ~/fieldtest-install/setup/install.sh base --name <설치 이름>
rm -rf ~/fieldtest-install
```

접속은 `ssh -L 4310:127.0.0.1:4310 <서버>` 뒤 `http://127.0.0.1:4310`을 연다.

### 2. 설치 마법사

브라우저에서 단계를 따라간다. 단계마다 바로 확인하고, 창을 닫아도 이어서 할 수 있다.

1. 서버 점검
2. GitHub 로그인 (device code)
3. 검사할 레포 고르기
4. Claude 연결 (승인 후 코드 붙여 넣기)
5. Codex 연결 (브라우저에서 승인한 뒤, 넘어간 주소를 붙여 넣기)
6. Slack (선택): manifest로 앱 만들기 → 토큰 두 개 넣기 → 봇에게 DM 보내기. "Slack 없이 계속"으로 건너뛰면
   알림은 대시보드에서만 본다. 나중에 대시보드의 서버 화면에서 "Slack 연결"로 이어서 연결한다
7. 실행 지침 만들기: 에이전트가 레포를 읽고 실행 방법을 정해 직접 검증한다. 가짜 값으로 안 되는 키가 있으면 여기서 묻는다
8. 실행 지침 확인: 실행 방법과 화면 스크린샷을 보고 시작하거나 고칠 점을 적는다
9. 시작: 루프·watch(연결했다면 Slack도)가 켜지고 대시보드로 넘어간다

Playwright e2e가 없는 레포는 "e2e 준비" 제안 티켓이 먼저 올라온다. 그 PR이 merge되면 탐색이 시작된다.

## 쓰기

대시보드에서 티켓을 보고 진행·거절·수정을 고른다. Slack 메시지의 버튼이나 스레드 답장(`진행`, `거절 <이유>`,
`수정 <내용>`)도 같다. 서버에서는 사람 계정으로 CLI를 쓸 수 있다:

```bash
sudo -iu fieldtest fieldtest status
sudo -iu fieldtest fieldtest show QA-0001
sudo -iu fieldtest fieldtest recipe show
```

새 레포는 모든 티켓이 사람 승인을 거친다. 자동으로 merge할 작은 수정의 기준은 실행 지침의 `autoRoute`로 정한다.

보고 전용: `/srv/fieldtest/data/config.json`에 `"reportOnly": true`를 두면 탐색·판정만 하고 발견(finding)을
고치거나 PR로 올리지 않는다. 발견은 열린 채로 대시보드에 남고, 판정 세션은 이미 아는 문제로 보고 다시 올리지 않는다.
e2e가 없는 레포도 "e2e 준비" 제안 없이 바로 탐색한다. 기본값은 꺼짐이다.

Linear로 보고(선택): 사람 계정의 `~/.config/fieldtest/linear.json`에 `{ "team": "<팀 키>", "bin": "<orca CLI 절대 경로>" }`를
두면 watch가 새 발견(finding)마다 그 팀에 이슈를 만든다(`orca linear create`, 기본 상태 `Backlog`, 라벨 결함 `Bug`·개선
`Improvement`·제안 `Feature`, 하루 최대 `dailyLimit`(기본 5)개). 본문 끝의 `fieldtest-key`로 같은 문제를 찾아, 열린 이슈가
있으면 댓글만 달고, 취소된 이슈가 있으면 새로 만들지 않고, 고친 이슈만 있으면 "회귀?"로 새로 만든다. 발견과 이슈의 짝은
`~/.config/fieldtest/linear-map.json`에 남는다. 만들었는지 확인되지 않은 생성은 다시 만들지 않고 검색으로 찾을 때까지
`"waiting": true`로 기다린다(write id가 있으면 한 번만 다시 시도). 새로 만들게 하려면 그 줄을 지운다. `state`, `labels`도 같은 파일에서 바꾼다.

## 하루 몇 번만 돌리기

기본은 24시간 루프다. `/etc/fieldtest/install.json`에 `"schedule": "*-*-* 01:30:00 Asia/Seoul"`(systemd `OnCalendar` 형식)를
두고 `bash setup/start.sh`를 다시 실행하면, 루프 대신 그 시각마다 `fieldtest run --once`(탐색 1회 뒤 종료, 최대 2시간 45분)를
도는 `fieldtest.timer`가 켜진다. 이때 PR 줄은 돌지 않으므로 보고 전용(`reportOnly`)과 함께 쓴다. 키를 지우고 다시 실행하면
24시간 루프로 돌아간다.

## 업데이트와 삭제

업데이트는 자동이다. 서버가 1시간마다 이 저장소의 새 릴리스 태그(`vX.Y.Z`)를 확인한다. 새 태그가 있으면 에이전트가
하던 작업이 끝나기를 기다렸다가(최대 2시간) 그 버전으로 바꾸고 서비스를 다시 시작한다. 다시 시작한 서비스가 뜨지
않으면 이전 버전으로 되돌리고 대시보드에 알린다. 지금 버전은 대시보드 서버 화면에 나온다. 기다리지 않고 바로
업데이트하려면:

```bash
sudo -iu fieldtest fieldtest update --now
```

삭제는 위의 `delete` 명령이나 CloudFormation에서 스택을 지우면 된다.

## 구조

- 사람 계정(`fieldtest`): GitHub 로그인, Slack 토큰, 승인된 실행 지침, 대시보드·watch·Slack 서비스.
- 에이전트 계정(`fieldtest-agent`): Claude·Codex 로그인, 루프, rootless Docker. GitHub에 쓸 수 없고, 사람 소유
  미러에서만 읽고, 승인된 실행 지침을 바꿀 수 없다. 인스턴스 메타데이터(IAM 자격 증명)에 접근하지 못한다.
- 코드 `/srv/fieldtest/code`, 데이터 `/srv/fieldtest/data`, 설정 `/etc/fieldtest/install.json`.
- 머지 전 판정(선택): `install.json`에 `"mergeRequires": [{ "marker": "verdict gate=APPROVE claims=checked", "authors": ["<리뷰 계정>"] }]`를
  두면, 사람 머지와 자동 머지 모두 head push 뒤 `authors`가 단 PR 댓글 중 그 종류(`verdict gate=`)의 가장 늦은 판정이
  마지막 줄이고 그 줄에 마커의 단어(`gate=APPROVE`, `claims=checked`)와 `sha=<지금 head 40자>`가 순서와 상관없이 모두 있을 때만
  머지하고, 그 전에는 '판정 대기'로 기다린다.
  `authors`가 없으면 저장소 OWNER·MEMBER·COLLABORATOR의 댓글만 본다.

## 검사

```bash
npm test
cd web && npm run typecheck && npm run build
```

MIT 라이선스다. [LICENSE](LICENSE)를 본다. 문제나 제안은 GitHub Issues에 남긴다.
