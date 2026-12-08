Param([switch]$Staged)
$pattern = 'sk-(proj-|svcacct-)?[A-Za-z0-9_-]{35,}|-----BEGIN ([A-Z]+ )?PRIVATE KEY-----'
if ($Staged) {
    $paths = git grep --cached -Il -E -e $pattern
} else {
    $paths = git grep --untracked -Il -E -e $pattern
}
if ($LASTEXITCODE -eq 1) {
    Write-Output 'No matching secrets in source files.'
    exit 0
}
if ($LASTEXITCODE -gt 1) { exit 2 }
$paths
exit 1
