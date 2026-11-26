#!/usr/bin/env bash
# Package the bridge as a .vsix without vsce/npm: a vsix is a zip with two manifest parts.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f dist/extension.js ] || bun run build
version=$(sed -n 's/.*"version": "\([^"]*\)".*/\1/p' package.json | head -1)
name=$(sed -n 's/.*"name": "\([^"]*\)".*/\1/p' package.json | head -1)
publisher="${EMME_VSIX_PUBLISHER:-makoto}"
out="$(pwd)/dist/${name}-${version}.vsix"
stage="$(mktemp -d "${TMPDIR:-/tmp}/emme-vsix-XXXXXX")"
trap 'rm -rf "$stage"' EXIT
mkdir -p "$stage/extension/dist" "$stage/extension/syntaxes"
cp package.json language-configuration.json README.md "$stage/extension/"
cp dist/extension.js "$stage/extension/dist/"
cp syntaxes/emme.tmLanguage.json "$stage/extension/syntaxes/"
cat > "$stage/[Content_Types].xml" <<'XML'
<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="json" ContentType="application/json"/>
  <Default Extension="js" ContentType="application/javascript"/>
  <Default Extension="md" ContentType="text/markdown"/>
  <Default Extension="xml" ContentType="text/xml"/>
  <Default Extension="ps1" ContentType="text/plain"/>
</Types>
XML
cat > "$stage/extension.vsixmanifest" <<XML
<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011" xmlns:d="http://schemas.microsoft.com/developer/vsx-schema-design/2011">
  <Metadata>
    <Identity Language="en-US" Id="${name}" Version="${version}" Publisher="${publisher}"/>
    <DisplayName>Emme Language Support</DisplayName>
    <Description xml:space="preserve">VS Code bridge for the Rust Emme language service.</Description>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.90.0"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionDependencies" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionPack" Value=""/>
      <Property Id="Microsoft.VisualStudio.Code.LocalizedLanguages" Value=""/>
    </Properties>
    <Categories>Programming Languages</Categories>
    <GalleryFlags>Public</GalleryFlags>
  </Metadata>
  <Installation InstallationFolder="Extension">
    <InstallerManifest Version="1.33.0"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Content.Details" Path="extension/README.md" Addressable="true"/>
  </Assets>
</PackageManifest>
XML
rm -f "$out"
(cd "$stage" && zip -qr "$out" "[Content_Types].xml" extension.vsixmanifest extension)
echo "vsix: $out"
