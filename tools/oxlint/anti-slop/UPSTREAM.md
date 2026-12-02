# Vendored anti-slop rules

Source: [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop), commit `63dbb09f73438e550a6991dc6d778f979ffbf183` (the `main` branch on 2026-12-02). anti-slop has no npm package; these files were copied by hand from that commit.

## Rules taken

These six rules are the ones `@cloudflare/oxlint-config` 0.2.0 does not enable, so this project turns them on as errors:

- `no-module-mocking`
- `no-runtime-typeof`
- `no-shape-in-symbol-names`
- `no-unknown-parameters`
- `require-readable-spacing`
- `require-safety-comment-for-type-assertion`

## Rules left out

- Twelve general anti-slop rules are not copied, because the Cloudflare preset already enables an equivalent: `no-array-filter-map`, `no-chained-type-assertions`, `no-conditional-empty-object-spread`, `no-known-value-widening`, `no-object-parameters`, `no-reduce-accumulator-copy`, `no-reflect-apply`, `no-reflect-get`, `no-unknown-returns`, `no-unknown-type-aliases`, `no-unsafe-dictionary-type` and `no-widen-then-assert`. Copying them would report the same code twice.
- The Effect rules under anti-slop's `effect/` folder are not copied. This project does not use Effect.
- anti-slop's test files are not copied. They test upstream's rule code, and this project runs its own checks through `npm run lint`.

## Files

- `rules/` holds the six rule files, copied byte-for-byte from upstream `src/rules/`.
- `shared/scope.ts` and `shared/function-parameters.ts` are the helpers those rules import, copied byte-for-byte from upstream `src/shared/`.
- `vendor/eslint-stylistic/` holds the vendored padding-line engine that `require-readable-spacing` imports. Its own `UPSTREAM.md` and `LICENSE` come with it. Its source is ESLint Stylistic commit `435c3ea0fd26a5fef9042c4b36b6e165fbbf8d08`.
- `LICENSE` is anti-slop's MIT license, copied from the upstream root.
- `index.ts` is the one file written here, not copied. It registers only the six rules above, where upstream's `src/index.ts` registers all eighteen general rules plus the Effect group.

## Updating

Fetch a newer upstream commit, compare each file against the copies here, and port the changes by hand. Keep `LICENSE` and the vendored `UPSTREAM.md` with the code, and update the commit hash at the top of this file.
