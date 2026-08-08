[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)]
    [string] $CandidateSha
)

$ErrorActionPreference = 'Stop'

function Stop-Check([string] $Category) {
    Write-Output "local_candidate: error:$Category"
    exit 1
}

$repositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))

function Invoke-ReadOnlyGit([string[]] $Arguments) {
    $result = & git --no-optional-locks -c "safe.directory=$repositoryRoot" -C $repositoryRoot @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) {
        Stop-Check 'git_evidence_unavailable'
    }
    return $result
}

function Test-Ancestry([string] $OlderSha, [string] $NewerSha) {
    & git --no-optional-locks -c "safe.directory=$repositoryRoot" -C $repositoryRoot merge-base --is-ancestor $OlderSha $NewerSha *> $null
    $status = $LASTEXITCODE
    if ($status -eq 0) { return $true }
    if ($status -eq 1) { return $false }
    Stop-Check 'ancestry_unavailable'
}

function Invoke-ApprovedVerification([string] $Name, [scriptblock] $Command) {
    & $Command *> $null
    if ($LASTEXITCODE -ne 0) {
        Stop-Check "verification_${Name}_failed"
    }
    Write-Output "verification: ${Name}: ok"
}

if ($CandidateSha -and $CandidateSha -cnotmatch '^[0-9a-f]{40}$') {
    Stop-Check 'candidate_sha_invalid'
}

if (-not $CandidateSha) {
    $headResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', 'HEAD')
    $CandidateSha = ([string] $headResult).Trim()
    if ($CandidateSha -cnotmatch '^[0-9a-f]{40}$') {
        Stop-Check 'candidate_sha_invalid'
    }
}

$candidateResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', "$CandidateSha^{commit}")
$resolvedCandidate = ([string] $candidateResult).Trim()
if ($resolvedCandidate -cne $CandidateSha) {
    Stop-Check 'candidate_sha_unresolved'
}

$headResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', 'HEAD^{commit}')
$headSha = ([string] $headResult).Trim()
if ($headSha -cnotmatch '^[0-9a-f]{40}$') {
    Stop-Check 'head_sha_invalid'
}
if ($resolvedCandidate -cne $headSha) {
    Stop-Check 'candidate_head_mismatch'
}

$mainResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', 'main^{commit}')
$mainSha = ([string] $mainResult).Trim()
if ($mainSha -cnotmatch '^[0-9a-f]{40}$') {
    Stop-Check 'main_sha_invalid'
}

$dirtyLines = @(Invoke-ReadOnlyGit @('status', '--porcelain=v1', '--untracked-files=all'))
if ($dirtyLines.Count -gt 0) {
    foreach ($line in $dirtyLines) {
        $text = [string] $line
        if ($text.Length -ge 4) {
            Write-Output ("dirty_path: {0}" -f $text.Substring(3))
        } else {
            Write-Output 'dirty_path: unclassified'
        }
    }
    Stop-Check 'candidate_tree_dirty'
}

$mainIsAncestor = Test-Ancestry $mainSha $resolvedCandidate
$candidateIsAncestor = Test-Ancestry $resolvedCandidate $mainSha
Write-Output "candidate_sha: $resolvedCandidate"
Write-Output "main_sha: $mainSha"
Write-Output ("main_ancestor: {0}" -f $(if ($mainIsAncestor) { 'yes' } else { 'no' }))
Write-Output ("candidate_ancestor_of_main: {0}" -f $(if ($candidateIsAncestor) { 'yes' } else { 'no' }))
Write-Output 'candidate_tree: clean'

if (-not $mainIsAncestor) {
    Stop-Check 'main_ancestry_rejected'
}

Push-Location $repositoryRoot
try {
    Invoke-ApprovedVerification 'encoding_check' { & npm.cmd run encoding:check }
    Invoke-ApprovedVerification 'production_artifacts' { & node server/scripts/verifyProductionArtifacts.js }
    Invoke-ApprovedVerification 'operations_artifacts' { & node server/scripts/verifyOperationsArtifacts.js }
    Invoke-ApprovedVerification 'cohost_ingress' { & npm.cmd run verify:cohost-ingress }
} catch {
    Stop-Check 'verification_unavailable'
} finally {
    Pop-Location
}

$finalHeadResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', 'HEAD^{commit}')
$finalHeadSha = ([string] $finalHeadResult).Trim()
$finalDirtyLines = @(Invoke-ReadOnlyGit @('status', '--porcelain=v1', '--untracked-files=all'))
if ($finalDirtyLines.Count -gt 0) {
    foreach ($line in $finalDirtyLines) {
        $text = [string] $line
        if ($text.Length -ge 4) {
            Write-Output ("dirty_path: {0}" -f $text.Substring(3))
        } else {
            Write-Output 'dirty_path: unclassified'
        }
    }
}
if ($finalHeadSha -cne $CandidateSha) {
    Stop-Check 'candidate_head_changed'
}
if ($finalDirtyLines.Count -gt 0) {
    Stop-Check 'candidate_tree_changed'
}

Write-Output 'local_candidate: ok'
exit 0
