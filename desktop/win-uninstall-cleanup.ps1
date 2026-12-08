$ErrorActionPreference = 'SilentlyContinue'

$scriptDir = $PSScriptRoot
$installDir = ''
if ($scriptDir) {
  try {
    $appDir = Split-Path -Parent $scriptDir
    $resourcesDir = Split-Path -Parent $appDir
    $installDir = (Split-Path -Parent $resourcesDir).TrimEnd('\')
  } catch {}
}

if ($installDir) {
  $normPrefix = $installDir.ToLowerInvariant() + '\'
  foreach ($procName in @('LocalMCP', 'cloudflared', 'Everything', 'cua-driver')) {
    Get-Process -Name $procName -ErrorAction SilentlyContinue | ForEach-Object {
      $procPath = ''
      try { $procPath = [string]$_.Path } catch {}
      if ($procPath -and $procPath.ToLowerInvariant().StartsWith($normPrefix)) {
        Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
      }
    }
  }
}

$runRegPath = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (Test-Path -LiteralPath $runRegPath) {
  $runProps = Get-ItemProperty -LiteralPath $runRegPath -ErrorAction SilentlyContinue
  if ($runProps) {
    $metaNames = @('PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider')
    foreach ($prop in $runProps.PSObject.Properties) {
      if ($metaNames -contains $prop.Name) { continue }
      $val = [string]$prop.Value
      if ($val -match '(?i)LocalMCP\.exe') {
        Remove-ItemProperty -LiteralPath $runRegPath -Name $prop.Name -ErrorAction SilentlyContinue
      }
    }
  }
}

$homeDir = [Environment]::GetFolderPath('UserProfile')
$skillRels = @(
  '.agents\skills',
  '.codex\skills',
  '.claude\skills',
  '.cursor\skills',
  '.dsh\skills',
  '.gemini\skills',
  '.gemini\config\skills',
  '.gemini\antigravity\skills',
  '.windsurf\skills',
  '.codeium\windsurf\skills',
  '.zcode\skills',
  '.workbuddy\skills',
  '.config\opencode\skills'
)
$managedMarker = '<!-- localmcp-managed:'
$legacyMeshHeader = 'description: Discover local agents, dispatch a requested task and read its receipt through LocalMCP.'

function Test-LocalMcpManagedDir {
  param([string]$DirPath)
  if (-not $DirPath -or -not (Test-Path -LiteralPath $DirPath -PathType Container)) { return $false }
  $item = Get-Item -LiteralPath $DirPath -Force -ErrorAction SilentlyContinue
  if (-not $item -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  $mdPath = Join-Path $DirPath 'SKILL.md'
  if (-not (Test-Path -LiteralPath $mdPath -PathType Leaf)) { return $false }
  try {
    $md = Get-Content -LiteralPath $mdPath -Raw -Encoding UTF8 -ErrorAction Stop
    if ($md -and ($md.Contains($managedMarker) -or $md.Contains($legacyMeshHeader))) {
      return $true
    }
  } catch {}
  return $false
}

function Remove-ReparseDir {
  param([string]$LinkPath)
  try {
    cmd.exe /c "rmdir `"$LinkPath`"" 2>$null | Out-Null
  } catch {}
}

if ($homeDir) {
  $skillDirs = @()
  foreach ($rel in $skillRels) {
    $full = Join-Path $homeDir $rel
    if (Test-Path -LiteralPath $full -PathType Container) {
      $skillDirs += $full
    }
  }

  foreach ($sDir in $skillDirs) {
    Get-ChildItem -LiteralPath $sDir -Force -ErrorAction SilentlyContinue | ForEach-Object {
      $entry = $_
      $entryPath = $entry.FullName
      if (-not ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return }
      $isKnownName = $entry.Name -match '(?i)^localmcp-'
      $targetStr = ''
      try {
        if ($entry.Target) {
          $targetStr = (@($entry.Target) -join ';')
        }
      } catch {}
      $pointsToLocalMcp = $targetStr -match '(?i)(?:^|[\\/])(?:localmcp-[^\\/]+|local-mcp|localmcp)(?:[\\/]|$)'
      $targetHasMarker = $false
      $mdPath = Join-Path $entryPath 'SKILL.md'
      if (Test-Path -LiteralPath $mdPath -PathType Leaf) {
        try {
          $md = Get-Content -LiteralPath $mdPath -Raw -Encoding UTF8 -ErrorAction Stop
          if ($md -and ($md.Contains($managedMarker) -or $md.Contains($legacyMeshHeader))) {
            $targetHasMarker = $true
          }
        } catch {}
      }
      $brokenKnown = $isKnownName -and (-not (Test-Path -LiteralPath $mdPath -PathType Leaf))
      if ($targetHasMarker -or ($isKnownName -and $pointsToLocalMcp) -or $brokenKnown) {
        Remove-ReparseDir -LinkPath $entryPath
      }
    }
  }

  foreach ($sDir in $skillDirs) {
    Get-ChildItem -LiteralPath $sDir -Directory -Force -ErrorAction SilentlyContinue | ForEach-Object {
      $entry = $_
      if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
      if ($entry.Name -match '(?i)^localmcp-' -and (Test-LocalMcpManagedDir -DirPath $entry.FullName)) {
        Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction SilentlyContinue
      } elseif (Test-LocalMcpManagedDir -DirPath $entry.FullName) {
        Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  }
}

$appData = [Environment]::GetFolderPath('ApplicationData')
if ($appData) {
  $dataDir = Join-Path $appData 'local-mcp'
  if (Test-Path -LiteralPath $dataDir -PathType Container) {
    $cleanupTargets = @(
      (Join-Path $dataDir '.mcp-artifacts\hot-update'),
      (Join-Path $dataDir '.mcp-artifacts\downloads'),
      (Join-Path $dataDir '.mcp-artifacts\quick-session.env'),
      (Join-Path $dataDir '.mcp-artifacts\oauth-clients.json'),
      (Join-Path $dataDir '.mcp-logs'),
      (Join-Path $dataDir '.mcp-audit')
    )
    foreach ($target in $cleanupTargets) {
      if (Test-Path -LiteralPath $target) {
        Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue
      }
    }
  }
}

exit 0
