# Starts Claude Code restricted to CAD measurement: only the cad-measure MCP tools,
# no built-in tools (files, shell, web), no other MCP servers, no slash commands.
# Usage:  powershell -ExecutionPolicy Bypass -File measure.ps1 [-p "question"]
$ErrorActionPreference = "Stop"
$here = $PSScriptRoot
$python = Join-Path $here ".venv\Scripts\python.exe"
if (-not (Test-Path $python)) { throw "Missing $python - run: python -m venv .venv; .venv\Scripts\pip install -r requirements.txt" }

# Claude Code: PATH first, else the newest copy bundled with the VS Code extension.
$claude = (Get-Command claude -ErrorAction SilentlyContinue).Source
if (-not $claude) {
    $claude = Get-ChildItem "$env:USERPROFILE\.vscode\extensions\anthropic.claude-code-*\resources\native-binary\claude.exe" -ErrorAction SilentlyContinue |
        Sort-Object { [version](($_.FullName -split 'claude-code-')[1] -split '-')[0] } | Select-Object -Last 1 -ExpandProperty FullName
}
if (-not $claude) { throw "Claude Code (claude) not found" }

$config = @{ mcpServers = @{ "cad-measure" = @{ command = $python; args = @((Join-Path $here "server.py")) } } } | ConvertTo-Json -Depth 5 -Compress
$configFile = Join-Path $env:TEMP "cad-measure-mcp.json"
[IO.File]::WriteAllText($configFile, $config)

& $claude --tools "" `
    --strict-mcp-config --mcp-config $configFile `
    --allowedTools "mcp__cad-measure" `
    --disable-slash-commands `
    --system-prompt-file (Join-Path $here "measure-prompt.md") `
    @args
