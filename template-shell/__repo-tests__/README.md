# Repo-only tests and fixtures

This directory holds tests and fixtures that run in the templates repository and in the
template's standalone validation, and are not seeded with the template: it is outside every
`ownershipBoundaries` entry of `frontx-template.json`, so `frontx seed` and `frontx add` never
write it into a project.

- `mfe-manifest-older-producer.test.ts` - the publish command's refusal of an older producer build.
- `fixtures/old-producer-blank-mfe/` - a real older build, with its bundles, that this test and
  `e2e/compat-older-producer.spec.ts` use.
