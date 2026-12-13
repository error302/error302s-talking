# Mireli Web integration — the changes that use this SMS app

The five Mireli Web commits that point passenger and driver phone sign-in
at error302 Connect are here as one patch file, because the Mireli code
itself lives in its own repository (`mireli-web`) and is not copied here.

- `connect-integration.patch` — the exact diff from commit `9120120`
  ("amazon location and navigation tests") to `e11a178`
  ("test(e2e): add Connect end-to-end proof…"), 14 files.

Commits in the patch (oldest first):

| Commit | Change |
|---|---|
| `dcc5e1e` | feat(auth): passenger phone codes through Connect |
| `bf8917a` | feat(driver): driver phone codes through Connect |
| `c71b076` | feat(login): phone-first sign-in screen |
| `58a73b8` | test(auth): Connect verify / undo / consume tests |
| `e11a178` | test(e2e): end-to-end proof script |

To apply it on a Mireli checkout at or after `9120120`:

```bash
git -C <mireli-web> apply integrations/mireli-web/connect-integration.patch
```

No real secrets are in the patch: API keys come from the environment
(`E302_CONNECT_BASE_URL`, `E302_API_KEY`), and the end-to-end script uses
test-only values clearly marked in `scripts/e2e-connect.mjs`.
