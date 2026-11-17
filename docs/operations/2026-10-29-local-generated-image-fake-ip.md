# Local generated-image DNS repair — 2026-10-29

## Verified cause

The two slots in local job `job_1793239680715_4a83ae3d5879` failed with `generated image download target must resolve only to public IP addresses`. Windows resolved `getapib.org` to an address in `198.18.0.0/15` through the Clash Verge Meta adapter. The existing generated-image downloader correctly rejected that non-public destination before HTTP retrieval.

The committed downloader reproduced the same failure. The save-all frontend change does not affect this producer-side download step.

## Local repair

- Backed up the active Clash Verge configuration and global `profiles/Merge.yaml` beside their originals, using the suffix `.bak-frame-image-dns-20261029-102740`.
- Added `+.getapib.org` to `dns.fake-ip-filter` in blacklist mode in both the global merge override and active configuration.
- Preserved all existing DNS settings and routing rules. No application security checks or production settings changed.
- Validated the configuration with the installed Mihomo binary, reloaded it through the authenticated loopback controller, and cleared the Windows DNS cache. Configuration validation passed and reload returned HTTP 204.

This uses the documented [Mihomo DNS filter](https://wiki.metacubex.one/config/dns/#fake-ip-filter) and [configuration reload API](https://wiki.metacubex.one/api/#configs). Controller credentials and subscription configuration remain outside the repository.

## Verification and limits

- Before repair, the real system DNS lookup returned a Fake-IP and `downloadGeneratedImage` failed with `VALIDATION_ERROR` before reaching an injected HTTP boundary.
- After repair, the same hostname resolved to public IPv4 addresses and the downloader reached the injected HTTP boundary successfully. The boundary returned controlled image bytes; this verifies real DNS validation, not real image transfer.
- A real HTTPS request to the hostname completed with HTTP 403, proving DNS/TLS connectivity. A retained image URL from August also returned `AccessDenied`; it does not establish that a newly generated image can be retrieved.
- `node server/scripts/verifyGeneratedImageDownloadRetry.js` passed, retaining the public-address rejection and retry checks.
- No generation request was submitted, and failed jobs were not reset or resubmitted. A full generation-to-download check remains unperformed.

To recheck the real DNS validation without submitting a generation or fetching an image:

```powershell
node -e 'require("./server/config/env"); const {downloadGeneratedImage}=require("./server/providers/openaiCompatibleProvider"); const boundary=new Error("DNS_VALIDATION_PASSED"); downloadGeneratedImage("https://getapib.org/", {fetchImpl:async()=>{throw boundary;}}).catch(error=>{if(error.cause!==boundary){console.error(error.code||error.name);process.exitCode=1;}else{console.log("Public DNS validation passed");}});'
```
