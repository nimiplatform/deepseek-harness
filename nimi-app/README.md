---
description: "Develop the DSH desktop app and Web companion with Nimi Home."
kind: package-reference
---

# Nimi DSH

English | [中文](README.zh.md)

The repository root owns the Electron desktop, plugin workspace and RunAsNode worker. This directory owns the Nimi manifest, the protected settings window, the Web companion and packaging commands. For usage and data handling, see the [English](NIMI_APP.md) or [Chinese](NIMI_APP.zh-CN.md) introduction.

## Development

Run `pnpm install --frozen-lockfile` at the repository root and again in `nimi-app`. Use the pinned Node and pnpm versions. Desktop runs the worker with Electron’s `--expose-internals` flag. The workspace and packaged worker use the same loader patch to read the module loaders exposed by that runtime.

Enable Developer Mode in Nimi Home. In this directory run `pnpm dev` for the supervised desktop or `pnpm dev:web` for the browser. To select an existing desktop registration, use `pnpm exec nimi-app dev --list-registrations` and `pnpm exec nimi-app dev --shell electron --resume <selector>`.

On desktop, **Settings → Models → Open Nimi settings** opens the App Shell drawer in a separate window. The Nimi button at its edge reopens the drawer. The browser uses the same button in its session window. The desktop workspace loads plugin scripts from the authenticated worker and keeps their renderer separate from the settings bridge.

The composer selects a model for a conversation. When you adopt a change, the worker reads and saves the current model revision before confirming. If the lookup fails, the previous choice remains in effect. A later change requires a new confirmation before the next request. The host resolves reasoning effort for each step and uses the selected model’s default when no effort is specified. The adapter limits each text request to 128 messages and 1 MiB. Imported answers and paired tool results can enter the next request. Private reasoning stays with its original route.

Signing out closes the account’s workspace and previews and stops its worker. Reopening the registration restores the signed-in account’s saved history. Workspace files remain in the selected project directory.

The Nimi ecosystem plugin can discover file operations before authorization. It reads the advertised schemas and file directions. For a review the worker resolves a 1-based index into the current session’s latest batch of verbatim file attachments. The desktop validates the approved copy and allocates an app asset. A returned report is saved as a new PNG inside the same workspace. Receipts and temporary references expire with the live session or the provider’s deadline. Use the existing integration tools for discovery, invocation and receipt checks.

## Verification and packaging

After changing the manifest, run `pnpm exec nimi-app sync`, `pnpm exec nimi-app check --production` and `pnpm exec nimi-app check --storefront --production`. Run `pnpm run test:app` for the desktop adapter and `pnpm run build:web:release` for the Web companion.

Use `pnpm exec nimi-app build --target <target>` and `pnpm exec nimi-app pack --target <target> --production` for `windows-x86_64` or `macos-aarch64`. The desktop build checks the worker’s native dependencies before packaging. Import the local package in Nimi Home and verify account switching, model selection, file access and tool approval with a test workspace.
