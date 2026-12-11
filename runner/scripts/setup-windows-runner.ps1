<#
.SYNOPSIS
  在 Windows 上部署 fio Agent Fleet runner：下载、校验、enroll、放行 9100，
  默认用 NSSM 安装为 Windows 服务；-Foreground 可前台运行用于排障。

.DESCRIPTION
  默认从 253 网关下载 windows/amd64 二进制，并按 manifest.json 校验 SHA256。
  配置写入 $HOME\fleet\runner.json，工作目录 $HOME\fleet\work，日志 $HOME\fleet\logs。

  首次运行需要一次性 enroll token（-EnrollToken 参数或交互输入）。脚本会先调用
  /inf/fleet/runner/enroll 换取 runner.token，再安装服务，因此一次性 token 不会
  写进服务配置或 runner.json。

  默认服务账号是当前用户（如 COMPUTER\yebai），这样才能看到该用户的
  %USERPROFILE%\.claude / .codex 等 CLI 配置；安装时会提示输入该账号的 Windows
  密码。若希望用 LocalSystem，加 -UseLocalSystem（不推荐，可能读不到用户凭据）。

  Windows 登录用 PIN 也没关系：PIN 不是账号密码。NSSM 以用户身份运行需要该账号的
  真实密码（本地账号可先执行 net user <用户名> * 设置一个，开机仍用 PIN；
  Microsoft 账号则用其在线密码）。NSSM 2.24 不支持 MicrosoftAccount\邮箱 形式，
  服务账号仍写 计算机名\用户名（如 YEBAI\yebai）。不想提供密码时，用 -Task 改为
  「登录时启动」的计划任务：不需要密码，用户登录后在用户会话里运行。

  以管理员身份运行；否则无法安装服务/计划任务。只想前台跑、看日志时用 -Foreground。

.EXAMPLE
  # 默认：管理员 PowerShell，安装/更新 NSSM 服务并启动
  .\setup-windows-runner.ps1

.EXAMPLE
  # PIN 登录、不想输入密码：安装为计划任务（用户登录时启动）
  .\setup-windows-runner.ps1 -Task

.EXAMPLE
  # 前台运行，不安装服务（首次排障）
  .\setup-windows-runner.ps1 -Foreground

.EXAMPLE
  # 带一次性 token 直接执行
  .\setup-windows-runner.ps1 -EnrollToken 'fio_enroll_v1_...'
#>
[CmdletBinding()]
param(
  [string]$RunnerId = 'runner-164',
  [string]$Site = 'site-164',
  [string]$Name = 'Windows 164',
  [string]$ControlUrl = 'http://192.168.0.253:6690',
  [string]$DownloadBase = 'http://192.168.0.253:8080/downloads/runner',
  [string]$NssmUrl = 'http://192.168.0.253:8080/downloads/nssm-2.24.zip',
  [string]$AdvertiseEndpoint = '192.168.0.164:9100',
  [int]$Capacity = 2,
  [string]$EnrollToken = '',
  [string]$ServiceName = 'fleet-runner',
  [string]$ServiceUser = '',
  [switch]$UseLocalSystem,
  [switch]$Task,
  [switch]$Foreground
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

function Write-Step([string]$Text) {
  Write-Host ""
  Write-Host "==> $Text" -ForegroundColor Cyan
}

function Invoke-HttpText {
  param([string]$Uri)
  if ($PSVersionTable.PSVersion.Major -lt 6) {
    return (Invoke-WebRequest -UseBasicParsing -Uri $Uri -TimeoutSec 10).Content
  }
  return (Invoke-WebRequest -Uri $Uri -TimeoutSec 10).Content
}

function Save-HttpFile {
  param([string]$Uri, [string]$Path)
  if ($PSVersionTable.PSVersion.Major -lt 6) {
    Invoke-WebRequest -UseBasicParsing -Uri $Uri -OutFile $Path -TimeoutSec 180
  } else {
    Invoke-WebRequest -Uri $Uri -OutFile $Path -TimeoutSec 180
  }
}

# 停掉 9100 上残留的 runner 子进程（计划任务 / 前台切换时可能出现）
function Stop-StaleRunnerOn9100 {
  $l = Get-NetTCPConnection -LocalPort 9100 -State Listen -ErrorAction SilentlyContinue
  if (-not $l) { return }
  $procId = ($l | Select-Object -First 1).OwningProcess
  $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
  if ($p -and $p.ProcessName -like 'agentgateway-runner*') {
    Write-Warning "结束残留的 runner 进程 PID $procId"
    Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
  }
}

$Dir = Join-Path $HOME 'fleet'
$WorkDir = Join-Path $Dir 'work'
$LogDir = Join-Path $Dir 'logs'
$Exe = Join-Path $Dir 'agentgateway-runner-windows-amd64.exe'
$Cfg = Join-Path $Dir 'runner.json'
$TokenFile = Join-Path $Dir 'runner.token'
$OutLog = Join-Path $LogDir 'runner.out.log'
$ErrLog = Join-Path $LogDir 'runner.err.log'
$controlHost = ([uri]$ControlUrl).Host

$homeLeaf = Split-Path $HOME -Leaf
if ($homeLeaf -eq 'Administrator' -or $homeLeaf -eq 'systemprofile') {
  throw "请在 yebai 账号下运行（当前 HOME=$HOME），否则工作目录会跑到别的用户目录。"
}

if ([string]::IsNullOrWhiteSpace($ServiceUser)) {
  if ($UseLocalSystem) {
    $ServiceUser = 'LocalSystem'
  } else {
    # NSSM 2.24 无法解析 MicrosoftAccount\邮箱；统一用本地账号形式。
    # 微软账号登录的机器，这个本地账号的密码就是微软账号在线密码。
    $ServiceUser = "$env:COMPUTERNAME\$homeLeaf"
  }
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$isAdmin = (New-Object Security.Principal.WindowsPrincipal($identity)).IsInRole(
  [Security.Principal.WindowsBuiltInRole]::Administrator
)

$mode = if ($Foreground) { '前台' } elseif ($Task) { '计划任务（登录时启动，免密码）' } else { 'NSSM 服务' }
Write-Host "fio Agent Fleet runner 部署"
Write-Host "  runnerId : $RunnerId"
Write-Host "  site     : $Site"
Write-Host "  控制面   : $ControlUrl"
Write-Host "  目录     : $Dir"
Write-Host "  服务名   : $ServiceName"
Write-Host "  服务账号 : $ServiceUser"
Write-Host "  管理员   : $isAdmin"
Write-Host "  模式     : $mode"

if ($Task -and $UseLocalSystem) {
  throw '-Task 与 -UseLocalSystem 不能同时使用。'
}

if (-not $Foreground -and -not $isAdmin) {
  throw "安装 Windows 服务/计划任务需要管理员权限。请用 '以管理员身份运行' 打开 PowerShell，或加 -Foreground 只做前台运行。"
}

# ---------- 1. 目录 + 连通性 ----------
Write-Step "1/5 创建目录并检查控制面连通性"
New-Item -ItemType Directory -Force -Path $Dir, $WorkDir, $LogDir | Out-Null
try {
  $health = Invoke-HttpText "$ControlUrl/health"
} catch {
  throw "无法访问 $ControlUrl/health：$($_.Exception.Message)。请确认 164 能访问 253 的 6690。"
}
if ($health -notmatch 'ok') {
  throw "控制面健康检查返回异常：$health"
}
Write-Host "控制面 /health 正常"

# ---------- 2. 下载并校验二进制 ----------
Write-Step "2/5 下载并校验 runner 二进制"
$manifest = Invoke-HttpText "$DownloadBase/manifest.json" | ConvertFrom-Json
$entry = @($manifest.platforms | Where-Object { $_.os -eq 'windows' -and $_.arch -eq 'amd64' })[0]
if (-not $entry) {
  throw "manifest.json 中没有 windows/amd64 产物"
}
$expected = $entry.sha256.ToLower()
Write-Host "版本 $($manifest.version) / 文件 $($entry.file) / 期望 SHA256 $expected"

$needDownload = $true
if (Test-Path $Exe) {
  $actual = (Get-FileHash $Exe -Algorithm SHA256).Hash.ToLower()
  if ($actual -eq $expected) {
    Write-Host "已存在且校验通过，跳过下载"
    $needDownload = $false
  } else {
    Write-Host "现有文件校验不匹配，重新下载"
  }
}

if ($needDownload) {
  $tmp = "$Exe.download"
  Remove-Item -Force $tmp -ErrorAction SilentlyContinue
  Save-HttpFile "$DownloadBase/$($entry.file)" $tmp
  $actual = (Get-FileHash $tmp -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $expected) {
    Remove-Item -Force $tmp -ErrorAction SilentlyContinue
    throw "SHA256 不匹配：期望 $expected，实际 $actual"
  }
  Move-Item -Force $tmp $Exe
  Write-Host "下载并校验通过"
}
Unblock-File $Exe -ErrorAction SilentlyContinue

# ---------- 3. 一次性 enroll + runner.json ----------
Write-Step "3/5 enroll 并生成 runner.json"
$enrolled = Test-Path $TokenFile
if (-not $enrolled) {
  if ([string]::IsNullOrWhiteSpace($EnrollToken)) {
    $EnrollToken = (Read-Host '粘贴一次性 enroll token').Trim()
  }
  if ([string]::IsNullOrWhiteSpace($EnrollToken)) {
    throw "缺少 enroll token（参数 -EnrollToken 或交互输入）"
  }

  $body = @{
    enrollToken     = $EnrollToken
    runnerId        = $RunnerId
    site            = $Site
    protocolVersion = 2
    capacity        = $Capacity
  } | ConvertTo-Json -Compress
  try {
    $resp = Invoke-RestMethod -Method Post -Uri "$ControlUrl/inf/fleet/runner/enroll" `
      -ContentType 'application/json' -Body $body
  } catch {
    throw "enroll 请求失败：$($_.Exception.Message)"
  }
  if ($null -eq $resp -or $resp.code -ne 200 -or [string]::IsNullOrWhiteSpace($resp.data.runnerToken)) {
    throw "enroll 失败：$($resp.message)"
  }
  [IO.File]::WriteAllText($TokenFile, $resp.data.runnerToken + "`n", [Text.UTF8Encoding]::new($false))
  Write-Host "enroll 成功，runner.token 已写入（一次性 token 不落盘）"
} else {
  Write-Host "已存在 runner.token，跳过 enroll"
}

# 一次性 enroll token 已在上一步换成 runner.token，配置里不再出现 enrollToken。
$control = [ordered]@{
  url             = $ControlUrl
  tokenFile       = $TokenFile
  intervalSeconds = 15
  protocolVersion = 2
}

$config = [ordered]@{
  runnerId               = $RunnerId
  name                   = $Name
  site                   = $Site
  listenAddr             = '0.0.0.0:9100'
  advertiseEndpoint      = $AdvertiseEndpoint
  control                = $control
  workspaceRoots         = @($WorkDir)
  maxConcurrentTasks     = $Capacity
  taskWorkDir            = $WorkDir
  taskTimeoutSeconds     = 3600
  workspaceRetentionDays = 0
  adapters               = @()
  envStripPrefixes       = @('ANTHROPIC_', 'RUNNER_')
}

if (Test-Path $Cfg) {
  $bak = "$Cfg.bak.$(Get-Date -Format yyyyMMddHHmmss)"
  Copy-Item $Cfg $bak
  Write-Host "已备份旧配置：$bak"
}
$json = $config | ConvertTo-Json -Depth 10
[IO.File]::WriteAllText($Cfg, $json, [Text.UTF8Encoding]::new($false))
Write-Host "已写入：$Cfg"

# ---------- 4. 放行 253 -> 164:9100 ----------
Write-Step "4/5 入站防火墙规则（$controlHost -> 164:9100）"
$ruleName = "fleet-runner-9100-from-$controlHost"
if ($isAdmin) {
  if (Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue) {
    Write-Host "规则已存在：$ruleName"
  } else {
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Protocol TCP `
      -LocalPort 9100 -RemoteAddress $controlHost -Action Allow -Profile Any | Out-Null
    Write-Host "已添加规则：$ruleName"
  }
} else {
  Write-Warning "当前不是管理员，跳过防火墙规则。请另开管理员 PowerShell 执行："
  Write-Host "New-NetFirewallRule -DisplayName `"$ruleName`" -Direction Inbound -Protocol TCP -LocalPort 9100 -RemoteAddress $controlHost -Action Allow -Profile Any"
}

# ---------- 5. 前台启动 / 计划任务 / NSSM 服务 ----------
$startMode = if ($Foreground) { '前台启动' } elseif ($Task) { '安装/更新计划任务' } else { '安装/更新 NSSM 服务' }
Write-Step "5/5 $startMode"
Write-Host "配置：$Cfg"
Write-Host "工作目录：$WorkDir"

if ($Foreground) {
  Write-Host "前台启动（Ctrl+C 停止）；退出后按 Enter 关闭窗口"
  Write-Host ""
  & $Exe -config $Cfg
  Write-Host ""
  Write-Host "runner 已退出。按 Enter 关闭窗口..."
  [void](Read-Host)
  return
}

# --- 计划任务：不需要账号密码，用户登录时在用户会话里启动 ---
if ($Task) {
  $staleSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if ($staleSvc) {
    Write-Warning "检测到同名服务 $ServiceName（可能是上次 NSSM 中断留下的），停止并删除后改用计划任务。"
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
    & sc.exe delete $ServiceName | Out-Null
    if ($LASTEXITCODE -ne 0) {
      throw "删除旧服务 $ServiceName 失败，请手动执行：sc.exe delete $ServiceName"
    }
  }

  & cmd.exe /c "schtasks.exe /End /TN `"$ServiceName`" >nul 2>&1" | Out-Null
  Start-Sleep -Milliseconds 800
  Stop-StaleRunnerOn9100

  $listener = Get-NetTCPConnection -LocalPort 9100 -State Listen -ErrorAction SilentlyContinue
  if ($listener) {
    $pid9100 = ($listener | Select-Object -First 1).OwningProcess
    $procName = (Get-Process -Id $pid9100 -ErrorAction SilentlyContinue).ProcessName
    throw "9100 已被占用（PID $pid9100 $procName）。请先停止占用进程（旧前台 runner 按 Ctrl+C）再重试。"
  }

  $wrapper = Join-Path $Dir 'run-runner.ps1'
  $wrapperContent = @"
`$ErrorActionPreference = 'Continue'
& '$Exe' -config '$Cfg' 1>> '$OutLog' 2>> '$ErrLog'
"@
  [IO.File]::WriteAllText($wrapper, $wrapperContent, [Text.Encoding]::ASCII)
  Write-Host "已写入启动包装脚本：$wrapper"

  $taskUser = "$env:COMPUTERNAME\$homeLeaf"
  $action = New-ScheduledTaskAction -Execute 'powershell.exe' `
    -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$wrapper`"" `
    -WorkingDirectory $Dir
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $taskUser
  $principal = New-ScheduledTaskPrincipal -UserId $taskUser -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
    -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
    -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

  Register-ScheduledTask -TaskName $ServiceName -Action $action -Trigger $trigger `
    -Principal $principal -Settings $settings -Force | Out-Null
  Write-Host "已注册计划任务：$ServiceName（$taskUser 登录时启动，不需要密码）"

  & cmd.exe /c "schtasks.exe /Run /TN `"$ServiceName`" >nul 2>&1" | Out-Null
  Start-Sleep -Seconds 3

  $listener = Get-NetTCPConnection -LocalPort 9100 -State Listen -ErrorAction SilentlyContinue
  if (-not $listener) {
    Write-Warning "9100 尚未监听，最近日志："
    Get-Content $OutLog -Tail 30 -ErrorAction SilentlyContinue
    Get-Content $ErrLog -Tail 30 -ErrorAction SilentlyContinue
    throw "计划任务可能启动失败，请检查日志。"
  }
  Write-Host "9100 已监听，runner 已启动。"

  Write-Host ""
  Write-Host "最近日志（$OutLog）："
  Get-Content $OutLog -Tail 20 -ErrorAction SilentlyContinue
  Write-Host ""
  Write-Host "常用命令："
  Write-Host "  schtasks /Run /TN $ServiceName"
  Write-Host "  schtasks /End /TN $ServiceName"
  Write-Host "  schtasks /Delete /TN $ServiceName /F"
  Write-Host "  Get-Content `"$OutLog`" -Wait"
  Write-Host "注意：计划任务在用户登录后运行；注销/关机即停止。"
  return
}

# --- NSSM：优先用已安装的，否则从 253 下载 2.24 并校验 ---
function Resolve-Nssm {
  $cmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
  if ($cmd) {
    Write-Host "使用已安装的 NSSM：$($cmd.Source)"
    return $cmd.Source
  }
  $candidates = @(
    "$env:ProgramFiles\nssm\nssm.exe",
    "${env:ProgramFiles(x86)}\nssm\nssm.exe",
    'C:\tools\nssm\nssm.exe',
    'C:\nssm\nssm.exe',
    (Join-Path $Dir 'nssm\nssm.exe')
  )
  foreach ($p in $candidates) {
    if (Test-Path $p) {
      Write-Host "使用现有 NSSM：$p"
      return $p
    }
  }

  $zip = Join-Path $Dir 'nssm-2.24.zip'
  $expectedZip = '727d1e42275c605e0f04aba98095c38a8e1e46def453cdffce42869428aa6743'
  if (-not (Test-Path $zip)) {
    Write-Host "下载 NSSM：$NssmUrl"
    Save-HttpFile $NssmUrl $zip
  }
  $actualZip = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLower()
  if ($actualZip -ne $expectedZip) {
    Remove-Item -Force $zip -ErrorAction SilentlyContinue
    throw "NSSM 压缩包 SHA256 不匹配：期望 $expectedZip，实际 $actualZip"
  }

  $extract = Join-Path $Dir 'nssm-extract'
  if (Test-Path $extract) { Remove-Item -Recurse -Force $extract }
  New-Item -ItemType Directory -Force -Path $extract | Out-Null
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($zip, $extract)

  $archDir = if ([Environment]::Is64BitOperatingSystem) { 'win64' } else { 'win32' }
  $src = Get-ChildItem -Path $extract -Recurse -Filter 'nssm.exe' |
    Where-Object { $_.DirectoryName -match $archDir } |
    Select-Object -First 1
  if (-not $src) { throw "NSSM 压缩包中找不到 $archDir\nssm.exe" }

  $nssmDir = Join-Path $Dir 'nssm'
  New-Item -ItemType Directory -Force -Path $nssmDir | Out-Null
  $dst = Join-Path $nssmDir 'nssm.exe'
  Copy-Item $src.FullName $dst -Force
  Unblock-File $dst -ErrorAction SilentlyContinue
  Write-Host "已解压 NSSM：$dst"
  return $dst
}

$script:Nssm = Resolve-Nssm
function Invoke-Nssm {
  param([Parameter(ValueFromRemainingArguments = $true)][string[]]$NssmArgs)
  & $script:Nssm @NssmArgs | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "nssm $($NssmArgs[0]) 失败（exit $LASTEXITCODE）"
  }
}

$appArgs = "-config `"$Cfg`""
$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existing) {
  Write-Host "服务已存在，停止后更新配置"
  Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 800
}

if ($existing) {
  Invoke-Nssm set $ServiceName Application $Exe
  Invoke-Nssm set $ServiceName AppParameters $appArgs
} else {
  Write-Host "创建服务 $ServiceName"
  Invoke-Nssm install $ServiceName $Exe $appArgs
}

Invoke-Nssm set $ServiceName DisplayName "fio Agent Fleet Runner ($RunnerId)"
Invoke-Nssm set $ServiceName Description "fio Agent Fleet runner $RunnerId / site $Site"
Invoke-Nssm set $ServiceName Start SERVICE_AUTO_START
Invoke-Nssm set $ServiceName AppDirectory $Dir
Invoke-Nssm set $ServiceName AppStdout $OutLog
Invoke-Nssm set $ServiceName AppStderr $ErrLog
Invoke-Nssm set $ServiceName AppRotateFiles 1
Invoke-Nssm set $ServiceName AppRotateOnline 1
Invoke-Nssm set $ServiceName AppRotateBytes 10485760
Invoke-Nssm set $ServiceName AppStopMethodConsole 15000
Invoke-Nssm set $ServiceName AppNoConsole 1

$machinePath = [Environment]::GetEnvironmentVariable('PATH', 'Machine')
$userPath = [Environment]::GetEnvironmentVariable('PATH', 'User')
$serviceEnv = @(
  "USERPROFILE=$HOME",
  "HOME=$HOME",
  "HOMEDRIVE=$($HOME.Substring(0,2))",
  "HOMEPATH=$($HOME.Substring(2))",
  "APPDATA=$env:APPDATA",
  "LOCALAPPDATA=$env:LOCALAPPDATA",
  "PATH=$machinePath;$userPath"
)
Invoke-Nssm set $ServiceName AppEnvironmentExtra @serviceEnv

$isSystemAccount = $ServiceUser -match '(?i)^(LocalSystem|NT AUTHORITY\\LocalSystem|NT AUTHORITY\\NetworkService|NetworkService|NT AUTHORITY\\LocalService|LocalService)$'
if ($isSystemAccount) {
  Invoke-Nssm set $ServiceName ObjectName $ServiceUser
  Write-Warning "服务将以内置账号 $ServiceUser 运行；CLI 存放在用户目录/凭据管理器时可能读不到。"
} else {
  Write-Host "服务需要以 $ServiceUser 身份运行，才能看到该用户的 .claude/.codex 配置。"
  $sec = Read-Host "输入 $ServiceUser 的 Windows 密码" -AsSecureString
  $plain = [Net.NetworkCredential]::new('', $sec).Password
  if ([string]::IsNullOrEmpty($plain)) { throw '未输入密码' }
  Invoke-Nssm set $ServiceName ObjectName $ServiceUser $plain
  $plain = $null
}

# 服务配置完成后再停掉计划任务/前台 runner，尽量缩短离线时间
& cmd.exe /c "schtasks.exe /Query /TN `"$ServiceName`" >nul 2>&1" | Out-Null
if ($LASTEXITCODE -eq 0) {
  Write-Warning "检测到同名计划任务 $ServiceName，停止并删除后启用 NSSM 服务。"
  & cmd.exe /c "schtasks.exe /End /TN `"$ServiceName`" >nul 2>&1" | Out-Null
  Start-Sleep -Milliseconds 800
  & cmd.exe /c "schtasks.exe /Delete /TN `"$ServiceName`" /F >nul 2>&1" | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw "删除旧计划任务 $ServiceName 失败，请手动执行：schtasks /Delete /TN $ServiceName /F"
  }
}
Stop-StaleRunnerOn9100

$listener = Get-NetTCPConnection -LocalPort 9100 -State Listen -ErrorAction SilentlyContinue
if ($listener) {
  $pid9100 = ($listener | Select-Object -First 1).OwningProcess
  $procName = (Get-Process -Id $pid9100 -ErrorAction SilentlyContinue).ProcessName
  throw "9100 已被占用（PID $pid9100 $procName）。请先停止占用进程（旧前台 runner 按 Ctrl+C）再重试。"
}

$startHint = if (-not $isSystemAccount) { "若日志显示账号登录失败，请确认输入的是微软账号在线密码（不是 PIN）；仍失败可改用 -Task 计划任务。" } else { '' }
try {
  Invoke-Nssm start $ServiceName
} catch {
  Write-Warning "$($_.Exception.Message)"
  Write-Warning "最近日志："
  Get-Content $OutLog -Tail 30 -ErrorAction SilentlyContinue
  Get-Content $ErrLog -Tail 30 -ErrorAction SilentlyContinue
  if ($startHint) { Write-Host $startHint }
  throw
}
Start-Sleep -Seconds 3
$svc = Get-Service -Name $ServiceName
Write-Host "服务 $ServiceName 状态：$($svc.Status)"
if ($svc.Status -ne 'Running') {
  Write-Warning "服务未运行，最近日志："
  Get-Content $OutLog -Tail 30 -ErrorAction SilentlyContinue
  Get-Content $ErrLog -Tail 30 -ErrorAction SilentlyContinue
  if ($startHint) { Write-Host $startHint }
  throw "服务启动失败，请查看 $OutLog / $ErrLog"
}

Write-Host ""
Write-Host "最近日志（$OutLog）："
Get-Content $OutLog -Tail 20 -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "完成。常用命令："
Write-Host "  & `"$script:Nssm`" restart $ServiceName"
Write-Host "  & `"$script:Nssm`" stop $ServiceName"
Write-Host "  Get-Content `"$OutLog`" -Wait"
Write-Host "  Get-Content `"$ErrLog`" -Wait"
