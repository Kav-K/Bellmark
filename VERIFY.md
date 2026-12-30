# Verify what is running

There are three separate questions you can check.

1. Did GitHub’s hosted runner build the archive from this exact commit?
2. Do the public pages and assets your connection receives match the archive?
3. Are the bot, web server, phone service and time service reporting the same measured files?

## Without installing anything

Open [the live check](https://remind.kaveenk.com/verify) and choose **Compare with GitHub**. The page compares GitHub’s `main` commit and both release asset digests with the live report. It only contacts GitHub when requested. It looks up the latest verification run for this specific commit, checks that the rebuild, comparison and provenance steps actually passed and links to the evidence. A missing, pending or unsuccessful run stays distinct from a match on the release hashes. This is a convenience comparison. For independent evidence, open the [workflow runs on GitHub](https://github.com/Kav-K/Bellmark/actions/workflows/live.yml), check the commit and date, and run the verification below. The verification job builds the exact commit again on a clean hosted runner with read-only permissions. It compares the entire archive and file list with the published release before checking provenance and the live site. Each push to main starts this check with a short window for the operator to deploy the release. Maintainers can repeat it on demand. A green run describes that observation only.

In Discord, run `/version`. Compare its commit and archive hash to GitHub and [the raw service report](https://remind.kaveenk.com/build.json). This helps detect a bot connected to a different build.

## Independent check

Use a clean checkout, Python 3.11+, Git, curl, and a current [GitHub CLI](https://cli.github.com/). Review the workflow and the verification scripts before running them. These commands need no Discord or phone credentials.

```sh
git clone --branch main https://github.com/Kav-K/Bellmark.git
cd Bellmark
commit=$(git rev-parse HEAD)
base="https://github.com/Kav-K/Bellmark/releases/download/build-$commit"
mkdir -p dist
for file in bellmark.tar bellmark.sigstore.json release.json; do
  curl -fLSs --proto '=https' --proto-redir '=https' "$base/$file" -o "dist/$file" || exit 1
done
gh attestation verify dist/bellmark.tar --bundle dist/bellmark.sigstore.json \
  --repo Kav-K/Bellmark --source-ref refs/heads/main --source-digest "$commit" \
  --signer-workflow Kav-K/Bellmark/.github/workflows/release.yml \
  --deny-self-hosted-runners --predicate-type https://slsa.dev/provenance/v1
python3 -B tools/check-live.py "$commit"
```

The offline bundle contains the signed provenance. The CLI may fetch public trust-root updates. The verifier checks the exact repository, workflow, branch, Git commit, GitHub OIDC issuer and hosted runner. It compares the standalone file list with the one inside the signed archive. It rejects unlisted, missing, changed and linked files. It does not unpack or execute the archive to inspect it.

The live check reads the public branch head before and after verification, requests two uncached server measurements using fresh random challenges, then checks the bytes of each public document, script, stylesheet, font and icon listed in [the verifier](tools/check-live.py). The edge prepends its managed crawler policy to `robots.txt`. For this one text file, the verifier requires the entire original file plus the exact pinned prefix hash, or a completely unchanged file. The report lists the edge contribution separately. No page, executable, or asset has a normalization exception. It never signs in or reads user data. A proxy rewriting content, an incomplete rollout or a stale response can fail this test. Treat a failure as unresolved and review the evidence.

## Rebuild from source

After the signature check, keep the signed archive for comparison. Use a clean Linux checkout of that commit, Node 24.22.3 and Python 3.12, matching the workflow.

```sh
cp dist/bellmark.tar dist/github.tar
npm ci --ignore-scripts --no-fund --no-audit --omit=dev
npm test
npm run build
cmp dist/github.tar dist/bellmark.tar
```

The builder uses an explicit source list and locked npm packages. It fixes file order, times, ownership and modes. The archive excludes host credentials, application databases, browser sessions, configuration, logs, the Git directory and the CI runner environment.

## Limits of verification

The [build workflow](.github/workflows/release.yml) has no deployment credentials. A separate operator verifies a signed artifact before installing it. Each process hashes its own files at startup and every five minutes. It refuses missing or unlisted files and exits if a check fails. The version endpoint reports a match only with a current Discord connection and agreeing measurements from all three processes. The server and bot share a process. The phone and time workers each measure their own files.

GitHub can attest an artifact. The public bytes can be independently observed. A conventional server cannot prove from inside itself that it never ran another process, served other code to someone else or copied data. A privileged operator, compromised host or intermediary could misrepresent a runtime report. The reports are software checks, without hardware-backed runtime attestation. The OS, Node binary, reverse proxy, credentials, external accounting libraries, delivery providers, and private traffic are outside the signed archive. Audit [the intake boundary](src/discord/intake.js), [permissions](src/discord/commands.js), [data handling](static/pages/privacy.html) and the actions at the specific commit you trust.
