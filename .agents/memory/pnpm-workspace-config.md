---
name: Pnpm workspace config preservation
description: Preserve intentional workspace YAML policy when adding dependencies.
---

Filtered pnpm dependency installs can reserialize the workspace YAML, remove its explanatory security comments, and change catalog specifiers from ranges to exact versions even when no change to those settings was requested.

**Why:** A routine package install produced an unrelated rewrite of the workspace configuration. The release-age policy and overrides are deliberate supply-chain safeguards, while the catalog ranges are intentional dependency policy.

**How to apply:** After adding dependencies, inspect the workspace configuration diff and restore unrelated serializer changes. Keep the lockfile's catalog specifiers aligned with the restored configuration; preserve the new package entries.

An independent source export should be installed and verified outside the donor workspace, with package-manager auto-switching disabled for the export's verification.

**Why:** Package-manager version bootstrapping while working on a nested export unexpectedly reserialized the enclosing workspace's manifest and lockfile. A nested package boundary alone did not protect the donor.

**How to apply:** Keep export dependencies isolated, inspect the donor manifest/lockfile diff after package operations, and require them to match their original contents before delivery.

Avoid package-manager auto-bootstrap loops when the installed pnpm differs from the manifest's pinned version.

**Why:** Automatic installation of the pinned pnpm recursively launched more installer processes, hung otherwise ordinary scripts, and exhausted process resources. An environment-only override did not stop nested pnpm calls.

**How to apply:** Preserve the workspace's explicit auto-management setting and release-age protections. Diagnose bootstrap recursion before retrying a hanging pnpm command; do not change dependency versions merely to bypass it.

Catalog version edits require checking the resolved lockfile version, not just the catalog's specifier.

**Why:** Updating a different transitive dependency after editing catalog ranges left the old resolved Vite and Zod versions in place under the new specifiers. A subsequent frozen-lockfile install accepted that inconsistent resolution.

**How to apply:** Explicitly update the affected catalog packages with a targeted recursive update, then check their actual resolved versions and rerun the dependency audit. Do not treat a successful frozen install as proof that a security upgrade took effect.

Keep standalone npm runtime manifests free of pnpm-only catalog/workspace/link specifiers.

**Why:** A recursive Zod update converted MCP's concrete dependency to `catalog:`. Workspace compilation and tests passed, but Docker copies that manifest into a separate npm package root, where installation failed with `EUNSUPPORTEDPROTOCOL`.

**How to apply:** After recursive package updates, check manifests consumed outside the workspace as well as the workspace configuration. Preserve concrete reviewed versions at that boundary and run the standalone manifest guard before Docker builds; validate the isolated npm production install when changing those dependencies.

Security overrides must cover each independently installed runtime tree, not
only the pnpm workspace.

**Why:** Docker's separate npm install resolved a vulnerable transitive version
even after the workspace audit was clean; npm does not inherit pnpm overrides.

**How to apply:** Audit standalone runtime installs as well as the lockfile.
Keep necessary overrides in their own npm manifests, and preserve legacy
dependency APIs when restricting an override to vulnerable modern versions.
A security override that crosses a major version needs its consumers exercised,
not just a clean audit and typecheck.

**Why:** tar 8 is a different API (no piping into extract), which silently broke
Expo CLI template extraction while typechecks, builds and the Android JS export
all passed. It needs a local Expo CLI patch; domutils 4 similarly drops
domhandler re-exports.

**How to apply:** Call the real consumer code paths after such an override, and
recheck whether the Expo patch is still needed when upgrading the Expo SDK.
