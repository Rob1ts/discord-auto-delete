# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Rob1ts
# Part of Discord Auto-Delete, licensed under the GPL-3.0-only; see LICENSE.

# Builds the .xpi package for AMO / manual installation (Firefox, MV2).
# Usage: pwsh -NoProfile -File scripts/package.ps1
# Only the files Firefox needs are packed (plus the GPL text); docs, tests, tools and the
# Chrome build stay out. The archive layout is root-level, which is what Firefox and AMO expect.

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

function New-Package($xpi, $include, $root) {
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

    $entryCount = @($zip.Entries).Count
  } catch {
    Write-Error $_.Exception.Message
    exit 1
  } finally {
    if ($null -ne $zip) { $zip.Dispose() }
  }

  $kb = [Math]::Round((Get-Item $xpi).Length / 1024, 1)
  Write-Output "creado $xpi ($entryCount entradas, $kb KB)"
}

New-Package $xpi $include $root

# Chrome build (MV3): chrome/manifest.json plus the shared runtime files, flat at the root
# of dist/chrome so it can be loaded unpacked or zipped for the Web Store.
$chromeVersion = (Get-Content (Join-Path $root "chrome/manifest.json") -Raw | ConvertFrom-Json).version
$chromeDir = Join-Path $dist "chrome"
if (Test-Path $chromeDir) { Remove-Item $chromeDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $chromeDir | Out-Null

$chromeInclude = @(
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
foreach ($item in $chromeInclude) {
  Copy-Item (Join-Path $root $item) (Join-Path $chromeDir $item) -Recurse
}
Copy-Item (Join-Path $root "chrome/manifest.json") (Join-Path $chromeDir "manifest.json")

$zipPath = Join-Path $dist "discord-auto-delete-chrome-$chromeVersion.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path (Join-Path $chromeDir "*") -DestinationPath $zipPath -CompressionLevel Optimal
$chromeKb = [Math]::Round((Get-Item $zipPath).Length / 1024, 1)
Write-Output "creado $zipPath ($chromeKb KB) y $chromeDir/ para cargar sin empaquetar"
