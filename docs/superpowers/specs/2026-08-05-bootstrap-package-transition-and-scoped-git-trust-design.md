# Shared Bootstrap Package Transition and Scoped Git Trust Design

## Context

The approved co-host bootstrap reached a real Ubuntu 24.04 ECS that already ran GitLab through the distribution `docker.io` and `docker-compose-v2` packages. Installing Docker CE failed because `docker-compose-plugin` and `docker-compose-v2` own the same Compose plugin path. The guarded live recovery completed the package transition without restarting Docker or the GitLab container, but `needrestart` restarted containerd despite `policy-rc.d`.

The same bootstrap would then stop at its checkout verification: `/srv/frame/app` intentionally remains root-owned, while `run_checkout_git` invokes Git as `frame-deploy` without the command-scoped `safe.directory` exception already used by the immutable operations installer. A global or system Git exception is forbidden.

No FRAME PostgreSQL directory, production environment, image, container, OSS object, or release state was created before either failure.

## Goals

- Make shared-ingress bootstrap converge on an Ubuntu host that already has `docker-compose-v2`.
- Prevent package configuration helpers from restarting Docker, containerd, GitLab, or Nginx during the shared bootstrap package phase.
- Preserve the root-owned checkout while allowing only the required `frame-deploy` Git commands to trust `/srv/frame/app`.
- Keep dedicated-host bootstrap behavior unchanged.
- Produce a newly verified immutable candidate SHA before retrying the ECS bootstrap.

## Non-goals

- Do not initialize PostgreSQL or populate production secrets.
- Do not change ingress, certificates, DNS, OSS objects, or RAM resources.
- Do not create a persistent global or system `safe.directory` entry.
- Do not restart Docker, containerd, GitLab, or the ECS.
- Do not add a general package-management abstraction.

## Design

### Shared package transition

While the existing shared-ingress `policy-rc.d` guard is active, bootstrap will detect an installed `docker-compose-v2` package and remove only that conflicting package before installing Docker CE and `docker-compose-plugin`. An absent package is a no-op. The removal must occur before the official plugin installation and must not run in dedicated-host mode.

Shared mode will export `NEEDRESTART_MODE=l` for the guarded package phase so `needrestart` reports pending restarts instead of directly restarting containerd or Docker. The existing verified backup/restore behavior for a pre-existing `policy-rc.d` remains unchanged.

### Scoped checkout trust

`run_checkout_git` will invoke:

```text
sudo -u frame-deploy -- git -c safe.directory=/srv/frame/app --no-replace-objects -C /srv/frame/app ...
```

The exception exists only for that Git process. The checkout remains root-owned until the bootstrap snapshot completes its existing terminal recursive handoff. No global, system, or user Git configuration is changed.

### Failure behavior

Any failed package removal, package installation, policy restoration, candidate verification, or immutable snapshot validation stops bootstrap. The existing cleanup trap restores the original `policy-rc.d` state. FRAME database initialization remains impossible because this work ends before first-release preparation.

## Tests

The operations artifact verifier will establish RED before implementation and then prove:

- shared mode removes installed `docker-compose-v2` before attempting `docker-compose-plugin` installation;
- shared mode does not request removal when the conflicting package is absent;
- dedicated-host mode does not perform the shared-host package transition;
- shared package commands run with restart suppression and preserve the existing policy backup/restore contract;
- every bootstrap checkout Git call uses the exact command-scoped `safe.directory` value;
- mutations that remove the package transition, reorder it after installation, remove restart suppression, or remove scoped Git trust fail verification.

Focused operations verification, aggregate production verification, and `git diff --check` must pass before commit. An independent task review must approve the fix before either remote is updated.

## Deployment continuation

After both remotes contain the reviewed new candidate SHA, the ECS will use a new temporary `read_repository` Deploy Token session to fetch and detach to that exact SHA. The credential will again be removed immediately. The root launcher and immutable operations snapshot will be reinstalled from the new exact Git object, then shared bootstrap will be retried. GitLab health and unchanged container start time will be checked before and after. Execution will still stop before `/srv/frame/postgres` initialization for the existing explicit authorization gate.
