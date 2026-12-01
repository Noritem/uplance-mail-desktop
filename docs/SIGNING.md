# Code signing

## Windows (SignPath Foundation)

Windows installers are to be signed through
[SignPath Foundation](https://signpath.org), which signs open-source
projects for free with its own certificate. Until it is set up, the release
workflow builds unsigned installers exactly as before.

### Setting it up (once)

1. Apply at https://signpath.org/apply with this repository
   (https://github.com/uplance-email/uplance-mail-desktop). Requirements the project
   already meets: OSI license (GPL-3.0), public source, builds on GitHub
   Actions, a code signing policy in the README.
2. When accepted, SignPath creates an organization and a project. In the
   SignPath web app:
   - Project slug: `uplance-mail-desktop`
   - Trusted build system: GitHub.com, linked to this repository
   - Artifact configuration slug `installer`, content of
     [`.signpath/artifact-configuration.xml`](../.signpath/artifact-configuration.xml)
   - Signing policy slug `release-signing` (manual approval by an approver)
   - A CI user; create an API token for it
3. In this repository, Settings → Secrets and variables → Actions:
   - Secret `SIGNPATH_API_TOKEN`: the CI user's API token
   - Variable `SIGNPATH_ORGANIZATION_ID`: the organization id
   - Variables for the slugs as SignPath shows them (it may turn names into
     slugs like `Uplance_Mail_Desktop`): `SIGNPATH_PROJECT_SLUG`,
     `SIGNPATH_POLICY_SLUG`, optionally `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG`
     (empty: the project's default artifact configuration)
   - For a test policy with a self-signed certificate: `SIGNPATH_TEST_SIGNING`
     = `true`; the workflow then accepts only the certificate in
     `.signpath/test-signing.cer`. Remove it for real signing.

The variable `SIGNPATH_ORGANIZATION_ID` switches signing on.

### What the workflow does then

On a `v*` tag the Windows job builds as before, uploads the installer as a
workflow artifact, submits it to SignPath and waits (an approver confirms the
request in SignPath), checks the Authenticode signature, signs the signed
installer again for the updater (minisign) and replaces both files in the
draft release. After all build jobs, `windows-manifest` writes the new
updater signature into `latest.json`. Then publish the draft as usual.

## macOS

Not notarized yet; that needs an Apple Developer account. Until then, open the
app the first time with right-click → Open.

## Updater signature

Separate from the above: every update is signed with the minisign key whose
public part is in `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`);
the app installs nothing that this key did not sign.
