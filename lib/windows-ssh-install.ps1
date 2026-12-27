#Requires -Version 5.1
<#
.SYNOPSIS
  在这台 Windows 上一键启用 OpenSSH Server（SSH 入站）。

.DESCRIPTION
  不再走缓慢的 Windows 可选功能（Add-WindowsCapability），改为直接下载官方
  PowerShell/Win32-OpenSSH 发布包（OpenSSH-Win64.zip）安装：
  1. 没有管理员权限时先通过 UAC 提权，再重新执行本脚本。
  2. 探测出口国家：国内优先走 GitHub 代理镜像下载，海外优先直连 GitHub；
     用 GitHub API 给出的 SHA-256 digest 校验压缩包。
  3. 解压到 C:\Program Files\OpenSSH，运行官方 install-sshd.ps1 注册服务。
  4. 按默认模板写 sshd_config，生成主机密钥，把 sshd 设为自动启动并启动。
  5. 放行防火墙 TCP 22 入站。
  6. 写入登录公钥：当前账户是管理员时写
     C:\ProgramData\ssh\administrators_authorized_keys 并收紧 ACL，
     否则写 ~\.ssh\authorized_keys。
     不指定公钥参数时，默认授权本机 ~\.ssh\*.pub 里已有的公钥。

.PARAMETER PublicKeyPath
  要授权的公钥文件路径（一行一个公钥，通常来自发起连接的机器）。
  可传多个路径；传了就不再自动使用本机 ~\.ssh\*.pub。

.PARAMETER PublicKey
  直接以字符串传入公钥（格式同 ~\.ssh\id_rsa.pub 的内容）。

.PARAMETER LogPath
  把完整输出记录到这个文件（提权后由管理员进程写入）。

.EXAMPLE
  .\windows-ssh-install.ps1
  .\windows-ssh-install.ps1 -PublicKeyPath D:\keys\arch-laptop.pub
#>
[CmdletBinding()]
param(
  [string[]]$PublicKeyPath = @(),
  [string[]]$PublicKey = @(),
  [string]$LogPath,
  [string]$NodeExe = '',
  [string]$CacheDir = ''
)

$ErrorActionPreference = 'Stop'
$script:TranscriptStarted = $false
$waitTimeoutMs = 10 * 60 * 1000

function Test-IsAdmin {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $principal = New-Object Security.Principal.WindowsPrincipal($identity)
  return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function ConvertTo-QuotedArg {
  param([string]$Value)
  if ($Value.Length -gt 0 -and $Value -notmatch '[\s"]') { return $Value }
  $escaped = $Value -replace '(\\*)"', '$1$1\"'
  $escaped = $escaped -replace '(\\+)$', '$1$1'
  return '"' + $escaped + '"'
}

function Resolve-FullPath {
  param([string]$Path)
  return $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path)
}

function Write-Step {
  param([string]$Message)
  Write-Host ''
  Write-Host "==> $Message" -ForegroundColor Cyan
}

function Write-Ok {
  param([string]$Message)
  Write-Host "    [OK] $Message" -ForegroundColor Green
}

function Write-Note {
  param([string]$Message)
  Write-Host "    $Message"
}

# 参数里的相对路径先按调用者当前位置转成绝对路径，提权后工作目录可能变了。
$resolvedKeyPaths = @()
foreach ($p in $PublicKeyPath) {
  if ([string]::IsNullOrWhiteSpace($p)) { continue }
  $resolvedKeyPaths += ,(Resolve-FullPath $p)
}
if (-not [string]::IsNullOrWhiteSpace($LogPath)) {
  $LogPath = Resolve-FullPath $LogPath
}
if (-not [string]::IsNullOrWhiteSpace($CacheDir)) {
  $CacheDir = Resolve-FullPath $CacheDir
} else {
  $cacheRoot = if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) { $env:LOCALAPPDATA } else { $env:TEMP }
  $CacheDir = Join-Path $cacheRoot 'dsh-machine-context\openssh-cache'
}
$hasExplicitKeys = ($resolvedKeyPaths.Count -gt 0) -or (@($PublicKey | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }).Count -gt 0)

# ---------- 未提权：请求 UAC 后等待管理员子进程结束 ----------
if (-not (Test-IsAdmin)) {
  if ([string]::IsNullOrWhiteSpace($NodeExe)) {
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nodeCmd) { $NodeExe = $nodeCmd.Source }
  }
  Write-Host '需要管理员权限，正在弹出 UAC 提权窗口，请点「是」。'
  $hostExe = (Get-Process -Id $PID).Path
  $parts = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (ConvertTo-QuotedArg $PSCommandPath))
  foreach ($p in $resolvedKeyPaths) {
    $parts += '-PublicKeyPath'
    $parts += (ConvertTo-QuotedArg $p)
  }
  foreach ($k in @($PublicKey)) {
    if ([string]::IsNullOrWhiteSpace($k)) { continue }
    $parts += '-PublicKey'
    $parts += (ConvertTo-QuotedArg $k)
  }
  if (-not [string]::IsNullOrWhiteSpace($LogPath)) {
    $parts += '-LogPath'
    $parts += (ConvertTo-QuotedArg $LogPath)
  }
  if (-not [string]::IsNullOrWhiteSpace($NodeExe)) {
    $parts += '-NodeExe'
    $parts += (ConvertTo-QuotedArg $NodeExe)
  }
  if (-not [string]::IsNullOrWhiteSpace($CacheDir)) {
    $parts += '-CacheDir'
    $parts += (ConvertTo-QuotedArg $CacheDir)
  }
  $argLine = $parts -join ' '
  $child = $null
  try {
    $child = Start-Process -FilePath $hostExe -Verb RunAs -ArgumentList $argLine -PassThru
  } catch {
    Write-Host "提权失败或已取消：$($_.Exception.Message)" -ForegroundColor Red
    exit 1223
  }
  Write-Host "已以管理员身份启动（PID $($child.Id)），等待配置完成……"
  $null = $child.Handle
  $exited = $child.WaitForExit($waitTimeoutMs)
  if (-not $exited) {
    Write-Host '等待管理员进程超时；它可能还在运行，请查看管理员窗口或日志文件。' -ForegroundColor Red
    exit 124
  }
  exit $child.ExitCode
}

# ---------- 已提权：执行实际配置 ----------
if (-not [string]::IsNullOrWhiteSpace($LogPath)) {
  $logDir = Split-Path -Parent $LogPath
  if ($logDir -and -not (Test-Path -LiteralPath $logDir)) {
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
  }
  Start-Transcript -Path $LogPath -Force | Out-Null
  $script:TranscriptStarted = $true
}

$exitCode = 0
try {
  $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
  $account = $identity.Name
  Write-Host 'OpenSSH Server 一键配置'
  Write-Host "    管理员账户：$account"
  Write-Host "    计算机：$env:COMPUTERNAME"

  # 清理上一次卡住残留的本脚本进程（排除自己与祖先进程）。
  try {
    $procs = @(Get-CimInstance Win32_Process -Filter "Name='pwsh.exe' OR Name='powershell.exe'" -ErrorAction SilentlyContinue)
    $byId = @{}
    foreach ($p in $procs) { $byId[[int]$p.ProcessId] = $p }
    $excludeIds = [System.Collections.Generic.HashSet[int]]::new()
    [void]$excludeIds.Add([int]$PID)
    $cursor = $byId[[int]$PID]
    $guard = 0
    while ($null -ne $cursor -and $guard -lt 30) {
      $ppid = [int]$cursor.ParentProcessId
      if ($excludeIds.Contains($ppid)) { break }
      [void]$excludeIds.Add($ppid)
      $cursor = $byId[$ppid]
      $guard++
    }
    foreach ($p in $procs) {
      if ($excludeIds.Contains([int]$p.ProcessId)) { continue }
      $cmd = [string]$p.CommandLine
      if ($cmd -match '(enable-openssh-server|windows-ssh-install)\.ps1') {
        Write-Note "停止上次残留的脚本进程 PID $($p.ProcessId)"
        Stop-Process -Id ([int]$p.ProcessId) -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {
    Write-Note "清理残留进程时跳过：$($_.Exception.Message)"
  }

  $cacheDir = $CacheDir
  if (-not (Test-Path -LiteralPath $cacheDir)) {
    New-Item -ItemType Directory -Path $cacheDir -Force | Out-Null
  }

  if ([string]::IsNullOrWhiteSpace($NodeExe)) {
    $nodeCmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($nodeCmd) { $NodeExe = $nodeCmd.Source }
  }
  if (-not [string]::IsNullOrWhiteSpace($NodeExe) -and -not (Test-Path -LiteralPath $NodeExe)) {
    $NodeExe = ''
  }

  # ---------- 1. 查询发布信息、探测出口地区、下载并校验 ----------
  Write-Step '1/6 获取官方 Win32-OpenSSH 发布包（国内优先走 GitHub 镜像）'

  $arch = $env:PROCESSOR_ARCHITECTURE
  if ($arch -eq 'AMD64') { $assetName = 'OpenSSH-Win64.zip' }
  elseif ($arch -eq 'ARM64') { $assetName = 'OpenSSH-ARM64.zip' }
  else { throw "当前处理器架构 $arch 不在支持范围（仅支持 AMD64 / ARM64）。" }

  $fallbackTag = '10.4.0.0p1-Preview'
  $fallbackAssetName = 'OpenSSH-Win64.zip'
  $fallbackDigest = 'b67ff8becd203502190ec42ac7787c24c2cd3325ed7700485fe7a1c83d2a7957'

  $meta = $null
  $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
  if (-not [string]::IsNullOrWhiteSpace($NodeExe)) {
    $metaScript = Join-Path $cacheDir 'query-release.mjs'
    $metaCode = @'
const out = { country: '', tag: '', assets: [], errors: [] };
try {
  const r = await fetch('https://ipinfo.io/country', { signal: AbortSignal.timeout(5000), headers: { 'user-agent': 'curl/8.5.0' } });
  if (r.ok) out.country = (await r.text()).trim().toUpperCase();
} catch (e) { out.errors.push('ipinfo: ' + e.message); }
if (!out.country) {
  try {
    const r = await fetch('http://ip-api.com/json/?fields=countryCode', { signal: AbortSignal.timeout(5000) });
    if (r.ok) out.country = String((await r.json()).countryCode || '').toUpperCase();
  } catch (e) { out.errors.push('ip-api: ' + e.message); }
}
const api = 'https://api.github.com/repos/PowerShell/Win32-OpenSSH/releases/latest';
const urls = [
  api,
  'https://gh-proxy.com/' + api,
  'https://hk.gh-proxy.com/' + api,
];
for (const u of urls) {
  try {
    const r = await fetch(u, { signal: AbortSignal.timeout(9000), headers: { 'user-agent': 'dsh-openssh-setup', 'accept': 'application/vnd.github+json' } });
    if (!r.ok) { out.errors.push(new URL(u).host + ': HTTP ' + r.status); continue; }
    const j = await r.json();
    if (!j || !j.tag_name) { out.errors.push(new URL(u).host + ': unexpected body'); continue; }
    out.tag = j.tag_name;
    out.assets = (j.assets || []).map(a => ({ name: a.name, digest: a.digest || '', size: a.size || 0 }));
    out.source = new URL(u).host;
    break;
  } catch (e) { out.errors.push(new URL(u).host + ': ' + e.message); }
}
console.log(JSON.stringify(out));
'@
    [System.IO.File]::WriteAllText($metaScript, $metaCode, $utf8NoBom)
    try {
      $metaRaw = (& $NodeExe $metaScript 2>$null | Out-String).Trim()
      if ($metaRaw.StartsWith('{')) { $meta = $metaRaw | ConvertFrom-Json }
    } catch { $meta = $null }
  }
  if ($null -eq $meta -or [string]::IsNullOrWhiteSpace($meta.tag)) {
    Write-Note 'Node 查询发布信息失败，尝试 PowerShell 直连 GitHub API……'
    try {
      $rel = Invoke-RestMethod -Uri 'https://api.github.com/repos/PowerShell/Win32-OpenSSH/releases/latest' -Headers @{ 'User-Agent' = 'dsh-openssh-setup'; 'Accept' = 'application/vnd.github+json' } -TimeoutSec 12
      $meta = [pscustomobject]@{
        country = ''
        tag = [string]$rel.tag_name
        source = 'api.github.com'
        assets = @($rel.assets | ForEach-Object { [pscustomobject]@{ name = [string]$_.name; digest = [string]$_.digest; size = [int]$_.size } })
      }
    } catch {
      Write-Note "GitHub API 不可用：$($_.Exception.Message)"
    }
  }

  $country = ''
  if ($null -ne $meta -and $meta.country) { $country = [string]$meta.country }
  if ([string]::IsNullOrWhiteSpace($country)) {
    try {
      $geo = Invoke-RestMethod -Uri 'http://ip-api.com/json/?fields=countryCode' -TimeoutSec 6 -ErrorAction Stop
      $country = [string]$geo.countryCode
    } catch { $country = '' }
  }
  $viaMirror = ($country -eq 'CN')
  if ([string]::IsNullOrWhiteSpace($country)) { Write-Note '出口地区探测失败，默认按直连优先、镜像兜底。' }
  else { Write-Note "出口地区：$country（$(if ($viaMirror) { '国内：镜像优先' } else { '海外：直连优先' })）" }

  $tag = ''
  $expectedDigest = ''
  if ($null -ne $meta -and -not [string]::IsNullOrWhiteSpace($meta.tag)) {
    $tag = [string]$meta.tag
    $asset = @($meta.assets | Where-Object { $_.name -eq $assetName }) | Select-Object -First 1
    if ($null -eq $asset) { throw "发布 $tag 里找不到资产 $assetName。" }
    $expectedDigest = ([string]$asset.digest -replace '^sha256:', '').ToLowerInvariant()
    Write-Note "最新发布：$tag（来源 $($meta.source)），资产：$assetName $([math]::Round([double]$asset.size / 1MB, 2)) MB"
  } else {
    if ($assetName -ne $fallbackAssetName) { throw '无法获取 GitHub 发布信息，且该架构没有内置回退版本。' }
    $tag = $fallbackTag
    $expectedDigest = $fallbackDigest
    Write-Note "无法在线获取发布信息，使用脚本内置版本：$tag"
  }
  if ($expectedDigest -eq '' -and $tag -eq $fallbackTag -and $assetName -eq $fallbackAssetName) { $expectedDigest = $fallbackDigest }
  if ($expectedDigest -notmatch '^[0-9a-f]{64}$') { throw '发布资产缺少 SHA-256 digest，无法校验下载包，已中止。' }

  $zipPath = Join-Path $cacheDir $assetName
  $partPath = "$zipPath.part"
  $verified = $false
  if (Test-Path -LiteralPath $zipPath) {
    $cachedHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zipPath).Hash.ToLowerInvariant()
    if ($cachedHash -eq $expectedDigest) {
      $verified = $true
      Write-Ok "本地缓存已存在且 SHA-256 匹配：$zipPath"
    } else {
      Write-Note '本地缓存哈希与期望不一致，重新下载。'
      Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    }
  }

  if (-not $verified) {
    $directUrl = "https://github.com/PowerShell/Win32-OpenSSH/releases/download/$tag/$assetName"
    $mirrorPrefixes = @('https://hk.gh-proxy.com/', 'https://gh-proxy.com/')
    $candidates = @()
    if ($viaMirror) {
      foreach ($prefix in $mirrorPrefixes) { $candidates += ($prefix + $directUrl) }
      $candidates += $directUrl
    } else {
      $candidates += $directUrl
      foreach ($prefix in $mirrorPrefixes) { $candidates += ($prefix + $directUrl) }
    }

    $downloadScript = Join-Path $cacheDir 'download.mjs'
    $downloadCode = @'
import { writeFileSync } from 'node:fs';
const [url, out] = process.argv.slice(2);
try {
  const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000), headers: { 'user-agent': 'curl/8.5.0' } });
  if (!r.ok) { console.error(`HTTP ${r.status} ${r.statusText}`); process.exit(2); }
  const total = Number(r.headers.get('content-length') || 0);
  const chunks = [];
  let got = 0;
  let last = Date.now();
  for await (const chunk of r.body) {
    chunks.push(chunk);
    got += chunk.length;
    if (Date.now() - last > 2500) {
      console.error(`  ... ${(got / 1048576).toFixed(2)} MB` + (total > 0 ? ` / ${(total / 1048576).toFixed(2)} MB` : ''));
      last = Date.now();
    }
  }
  const buf = Buffer.concat(chunks);
  writeFileSync(out, buf);
  console.log(`收到 ${buf.length} 字节`);
} catch (e) {
  console.error(`下载失败：${e.message}`);
  process.exit(1);
}
'@
    if (-not [string]::IsNullOrWhiteSpace($NodeExe)) {
      [System.IO.File]::WriteAllText($downloadScript, $downloadCode, $utf8NoBom)
    }

    foreach ($url in $candidates) {
      if ($verified) { break }
      $hostName = ([Uri]$url).Host
      Write-Note "尝试下载：$hostName"
      Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue
      $ok = $false
      if (-not [string]::IsNullOrWhiteSpace($NodeExe)) {
        $outLines = & $NodeExe $downloadScript $url $partPath 2>&1 | ForEach-Object { "$_" }
        $downloadCodeExit = $LASTEXITCODE
        foreach ($line in @($outLines)) {
          if ($line.Trim().Length -gt 0) { Write-Note $line.Trim() }
        }
        if ($downloadCodeExit -eq 0 -and (Test-Path -LiteralPath $partPath)) { $ok = $true }
        else { Write-Note "该线路失败（退出码 $downloadCodeExit）。" }
      } else {
        $curlCmd = Get-Command curl.exe -ErrorAction SilentlyContinue
        if ($curlCmd) {
          & $curlCmd.Source -fL --connect-timeout 10 --max-time 120 --retry 1 -sS -o $partPath $url 2>&1 | ForEach-Object { $m = "$_".Trim(); if ($m) { Write-Note $m } }
          if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $partPath)) { $ok = $true } else { Write-Note "curl 下载失败（退出码 $LASTEXITCODE）。" }
        }
        if (-not $ok) {
          try {
            Invoke-WebRequest -Uri $url -OutFile $partPath -UseBasicParsing -TimeoutSec 120 -ErrorAction Stop
            if (Test-Path -LiteralPath $partPath) { $ok = $true }
          } catch { Write-Note "Invoke-WebRequest 失败：$($_.Exception.Message)" }
        }
      }
      if (-not $ok) { continue }
      $actualHash = (Get-FileHash -Algorithm SHA256 -LiteralPath $partPath).Hash.ToLowerInvariant()
      if ($actualHash -ne $expectedDigest) {
        Write-Note "SHA-256 校验失败（得到 $actualHash），丢弃并换下一条线路。"
        Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue
        continue
      }
      Move-Item -LiteralPath $partPath -Destination $zipPath -Force
      $verified = $true
      Write-Ok "已下载并通过 SHA-256 校验（$hostName）：$([math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 2)) MB"
    }
    if (-not $verified) {
      throw '所有下载线路都失败了（直连 GitHub 与镜像均不可用）。请检查网络、代理或稍后重试。'
    }
  }

  # 解压并确认里面确实是 OpenSSH 包
  $extractDir = Join-Path $cacheDir 'extracted'
  if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }
  Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force
  $sshdInZip = @(Get-ChildItem -LiteralPath $extractDir -Recurse -Filter 'sshd.exe' -File | Select-Object -First 1)
  if ($sshdInZip.Count -eq 0) { throw '压缩包解压后找不到 sshd.exe，安装包内容异常。' }
  $packageDir = Split-Path -Parent $sshdInZip[0].FullName
  $installSrcFiles = @(Get-ChildItem -LiteralPath $packageDir -File)
  $sshdSrc = $sshdInZip[0].FullName
  $sig = Get-AuthenticodeSignature -LiteralPath $sshdSrc
  if ($sig.Status -ne 'Valid') {
    throw "解压后的 sshd.exe 数字签名校验不通过（状态：$($sig.Status)），已中止。"
  }
  Write-Ok "解压完成，sshd.exe 数字签名有效：$((Get-Item -LiteralPath $sshdSrc).VersionInfo.FileVersion)"

  # ---------- 2. 复制文件、写默认配置、注册服务 ----------
  Write-Step '2/6 安装到 Program Files 并注册 sshd 服务'
  $installDir = Join-Path $env:ProgramFiles 'OpenSSH'
  foreach ($svcName in @('sshd', 'ssh-agent')) {
    $existingSvc = Get-Service -Name $svcName -ErrorAction SilentlyContinue
    if ($existingSvc -and $existingSvc.Status -ne 'Stopped') {
      Stop-Service -Name $svcName -Force -ErrorAction SilentlyContinue
      Write-Note "已停止旧服务 $svcName"
    }
  }
  if (-not (Test-Path -LiteralPath $installDir)) {
    New-Item -ItemType Directory -Path $installDir -Force | Out-Null
  }
  foreach ($file in $installSrcFiles) {
    Copy-Item -LiteralPath $file.FullName -Destination (Join-Path $installDir $file.Name) -Force
  }
  Write-Ok "已复制 $($installSrcFiles.Count) 个文件到 $installDir"

  $programDataSsh = Join-Path $env:ProgramData 'ssh'
  if (-not (Test-Path -LiteralPath $programDataSsh)) {
    New-Item -ItemType Directory -Path $programDataSsh -Force | Out-Null
  }
  $configPath = Join-Path $programDataSsh 'sshd_config'
  if (-not (Test-Path -LiteralPath $configPath)) {
    Copy-Item -LiteralPath (Join-Path $installDir 'sshd_config_default') -Destination $configPath -Force
    Write-Ok "已写入默认 sshd_config：$configPath"
  } else {
    Write-Note "保留已有 sshd_config：$configPath"
  }

  $installScript = Join-Path $installDir 'install-sshd.ps1'
  Write-Note '运行官方 install-sshd.ps1 注册服务并修正权限（可能耗时几秒）……'
  $winPs = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
  $installLines = & $winPs -NoProfile -ExecutionPolicy Bypass -File $installScript 2>&1 | ForEach-Object { "$_" }
  $installExit = $LASTEXITCODE
  foreach ($line in @($installLines)) {
    if ($line.Trim().Length -gt 0) { Write-Note $line.Trim() }
  }
  if ($installExit -ne 0) { throw "install-sshd.ps1 失败（退出码 $installExit）。" }
  $svcCheck = Get-Service -Name sshd -ErrorAction SilentlyContinue
  if (-not $svcCheck) { throw 'install-sshd.ps1 运行后仍未找到 sshd 服务。' }
  Write-Ok "sshd 服务已注册：$((Get-CimInstance Win32_Service -Filter "Name='sshd'").PathName)"

  # 主机密钥：没有就先生成，避免首次启动才生成或失败
  $hostKeyNames = @('ssh_host_rsa_key', 'ssh_host_ecdsa_key', 'ssh_host_ed25519_key')
  $missingHostKeys = @($hostKeyNames | Where-Object { -not (Test-Path -LiteralPath (Join-Path $programDataSsh $_)) })
  if ($missingHostKeys.Count -gt 0) {
    Write-Note '生成 SSH 主机密钥（ssh-keygen -A）……'
    $kgLines = & (Join-Path $installDir 'ssh-keygen.exe') -A 2>&1 | ForEach-Object { "$_" }
    foreach ($line in @($kgLines)) {
      if ($line.Trim().Length -gt 0) { Write-Note $line.Trim() }
    }
  }
  $presentHostKeys = @($hostKeyNames | Where-Object { Test-Path -LiteralPath (Join-Path $programDataSsh $_) })
  if ($presentHostKeys.Count -gt 0) {
    Write-Ok "主机密钥：$($presentHostKeys -join '、')"
  } else {
    Write-Note '警告：暂未看到主机密钥文件，稍后启动 sshd 时由服务自动生成。'
  }

  # sshd 服务要求 ProgramData\ssh 与 ProgramData\ssh\logs 的 ACL 正确，否则启动即退出（1067 / 事件 7034）。
  # logs 目录由服务首次启动尝试创建时可能带上异常 ACL，这里统一收回所有权并显式授予：
  #   SYSTEM 与 Administrators 完全控制，Authenticated Users 只读执行。
  $logsDir = Join-Path $programDataSsh 'logs'
  Write-Note '校正 ProgramData\ssh\logs 目录权限……'
  if (Test-Path -LiteralPath $logsDir) {
    $beforeAcl = & icacls.exe $logsDir 2>&1 | Out-String
    Write-Note "修复前 logs ACL：$($beforeAcl.Trim())"
    & takeown.exe /F $logsDir /A /R /D Y 2>&1 | Out-Null
    & icacls.exe $logsDir /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' /grant '*S-1-5-32-544:(OI)(CI)F' /grant '*S-1-5-11:(OI)(CI)RX' /T /C 2>&1 | Out-Null
  } else {
    New-Item -ItemType Directory -Path $logsDir -Force | Out-Null
    & icacls.exe $logsDir /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' /grant '*S-1-5-32-544:(OI)(CI)F' /grant '*S-1-5-11:(OI)(CI)RX' /T /C 2>&1 | Out-Null
  }
  $logsAclCheck = (& icacls.exe $logsDir 2>&1 | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) {
    Write-Note "警告：无法确认 logs 目录权限：$logsAclCheck"
  } else {
    Write-Ok "logs 目录权限：$($logsAclCheck -replace '\r?\n\s*', '；')"
  }

  # ---------- 3. 服务自动启动并运行 ----------
  Write-Step '3/6 启动 sshd 服务并设为自动启动'
  Set-Service -Name sshd -StartupType Automatic
  $svc = Get-Service -Name sshd
  if ($svc.Status -ne 'Running') {
    try {
      Start-Service -Name sshd
      Start-Sleep -Seconds 2
    } catch {
      Write-Note "首次启动失败：$($_.Exception.Message)"
    }
    $svc = Get-Service -Name sshd
    if ($svc.Status -ne 'Running') {
      # 某些情况下首次启动失败会留下损坏的 logs ACL；再修一次并重试。
      & takeown.exe /F $logsDir /A /R /D Y 2>&1 | Out-Null
      & icacls.exe $logsDir /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' /grant '*S-1-5-32-544:(OI)(CI)F' /grant '*S-1-5-11:(OI)(CI)RX' /T /C 2>&1 | Out-Null
      Start-Service -Name sshd
      Start-Sleep -Seconds 2
      $svc = Get-Service -Name sshd
    }
  }
  if ($svc.Status -ne 'Running') {
    throw "sshd 服务没有进入 Running 状态（当前：$($svc.Status)）。可查看事件日志或运行 sshd.exe -T 排查配置。"
  }
  $svcInfo = Get-CimInstance Win32_Service -Filter "Name='sshd'"
  Write-Ok "sshd 服务：$($svc.Status)，启动类型：$($svcInfo.StartMode)"

  # ---------- 4. 防火墙放行 TCP 22 ----------
  Write-Step '4/6 放行防火墙 TCP 22 入站'
  $rule = $null
  foreach ($candidate in @('sshd', 'OpenSSH-Server-In-TCP')) {
    $found = Get-NetFirewallRule -Name $candidate -ErrorAction SilentlyContinue
    if ($found) { $rule = $found; break }
  }
  if ($rule) {
    if ($rule.Enabled -ne 'True') { Enable-NetFirewallRule -Name $rule.Name }
    try { Set-NetFirewallRule -Name $rule.Name -Profile Any | Out-Null } catch { Write-Note "调整规则配置文件失败：$($_.Exception.Message)" }
    $rule = Get-NetFirewallRule -Name $rule.Name
    Write-Ok "防火墙规则：$($rule.DisplayName)（$($rule.Name)），Enabled=$($rule.Enabled)，Profile=$($rule.Profile)"
  } else {
    $newRule = New-NetFirewallRule -Name 'sshd' -DisplayName 'OpenSSH Server (sshd)' -Description 'Inbound rule for OpenSSH SSH Server (sshd)' -Enabled True -Direction Inbound -Protocol TCP -Action Allow -LocalPort 22 -Profile Any
    $rule = $newRule
    Write-Ok "已新建入站规则：$($newRule.DisplayName)（$($newRule.Name)），TCP 22，允许连接"
  }
  $portFilter = Get-NetFirewallPortFilter -AssociatedNetFirewallRule $rule
  Write-Note "规则端口过滤：Protocol=$($portFilter.Protocol)，LocalPort=$($portFilter.LocalPort)"
  if ("$($portFilter.LocalPort)" -ne '22') {
    Write-Note '注意：已有规则的端口不是 22，若 sshd 监听 22 可能需要手动调整该规则。'
  }

  # ---------- 5. 写入登录公钥 ----------
  Write-Step '5/6 写入登录公钥'
  $isAdminAccount = Test-IsAdmin
  if ($isAdminAccount) {
    $sshDir = $programDataSsh
    $keyFile = Join-Path $sshDir 'administrators_authorized_keys'
  } else {
    $sshDir = Join-Path $HOME '.ssh'
    $keyFile = Join-Path $sshDir 'authorized_keys'
  }
  if (-not (Test-Path -LiteralPath $sshDir)) {
    New-Item -ItemType Directory -Path $sshDir -Force | Out-Null
  }

  $rawSources = @()
  foreach ($path in $resolvedKeyPaths) {
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
      throw "公钥文件不存在：$path"
    }
    foreach ($line in [System.IO.File]::ReadAllLines($path)) {
      $rawSources += [pscustomobject]@{ Text = $line; Source = $path }
    }
  }
  foreach ($raw in @($PublicKey)) {
    if ($null -eq $raw) { continue }
    foreach ($line in ([string]$raw -split "`r?`n")) {
      $rawSources += [pscustomobject]@{ Text = $line; Source = '命令行 -PublicKey' }
    }
  }
  if (-not $hasExplicitKeys) {
    $userSshDir = Join-Path $HOME '.ssh'
    if (Test-Path -LiteralPath $userSshDir) {
      foreach ($file in @(Get-ChildItem -LiteralPath $userSshDir -Filter '*.pub' -File -ErrorAction SilentlyContinue | Sort-Object Name)) {
        foreach ($line in [System.IO.File]::ReadAllLines($file.FullName)) {
          $rawSources += [pscustomobject]@{ Text = $line; Source = $file.FullName }
        }
      }
    }
  }

  $keyPattern = '^(ssh-rsa|ssh-ed25519|ssh-dss|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com)\s+[A-Za-z0-9+/]+={0,3}(\s+.*)?$'
  $keys = [System.Collections.ArrayList]::new()
  foreach ($src in $rawSources) {
    $line = ([string]$src.Text).Trim()
    if ($line.Length -eq 0 -or $line.StartsWith('#')) { continue }
    if ($line -notmatch $keyPattern) {
      Write-Note "忽略无法识别的公钥行（来自 $($src.Source)）"
      continue
    }
    $tokens = $line -split '\s+'
    [void]$keys.Add([pscustomobject]@{ Line = $line; Blob = $tokens[1]; Source = $src.Source })
  }
  if ($keys.Count -eq 0 -and $hasExplicitKeys) {
    throw '传入的公钥里没有解析出任何有效公钥；未改动公钥文件。'
  }

  $existingLines = [System.Collections.Generic.List[string]]::new()
  if (Test-Path -LiteralPath $keyFile) {
    foreach ($line in [System.IO.File]::ReadAllLines($keyFile)) {
      $trimmed = $line.Trim()
      if ($trimmed.Length -gt 0) { $existingLines.Add($trimmed) }
    }
  }
  $seen = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
  foreach ($line in $existingLines) {
    $tokens = $line -split '\s+'
    if ($tokens.Count -ge 2) { [void]$seen.Add($tokens[1]) }
  }
  $added = 0
  $skipped = 0
  foreach ($key in $keys) {
    if ($seen.Contains($key.Blob)) { $skipped++; continue }
    $existingLines.Add($key.Line)
    [void]$seen.Add($key.Blob)
    $added++
    $preview = $key.Blob.Substring(0, [Math]::Min(16, $key.Blob.Length))
    Write-Note "新增公钥：$preview…（来自 $($key.Source)）"
  }
  if ($existingLines.Count -gt 0) {
    [System.IO.File]::WriteAllText($keyFile, (($existingLines -join "`n") + "`n"), $utf8NoBom)
  }
  if ($keys.Count -eq 0) {
    Write-Note '没有找到可写入的公钥（~\.ssh\*.pub 为空）；服务已启用，但公钥登录尚不可用。'
  } else {
    Write-Ok "公钥文件：$keyFile（新增 $added 个，已存在 $skipped 个，共 $($existingLines.Count) 个）"
  }

  if ($isAdminAccount -and (Test-Path -LiteralPath $keyFile)) {
    # 管理员公钥文件只允许 Administrators 与 SYSTEM 访问，否则 sshd 会拒绝使用它。
    $icaclsOutput = & icacls.exe $keyFile /inheritance:r /grant '*S-1-5-32-544:F' /grant '*S-1-5-18:F' 2>&1 | Out-String
    if ($LASTEXITCODE -ne 0) {
      throw "设置 $keyFile 的 ACL 失败（icacls 退出码 $LASTEXITCODE）：$($icaclsOutput.Trim())"
    }
    Write-Ok '已收紧 administrators_authorized_keys 权限：仅 Administrators 与 SYSTEM'
  }

  # ---------- 6. 自检 ----------
  Write-Step '6/6 自检'
  $svc = Get-Service -Name sshd
  if ($svc.Status -ne 'Running') { throw "自检失败：sshd 服务状态为 $($svc.Status)。" }
  Write-Ok "sshd 服务：$($svc.Status)"

  $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 22 -ErrorAction SilentlyContinue)
  if ($listeners.Count -eq 0) {
    Start-Sleep -Seconds 2
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 22 -ErrorAction SilentlyContinue)
  }
  if ($listeners.Count -eq 0) {
    throw '自检失败：sshd 在运行，但本机没有监听 TCP 22。请检查 sshd_config 的 Port 设置或事件日志。'
  }
  $listenText = ($listeners | ForEach-Object { "$($_.LocalAddress):$($_.LocalPort)" } | Sort-Object -Unique) -join '，'
  Write-Ok "正在监听：$listenText"

  $presentHostKeys = @($hostKeyNames | Where-Object { Test-Path -LiteralPath (Join-Path $programDataSsh $_) })
  if ($presentHostKeys.Count -gt 0) {
    Write-Ok "主机密钥文件：$($presentHostKeys -join '、')"
  } else {
    Write-Note '注意：ProgramData\ssh 下仍未看到主机密钥文件；若无法登录请检查 sshd 日志。'
  }

  $addresses = @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {
    $_.AddressState -eq 'Preferred' -and $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*'
  })
  $loginName = $account.Split('\')[-1]
  Write-Host ''
  Write-Host '配置完成。' -ForegroundColor Green
  if ($addresses.Count -gt 0) {
    Write-Host '本机 IPv4 地址：'
    foreach ($addr in $addresses) {
      Write-Host "    $($addr.InterfaceAlias)：$($addr.IPAddress)    →  ssh $loginName@$($addr.IPAddress)"
    }
  }
  $keyCount = if (Test-Path -LiteralPath $keyFile) { @([System.IO.File]::ReadAllLines($keyFile) | Where-Object { $_.Trim().Length -gt 0 }).Count } else { 0 }
  Write-Host "已授权公钥：$keyFile（$keyCount 个）"
  Write-Host '要允许另一台机器用它的私钥登录，把那台机器的公钥文件传过来后运行：'
  Write-Host '    .\windows-ssh-install.ps1 -PublicKeyPath <那台机器的 id_xxx.pub>'

  # 安装已成功，清理解压出来的临时目录（保留 zip 缓存，重跑时可直接复用）
  try {
    if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }
    Remove-Item -LiteralPath $partPath -Force -ErrorAction SilentlyContinue
  } catch { }
} catch {
  Write-Host ''
  Write-Host "配置失败：$($_.Exception.Message)" -ForegroundColor Red
  $exitCode = 1
} finally {
  if ($script:TranscriptStarted) {
    try { Stop-Transcript | Out-Null } catch { }
  }
}
exit $exitCode
