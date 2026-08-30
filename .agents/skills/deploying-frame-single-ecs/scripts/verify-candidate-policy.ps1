[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$policyScript = Join-Path $PSScriptRoot 'candidate-policy.ps1'
if (-not (Test-Path -LiteralPath $policyScript -PathType Leaf)) {
    Write-Output 'candidate_policy_verification: error:policy_script_missing'
    exit 1
}

. $policyScript

$caseCount = 0

function Invoke-Git([string] $RepositoryRoot, [string[]] $Arguments) {
    $output = & git -C $RepositoryRoot @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) {
        throw "git_fixture_failed:$($Arguments[0])"
    }
    return ([string] ($output -join "`n")).Trim()
}

function Set-Head([string] $RepositoryRoot, [string] $Sha) {
    Invoke-Git $RepositoryRoot @('update-ref', 'refs/heads/candidate-test', $Sha) | Out-Null
    Invoke-Git $RepositoryRoot @('symbolic-ref', 'HEAD', 'refs/heads/candidate-test') | Out-Null
}

function Expect-Success([string] $Name, [scriptblock] $Action, [string] $Mode) {
    $script:caseCount += 1
    try {
        $result = & $Action
        if ($result.candidateMode -cne $Mode) {
            throw "unexpected_mode:$($result.candidateMode)"
        }
        Write-Output "case: ${Name}: ok"
    } catch {
        Write-Output "case: ${Name}: failed:$($_.Exception.Message)"
        throw
    }
}

function Expect-Failure([string] $Name, [scriptblock] $Action, [string] $Category) {
    $script:caseCount += 1
    try {
        & $Action | Out-Null
    } catch {
        if ($_.Exception.Message -cne $Category) {
            Write-Output "case: ${Name}: failed:$($_.Exception.Message)"
            throw
        }
        Write-Output "case: ${Name}: ok"
        return
    }
    throw "case_did_not_fail:$Name"
}

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ("frame-candidate-policy-{0}" -f [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $fixtureRoot | Out-Null

try {
    Invoke-Git $fixtureRoot @('init', '-q', '-b', 'main') | Out-Null
    Invoke-Git $fixtureRoot @('config', 'user.name', 'FRAME Candidate Policy Test') | Out-Null
    Invoke-Git $fixtureRoot @('config', 'user.email', 'frame-candidate-policy@example.invalid') | Out-Null
    Invoke-Git $fixtureRoot @('commit', '--allow-empty', '-q', '-m', 'production') | Out-Null
    $productionSha = Invoke-Git $fixtureRoot @('rev-parse', 'HEAD')
    $treeSha = Invoke-Git $fixtureRoot @('rev-parse', 'HEAD^{tree}')

    $mainSha = ("main" | git -C $fixtureRoot commit-tree $treeSha -p $productionSha).Trim()
    $hotfixSha = ("hotfix" | git -C $fixtureRoot commit-tree $treeSha -p $productionSha).Trim()
    $secondHotfixSha = ("second hotfix" | git -C $fixtureRoot commit-tree $treeSha -p $hotfixSha).Trim()
    $unrelatedSha = ("unrelated" | git -C $fixtureRoot commit-tree $treeSha).Trim()
    $nonDirectSha = ("non-direct" | git -C $fixtureRoot commit-tree $treeSha -p $unrelatedSha).Trim()
    $mergeSha = ("merge" | git -C $fixtureRoot commit-tree $treeSha -p $productionSha -p $unrelatedSha).Trim()
    Invoke-Git $fixtureRoot @('update-ref', 'refs/heads/main', $mainSha) | Out-Null

    Set-Head $fixtureRoot $mainSha
    Expect-Success 'ordinary-descendant' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $mainSha -MainSha $productionSha -ProductionSha $productionSha
    } 'ordinary'

    Set-Head $fixtureRoot $unrelatedSha
    Expect-Failure 'ordinary-unrelated' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $unrelatedSha -MainSha $mainSha -ProductionSha $productionSha
    } 'main_ancestry_rejected'

    Set-Head $fixtureRoot $hotfixSha
    Expect-Success 'valid-production-hotfix' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $hotfixSha -MainSha $mainSha -HotfixBaseSha $productionSha -ProductionSha $productionSha
    } 'production_hotfix'

    Expect-Failure 'wrong-production-base' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $hotfixSha -MainSha $mainSha -HotfixBaseSha $unrelatedSha -ProductionSha $productionSha
    } 'hotfix_base_not_current_production'

    Set-Head $fixtureRoot $secondHotfixSha
    Expect-Failure 'multi-commit-hotfix' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $secondHotfixSha -MainSha $mainSha -HotfixBaseSha $productionSha -ProductionSha $productionSha
    } 'hotfix_parent_mismatch'

    Set-Head $fixtureRoot $mergeSha
    Expect-Failure 'merge-hotfix' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $mergeSha -MainSha $mainSha -HotfixBaseSha $productionSha -ProductionSha $productionSha
    } 'hotfix_merge_commit_rejected'

    Set-Head $fixtureRoot $nonDirectSha
    Expect-Failure 'non-direct-hotfix' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $nonDirectSha -MainSha $mainSha -HotfixBaseSha $productionSha -ProductionSha $productionSha
    } 'hotfix_parent_mismatch'

    Set-Head $fixtureRoot $mainSha
    Expect-Failure 'candidate-head-mismatch' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $hotfixSha -MainSha $mainSha -HotfixBaseSha $productionSha -ProductionSha $productionSha
    } 'candidate_head_mismatch'

    Set-Content -LiteralPath (Join-Path $fixtureRoot 'dirty.txt') -Value 'dirty'
    Expect-Failure 'dirty-tree' {
        Get-FrameCandidatePolicyEvidence -RepositoryRoot $fixtureRoot -CandidateSha $mainSha -MainSha $productionSha -ProductionSha $productionSha
    } 'candidate_tree_dirty'

    Write-Output "candidate_policy_verification: ok:cases=$caseCount"
} finally {
    if (Test-Path -LiteralPath $fixtureRoot) {
        Remove-Item -LiteralPath $fixtureRoot -Recurse -Force
    }
}
