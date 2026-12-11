<#
.SYNOPSIS
  把 agentfleet runner 安装/更新为 Windows 服务（NSSM）。

.DESCRIPTION
  默认在脚本所在目录查找 agentgateway-runner-windows-*.exe、runner.json 和 nssm.exe。
  服务以指定用户账户运行（默认当前用户），脚本会提示输入该账户密码：
  runner 需要访问该用户的 %USERPROFILE%\.claude 等登录态，LocalSystem 下会找不到。

  首次运行 = 安装并启动；服务已存在时 = 停止 → 重配 → 启动（可用于升级/改配置）。

.EXAMPLE
  # 以管理员身份打开 PowerShell，进入 runner 目录
  .\install-windows-service.ps1

.EXAMPLE
  .\install-windows-service.ps1 -RunnerExe .\agentgateway-runner-windows-amd64.exe `
      -ConfigPath .\runner.json -DataDir C:\fleet -User .\zhangyebai

.EXAMPLE
  .\install-windows-service.ps1 -Uninstall
#>
[CmdletBinding()]
param(
  [string]$ServiceName = 'fleet-runner',
  [string]$RunnerExe = '',
  [string]$ConfigPath = '',
  [string]$DataDir = '',
  [string]$LogDir = '',
  [string]$NssmPath = '',
  [string]$User = '',
  [Security.SecureString]$Password,
  [switch]$SkipStart,
  [switch]$Uninstall,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$BaseDir = Split-Path -Parent $MyInvocation.MyCommand.Path

function Test-Admin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function ConvertTo-PlainText {
  param([Security.SecureString]$Secure)
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
  try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
}

if (-not $DryRun -and -not (Test-Admin)) {
  throw '请以管理员身份运行 PowerShell（右键“以管理员身份运行”）。'
}

# ---------- 定位 nssm.exe ----------
if (-not $NssmPath) {
  $localNssm = Join-Path $BaseDir 'nssm.exe'
  if (Test-Path $localNssm) {
    $NssmPath = $localNssm
  } else {
    $cmd = Get-Command nssm.exe -ErrorAction SilentlyContinue
    if ($cmd) { $NssmPath = $cmd.Path }
  }
}
if (-not $NssmPath -or -not (Test-Path $NssmPath)) {
  throw '未找到 nssm.exe：请从 https://nssm.cc/download 下载，放到脚本同目录，或用 -NssmPath 指定。'
}

function Invoke-Nssm {
  param([string[]]$NssmArgs)
  if ($DryRun) {
    Write-Host ("nssm " + ($NssmArgs -join ' '))
    return
  }
  & $NssmPath @NssmArgs
  if ($LASTEXITCODE -ne 0) {
    throw ("nssm {0} 失败，退出码 {1}" -f ($NssmArgs -join ' '), $LASTEXITCODE)
  }
}

$existing = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue

if ($Uninstall) {
  if (-not $existing) {
    Write-Host "服务 $ServiceName 不存在。"
    return
  }
  if ($existing.Status -ne 'Stopped') {
    Invoke-Nssm @('stop', $ServiceName)
  }
  Invoke-Nssm @('remove', $ServiceName, 'confirm')
  Write-Host "已卸载服务 $ServiceName。"
  return
}

# ---------- 定位 runner / 配置 / 数据目录 ----------
if (-not $RunnerExe) {
  $candidates = @(Get-ChildItem -Path $BaseDir -Filter 'agentgateway-runner-windows-*.exe' -File -ErrorAction SilentlyContinue)
  if ($candidates.Count -eq 1) {
    $RunnerExe = $candidates[0].FullName
  } elseif ($candidates.Count -gt 1) {
    throw '目录下有多个 agentgateway-runner-windows-*.exe，请用 -RunnerExe 指定。'
  } else {
    throw '未找到 agentgateway-runner-windows-*.exe，请用 -RunnerExe 指定。'
  }
}
$RunnerExe = (Resolve-Path $RunnerExe).Path

if (-not $ConfigPath) { $ConfigPath = Join-Path $BaseDir 'runner.json' }
if (-not (Test-Path $ConfigPath)) { throw "找不到配置文件 $ConfigPath" }
$ConfigPath = (Resolve-Path $ConfigPath).Path

if (-not $DataDir) { $DataDir = Split-Path -Parent $ConfigPath }
if (-not (Test-Path $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
$DataDir = (Resolve-Path $DataDir).Path

if (-not $LogDir) { $LogDir = Join-Path $DataDir 'logs' }
if (-not (Test-Path $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
$LogDir = (Resolve-Path $LogDir).Path

if (-not $User) { $User = '{0}\{1}' -f $env:USERDOMAIN, $env:USERNAME }
if (-not $DryRun -and -not $Password) {
  $Password = Read-Host -AsSecureString ("服务账户 {0} 的密码" -f $User)
}
if ($Password) { $plainPassword = ConvertTo-PlainText $Password } else { $plainPassword = '<password>' }

# ---------- 安装 / 停止已有服务 ----------
if (-not $existing) {
  Write-Host "安装服务 $ServiceName ..."
  Invoke-Nssm @('install', $ServiceName, $RunnerExe)
} elseif ($existing.Status -ne 'Stopped') {
  Write-Host "停止已有服务 $ServiceName ..."
  Invoke-Nssm @('stop', $ServiceName)
}

# ---------- 服务参数 ----------
$appParams = '-config "{0}"' -f $ConfigPath
Invoke-Nssm @('set', $ServiceName, 'Application', $RunnerExe)
Invoke-Nssm @('set', $ServiceName, 'AppParameters', $appParams)
Invoke-Nssm @('set', $ServiceName, 'AppDirectory', $DataDir)
Invoke-Nssm @('set', $ServiceName, 'DisplayName', "Fleet Runner ($ServiceName)")
Invoke-Nssm @('set', $ServiceName, 'Description', 'agentfleet A2A runner')
Invoke-Nssm @('set', $ServiceName, 'Start', 'SERVICE_AUTO_START')
# 保留控制台，NSSM 才能发送 Ctrl+C，让 runner 优雅退出（取消在途任务、刷 outbox）。
Invoke-Nssm @('set', $ServiceName, 'AppNoConsole', '0')
Invoke-Nssm @('set', $ServiceName, 'AppStdout', (Join-Path $LogDir 'runner.out.log'))
Invoke-Nssm @('set', $ServiceName, 'AppStderr', (Join-Path $LogDir 'runner.err.log'))
Invoke-Nssm @('set', $ServiceName, 'AppRotateFiles', '1')
Invoke-Nssm @('set', $ServiceName, 'AppRotateOnline', '1')
Invoke-Nssm @('set', $ServiceName, 'AppRotateSeconds', '86400')
Invoke-Nssm @('set', $ServiceName, 'AppRotateBytes', '10485760')
Invoke-Nssm @('set', $ServiceName, 'AppExit', 'Default', 'Restart')
Invoke-Nssm @('set', $ServiceName, 'AppRestartDelay', '5000')
Invoke-Nssm @('set', $ServiceName, 'AppThrottle', '5000')
# 停止时先发 Ctrl+C，最多等 20s，再走 NSSM 的强制终止。
Invoke-Nssm @('set', $ServiceName, 'AppStopMethodConsole', '20000')

if ($DryRun) {
  Write-Host "nssm set $ServiceName ObjectName $User <password>"
} else {
  Invoke-Nssm @('set', $ServiceName, 'ObjectName', $User, $plainPassword)
}

if (-not $SkipStart) {
  Write-Host "启动服务 $ServiceName ..."
  Invoke-Nssm @('start', $ServiceName)
}

if (-not $DryRun) {
  Get-Service -Name $ServiceName | Format-List Name, Status, StartType
}
Write-Host "完成。日志：$LogDir\runner.out.log / runner.err.log"
