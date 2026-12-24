# Instala lo que necesita la radio en Windows 10 u 11. Todo es gratuito.
$raiz = Split-Path -Parent $PSScriptRoot

function Actualizar-Path {
    $env:Path = @(
        "$raiz\programas", # el paquete completo ya trae Node.js aquí
        [Environment]::GetEnvironmentVariable('Path', 'Machine'),
        [Environment]::GetEnvironmentVariable('Path', 'User'),
        "$env:ProgramFiles\nodejs"
    ) -join ';'
}
function Tiene-Node { [bool](Get-Command node -ErrorAction SilentlyContinue) }
function Tiene-Ffmpeg {
    if (Get-Command ffmpeg -ErrorAction SilentlyContinue) { return $true }
    $lugares = @("$raiz\ffmpeg", "$env:LOCALAPPDATA\Microsoft\WinGet\Packages") | Where-Object { Test-Path $_ }
    if (-not $lugares) { return $false }
    [bool](Get-ChildItem -Path $lugares -Filter ffmpeg.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1)
}
function Preguntar($texto) { (Read-Host "$texto (S/N)") -match '^\s*[sSyY]' }

Write-Host ''
Write-Host 'Preparando la radio...'
Actualizar-Path
$winget = [bool](Get-Command winget -ErrorAction SilentlyContinue)

if (Tiene-Node) { Write-Host 'Node.js: ya está instalado.' }
elseif ($winget) {
    Write-Host 'Instalando Node.js. Si Windows pide permiso, pulsa Sí.'
    winget install --id OpenJS.NodeJS.LTS -e --source winget --accept-source-agreements --accept-package-agreements
}
if (Tiene-Ffmpeg) { Write-Host 'ffmpeg: ya está instalado.' }
elseif ($winget) {
    Write-Host 'Instalando ffmpeg...'
    winget install --id Gyan.FFmpeg -e --source winget --accept-source-agreements --accept-package-agreements
}
Actualizar-Path

$falta = $false
if (-not (Tiene-Node)) {
    $falta = $true
    Write-Host ''
    Write-Host 'Falta Node.js. Abro su página: descarga la versión LTS e instálala.' -ForegroundColor Yellow
    Start-Process 'https://nodejs.org/es/download'
}
if (-not (Tiene-Ffmpeg)) {
    $falta = $true
    Write-Host ''
    Write-Host 'Falta ffmpeg. Abro su página: descarga "ffmpeg-release-essentials.zip" y descomprímelo en:' -ForegroundColor Yellow
    Write-Host "  $raiz\ffmpeg"
    Start-Process 'https://www.gyan.dev/ffmpeg/builds/'
}
if ($falta) {
    Write-Host ''
    Write-Host 'Cuando termines, abre otra vez "Instalar en Windows.bat".'
    exit 1
}

Write-Host ''
if (Preguntar '¿Quieres que la radio se encienda sola al iniciar sesión en Windows?') {
    $acceso = Join-Path ([Environment]::GetFolderPath('Startup')) 'Radio.lnk'
    $a = (New-Object -ComObject WScript.Shell).CreateShortcut($acceso)
    $a.TargetPath = Join-Path $raiz 'Encender radio.bat'
    $a.Arguments = 'inicio'
    $a.WorkingDirectory = $raiz
    $a.WindowStyle = 7
    $a.Save()
    Write-Host 'Hecho. Si mueves la carpeta de la radio, vuelve a abrir este instalador.'
}
if (Preguntar '¿Quieres que este PC no se suspenda mientras esté enchufado?') {
    powercfg /change standby-timeout-ac 0
    powercfg /change hibernate-timeout-ac 0
    if ($LASTEXITCODE -eq 0) { Write-Host 'Hecho. La pantalla sí se puede apagar.' }
    else { Write-Host 'No se pudo cambiar. Hazlo en Configuración > Sistema > Inicio/apagado y suspensión.' -ForegroundColor Yellow }
}
Write-Host ''
Write-Host 'Todo listo. Haz doble clic en "Encender radio.bat".' -ForegroundColor Green
