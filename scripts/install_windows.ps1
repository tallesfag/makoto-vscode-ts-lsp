# Install the Emme bridge into VS Code on Windows.
# Notes: Microsoft retired the Windows Store VS Code build; use the User/System installer
# (winget install Microsoft.VisualStudioCode) or the tarball-style portable build. The Store
# (Microsoft Marketplace) route only applies after publishing; local .vsix works everywhere.
# Requires: bun on PATH for building; a prebuilt emme-engine-lsp.exe via -EnginePath.
param(
  [string]$EnginePath = "",
  [string]$Vsix = "",
  [switch]$SkipBuild
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

if (-not $SkipBuild -and -not (Test-Path "dist\extension.js")) { bun run build }
if ($Vsix -eq "") {
  $pkg = Get-Content package.json -Raw | ConvertFrom-Json
  $version = $pkg.version
  $name = $pkg.name
  $publisher = if ($env:EMME_VSIX_PUBLISHER) { $env:EMME_VSIX_PUBLISHER } else { "makoto" }
  $stage = Join-Path $env:TEMP ("emme-vsix-" + [guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path "$stage\extension\dist", "$stage\extension\syntaxes" -Force | Out-Null
  Copy-Item package.json, language-configuration.json, README.md "$stage\extension\"
  Copy-Item dist\extension.js "$stage\extension\dist\"
  Copy-Item syntaxes\emme.tmLanguage.json "$stage\extension\syntaxes\"
  @'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="js" ContentType="application/javascript"/>
  <Default Extension="md" ContentType="text/markdown"/>
  <Default Extension="xml" ContentType="text/xml"/>
</Types>
'@ | Set-Content -LiteralPath "$stage\[Content_Types].xml" -Encoding UTF8
  @"
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="$name" Version="$version" Publisher="$publisher"/>
    <DisplayName>Emme Language Support</DisplayName>
    <Description>VS Code bridge for the Rust Emme language service.</Description>
    <Categories>Programming Languages</Categories>
    <GalleryFlags>Public</GalleryFlags>
  </Metadata>
  <Installation InstallationFolder="Extension"><InstallerManifest Version="1.33.0"/></Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
  </Assets>
</PackageManifest>
"@ | Set-Content -LiteralPath "$stage\extension.vsixmanifest" -Encoding UTF8
  $zip = Join-Path $env:TEMP "$name-$version.zip"
  # -LiteralPath: Compress-Archive would treat the brackets as wildcards otherwise.
  Compress-Archive -LiteralPath "$stage\[Content_Types].xml", "$stage\extension.vsixmanifest", "$stage\extension" -DestinationPath $zip -Force
  Remove-Item $stage -Recurse -Force
  $Vsix = Join-Path "$root\dist" "$name-$version.vsix"
  Move-Item $zip $Vsix -Force
}
Write-Host "vsix: $Vsix"

$code = $null
foreach ($candidate in @(
  (Get-Command code.cmd -ErrorAction SilentlyContinue)?.Source,
  (Join-Path $env:LOCALAPPDATA "Programs\Microsoft VS Code\bin\code.cmd"),
  (Join-Path $env:ProgramFiles "Microsoft VS Code\bin\code.cmd")
)) { if ($candidate -and (Test-Path $candidate)) { $code = $candidate; break } }
if (-not $code) { throw "code.cmd not found. Install VS Code: winget install Microsoft.VisualStudioCode" }
& $code --install-extension $Vsix --force

if ($EnginePath -ne "") {
  if (-not (Test-Path $EnginePath)) { throw "engine not found: $EnginePath" }
  $engineDir = Split-Path -Parent $EnginePath
  Write-Host "Apply to VS Code settings (Ctrl+Shift+P -> Preferences: Open User Settings JSON):"
  Write-Host ('{ "emme.enginePath": "' + $EnginePath.Replace('\', '\\') + '" }')
  Write-Host "Or put $engineDir on PATH so the default emme-engine-lsp resolves."
}
Write-Host "done. Reload the window (Developer: Reload Window)."
