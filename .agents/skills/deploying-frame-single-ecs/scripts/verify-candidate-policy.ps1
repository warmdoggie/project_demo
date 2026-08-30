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

    $checkerRepositoryRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..\..'))
    $checkerScript = Join-Path $PSScriptRoot 'check-local-candidate.ps1'
    $checkerSource = Get-Content -LiteralPath $checkerScript -Raw
    $currentProductionSha = [regex]::Match(
        $checkerSource,
        "\`$CURRENT_PRODUCTION_SHA\s*=\s*'([0-9a-f]{40})'"
    ).Groups[1].Value
    if ($currentProductionSha -cnotmatch '^[0-9a-f]{40}$') {
        throw 'checker_production_sha_unavailable'
    }
    $checkerHarnessRoot = Join-Path ([IO.Path]::GetTempPath()) ("frame-candidate-checker-{0}" -f [guid]::NewGuid().ToString('N'))
    $checkerCandidateRoot = Join-Path $checkerHarnessRoot 'candidate'
    $checkerShimRoot = Join-Path $checkerHarnessRoot 'shims'
    New-Item -ItemType Directory -Path $checkerShimRoot -Force | Out-Null
    $previousPath = $env:PATH
    try {
        & git clone --no-local --no-checkout --quiet $checkerRepositoryRoot $checkerCandidateRoot
        if ($LASTEXITCODE -ne 0) {
            throw 'checker_clone_fixture_failed'
        }
        Invoke-Git $checkerCandidateRoot @('config', 'user.name', 'FRAME Candidate Checker Test') | Out-Null
        Invoke-Git $checkerCandidateRoot @('config', 'user.email', 'frame-candidate-checker@example.invalid') | Out-Null
        $sourceMainSha = Invoke-Git $checkerRepositoryRoot @('rev-parse', 'main^{commit}')
        Invoke-Git $checkerCandidateRoot @('update-ref', 'refs/heads/main', $sourceMainSha) | Out-Null
        $candidateTree = Invoke-Git $checkerCandidateRoot @('rev-parse', 'HEAD^{tree}')
        $candidateSha = ("sensitive candidate" | git -C $checkerCandidateRoot commit-tree $candidateTree -p $currentProductionSha).Trim()
        if ($LASTEXITCODE -ne 0 -or $candidateSha -cnotmatch '^[0-9a-f]{40}$') {
            throw 'checker_candidate_fixture_failed'
        }
        Invoke-Git $checkerCandidateRoot @('checkout', '--detach', '--quiet', $candidateSha) | Out-Null
        Set-Content -LiteralPath (Join-Path $checkerShimRoot 'npm.cmd') -Encoding Ascii -Value @(
            '@echo off',
            'exit /b 0'
        )
        Set-Content -LiteralPath (Join-Path $checkerShimRoot 'node.cmd') -Encoding Ascii -Value @(
            '@echo off',
            'if not exist "%~1" exit /b 2',
            'exit /b 0'
        )
        $env:PATH = "$checkerShimRoot;$previousPath"
        $powerShellExecutable = (Get-Process -Id $PID).Path
        $checkerOutput = & $powerShellExecutable -NoProfile -ExecutionPolicy Bypass -File $checkerScript `
            -CandidateSha $candidateSha `
            -HotfixBaseSha $currentProductionSha `
            -RepositoryRoot $checkerCandidateRoot
        if ($LASTEXITCODE -ne 0) {
            throw "sensitive_checker_failed:$($checkerOutput -join '|')"
        }
        if (($checkerOutput -join "`n") -cnotmatch 'verification: cohost_ingress: ok') {
            throw 'sensitive_checker_skipped_cohost_verification'
        }
        $script:caseCount += 1
        Write-Output 'case: sensitive-path-checker: ok'
    } finally {
        $env:PATH = $previousPath
        if (Test-Path -LiteralPath $checkerHarnessRoot) {
            $resolvedHarnessRoot = [IO.Path]::GetFullPath($checkerHarnessRoot)
            $resolvedTempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
            if (-not $resolvedHarnessRoot.StartsWith($resolvedTempRoot, [StringComparison]::OrdinalIgnoreCase)) {
                throw 'checker_harness_cleanup_scope_invalid'
            }
            Remove-Item -LiteralPath $checkerHarnessRoot -Recurse -Force
        }
    }

    Write-Output "candidate_policy_verification: ok:cases=$caseCount"
} finally {
    if (Test-Path -LiteralPath $fixtureRoot) {
        Remove-Item -LiteralPath $fixtureRoot -Recurse -Force
    }
}
