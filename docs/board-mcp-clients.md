# Connect a local client to the lane board

**Dave must approve each settings change.** This includes adding, renaming, disabling and removing a server.
The setup, verification and removal steps below are **not tested** with the board server.
Do not change settings while reading this guide.

The server runs on this PC over standard input and output. Each client starts Node directly.
The eight tools are `board_whoami`, `board_list`, `board_next`, `board_card`, `board_activity`, `guide_list`, `guide_read` and `home`.
The board tools read only `continuous-claude`. Card answers can include session notes and scope. Each text is limited to 2000 characters, and to 1000 in `home`.
Session direct messages stay private. An actor label identifies a client and grants no approval.
The server stops for a client that uses text as request ids while it cannot read the list of protected ids. Repair the list, then start the client again.

`home` asks the running app on this PC. It uses no database connection.

| Actor at launch | What `home` returns |
|---|---|
| `--actor ext-code` or `--actor ext-desk` | The whole Home list, including items of private projects. |
| Any other actor, or no `--actor` | Only items of `continuous-claude`. `left_out` is the number of the rest. |

The actor name is a label in the settings of a client. It is no proof.
Every program started with `--actor ext-code` or `--actor ext-desk` gets the whole Home list.
T3 Claude threads, Agent SDK programs and headless Claude Code jobs inherit the Claude Code entry, so they get it too.
To keep a job on the narrow list, give it its own MCP settings with `--actor ext-anon`.
The default is the narrow list.

The narrow list holds the lanes, reminders, stalls and pull requests of `continuous-claude`. A lane shows its title and the request in its note, as `board_card` does.
These stay out and count in `left_out`: questions and dialogs of a session, rows that the seat typed, a pull request with such a row, and Finish Line questions.

A running session sees the new tool only after a new start. Each session starts its own server.
A changed guide can ask for approval again.

## Choose one registration per client

| Client | Launch actor | How to read the guide | Board check |
|---|---|---|---|
| Interactive Claude Code terminal, version 2.1.331 or later | `--actor ext-code` | Native `/board:board-guide` | not tested |
| Claude Desktop, Code tab, via the Claude Code entry | `--actor ext-code` | Native `/board:board-guide` | not tested |
| Claude Desktop, chat | `--actor ext-desk` | Guide tools | not tested |
| T3 Claude threads, Agent SDK and headless Claude Code | Inherited `--actor ext-code` | Guide tools | not tested |
| Codex CLI and T3 Codex, deferred | `--actor ext-t3cx` | Guide tools | not tested |

The guide tools work with either protocol. Call `guide_list` with `{}`.
Find `board-guide` and pass its exact `uri` to `guide_read`.
Use the returned text. Never construct a file path from a guide name.

## Prepare Windows paths (not tested)

Wait for the primary checkout to contain the server and its dependencies.
Check that the active shim exists at `$HOME/.claude/scripts/board-mcp.mjs`.
Use the active shim for every client. Keep credentials and database addresses out of client settings.
Replace `<profile>` with the Windows profile folder name. Adjust the Node path if this PC uses a different installation.

Start PowerShell in the primary checkout before running the commands below.

```powershell
Set-Location -LiteralPath 'C:/Users/<profile>/continuous-claude'
```

## Claude Code and the Desktop Code tab

**Add (not tested).** Register the user entry once. Use a fresh interactive session.

```powershell
claude mcp add --transport stdio --scope user board -- 'C:/Program Files/nodejs/node.exe' 'C:/Users/<profile>/.claude/scripts/board-mcp.mjs' --actor ext-code
```

**Verify (not tested).** Open `/mcp`, select `board` and check for protocol `2026-07-28` and **View skills**.
Load `/board:board-guide`. Check the Code tab separately before adding Desktop chat.
Keep the approval check for each new skill version. A changed digest can trigger a new prompt.

**Remove (not tested).** This also removes the entry inherited by other Claude Code clients after restart.

```powershell
claude mcp remove board --scope user
```

## Claude Desktop chat

**Add (not tested).** Open **Settings → Developer → Edit Config**.
On Windows the file is `%APPDATA%\Claude\claude_desktop_config.json`.
Merge only the `board` entry into `mcpServers`. Preserve other entries and settings.

```json
{
  "mcpServers": {
    "board": {
      "command": "C:/Program Files/nodejs/node.exe",
      "args": ["C:/Users/<profile>/.claude/scripts/board-mcp.mjs", "--actor", "ext-desk"]
    }
  }
}
```

**Verify (not tested).** Quit Desktop fully and reopen it. Check chat and the Code tab separately.
The Code tab can load both configurations. If tools appear twice or the actor is wrong, stop using that entry.
With Dave's approval, rename only the Desktop JSON key from `board` to `board-desk`. Keep `ext-desk`.
Restart and check both actors with `board_whoami`. Renaming identifies the source but can leave both tool sets visible.
If duplicates remain, ask Dave before removing the extra entry.

**Remove (not tested).** Delete only the Desktop key you added, `board` or `board-desk`. Quit and reopen Desktop.

## T3 Code

**Add and verify (not tested).** For Claude threads, use the Claude Code user entry above. Start a fresh thread.
Check **Settings → Tools → Found in your agents**. Avoid copying the inherited entry into T3.
Use the guide tools even when the same server provides a native skill in the terminal.

T3 shares project entries across providers. Defer a Codex-specific entry until the intended providers can use it in isolation.
For an approved isolated project, use `t3_mcp_server_update` with its `projectId` and name `board`.
Set `server` to the Desktop entry's command and arguments.
Replace only `ext-desk` with `ext-t3cx`. Skip this entry if Codex already supplies the server.

**Remove (not tested).** Remove an inherited entry in its original client.
For a T3 project entry, use `t3_mcp_server_update` with the same project and name and `server: null`.
Start a new thread after any change.

## Codex CLI (deferred)

**Add (not tested).** Wait for Dave's separate approval for the Codex connection. Use the local command below.

```powershell
codex mcp add board -- 'C:/Program Files/nodejs/node.exe' 'C:/Users/<profile>/.claude/scripts/board-mcp.mjs' --actor ext-t3cx
```

**Verify (not tested).** Start a fresh session. Check `/mcp` and use the guide tools.

**Remove (not tested).** Remove the Codex registration and start a new session.

```powershell
codex mcp remove board
```

## Check the connection (not tested)

1. Check for one copy each of `board_whoami`, `board_list`, `board_next`, `board_card`, `board_activity`, `guide_list`, `guide_read` and `home`.
2. Call `board_whoami`. Expect the actor above, only `continuous-claude` and an empty list of writable tools.
3. Read the guide using the client method above. If the native skill is missing, record that separately.
4. After removal, check a fresh session for the removed registration. Check other scopes if the tools remain.
