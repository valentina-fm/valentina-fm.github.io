# Da a la radio una dirección https fija y gratuita con Tailscale Funnel.
# Solo sale a internet el puerto 8000 (la página y la señal), nunca el panel.
function Buscar-Tailscale {
    $c = Get-Command tailscale -ErrorAction SilentlyContinue
    if ($c) { return $c.Source }
    $r = "$env:ProgramFiles\Tailscale\tailscale.exe"
    if (Test-Path $r) { return $r }
}
function Leer-Estado { try { (& $ts status --json 2>$null | Out-String) | ConvertFrom-Json } catch { $null } }

Write-Host ''
$ts = Buscar-Tailscale
$msi = Get-ChildItem -Path (Join-Path (Split-Path -Parent $PSScriptRoot) 'programas') -Filter 'tailscale-setup-*.msi' -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $ts -and $msi) {
    Write-Host 'Instalando Tailscale. Si Windows pide permiso, pulsa Sí.'
    Start-Process msiexec.exe -ArgumentList '/i', "`"$($msi.FullName)`"", '/passive', '/norestart' -Verb RunAs -Wait
    Start-Sleep -Seconds 5
    $ts = Buscar-Tailscale
}
if (-not $ts) {
    Write-Host 'Falta Tailscale. Instálalo desde https://tailscale.com/download' -ForegroundColor Yellow
    Write-Host 'y abre esto otra vez.' -ForegroundColor Yellow
    exit 1
}

$estado = Leer-Estado
if ($estado.BackendState -ne 'Running') {
    Write-Host 'Se abrirá el navegador: entra con tu cuenta y vuelve a esta ventana.'
    & $ts up --unattended --hostname=valentina-fm
} else {
    # Así la dirección lleva el nombre de la radio y no el del PC. Con --unattended sigue conectada sin iniciar sesión.
    & $ts set --hostname=valentina-fm --unattended
}
if ($LASTEXITCODE -ne 0) { Write-Host 'No se pudo iniciar sesión en Tailscale. Prueba otra vez.' -ForegroundColor Red; exit 1 }

Write-Host ''
Write-Host 'Conectando la radio. Si aparece un enlace, ábrelo, acepta y espera aquí.'
& $ts funnel --bg 8000
if ($LASTEXITCODE -ne 0) { Write-Host 'No se pudo conectar. Lee el mensaje de arriba y prueba otra vez.' -ForegroundColor Red; exit 1 }

Start-Sleep -Seconds 3
$estado = Leer-Estado
$nombre = "$($estado.Self.DNSName)".TrimEnd('.')
if (-not $nombre) { Write-Host 'La dirección aparece arriba, empieza por https://'; exit 0 }
$direccion = "https://$nombre"
try { Set-Clipboard $direccion } catch {}
Write-Host ''
Write-Host 'Esta es la dirección fija de tu radio, ya copiada:' -ForegroundColor Green
Write-Host "  $direccion" -ForegroundColor Green
Write-Host 'Puede tardar unos 10 minutos en abrir la primera vez.'
Write-Host 'Falta escribirla una sola vez en docs\config.js del repositorio de GitHub.'
Write-Host ''
Write-Host 'Para desconectarla algún día, escribe en una ventana de comandos: tailscale funnel reset'
