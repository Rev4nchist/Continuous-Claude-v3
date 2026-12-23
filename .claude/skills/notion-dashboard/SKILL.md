---
name: notion-dashboard
description: Build and refresh machine-maintained Notion dashboard pages with HTML embeds and DB views. Use when the user says "notion dashboard", or wants a new auto-refreshed Notion page.
---

# Notion Dashboard (machine-refreshed pages)

## The two-phase publish pattern (proven — do not fight it)

| Capability | Tool | Notes |
|---|---|---|
| Page create, markdown sections, tables, callouts | `ntn` CLI (deterministic) | Block-level `ntn api` PATCH only — **never `ntn pages edit` full-page replace** on a page holding embeds/views (they don't round-trip; destroys them) |
| Interactive HTML `<embed>` bind | Notion MCP only | `notion-create-attachment` (≤200 KiB) → `notion-update-page` with `<embed src="file-upload://id">`; **attach within 1 hour, upload+bind in ONE MCP prompt**. Headless: `env -u ANTHROPIC_API_KEY claude -p --allowedTools "mcp__claude_ai_Notion__*"` |
| Linked DB views | Notion MCP only (`create-view`) | Filters on relation properties may not be settable via MCP — a manual in-app filter tweak can be the honest fallback |
| DB queries | `ntn datasources query` / `queryDataSource` | Walk `next_cursor` to exhaustion; pin `NOTION_API_VERSION=2025-09-03` (enables `after` on children PATCH; avoids per-call spec fetch 403s) |

## Section-ownership contract

Machine-owned sections are replaced by heading match; human sections are NEVER touched. Publisher must:
1. Use block-level splice (`replaceSectionBlocks` in `scripts/project-cards/lib/notion.mjs`) — heading → next same-or-higher heading.
2. Read back the page after an MCP embed bind and verify the embed exists under the heading BEFORE advancing published state (never trust the model's self-reported success marker alone).
3. Never feed page content into the MCP prompt (prompt-injection surface via human sections) — instruct by heading string only.
4. Demote inner `##` in machine markdown to `###` so digests can't corrupt splice boundaries.

## Building a NEW machine-refreshed page (checklist)

1. Create page via `ntn pages create --parent page:<id>` with the section skeleton (first `#` line becomes the page TITLE, not a block — intro updates must target the callout).
2. Verify `public_url: null` (sharing audit) after creation.
3. Create views via headless MCP with `--allowedTools "mcp__claude_ai_Notion__*"`; expect filter limitations.
4. Add a pure builder and one publish step; hash-gate; size-assert <150 KiB.
5. Verify: dry-run, live run, read-back (machine sections replaced, human sections byte-identical), then on-device check.
