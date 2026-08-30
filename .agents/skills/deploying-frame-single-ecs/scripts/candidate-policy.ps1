function Invoke-FrameCandidatePolicyGit {
    param(
        [Parameter(Mandatory = $true)][string] $RepositoryRoot,
        [Parameter(Mandatory = $true)][string[]] $Arguments
    )

    $output = & git --no-optional-locks -c "safe.directory=$RepositoryRoot" -C $RepositoryRoot @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw 'git_evidence_unavailable'
    }
    return $output
}

function Resolve-FrameCandidatePolicySha {
    param(
        [Parameter(Mandatory = $true)][string] $RepositoryRoot,
        [Parameter(Mandatory = $true)][string] $Sha,
        [Parameter(Mandatory = $true)][string] $InvalidCategory
    )

    if ($Sha -cnotmatch '^[0-9a-f]{40}$') {
        throw $InvalidCategory
    }
    $resolved = ([string] (Invoke-FrameCandidatePolicyGit $RepositoryRoot @('rev-parse', '--verify', "$Sha^{commit}"))).Trim()
    if ($resolved -cne $Sha) {
        throw $InvalidCategory
    }
    return $resolved
}

function Test-FrameCandidatePolicyAncestry {
    param(
        [Parameter(Mandatory = $true)][string] $RepositoryRoot,
        [Parameter(Mandatory = $true)][string] $OlderSha,
        [Parameter(Mandatory = $true)][string] $NewerSha
    )

    & git --no-optional-locks -c "safe.directory=$RepositoryRoot" -C $RepositoryRoot merge-base --is-ancestor $OlderSha $NewerSha *> $null
    if ($LASTEXITCODE -eq 0) { return $true }
    if ($LASTEXITCODE -eq 1) { return $false }
    throw 'ancestry_unavailable'
}

function Get-FrameCandidatePolicyEvidence {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)][string] $RepositoryRoot,
        [Parameter(Mandatory = $true)][string] $CandidateSha,
        [Parameter(Mandatory = $true)][string] $MainSha,
        [Parameter(Mandatory = $false)][string] $HotfixBaseSha,
        [Parameter(Mandatory = $true)][string] $ProductionSha
    )

    $resolvedRoot = [IO.Path]::GetFullPath($RepositoryRoot)
    $resolvedCandidate = Resolve-FrameCandidatePolicySha $resolvedRoot $CandidateSha 'candidate_sha_invalid'
    $resolvedMain = Resolve-FrameCandidatePolicySha $resolvedRoot $MainSha 'main_sha_invalid'
    $resolvedProduction = Resolve-FrameCandidatePolicySha $resolvedRoot $ProductionSha 'production_sha_invalid'
    $headSha = ([string] (Invoke-FrameCandidatePolicyGit $resolvedRoot @('rev-parse', '--verify', 'HEAD^{commit}'))).Trim()
    if ($headSha -cne $resolvedCandidate) {
        throw 'candidate_head_mismatch'
    }

    $dirtyLines = @(Invoke-FrameCandidatePolicyGit $resolvedRoot @('status', '--porcelain=v1', '--untracked-files=all'))
    if ($dirtyLines.Count -gt 0) {
        throw 'candidate_tree_dirty'
    }

    if (-not $HotfixBaseSha) {
        if (-not (Test-FrameCandidatePolicyAncestry $resolvedRoot $resolvedMain $resolvedCandidate)) {
            throw 'main_ancestry_rejected'
        }
        $changedFiles = @(Invoke-FrameCandidatePolicyGit $resolvedRoot @('diff', '--name-only', "$resolvedMain..$resolvedCandidate"))
        return [pscustomobject]@{
            candidateMode = 'ordinary'
            candidateSha = $resolvedCandidate
            mainSha = $resolvedMain
            productionSha = $resolvedProduction
            hotfixBaseSha = $null
            changedFileCount = $changedFiles.Count
            changedFiles = $changedFiles
        }
    }

    $resolvedHotfixBase = Resolve-FrameCandidatePolicySha $resolvedRoot $HotfixBaseSha 'hotfix_base_sha_invalid'
    if ($resolvedHotfixBase -cne $resolvedProduction) {
        throw 'hotfix_base_not_current_production'
    }

    $parentLine = ([string] (Invoke-FrameCandidatePolicyGit $resolvedRoot @('rev-list', '--parents', '-n', '1', $resolvedCandidate))).Trim()
    $parentTokens = @($parentLine -split '\s+' | Where-Object { $_ })
    if ($parentTokens.Count -ne 2) {
        throw 'hotfix_merge_commit_rejected'
    }
    if ($parentTokens[1] -cne $resolvedHotfixBase) {
        throw 'hotfix_parent_mismatch'
    }

    $commitCount = ([string] (Invoke-FrameCandidatePolicyGit $resolvedRoot @('rev-list', '--count', "$resolvedHotfixBase..$resolvedCandidate"))).Trim()
    if ($commitCount -cne '1') {
        throw 'hotfix_commit_count_invalid'
    }

    $hotfixChangedFiles = @(Invoke-FrameCandidatePolicyGit $resolvedRoot @('diff', '--name-only', "$resolvedHotfixBase..$resolvedCandidate"))
    return [pscustomobject]@{
        candidateMode = 'production_hotfix'
        candidateSha = $resolvedCandidate
        mainSha = $resolvedMain
        productionSha = $resolvedProduction
        hotfixBaseSha = $resolvedHotfixBase
        changedFileCount = $hotfixChangedFiles.Count
        changedFiles = $hotfixChangedFiles
    }
}
