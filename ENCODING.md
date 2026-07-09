# Encoding Rules

This project uses UTF-8 for all source, JSON, Markdown, HTML and CSS files.

## Required settings

- VS Code: `files.encoding = utf8`
- Do not save files as GBK, ANSI, UTF-16 or UTF-8 with BOM.
- Run `npm run encoding:check` before committing text-heavy changes.
- Run `npm run hooks:install` once to enable the pre-commit encoding check.

## PowerShell display

If Chinese text looks garbled in PowerShell but looks correct in VS Code, the file is usually fine and the terminal output encoding is wrong.

For the current PowerShell session:

```powershell
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
chcp 65001
```

Prefer reading files through Node when checking exact content:

```powershell
node -e "console.log(require('fs').readFileSync('BACKEND_DEVELOPMENT_PLAN.md','utf8').slice(0,200))"
```

## What the checker catches

`npm run encoding:check` scans project text files and fails on:

- invalid UTF-8 bytes
- Unicode replacement characters
- common UTF-8-as-GBK or Latin-1 mojibake fragments listed in `server/scripts/checkEncoding.js`

If the checker fails, fix the file before continuing development.
