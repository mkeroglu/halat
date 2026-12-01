# Halat Windows kurulumu (ASCII: PowerShell 5.1 ile uyumlu)
#   .\scripts\install-windows.ps1                       GitHub Release'ten indirir (gh gerekir)
#   .\scripts\install-windows.ps1 -Installer C:\x.exe   Indirilmis dosyayi kurar (offline)
param([string]$Installer)
$ErrorActionPreference = 'Stop'
$repo = 'mkeroglu/halat'

if (-not $Installer) {
    if (-not (Get-Command gh -ErrorAction SilentlyContinue)) {
        Write-Host "GitHub CLI (gh) bulunamadi. Tarayicida GitHub hesabinla su adresi ac,"
        Write-Host "Halat_*-setup.exe dosyasini indirip cift tikla:"
        Write-Host "  https://github.com/$repo/releases/latest"
        exit 1
    }
    $dir = Join-Path $env:TEMP ("halat-" + [guid]::NewGuid())
    New-Item -ItemType Directory -Path $dir | Out-Null
    gh release download --repo $repo --dir $dir --pattern '*_x64-setup.exe' --pattern 'SHA256SUMS'
    if ($LASTEXITCODE -ne 0) { throw "Indirme basarisiz. Once 'gh auth login' calistir." }
    $Installer = (Get-ChildItem $dir -Filter '*_x64-setup.exe' | Select-Object -First 1).FullName
    $name = Split-Path $Installer -Leaf
    $line = Get-Content (Join-Path $dir 'SHA256SUMS') | Where-Object { $_.EndsWith($name) }
    if (-not $line) { throw "SHA256SUMS icinde $name yok" }
    $expected = ($line -split '\s+')[0]
    $actual = (Get-FileHash $Installer -Algorithm SHA256).Hash
    if ($actual -ne $expected) { throw "SHA256 uyusmuyor. Dosya kurulmadi." }
    Write-Host "SHA256 dogrulandi."
}

Write-Host "Kuruluyor: $Installer"
$p = Start-Process -FilePath $Installer -ArgumentList '/S' -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "Kurulum basarisiz, cikis kodu: $($p.ExitCode)" }
Write-Host "Kurulum tamam. Baslat menusunden Halat'i ac."
