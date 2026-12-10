# Merge evidence — dogfood-k2eg.10

Dogfood run of the nine-phase `agile-focus-worktree` path (OpenSpec change
`dogfood-k2eg-10`; disposable br issue `pi-agile-6rkv`).

- The disposable br issue `pi-agile-6rkv` ("Dogfood k2eg.10 worktree merge
  evidence note") was processed in the isolated worktree `dogfood-k2eg.10`
  (`D:/Documents/Repositories/.tf-worktrees/dogfood-k2eg.10`), branched from
  `pi-agile` at HEAD `1af9f42`.
- The full unit gate `npm run test:unit` passed in that worktree at HEAD
  `1af9f42`: 784 pass / 0 fail, exit 0, measured twice (172.8 s and 169.4 s;
  600 s timeout each run).
- The result is merged by a two-parent merge commit performed by the outer
  flow; the nested work flow itself does not commit, push, or close br.