# 作者：lzl。沿用作业目录里的证书校验和本机配置，只返回两个方向的运行数量。
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../../../../../di-plus-server/archive-sync/check-flink.ps1') | Out-Null
$probe = [ArchiveFlinkProbe]::Open($expected)
try {
    $probe.DefaultRequestHeaders.Authorization = [Net.Http.Headers.AuthenticationHeaderValue]::new('Basic', $auth)
    $result = $probe.GetStringAsync([uri]::new([uri]$settings.url, 'jobs/overview')).GetAwaiter().GetResult() | ConvertFrom-Json
    if ($null -eq $result.jobs) { throw 'Flink 未返回作业列表' }
    $running = @($result.jobs | Where-Object state -eq 'RUNNING')
    [pscustomobject]@{
        diPlus = @($running | Where-Object name -CMatch '^archive-di_plus-binlog-[a-zA-Z0-9_-]{1,32}$').Count
        yizhi = @($running | Where-Object name -CMatch '^archive-cy-binlog-[a-zA-Z0-9_-]{1,32}$').Count
    } | ConvertTo-Json -Compress
} finally {
    $probe.Dispose()
}
