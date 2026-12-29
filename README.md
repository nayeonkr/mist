# mist

같은 방 친구들의 화면 위에 낙서나 사진을 날려 보내는 앱이에요.
친구가 무엇을 하고 있든 그 위에 내 그림이 스르륵 그려졌다가 사라져요.

| 어디서 | 어떻게 |
|---|---|
| **Mac · 윈도우** | 설치하는 앱 (Electron). 받은 낙서가 화면 전체 위에 떠요 |
| **휴대폰** | 서버 주소를 브라우저로 열어요. 홈 화면에 추가하면 알림도 받을 수 있어요 |
| **아이폰 앱** | 휴대폰 웹페이지 + 홈 화면 위젯. Xcode로 직접 설치해요 |

이 문서는 **만들고, 서버를 올리고, 나눠 주는 사람**을 위한 글이에요. 쓰는 방법은 [사용설명서.md](사용설명서.md)에 있어요.

## 할 수 있는 것

- **낙서**: `⌘⇧D`(윈도우 `Ctrl+Shift+D`)를 누르면 화면이 도화지가 돼요. `⌘/Ctrl+Enter`로 보내고 `Esc`로 닫아요
- **사진**: 고르기, 붙여 넣기, 끌어다 놓기. 낙서와 사진은 따로 보내요
- **방 5개까지** 동시에 참여
- **귓속말**: 방 안의 한 사람에게만 보내기
- **리액션**: 받은 낙서에 ❤️ 😂 👍 😮
- **지난 낙서**: 방마다 최근 3개, 최대 7일
- **방해 금지**: 모아 뒀다가 끄면 차례로 보기

## 바로 실행해 보기

[Node.js](https://nodejs.org) LTS가 필요해요.

```bash
npm install
```

```bash
npm start
```

처음 켜면 설정 창이 떠요. 이름을 적고 **새 코드 → 방 추가 → 저장**을 누르세요. 기본으로 [server-config.js](server-config.js)에 적힌 서버에 연결돼요.

### 내 컴퓨터의 서버로 시험하기

터미널을 나눠서 하나씩 실행해요.

```bash
cd server && npm install && node server.js
```

```bash
MIST_SERVER=ws://localhost:8080 npm start
```

`MIST_SERVER`는 이번 실행에만 쓰는 서버 주소예요. 휴대폰용 화면은 `http://localhost:8080`에서 볼 수 있어요.

혼자라면 '따라쟁이' 봇을 켜 두세요. 받은 낙서를 2초 뒤에 똑같이 돌려보내요.

```bash
cd server && node test-bot.js <방코드>
```

## 서버 올리기

방 사람 중 **한 명만** 올리면 돼요. [Fly.io](https://fly.io)를 기준으로 설명해요. 가입과 카드 등록은 브라우저에서 직접 해요.

**1. 주소 바꾸기.** 앱 이름은 Fly.io 전체에서 겹치지 않아야 해요. 아래에 있는 `mist-relay-gtsy3`를 내 앱 이름으로 바꾸세요.

| 파일 | 쓰이는 곳 |
|---|---|
| `server/fly.toml` | 배포할 앱 이름 |
| `server-config.js` | 컴퓨터 앱이 연결할 주소 (`wss://<앱이름>.fly.dev`) |
| `server/server.js`의 `setVapidDetails` | 휴대폰 알림의 연락처 주소 |
| `ios/Shared/Doodle.swift`의 `MistServer.base` | 아이폰 앱과 위젯 |

**2. 배포하기**

```bash
brew install flyctl
```

```bash
fly auth login
```

```bash
fly apps create <앱이름>
```

```bash
cd server && fly deploy --ha=false
```

`--ha=false`는 서버를 한 대만 켜는 옵션이에요. 방 정보가 서버 메모리에 있어서 **꼭 한 대**여야 해요.

**3. 확인하기.** `https://<앱이름>.fly.dev/health`를 열어 `mist ok`가 나오면 끝이에요.

> 다시 배포하면 지난 낙서와 휴대폰 알림 구독이 사라져요. 알림은 휴대폰에서 mist를 한 번 열면 다시 이어져요.

### 선택 기능 켜기

비밀값을 넣어야 켜지는 기능이에요. 넣지 않아도 나머지는 그대로 동작해요. 비밀값은 코드나 이 문서에 적지 마세요.

**휴대폰 알림**: 열쇠 한 쌍을 만들어 서버에 넣어요. 열쇠가 바뀌면 알림을 다시 켜야 하니 잘 보관하세요.

```bash
cd server && npx web-push generate-vapid-keys
```

```bash
fly secrets set VAPID_PUBLIC=<공개열쇠> VAPID_PRIVATE=<비밀열쇠> -a <앱이름>
```

**관리자 페이지**: `/admin`에서 열린 방과 접속한 사람을 볼 수 있어요. 아이디는 아무거나 넣고 비밀번호만 맞추면 돼요.

```bash
fly secrets set ADMIN_PASSWORD=<비밀번호> -a <앱이름>
```

## 설치 파일 만들기

먼저 `server-config.js`의 주소와 `package.json`의 `version`을 확인하세요. 결과는 `dist/`에 생겨요.

**Mac과 윈도우를 둘 다 만들 때는 Mac부터 하세요.** Mac 빌드가 시작할 때 `dist/`를 비워요.

### Mac

```bash
npm run dist:mac
```

Mac에서 실행해요. Apple Silicon·Intel 겸용 `mist-<버전>-universal.dmg`가 나와요. `native/trayspot.swift`를 고쳤다면 Xcode 명령줄 도구도 필요해요.

### 윈도우

```bash
npm run dist:win -- --x64 --arm64
```

`mist Setup <버전>.exe`가 나와요. **`--x64 --arm64`를 꼭 붙이세요.** 빼면 만드는 컴퓨터와 같은 종류로만 만들어져서, Apple Silicon Mac에서 만든 파일은 일반 윈도우 PC에서 실행되지 않아요.

### 받은 사람이 처음 열 때

개발자 인증서로 서명하지 않아서 경고가 한 번 떠요.

- **Mac**: `mist`를 응용 프로그램 폴더로 옮겨 열기 → 경고 닫기 → **시스템 설정 → 개인정보 보호 및 보안 → 그래도 열기**
- **윈도우**: "Windows의 PC 보호" 창에서 **추가 정보 → 실행**

## 아이폰 앱과 위젯

iOS 17 이상, Xcode가 필요해요.

1. `ios/Mist.xcodeproj`를 Xcode로 열어요
2. `Mist`와 `MistWidget` 두 타깃의 **Signing & Capabilities**에서 내 팀을 골라요
3. 아이폰을 연결하고 실행해요
4. 홈 화면에 mist 위젯을 추가한 뒤, 길게 눌러 **위젯 편집**에서 방 코드를 넣어요

위젯은 방의 마지막 낙서를 보여줘요. 새로 고치는 때는 iOS가 정해서 바로 안 바뀔 수 있어요. 이 앱에서는 알림이 안 와요. 알림은 Safari에서 홈 화면에 추가한 mist로 받아요.

프로젝트 설정은 `ios/project.yml`에 있어요. 고친 뒤에는 [XcodeGen](https://github.com/yonaskolb/XcodeGen)으로 `cd ios && xcodegen`을 실행해요. 이때 Xcode에서 고른 팀이 지워질 수 있어요.

## 개인정보와 보안

- **방 코드가 곧 열쇠예요.** 코드를 아는 사람은 누구나 들어와서 지난 낙서까지 볼 수 있어요. 같이 할 사람에게만 알려주세요.
- **낙서와 사진은 서버 메모리에 잠깐 남아요.** 방마다 최근 3개, 최대 7일이에요. 용량이 차면 더 일찍 지워지고, 서버가 다시 켜지면 모두 사라져요. 파일로는 저장하지 않아요.
- **귓속말은 지난 낙서에 남지 않아요.**
- **종단간 암호화는 아니에요.** 인터넷 구간은 암호화되지만(`wss`), 서버를 운영하는 사람은 기술적으로 내용을 볼 수 있어요.
- 휴대폰 알림을 켜면 알림 주소와 방 정보도 서버 메모리에 있어요. 알림에는 보낸 사람 이름만 나오고 그림은 들어가지 않아요. 방이 여러 개면 방 이름도 나와요.

## 파일 구성

| 위치 | 역할 |
|---|---|
| `main.js` | 컴퓨터 앱의 중심: 창, 트레이, 단축키, 서버 연결 |
| `preload.js` | 화면과 `main.js` 사이의 통로 |
| `server-config.js` | 컴퓨터 앱이 연결할 서버 주소 |
| `src/overlay.*` | 그리기, 받은 낙서 재생, 대기열 |
| `src/settings.*` | 이름·방 설정 창 |
| `src/history.*` | 지난 낙서 창 |
| `src/splash.*` | 시작 애니메이션 |
| `native/` | Mac 메뉴 막대에서 아이콘 자리를 찾는 도우미 |
| `scripts/build-mac.sh` | Mac 설치 파일 만들기 |
| `server/server.js` | 중계 서버, 지난 낙서, 알림, 관리자 페이지 |
| `server/web/` | 휴대폰용 웹페이지 |
| `server/test-bot.js` | 혼자 시험할 때 쓰는 봇 |
| `ios/` | 아이폰 앱과 위젯 |

### 자주 바꾸는 값

| 값 | 위치 |
|---|---|
| 그려지는 속도, 떠 있는 시간, 다음 낙서까지 간격 | `src/overlay.js`와 `server/web/app.js` 맨 위의 `PEN_SPEED`, `HOLD_MS`, `GAP_MS` |
| 보내기 간격 (1.5초) | `server/server.js`의 `COOLDOWN` |
| 지난 낙서 개수와 기간 | `server/server.js`의 `HISTORY_PER_ROOM`, `HISTORY_TTL` |
| 낙서·사진 최대 크기 | `main.js`와 `server/server.js`의 `MAX_DATA` (둘이 같아야 해요) |
| 그리기 단축키 | `main.js`의 `SHORTCUT`, `SHORTCUT_LABEL` |

낙서 데이터 형식을 바꾸려면 `src/overlay.js`, `src/history.js`, `server/web/app.js`, `ios/Shared/Doodle.swift`를 **함께** 고쳐야 해요.

## 문제가 생기면

| 증상 | 확인할 것 |
|---|---|
| "끊김 · 다시 연결하는 중…"이 계속 떠요 | `server-config.js` 주소, `/health` 페이지, `fly status -a <앱이름>` |
| 서버가 이상해요 | `fly logs -a <앱이름>` |
| 친구 낙서가 안 와요 | 방 코드가 같은지, 트레이 메뉴의 인원이 맞는지, 방해 금지가 켜져 있는지 |
| 단축키가 안 먹어요 | 다른 앱과 겹치면 트레이 메뉴에 안내가 떠요. 메뉴의 **그리기**로도 열 수 있어요 |
| 휴대폰 알림을 켤 수 없어요 | 서버의 VAPID 비밀값. 아이폰은 홈 화면에 추가한 mist에서만 돼요 |
| 윈도우 PC에서 설치한 앱이 안 열려요 | 설치 파일을 `--x64 --arm64`로 만들었는지 |
