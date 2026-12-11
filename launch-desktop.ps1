$ErrorActionPreference = 'Stop'

$projectRoot = $PSScriptRoot
$bundledNode = Join-Path $projectRoot '.tools\node-v26.13.1-win-x64\node.exe'
$nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue

if ($nodeCommand) {
    $nodePath = $nodeCommand.Source
} elseif (Test-Path -LiteralPath $bundledNode) {
    $nodePath = $bundledNode
} else {
    throw 'Node.js is missing. Install a current Node.js LTS release, then run launch-desktop.ps1 again.'
}

$nodeDirectory = Split-Path -Parent $nodePath
$npmPath = Join-Path $nodeDirectory 'npm.cmd'
if (-not (Test-Path -LiteralPath $npmPath)) {
    $npmCommand = Get-Command npm.cmd -ErrorAction SilentlyContinue
    if ($npmCommand) { $npmPath = $npmCommand.Source }
    else { throw 'npm is missing from this Node.js installation. Reinstall Node.js with npm enabled.' }
}

$previousPath = $env:PATH
try {
    $env:PATH = $nodeDirectory + [IO.Path]::PathSeparator + $previousPath
    Push-Location -LiteralPath $projectRoot
    try {
        $electronPath = Join-Path $projectRoot 'node_modules\electron\dist\electron.exe'
        $builderPath = Join-Path $projectRoot 'node_modules\electron-builder\package.json'
        if (-not (Test-Path -LiteralPath $electronPath) -or -not (Test-Path -LiteralPath $builderPath)) {
            Write-Host 'Installing Omexi desktop dependencies...'
            & $npmPath install
            if ($LASTEXITCODE -ne 0) { throw 'Desktop dependencies could not be installed.' }
        }

        $backendPackage = Join-Path $projectRoot 'server\node_modules\dotenv\package.json'
        if (-not (Test-Path -LiteralPath $backendPackage)) {
            Write-Host 'Installing Omexi server dependencies...'
            & $npmPath install --prefix server
            if ($LASTEXITCODE -ne 0) { throw 'Server dependencies could not be installed.' }
        }

        & $npmPath run dev
        if ($LASTEXITCODE -ne 0) { throw 'Omexi desktop could not start. See the message above.' }
    } finally {
        Pop-Location
    }
} finally {
    $env:PATH = $previousPath
}
