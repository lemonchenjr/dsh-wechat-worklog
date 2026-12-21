param(
    [string]$PythonExe = ""
)
$ErrorActionPreference = "Stop"

if (-not $PythonExe) {
    $dshHome = $env:DSH_HOME
    if (-not $dshHome) { $dshHome = Join-Path $env:USERPROFILE ".dsh" }
    $candidates = @(
        (Join-Path $dshHome "dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"),
        $env:DSH_PYTHON
    )
    foreach ($c in $candidates) {
        if ($c -and (Test-Path -LiteralPath $c)) { $PythonExe = $c; break }
    }
}
if (-not $PythonExe -or -not (Test-Path -LiteralPath $PythonExe)) {
    throw "找不到 Python 3.12+ 解释器，请用 -PythonExe 指定（需要与插件已安装依赖的版本匹配）"
}

$site = Join-Path $PSScriptRoot "site-packages"
$req = Join-Path $PSScriptRoot "requirements.txt"
New-Item -ItemType Directory -Force -Path $site | Out-Null
& $PythonExe -X utf8 -m pip install --disable-pip-version-check --target $site -r $req
if ($LASTEXITCODE -ne 0) { throw "pip install 失败，退出码 $LASTEXITCODE" }
Write-Output "依赖已安装到 $site"
