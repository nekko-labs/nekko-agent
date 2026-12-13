# Deferred checkout benchmark (#4882)

Run: `node scripts/storage-checkout-bench.mjs`. MacBookPro18,2, arm64,
macOS 27.2.1 (26B131), APFS, Git 2.55.0, Node 26.8.1. Five rotating samples,
local warmed filesystem cache, no external downloads. The temporary packed
source contains one commit, 16 directories of 48 incompressible 32 KiB files.
The eager baseline is a normal linked Git worktree. The sparse checkout copies
all pinned objects into its own shallow Git repository. Each cone adds 48 files.

| Operation | Median ms | Samples ms | Working bytes | Additional Git bytes |
| --- | ---: | --- | ---: | ---: |
| Eager linked worktree | 118.68 | 152.70, 117.14, 109.47, 126.44, 118.68 | 25,165,824 | 68,509 |
| Read one 32 KiB blob without checkout | 19.15 | 23.33, 19.15, 19.01, 17.69, 23.68 | 0 | 0 |
| Standalone checkout, one cone | 279.42 | 311.27, 263.86, 259.40, 279.42, 324.67 | 1,572,864 | 25,233,413 |
| Add a second cone | 105.40 | 114.89, 104.38, 96.72, 105.40, 117.23 | 3,145,728 | 25,237,576 |
| Warm seed, plain file copies | 126.85 | 126.97, 121.68, 122.26, 126.85, 172.53 | 25,165,824 | 0 |
| Warm seed, native `clonefile` | 10.74 | 9.91, 9.21, 11.13, 10.74, 11.72 | 25,165,824 | 0 |

Bytes are final logical file lengths, not total APFS allocations, peak disk
usage or the number of unique physical blocks. The source object store, seed
preparation, cleanup, Node startup, and assertions are excluded from timings.
The APFS rows compare a per-file copy with one native recursive clone call;
neither row is a full Git checkout or a cold start. Each APFS sample checked
that the output file had identical initial bytes and a distinct inode, and
that overwriting it did not change the source. The native helper fails rather
than quietly doing an ordinary copy. Node's forced-reflink probe returned
`ENOSYS` on this host; the experiment used the existing native helper instead.

Use virtual reads when physical files are unnecessary. Use sparse checkout
when a build can benefit from a smaller working tree, not as a guarantee of
lower total storage or lower startup latency. The independent object copy
outweighed the smaller working tree in this synthetic workload. The APFS
result warrants measuring warm reuse on realistic trees before designing a
snapshot cache, accounting for seed creation, retention and physical blocks.
Linux, Windows, monorepo builds, cold caches and concurrent actors were not
measured. No existing checkout was used as a fixture.
