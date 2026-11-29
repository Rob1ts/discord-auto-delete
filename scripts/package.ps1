# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Rob1ts
# Part of Discord Auto-Delete, licensed under the GPL-3.0-only; see LICENSE.

# Builds the .xpi package for AMO / manual installation.
# Usage: pwsh -NoProfile -File scripts/package.ps1
# Only the files Firefox needs are packed (plus the GPL text); docs, tests and tools stay out.
# The archive layout is root-level, which is what Firefox and AMO expect.

Add-Type -AssemblyName System.IO.Compression.FileSystem

$root = Split-Path -Parent $PSScriptRoot
$manifest = Get-Content (Join-Path $root "manifest.json") -Raw | ConvertFrom-Json

$include = @(
  "manifest.json",
  "background.js",
  "content.js",
  "page-hook.js",
  "popup.html",
  "popup.css",
  "popup.js",
  "i18n.js",
  "_locales",
  "icons",
  "LICENSE"
)

$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Force -Path $dist | Out-Null

$xpi = Join-Path $dist "discord-auto-delete-$($manifest.version).xpi"
if (Test-Path $xpi) { Remove-Item $xpi -Force }

function Add-Entry($zip, $fullPath, $entryName) {
  $entry = $zip.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
  $stream = $entry.Open()
  $bytes = [System.IO.File]::ReadAllBytes($fullPath)
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Dispose()
  Write-Output "  + $entryName"
}

$zip = $null
$entryCount = 0
try {
  $zip = [System.IO.Compression.ZipFile]::Open($xpi, [System.IO.Compression.ZipArchiveMode]::Create)

  foreach ($item in $include) {
    $path = Join-Path $root $item
    if (-not (Test-Path $path)) { throw "falta $item" }
    if (Test-Path $path -PathType Container) {
      foreach ($file in Get-ChildItem $path -Recurse -File) {
        $rel = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
        Add-Entry $zip $file.FullName $rel
      }
    } else {
      Add-Entry $zip $path $item
    }
  }

  $entryCount = $zip.Entries.Count
} catch {
  Write-Error $_.Exception.Message
  exit 1
} finally {
  if ($null -ne $zip) { $zip.Dispose() }
}

$kb = [Math]::Round((Get-Item $xpi).Length / 1024, 1)
Write-Output "creado $xpi ($entryCount entradas, $kb KB)"
