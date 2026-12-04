# Releasing

Releases are automatic. You write conventional commits; [release-please](https://github.com/googleapis/release-please) turns them into versions, `CHANGELOG.md` and GitHub releases.

## Commits

Every commit on `main` is a conventional commit: `type(scope)!: summary`.

| Type | For | In the changelog | Version (while 0.x) |
|---|---|---|---|
| `feat` | something new a user can see or use | Features | patch |
| `fix` | a bug fix | Fixes | patch |
| `perf` | faster, same behaviour | Performance | patch |
| `revert` | undoing an earlier commit | Reverts | patch |
| `docs` | README, docs/, AGENTS.md | Docs | none |
| `refactor`, `style`, `test`, `build`, `ci`, `chore` | everything else | hidden | none |

- **Scope** (optional): the mod or area, e.g. `fix(dx-vault): …`, `feat(install): …`, `ci: …`.
- **Breaking** (`!` after the type, or a `BREAKING CHANGE:` footer): anything that makes someone change their setup: a renamed or removed `dx.toml` key, changed default keys, a removed layout or panel. While the version is 0.x, a breaking change bumps the minor (0.3.0 → 0.4.0). Say what to do in the footer; it goes in the changelog.
- From 1.0.0 on: `feat` bumps the minor, a breaking change the major.

Checks:

- `scripts/install-hooks.sh` turns on a `commit-msg` hook that rejects other messages.
- PRs are squash-merged, so the PR title becomes the commit: the `pr-title` workflow checks it.

## Flow

1. Work on a branch, open a PR with a conventional title, merge it (squash).
2. On every push to `main`, the `release` workflow opens or updates one release PR, `chore(main): release X.Y.Z`, with the new `version.txt` and changelog entry.
3. Merge the release PR when you want to ship. That tags `vX.Y.Z` and publishes the GitHub release with the same notes.

The first release is 0.1.0 (`initial-version` in `release-please-config.json`).

People update with `git pull && ./install.sh`; it prints `dx 0.1.0 → 0.2.0` and records the version in Herdr's folder (`.dx-version`). `./install.sh --version` shows both.

## Files

| File | |
|---|---|
| `release-please-config.json` | release type `simple`, the 0.x bump rules, changelog sections |
| `.release-please-manifest.json` | the last released version; release-please updates it |
| `version.txt` | the current version, written by release-please (`unreleased` before 0.1.0) |
| `.github/workflows/release.yml`, `pr-title.yml` | the automation |
| `scripts/hooks/commit-msg` | the local message check |

Don't edit `CHANGELOG.md`, `version.txt` or the manifest by hand. To change a release's notes, edit the release PR's body before merging, or the GitHub release after.

## GitHub settings (once)

- Settings › Actions › General › Workflow permissions: **Read and write**, and **Allow GitHub Actions to create and approve pull requests** (release-please needs both).
- Settings › General › Pull Requests: allow **squash merging** only, default message **Pull request title**.
- Settings › Rules › Rulesets: a ruleset `main` on the default branch:
  - no deleting it, no force pushes;
  - changes only through a pull request, squash-merged, no approval needed;
  - the `linux`, `macos` and `conventional` checks must pass;
  - admins may bypass only when merging a PR, for release PRs (merge with `gh pr merge --admin`), never with a direct push.
- PRs opened by release-please don't trigger other workflows (GitHub's rule for its own token). The release PR only changes `version.txt` and the changelog, so its missing `check` run is expected.
