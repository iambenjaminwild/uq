# Visual regression baselines

Reference PNGs for `scripts/visual-regression.mjs` (CI: `visual.yml`).

**Do not commit baselines rendered on macOS/Windows** — font rasterisation
differs per OS and the gate will false-positive forever. Baselines are
generated on the CI runner via the **Visual regression → workflow_dispatch**
job, which opens a PR with the fresh PNGs. Merging that PR re-arms the gate.

When a PR fails the check, the actual screenshots are uploaded as the
`visual-diff` artifact on the run. If the change is intentional, re-run the
update job.
