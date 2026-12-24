<a href="README.md"><img src=".github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src=".github/readme/i-git-pull-request.svg" width="20" alt=""> Repository rules

<p>
  Who can change <code>main</code>, and what has to pass first.
</p>

<br>

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> The main branch
- Every change arrives through a pull request. Direct pushes are rejected.
- The CI jobs `check` (lint, typecheck, tests, build) and `audit` (dependencies) must pass.
- No approval is required.
- Force pushes and deleting the branch are blocked, for admins too.
- Changes to workflows, build scripts, dependencies, the desktop app and cloud access need the owner's approval ([CODEOWNERS](.github/CODEOWNERS)).
- Every merge into `main` publishes a release that installed apps update to.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Who can merge
- Anyone can open a pull request from a fork.
- Only the owner and invited collaborators can merge.
- A release reaches every user, so read the changes before you merge, especially to build scripts, workflows and dependencies.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Releases and automation
- Releases are built by GitHub Actions from `main` only.
- Workflows use GitHub's own actions, pinned to a commit.
- A published release cannot be edited.
- Workflows from outside contributors wait for approval before they run.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Code
How to write and test changes: [CONTRIBUTING.md](CONTRIBUTING.md), [AGENTS.md](AGENTS.md) and the [Code of conduct](CODE_OF_CONDUCT.md).

<br>

<p>
  <a href="README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="NOTICE.md">Notice</a>
</p>

<p>
  <img src=".github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>
