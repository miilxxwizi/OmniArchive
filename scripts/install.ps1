# Установка OmniArchive на Windows одной командой (PowerShell):
#   irm https://raw.githubusercontent.com/miilxxwizi/OmniArchive/main/scripts/install.ps1 | iex
# Скачивает установщик последнего выпуска с GitHub, сверяет его с SHA256SUMS.txt выпуска и ставит
# программу для текущего пользователя (права администратора не нужны).
& {
  $ErrorActionPreference = 'Stop'
  $repo = 'miilxxwizi/OmniArchive'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $headers = @{ 'User-Agent' = 'OmniArchive-installer'; 'Accept' = 'application/vnd.github+json' }

  $rel = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest" -Headers $headers
  $setup = $rel.assets | Where-Object { $_.name -like 'OmniArchive-Setup-*.exe' } | Select-Object -First 1
  if (-not $setup) { throw "в выпуске $($rel.tag_name) нет установщика" }
  $sums = $rel.assets | Where-Object { $_.name -eq 'SHA256SUMS.txt' } | Select-Object -First 1

  $dir = Join-Path $env:TEMP ('omniarchive-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $dir | Out-Null
  $file = Join-Path $dir $setup.name
  try {
    Write-Host "OmniArchive $($rel.tag_name) — $($setup.name) ($([math]::Round($setup.size / 1MB)) МБ)"
    try { Start-BitsTransfer -Source $setup.browser_download_url -Destination $file -DisplayName 'OmniArchive' }
    catch { $ProgressPreference = 'SilentlyContinue'; Invoke-WebRequest $setup.browser_download_url -OutFile $file -UseBasicParsing }

    if ($sums) {
      $text = (Invoke-WebRequest $sums.browser_download_url -UseBasicParsing -Headers $headers).Content
      if ($text -is [byte[]]) { $text = [Text.Encoding]::UTF8.GetString($text) }
      $line = $text -split "`n" | Where-Object { $_ -match ('\s\*?' + [regex]::Escape($setup.name) + '\s*$') } | Select-Object -First 1
      if (-not $line) { throw 'установщика нет в SHA256SUMS.txt' }
      $want = ($line.Trim() -split '\s+')[0].ToLower()
      $got = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
      if ($got -ne $want) { throw 'контрольная сумма не совпала — файл повреждён, попробуйте ещё раз' }
      Write-Host 'Контрольная сумма совпала'
    }

    Write-Host 'Устанавливаю…'
    Start-Process -FilePath $file -ArgumentList '/S' -Wait
  } finally {
    Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue
  }

  $home_ = Join-Path $env:LOCALAPPDATA 'OmniArchive'
  $exe = @('OmniArchive.exe', 'omniarchive.exe') | ForEach-Object { Join-Path $home_ $_ } | Where-Object { Test-Path $_ } | Select-Object -First 1
  if ($exe) { Start-Process $exe }
  Write-Host 'Готово: OmniArchive — в меню «Пуск» и на рабочем столе.'
}
