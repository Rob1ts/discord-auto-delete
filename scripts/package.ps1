# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Rob1ts
# Part of Discord Auto-Delete, licensed under the GPL-3.0-only; see LICENSE.

# Builds the .xpi package for AMO / manual installation.
# Usage: pwsh -NoProfile -File scripts/package.ps1
# Only the files Firefox needs are packed; docs, tests and tools stay out of the package.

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
  "icons"
)

$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Force -Path $dist | Out-Null

$xpi = Join-Path $dist "discord-auto-delete-$($manifest.version).xpi"
if (Test-Path $xpi) { Remove-Item $xpi -Force }

$zip = [System.IO.Compression.ZipFile]::Open($xpi, [System.IO.Compression.ZipArchiveMode]::Create)

function Add-Entry($zip, $fullPath, $entryName) {
  $entry = $zip.CreateEntry($entryName, [System.IO.Compression.CompressionLevel]::Optimal)
  $stream = $entry.Open()
  $bytes = [System.IO.File]::ReadAllBytes($fullPath)
  $stream.Write($bytes, 0, $bytes.Length)
  $stream.Dispose()
  Write-Output "  + $entryName"
}

foreach ($item in $include) {
  $path = Join-Path $root $item
  if (-not (Test-Path $path)) {
    Write-Error "falta $item"
    $zip.Dispose()
    exit 1
  }
  if (Test-Path $path -PathType Container) {
    Get-ChildItem $path -Recurse -File | ForEach-Object {
      $rel = $_.FullName.Substring($root.Length + 1).Replace('\', '/')
      Add-Entry $zip $_.FullName $rel
    }
  } else {
    Add-Entry $zip $path $item
  }
}

$zip.Dispose()
Write-Output "creado $xpi"
