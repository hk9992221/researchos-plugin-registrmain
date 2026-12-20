# Builds only local archives. No registry or network access.
[CmdletBinding()]
param(
    [ValidateSet('reader-plus','research-graph','asset-repo')]
    [string[]]$Plugin = @('reader-plus','research-graph','asset-repo')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'packages'
[void][IO.Directory]::CreateDirectory($dist)

foreach ($name in $Plugin) {
    $directory = Join-Path (Join-Path $root 'plugins') $name
    $manifest = Get-Content -LiteralPath (Join-Path $directory 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.id -cne "org.researchos.$name" -or $manifest.version -notmatch '^\d+\.\d+\.\d+(-[\w.-]+)?$') {
        throw "Invalid plugin identity for $name"
    }
    $files = @('manifest.json','main.js','renderer.js','style.css')
    if ($name -eq 'research-graph') { $files += @('graph.js','canvas.js') }
    if ($name -eq 'asset-repo') { $files = @('manifest.json','main.js','renderer.js','assets/styles.css','skills/asset-repo-weekly.md') }
    if ($manifest.main -cne 'main.js' -or $manifest.renderer -cne 'renderer.js') { throw "Unknown entry for $name" }
    $zip = Join-Path $dist "$($manifest.id)-$($manifest.version).zip"
    $buffer = [IO.MemoryStream]::new()
    try {
        $archive = [IO.Compression.ZipArchive]::new($buffer, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            foreach ($file in ($files + 'README.md')) {
                $bytes = [IO.File]::ReadAllBytes((Join-Path $directory $file))
                $entry = $archive.CreateEntry($file, [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2000,1,1,0,0,0,[TimeSpan]::Zero)
                $stream = $entry.Open()
                try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
            }
        } finally { $archive.Dispose() }
        [IO.File]::WriteAllBytes($zip, $buffer.ToArray())
    } finally { $buffer.Dispose() }
    $digest = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
    Write-Output "$digest  $zip"
}
