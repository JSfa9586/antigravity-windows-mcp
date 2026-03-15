# Antigravity Windows MCP

Windows 환경에서 Claude Code가 Antigravity IDE 작업공간에 사이드 태스크를 위임할 수 있게 해주는 브리지입니다.

이 저장소가 목표로 하는 사용 방식은 다음과 같습니다.

- `리드`: Claude Code
- `팀메이트`: MCP 도구를 통해 호출되는 Antigravity
- `플랫폼`: Windows

## Windows에서 무엇이 달라졌는가

원본 `antigravity-cli` 저장소도 활용할 수는 있지만, 설치 스크립트와 자동 실행 흐름이 macOS 중심입니다.

이 프로젝트는 Windows에서 불안정한 부분을 피하는 데 초점을 맞췄습니다.

- `install.sh`에 의존하지 않음
- macOS 전용 workspace auto-launch를 사용하지 않음
- 별도 셸 래퍼 바이너리에 의존하지 않음
- Antigravity 확장이 이미 열어 주는 로컬 Bridge REST API를 직접 사용함

대신 Windows에서는 한 가지 전제가 있습니다. 대상 프로젝트를 Antigravity IDE에서 최소 한 번은 열어 두어야 합니다.

## 구조

```text
Claude Code
  -> 로컬 stdio MCP 서버 (이 저장소)
  -> Antigravity Bridge REST API (127.0.0.1)
  -> Antigravity IDE workspace session
```

## 설치 방법

### 1. Antigravity Bridge VSIX 빌드

이 폴더에서 아래 명령을 실행합니다.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-antigravity-bridge.ps1
```

이 스크립트는 `professional-ALFIE/antigravity-cli`를 받아서 SDK와 확장을 빌드한 뒤, 생성된 `.vsix`를 `.\artifacts` 폴더에 넣습니다.

### 2. Antigravity IDE에 VSIX 설치

1. Antigravity IDE를 엽니다.
2. Extensions 뷰를 엽니다.
3. "Install from VSIX"를 선택합니다.
4. `.\artifacts` 안의 `.vsix` 파일을 선택합니다.

### 3. 같은 프로젝트를 Antigravity IDE에서 한 번 열기

이 단계가 Windows에서 auto-launch를 대신합니다. 브리지가 아래 파일에 작업공간 포트를 등록하려면 해당 workspace가 실제로 열려 있어야 합니다.

```text
%USERPROFILE%\.antigravity-cli\instances.json
```

### 4. MCP 서버 의존성 설치

```powershell
npm install
```

### 5. Claude Code에 MCP 서버 등록

프로젝트 범위로 등록하는 예시는 아래와 같습니다.

```powershell
claude mcp add --transport stdio --scope project antigravity_windows -- cmd /c node C:\Users\JSfa\Documents\Playground\antigravity-windows-mcp\src\server.js
```

workspace 경로를 명시적으로 고정하고 싶다면 Claude Code를 실행하기 전에 환경 변수를 설정하면 됩니다.

```powershell
$env:ANTIGRAVITY_WORKSPACE = 'C:\path\to\your\repo'
```

인스턴스 탐지가 애매한 경우에는 포트를 직접 고정할 수도 있습니다.

```powershell
$env:ANTIGRAVITY_PORT = '49652'
```

### 6. 선택 사항: 포함된 서브에이전트 템플릿 사용

이 저장소에는 아래 파일이 포함되어 있습니다.

```text
.\.claude\agents\antigravity-liaison.md
```

이 에이전트는 Antigravity MCP 도구를 호출하고, 그 결과를 리드 Claude 세션에 보고하는 역할에 맞춰 작성되어 있습니다.

## 제공되는 도구

- `workspace_status`
- `list_sessions`
- `delegate_task`
- `get_session_response`
- `focus_session`

## 사용 방법

### 일반 Claude Code 세션에서 직접 사용

예시:

- "이 workspace에서 Antigravity bridge가 연결돼 있는지 확인해줘."
- "auth 모듈 리뷰를 Antigravity에 위임하고 답변까지 받아와."
- "테스트 스위트 리뷰를 Antigravity에 백그라운드로 넘기고, 나는 계속 작업하다가 나중에 결과를 가져와."

### 병렬 처리에 가장 잘 맞는 패턴

1. `delegate_task`를 `waitForResponse=false`로 호출합니다.
2. 메인 Claude 작업은 계속 진행합니다.
3. 나중에 반환받은 `sessionId`로 `get_session_response`를 호출합니다.

이 방식이 리드 세션을 멈춰 세우지 않고 실제 병렬성을 만드는 가장 좋은 흐름입니다.

## Agent Teams에서의 운영 방식

중요한 점: Claude Code의 agent teams는 기본적으로 Claude 팀원들입니다. Antigravity가 네이티브 팀원으로 직접 들어가는 것은 아닙니다.

실전에서는 아래처럼 운영하는 것이 가장 자연스럽습니다.

- 리드 세션은 Claude Code에 남겨 둡니다.
- Claude 팀원 중 한 명이 `Antigravity liaison` 역할을 맡습니다.
- 그 팀원이 이 저장소의 MCP 도구를 사용해 Antigravity에 작업을 위임합니다.

리드에게는 이런 식으로 지시하면 됩니다.

```text
Create an agent team with three teammates.

- One teammate is the implementation worker.
- One teammate is the reviewer.
- One teammate is the Antigravity liaison and should use the antigravity_windows MCP tools to delegate side-tasks to Antigravity.

The lead should synthesize all results and make the final decisions locally.
For Antigravity work, prefer background delegation first, then pull the result back before final review.
```

### Antigravity liaison에게 보내기 좋은 작업

- 독립적인 코드 리뷰
- 대안 구현 방식 탐색
- 테스트 계획 작성
- 특정 서브시스템 버그 트리아지
- 아키텍처 타당성 검토

### Antigravity liaison에게 보내기 좋지 않은 작업

- 매 분마다 잦은 왕복 대화가 필요한 작업
- Claude Code 로컬 편집을 직접 제어해야 하는 작업
- Antigravity bridge가 아직 연결되지 않은 상태에서의 환경 설정 작업

## 문제 해결

### 활성 브리지 인스턴스를 찾지 못하는 경우

해당 저장소를 Antigravity IDE에서 한 번 열어 주세요. Windows에서는 이 단계가 필요합니다.

### 잘못된 workspace가 매칭되는 경우

Claude Code 실행 전에 `ANTIGRAVITY_WORKSPACE`를 명시적으로 설정하세요.

### 여러 workspace가 동시에 열려 있는 경우

정확한 브리지 포트를 `ANTIGRAVITY_PORT`로 고정하세요.

### Antigravity 응답이 오래 걸리는 경우

백그라운드 모드로 위임한 뒤 `focus_session`으로 수동 확인해 보세요. 폴링 타임아웃이 지나도 Antigravity 내부에서는 계속 작업 중일 수 있습니다.
