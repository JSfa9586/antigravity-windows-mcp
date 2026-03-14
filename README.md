# Antigravity Windows MCP

Windows-first bridge that lets Claude Code delegate side-tasks to an open Antigravity IDE workspace.

This is aimed at the workflow:

- `Lead`: Claude Code
- `Teammate`: Antigravity, reached through MCP tools
- `Platform`: Windows

## What this changes for Windows

The upstream `antigravity-cli` repo is usable, but its installer and auto-launch path are macOS-heavy.

This project avoids the fragile parts on Windows:

- no `install.sh`
- no macOS-only workspace auto-launch
- no dependency on a shell wrapper binary
- direct use of the local Bridge REST API that the Antigravity extension already exposes

The tradeoff is simple: on Windows you must open the target workspace in Antigravity IDE at least once.

## Architecture

```text
Claude Code
  -> local stdio MCP server (this project)
  -> Antigravity Bridge REST API on 127.0.0.1
  -> Antigravity IDE workspace session
```

## Setup

### 1. Build the Antigravity Bridge VSIX

From this folder:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-antigravity-bridge.ps1
```

That script clones `professional-ALFIE/antigravity-cli`, builds the SDK and extension, then drops the `.vsix` into `.\artifacts`.

### 2. Install the VSIX in Antigravity IDE

1. Open Antigravity IDE.
2. Open the Extensions view.
3. Choose "Install from VSIX".
4. Pick the `.vsix` file from `.\artifacts`.

### 3. Open the same project in Antigravity IDE once

This is the Windows replacement for auto-launch. The bridge needs the workspace open so it can register itself in:

```text
%USERPROFILE%\.antigravity-cli\instances.json
```

### 4. Install this MCP server's Node dependencies

```powershell
npm install
```

### 5. Register the MCP server in Claude Code

Project-local registration:

```powershell
claude mcp add --transport stdio --scope project antigravity_windows -- cmd /c node C:\Users\JSfa\Documents\Playground\antigravity-windows-mcp\src\server.js
```

If you prefer a fixed workspace path, add an environment variable before launching Claude Code:

```powershell
$env:ANTIGRAVITY_WORKSPACE = 'C:\path\to\your\repo'
```

If instance discovery is ambiguous, you can pin the bridge port instead:

```powershell
$env:ANTIGRAVITY_PORT = '49652'
```

### 6. Optional: keep the provided sub-agent template

This repo includes:

```text
.\.claude\agents\antigravity-liaison.md
```

It is a specialized Claude sub-agent whose job is to call the Antigravity MCP tools and report back to the lead.

## Available tools

- `workspace_status`
- `list_sessions`
- `delegate_task`
- `get_session_response`
- `focus_session`

## How to use it

### Direct use from a normal Claude Code session

Examples:

- "Check whether the Antigravity bridge is connected for this workspace."
- "Delegate a review of the auth module to Antigravity and wait for the answer."
- "Delegate a background review of the test suite to Antigravity, keep working locally, and pull the result back later."

### Best pattern for parallelism

1. Call `delegate_task` with `waitForResponse=false`.
2. Continue the main Claude work.
3. Later call `get_session_response` with the returned `sessionId`.

That gives you real overlap instead of making the lead block.

## Agent teams workflow

Important: Claude Code agent teams are still Claude teammates. Antigravity is not a native team member.

The practical pattern is:

- the lead session stays in Claude Code
- one Claude teammate acts as the `Antigravity liaison`
- that teammate uses the MCP tools in this project to delegate work to Antigravity

Prompt the lead like this:

```text
Create an agent team with three teammates.

- One teammate is the implementation worker.
- One teammate is the reviewer.
- One teammate is the Antigravity liaison and should use the antigravity_windows MCP tools to delegate side-tasks to Antigravity.

The lead should synthesize all results and make the final decisions locally.
For Antigravity work, prefer background delegation first, then pull the result back before final review.
```

### Good tasks to send to the Antigravity liaison

- independent code review
- alternate implementation approach
- test plan generation
- bug triage on one subsystem
- architecture sanity check

### Bad tasks to send to the Antigravity liaison

- anything that depends on constant back-and-forth every minute
- tasks that require direct control of Claude Code's local edits
- workspace setup if the Antigravity bridge is not already connected

## Troubleshooting

### No active bridge instance found

Open the repo in Antigravity IDE once. On Windows this is required.

### Wrong workspace matched

Set `ANTIGRAVITY_WORKSPACE` explicitly before launching Claude Code.

### Multiple workspaces open

Use `ANTIGRAVITY_PORT` to pin the exact bridge port.

### Antigravity answer never arrives

Use background mode, then inspect the session manually with `focus_session`. Antigravity may still be working even if the polling timeout expires.
