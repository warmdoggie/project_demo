[CmdletBinding()]
param(
    [Parameter(Mandatory = $false)]
    [string] $CandidateSha,

    [Parameter(Mandatory = $false)]
    [string] $HotfixBaseSha,

    [Parameter(Mandatory = $false)]
    [string] $RepositoryRoot
)

$ErrorActionPreference = 'Stop'
$CURRENT_PRODUCTION_SHA = '6918f33ad3f9e445b70d97a078d7b7c4efdb876e'

function Stop-Check([string] $Category) {
    Write-Output "local_candidate: error:$Category"
    exit 1
}

$checkerRepositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
$repositoryRoot = if ($RepositoryRoot) {
    [IO.Path]::GetFullPath($RepositoryRoot)
} else {
    [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
}
$policyScript = Join-Path $PSScriptRoot 'candidate-policy.ps1'
if (-not (Test-Path -LiteralPath $policyScript -PathType Leaf)) {
    Stop-Check 'candidate_policy_unavailable'
}
. $policyScript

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

function Invoke-CohostIngressVerification($PolicyEvidence) {
    if ($PolicyEvidence.candidateMode -cne 'production_hotfix') {
        Invoke-ApprovedVerification 'cohost_ingress' { & npm.cmd run verify:cohost-ingress }
        return
    }

    $cohostSensitivePatterns = @(
        '^\.agents/',
        '^deploy/',
        '^docs/operations/',
        '^server/scripts/verifyCoHostedIngress\.js$',
        '^server/scripts/verifyOperationsArtifacts\.js$',
        '^(?:Dockerfile|docker-compose\.yml|package\.json|package-lock\.json|vercel\.json|\.env\.example)$'
    )
    $cohostSensitiveChanges = @($PolicyEvidence.changedFiles | Where-Object {
        $candidatePath = $_
        $cohostSensitivePatterns | Where-Object { $candidatePath -match $_ } | Select-Object -First 1
    })
    if ($cohostSensitiveChanges.Count -eq 0) {
        Write-Output 'verification: cohost_ingress: inherited_unchanged_from_production'
        return
    }

    $fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ("frame-cohost-hotfix-{0}" -f [guid]::NewGuid().ToString('N'))
    $previousProjectRoot = $env:FRAME_COHOST_PROJECT_ROOT
    $previousFixtureRoot = $env:FRAME_COHOST_FIXTURE_ROOT
    New-Item -ItemType Directory -Path $fixtureRoot | Out-Null
    try {
        $env:FRAME_COHOST_PROJECT_ROOT = $repositoryRoot
        $env:FRAME_COHOST_FIXTURE_ROOT = $fixtureRoot
        $verifier = Join-Path $checkerRepositoryRoot 'server\scripts\verifyCoHostedIngress.js'
        Invoke-ApprovedVerification 'cohost_ingress' { & node $verifier }
    } finally {
        $env:FRAME_COHOST_PROJECT_ROOT = $previousProjectRoot
        $env:FRAME_COHOST_FIXTURE_ROOT = $previousFixtureRoot
        if (Test-Path -LiteralPath $fixtureRoot) {
            Remove-Item -LiteralPath $fixtureRoot -Recurse -Force
        }
    }
}

if (-not $CandidateSha) {
    $headResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', 'HEAD')
    $CandidateSha = ([string] $headResult).Trim()
}

$mainResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', 'main^{commit}')
$mainSha = ([string] $mainResult).Trim()
if ($mainSha -cnotmatch '^[0-9a-f]{40}$') {
    Stop-Check 'main_sha_invalid'
}

try {
    $policyEvidence = Get-FrameCandidatePolicyEvidence `
        -RepositoryRoot $repositoryRoot `
        -CandidateSha $CandidateSha `
        -MainSha $mainSha `
        -HotfixBaseSha $HotfixBaseSha `
        -ProductionSha $CURRENT_PRODUCTION_SHA
} catch {
    Stop-Check $_.Exception.Message
}

$resolvedCandidate = $policyEvidence.candidateSha
$mainIsAncestor = Test-Ancestry $mainSha $resolvedCandidate
$candidateIsAncestor = Test-Ancestry $resolvedCandidate $mainSha
Write-Output "candidate_mode: $($policyEvidence.candidateMode)"
Write-Output "candidate_sha: $resolvedCandidate"
Write-Output "main_sha: $mainSha"
Write-Output "production_sha: $($policyEvidence.productionSha)"
if ($policyEvidence.hotfixBaseSha) {
    Write-Output "hotfix_base_sha: $($policyEvidence.hotfixBaseSha)"
}
Write-Output "changed_file_count: $($policyEvidence.changedFileCount)"
Write-Output ("main_ancestor: {0}" -f $(if ($mainIsAncestor) { 'yes' } else { 'no' }))
Write-Output ("candidate_ancestor_of_main: {0}" -f $(if ($candidateIsAncestor) { 'yes' } else { 'no' }))
Write-Output 'candidate_tree: clean'

Push-Location $repositoryRoot
try {
    Invoke-ApprovedVerification 'encoding_check' { & npm.cmd run encoding:check }
    Invoke-ApprovedVerification 'production_artifacts' { & node server/scripts/verifyProductionArtifacts.js }
    Invoke-ApprovedVerification 'operations_artifacts' { & node server/scripts/verifyOperationsArtifacts.js }
    Invoke-CohostIngressVerification $policyEvidence
} catch {
    Stop-Check 'verification_unavailable'
} finally {
    Pop-Location
}

$finalHeadResult = Invoke-ReadOnlyGit @('rev-parse', '--verify', 'HEAD^{commit}')
$finalHeadSha = ([string] $finalHeadResult).Trim()
$finalDirtyLines = @(Invoke-ReadOnlyGit @('status', '--porcelain=v1', '--untracked-files=all'))
if ($finalDirtyLines.Count -gt 0) {
    Write-Output ("dirty_tree: count={0}" -f $finalDirtyLines.Count)
}
if ($finalHeadSha -cne $resolvedCandidate) {
    Stop-Check 'candidate_head_changed'
}
if ($finalDirtyLines.Count -gt 0) {
    Stop-Check 'candidate_tree_changed'
}

Write-Output 'local_candidate: ok'
exit 0
