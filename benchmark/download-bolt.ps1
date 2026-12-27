$ErrorActionPreference = 'Stop'
$directory = Join-Path $HOME '.cache\distragent-models'
$name = 'Nemotron-3.5-Bolt-E4B-Q4_K_M.gguf'
$file = Join-Path $directory $name
$revision = 'f42033d1f1cbbb6c01610ee05d33644e7a611f49'
$sha = '813360d24b7a366bd376f6ad479d4064d33c00568a9ca69eee514832f31f6514'
$url = "https://huggingface.co/nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-4GB/resolve/$revision/$name"
if (!(Test-Path -LiteralPath $file)) {
    New-Item -ItemType Directory -Force -Path $directory | Out-Null
    if ((Get-Item -LiteralPath $directory).PSDrive.Free -lt 7GB) { throw 'Need 7 GiB free' }
    curl.exe -fLsS --retry 3 --max-time 900 -C - -o "$file.partial" $url
    if ($LASTEXITCODE) { throw 'Download failed' }
    if ((Get-FileHash -LiteralPath "$file.partial").Hash -ne $sha) { throw 'Invalid SHA-256' }
    Move-Item -LiteralPath "$file.partial" -Destination $file
} elseif ((Get-FileHash -LiteralPath $file).Hash -ne $sha) {
    throw 'Existing file has a different SHA-256'
}
Get-Item -LiteralPath $file | Select-Object FullName, Length
