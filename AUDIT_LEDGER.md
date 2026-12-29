# Toolhub Evolved audit ledger

<!-- cspell:words pyproject Henner -->

Baseline for Wave 1 discovery is `schiste/toolhub-evolved` at `6c63802077a27cd7376153a07336427dedeebc0c`. A checkbox means all four phases are complete. Keep one audit active at a time, backend first. Separate backend and frontend changes into their own PRs, in batches of 3–5 files. Preserve public routes, schemas, wire formats, database names and published exports.

## Wave 1 — Subtract first

- [x] #4 Dead code, zombie exports and orphan artifacts (Green) — four phases completed with retained reference implementations documented below
- [x] #13 Bundle, dependency and supply-chain bloat (Green)

## Wave 2 — Trust and architectural boundaries

- [x] #11 Configuration hygiene and secret isolation (Green)
- [ ] #5 Type safety and boundary validation (Green)
- [ ] #12 Redundant defensive checks (Green)
- [ ] #14 Architectural layer boundaries (Red)

## Wave 3 — Domain correctness and concurrency

- [ ] #1 Implicit state machines and lifecycle flags (Red)
- [ ] #7 Error swallowing and silent failures (Green)
- [ ] #8 Races and concurrency hazards (Red)
- [ ] #9 Duplicate business logic and semantic drift (Red)

## Wave 4 — Latency, CPU and memory

- [ ] #2 Memory leaks and resource cleanup (Yellow)
- [ ] #3 Data fetching and sequential I/O (Yellow)
- [ ] #6 Over-fetching and payload size (Green)
- [ ] #10 CPU hot spots and render thrashing (Yellow)
- [ ] #15 Cache invalidation, stampedes and memory bounds (Yellow)

A records the read-only discovery manifest and exclusions. B proves a fast gate against a violation and passing control before fixes. C remediates confirmed findings in batches. D runs checks and tests, reviews contracts, races and error paths, and records the outcome before commit. Red requires a planner or human design review before implementation on a lightweight worker. Yellow stays within one module per turn.

## Wave 1 · #4 · Phase A

No whole Python or JavaScript module was orphaned under the entry points below. The clearest removable items are nine unread Python constants, six unnecessary JavaScript exports (including one in tooling), three CSS selectors and four obsolete snapshot values. Several larger implementations have test callers. Review those separately before deleting anything. No runtime, test, gate or configuration files changed in discovery.

### Scope and method

- The root is a single private npm package with a lockfile, plain ES modules, JSDoc and TypeScript checking via `jsconfig.json`. Python uses `pyproject.toml`, `proxy/requirements.txt` and `tools/python-quality-requirements.txt`. CI uses ESLint, Stylelint, Knip, Ruff, Vulture, Vitest, Playwright and pytest for proxy and tooling tests. See `package.json:5–38` and `.github/workflows/ci.yml:64–154`.
- Aethyme 0.8.26 returned navigation hints without a caller graph. Source checks used Python AST imports, JavaScript imports and references, and direct searches of tests, documentation, build scripts and registries. A test reference counts separately from a runtime consumer. Results apply to checked-in sources, with no visibility into untracked external scripts.
- Backend roots include Flask in `proxy/app.py:60–61`, scheduled commands in `jobs.yaml:15` onward, `tools/deploy.sh:63,167`, manual CLIs and indirect jobs such as `proxy/projection_refresh.py:119`. Following imports from 39 top-level Python entry modules, including conditional runtime imports and skipping type-only imports, reaches all 171 Python files in `proxy/`. Checked for unregistered routes, ORM classes without callers, unreferenced definitions and same-name collisions, commented statements and permanently enabled flags.
- Browser roots run from `public_html/index.html:1265` through `main.js:37` and `views/router.js:95–124,258,410`. Static and dynamic imports plus the worker URL in `lib/organisms/force-graph.js:654,664` reach all 105 JavaScript modules. Checked exported bindings, namespace and test access, re-exports, view dispatch, props, store references, markup and generated classes. All 21 CSS files are linked by the shell or route loader (`index.html:781–794`, `views/router.js:29–44`).
- No confirmed orphan store action, standalone barrel file, unmounted router, abandoned ORM table, commented-out executable block or removable backend rollout flag surfaced. The always-on browser mode is covered under exclusions.

### Backend manifest

Paths in this section are relative to `proxy/` unless prefixed with `tests/` or `tools/`. Confidence describes the caller evidence. Risk describes changing the item. Each row is a proposed change only.

| Location                                  | Evidence and impact                                                                                                                                                                                                                                           | Confidence / risk             | Proposed fix                                                                                                                                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.py:36`                               | `UA` has no reader in the proxy. Other modules declare independent agents.                                                                                                                                                                                    | High / low                    | Remove only this unused binding.                                                                                                                                                               |
| `backend/author_claims.py:63–64`          | `HTTP_BAD_REQUEST` and `HTTP_NOT_FOUND` have no callers here. Other modules use namesakes.                                                                                                                                                                    | High / low                    | Drop these two declarations, keep response statuses.                                                                                                                                           |
| `backend/facet_names.py:42`               | No consumer reads the computed set `DECLARED_PUBLIC`.                                                                                                                                                                                                         | High / low                    | Remove the derived set. Keep `DETECTED_PUBLIC` at 41, used at 89, and the compatibility alias at 74.                                                                                           |
| `backend/identity_graph.py:39`            | `STATUS_REVOKED` is never read from this module.                                                                                                                                                                                                              | High / low                    | Drop only the constant. Preserve stored values and status handling.                                                                                                                            |
| `backend/sync.py:57–62`                   | `PERSON_REL_VALUES` groups four relationships without a reader. Public relationships use the narrower tuple at 66.                                                                                                                                            | High / low                    | Remove the unused set and retain each relationship and the public tuple.                                                                                                                       |
| `backend/toolinfo_sources.py:37`          | `SOURCE_STATUS_PENDING` has no reader.                                                                                                                                                                                                                        | High / low                    | Remove the binding without changing any persisted status.                                                                                                                                      |
| `backend/wiki_sources.py:295–297`         | `TERMS_OF_USE_URL` supplies documentation only.                                                                                                                                                                                                               | High / low                    | Keep the citation in a comment and retain the license cutoff at 302.                                                                                                                           |
| `backend/inference_enrichment.py:190–201` | The advice to bump `PROMPT_VERSION` is obsolete. The sweep compares field signatures at 839, 962 and 981 and writes them at 1078.                                                                                                                             | High / low                    | Remove the constant and stale advice. Retain the distinct digest version, historical DB column and migration at `migrate.py:208–227`.                                                          |
| `repository_enrichment.py:373`            | Only `tests/proxy/test_repository_enrichment.py:606,617` use `_due_order`. SQL at 361–370 orders real work.                                                                                                                                                   | High / low                    | Test missing rows and null deadlines via `candidates()` before removing the Python helper.                                                                                                     |
| `backend/people_reconcile.py:783`         | Only `tests/proxy/test_people_reconcile.py:1522,1525,1544` call `_registry_corroborated`. Registry and corroboration logic now live at 957–961 and 1192.                                                                                                      | High / medium                 | Test the active evidence rules before removing this private predicate.                                                                                                                         |
| `backend/people_reconcile.py:807`         | Only the same test file at 1562,1568 calls `_upsert_mapping`. Live mapping writes start around 1097.                                                                                                                                                          | High / medium                 | Verify mapping reuse and audit fields on the live path, then retire the helper.                                                                                                                |
| `backend/skill_catalog.py:44–536`         | `SkillResource`, `SkillEntry` and the lookup chain at 504,519,529,534 have test consumers including `tests/proxy/test_skill_catalog.py:59`. Live discovery and MCP import the constants at 31–35. MCP reads snapshots at `backend/mcp_server.py:615,636,650`. | High for test-only use / high | Hold for protocol review. Preserve the constants, approved snapshot reads and serialization coverage. Move any intentional reference parser to test support before pruning redundant behavior. |

#### Additional Python callers to verify

The following public helpers and properties have direct test evidence and no identified production call in the scan. Confidence in removal is **medium or lower**. Risk is **medium to high** because callers can include operator scripts, injected hooks and legacy consumers. Keep each until its contract and active replacement have been checked. File names on the left are relative to `proxy/backend/` except for the crawler. Test names are relative to `tests/proxy/`.

| Location and candidate                                                | Test evidence                             | What to verify before removal                                |
| --------------------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------------------ |
| `activity_privacy.py:172` `sanitize_overlay_payload`                  | `test_activity_privacy.py:44`             | Ensure legacy shared feeds still strip private fields.       |
| `api_cache.py:77,519` `stale_until_seconds`, `invalidate_recent_rows` | `test_backend.py:1023,1032`               | Check policy property access and sync consumers.             |
| `author_claims.py:727` `parse_toolsadmin_maintainers`                 | `test_backend.py:1585`                    | Confirm the active claim path and fixture coverage.          |
| `canonical_tools.py:547` `prune_completed_generation`                 | `test_canonical_tools.py:403`             | Check maintenance commands and partial snapshot protections. |
| `facet_names.py:87` `is_detected`                                     | `test_facet_names.py:34`                  | Review discovery aliases before changing coverage semantics. |
| `home_payload.py:218` `invalidate`                                    | `test_home_payload.py:363`                | Check operator and invalidation hooks.                       |
| `identity_graph.py:890` `candidate_count_for_person`                  | `test_identity_graph.py:751`              | Check operator queues and account consumers.                 |
| `inference_enrichment.py:735,1174` `accept`, `infer`                  | `test_inference_enrichment.py:198,191`    | Check one-off preflight and injected callers.                |
| `maintainer_index.py:378` `activity_payload`                          | `test_maintainer_backfill.py:243`         | Verify backfill and response shape coverage.                 |
| `people_index.py:862` `retire_phabricator_real_names`                 | `test_people_corroborated_handles.py:392` | Preserve removal of superseded names.                        |
| `sync.py:142` `created_by_user_id`                                    | `test_backend.py:1313`                    | Check legacy ownership compatibility.                        |
| `toolhub.py:189` `save_grant`                                         | `test_backend.py:5787`                    | Confirm grant replacement and fixture use.                   |
| `userscripts.py:197` `is_candidate`                                   | `test_userscripts.py:501`                 | Check property access and directory generation.              |
| `wiki_api.py:104` `siteinfo_url`                                      | `test_wiki_api.py:331`                    | Check namespace and alias query builders.                    |
| `wiki_prefixes.py:99` `stored_prefixes`                               | `test_wiki_prefixes.py:264`               | Check any direct operator lookups.                           |
| `wiki_replica.py:157` `available`                                     | `test_wiki_replica.py:89`                 | Check availability probes.                                   |
| `wikimedia_delivery.py:230` `user_exists`                             | `test_digests.py:1799`                    | Check recipient validation in delivery jobs.                 |
| `proxy/crawl.py:174` `run_crawl`                                      | `test_crawl.py:96`                        | Distinguish the callable helper from the scheduled script.   |

### Frontend and tooling manifest

Browser paths are relative to `public_html/`. Unit test references are relative to `tests/unit/`. Export-only findings leave the implementation and internal callers intact.

| Location                                            | Evidence and impact                                                                                                                                                                                                                         | Confidence / risk | Proposed fix                                                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `main.js:314`                                       | Only line 549 calls `resetRefreshRenderBudget`.                                                                                                                                                                                             | High / low        | Make it module-private.                                                                                                          |
| `views/home.js:97`                                  | Only line 349 reads `PERSONAL_HOME_CACHE_MAX`.                                                                                                                                                                                              | High / low        | Keep the limit private and unchanged.                                                                                            |
| `lib/core/i18n.js:7,225`                            | `RTL_LANGS` and `resetTranslationMetrics` are used locally at 516 and 217. The test title at `i18n.test.mjs:26` mentions the set.                                                                                                           | High / low        | Remove both export modifiers.                                                                                                    |
| `views/router.js:257–258`                           | `ROUTES` is read by dispatch at 410–411. The cited tests at `view-router.test.mjs:313–409` call dispatch.                                                                                                                                   | High / low        | Remove the obsolete suppression and export. Preserve every route.                                                                |
| `tools/smoke-server.mjs:204`                        | Knip with entry exports enabled flags `createSmokeServer`. Its only call is at 216.                                                                                                                                                         | High / low        | Keep the factory private and retain `startSmokeServer`.                                                                          |
| `lib/atoms/button.js:74,79`                         | The replacement callback ignores `match`. Removing its slot would shift the three captures.                                                                                                                                                 | High / low        | Name it `_match` in code and JSDoc.                                                                                              |
| `lib/atoms/badges.js:21–26`                         | Only line 40 calls `statusMarkup`, always with one argument.                                                                                                                                                                                | High / low        | Remove the unused `extraClass` option and empty suffix logic.                                                                    |
| `lib/atoms/badges.js:122`                           | Only tests import `endorsementOf` through this file, e.g. `badges.test.mjs:12`.                                                                                                                                                             | High / low        | Point tests at `lib/core/signals.js:156`, then remove the forwarding import and export.                                          |
| `lib/core/api.js:30–31,37–40`                       | `applyToolOverlay`, `firstUrl`, `pick`, `statusOf` and `apiCachePolicy` are forwarded for tests such as `api-extra.test.mjs:35,425,956` and `core.test.mjs:93,96`.                                                                          | High / medium     | Test their defining modules directly before trimming re-exports. Keep the implementations and live imports.                      |
| `views/toolforms.js:1361`                           | `viewAddTools` has no route. `views/my-tools.js:301` calls `toolRegistrationWorkspace`. Tests use the old wrapper at `view-toolforms.test.mjs:595,1303` and elsewhere.                                                                      | High / medium     | Retarget render and mount tests to the workspace. Keep registration and route redirects.                                         |
| `lib/core/graph.js:71,139–319`                      | `globalGraph`, `buildGlobalGraph` and community helpers serve tests such as `graph.test.mjs:411`. The real graph fetches its data at `views/graph.js:242`.                                                                                  | High / medium     | Verify equivalent graph view coverage before retiring the global builder. Preserve `egoGraph` and its call to `knnEdges` at 370. |
| `lib/core/people.js:77,96,113`                      | Only `people-core.test.mjs:137–153` and the wrappers themselves use `searchPeopleDirectory`, `searchUnresolvedAttributions` and `searchPeople`. The views call `searchCommunity` at `views/authors.js:781` and `views/search-people.js:15`. | High / medium     | Retire just the obsolete client wrappers after covering active search. Keep server endpoints.                                    |
| `lib/atoms/badges.js:118`, `lib/core/signals.js:39` | The `freshnessNote` → `freshness` chain only has test roots at `badges.test.mjs:223` and `core.test.mjs:315`.                                                                                                                               | High / medium     | Check maintenance badge requirements before retiring this chain.                                                                 |
| `lib/core/i18n.js:495,527`                          | Only tests such as `i18n.test.mjs:68` and `i18n-load.test.mjs:31` call `compactFmt`. The module still constructs its formatter on load.                                                                                                     | High / low        | Retire both after checking localization documentation and preserving active number tests.                                        |
| `lib/core/release-notices.js:31`                    | `whatsNewSeen` is read only by `release-notices-state.test.mjs:27–57`. A live writer remains at `lib/organisms/whats-new.js:87`.                                                                                                            | High / medium     | Verify intended persisted behavior. Test the writer independently and preserve the key and collapse logic.                       |
| `styles/atoms.css:442`                              | No markup emits `.views`. Prose and paths contain the word. `view-tool.test.mjs:639` checks the badge is absent.                                                                                                                            | High / low        | Remove this rule.                                                                                                                |
| `styles/molecules.css:142`                          | `lib/molecules/tool-health-summary.js:361–377` emits only good, risk or watch for the maintainer chip.                                                                                                                                      | High / low        | Remove only `.health-chip--unknown`. Keep `.health-score--unknown`.                                                              |
| `styles/organisms.css:2064`                         | No producer for `[data-attribution-pager]`. `views/authors.js:688,848` uses `data-people-pager`.                                                                                                                                            | High / low        | Remove the unmatched branch and preserve the live selector inside `:where()`.                                                    |
| `tests/unit/view-tool.test.mjs:148,256,406`         | The snapshot helper at 520–525 only receives `notfound` and `history` at 624 and 1376.                                                                                                                                                      | High / low        | Drop unused `deprecated`, `full` and `minimal` values. Keep all assertions.                                                      |
| `tests/unit/view-styleguide.test.mjs:29`            | The helper at 1176–1182 only receives token keys at 1236–1242.                                                                                                                                                                              | High / low        | Drop just the unselected `page` snapshot.                                                                                        |

### Exclusions and retained cases

- All 27 Flask blueprints are mounted via `proxy/backend/__init__.py:139–165` and `proxy/backend/observability.py:229`. Keep decorated routes and request hooks. `proxy/backend/models.py:1626` registers `ToolHealthCheck` through SQLAlchemy metadata consumed at `proxy/backend/db.py:654,664`. A missing direct call does not justify a schema change.
- Keep provider hooks in `proxy/backend/v1.py:69–103` because `v1_compat.py:16–18` resolves names dynamically. Preserve documented compatibility functions in `people_index.py:2319,2340,2355`, manual tools like `tools/field_reach.py:18–19`, and intentional test resets such as `proxy/backend/v1_facets.py:48`.
- `public_html/lib/core/session.js:2–21,64` explicitly documents legacy always-on mode helpers. Some clear old storage keys. Preserve these, `people.js:133` for legacy handle resolution, `i18n.js:491` documented in `docs/I18N.md:183`, and `signals.js:286–287` for the computed test import. No published npm export map exists.
- Keep styles used by backend digest markup, generated modifiers, style guide examples and the public token aliases in `tools/unused-selectors.mjs:13–15,33–36`. Keep the logo (`public_html/index.html:8,850`), release data (`public_html/views/changelog.js:19`, `tools/record_deployment.py:16`), locale inputs and `robots.txt`. The data directory placeholder is harmless and its generated JSON is ignored by `.gitignore:41–42` even though a seed is tracked.

### Existing gate results and gaps

These are individual local wall-clock observations on the baseline, not CI guarantees. The probe ran on a disposable archive of the same commit, outside the broker worktree.

| Check and source                                                                                                                                      | Observed result                                                                                                                                                                                                             | Implication for Phase B                                                                                                                                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `python tools/check_dead_python.py` with Vulture 2.16, CI at `.github/workflows/ci.yml:133–134`                                                       | Passed in 0.33 s. Ruff 0.16.3 checks for commented code, unused imports, redefinitions, locals and arguments passed in 0.07 s.                                                                                              | `tools/check_dead_python.py:13,23–41` checks classes and functions by global token count. Constants, namesakes, comments and test callers can hide dead code. Start with a module-aware check for unread constants, including a same-name control and deliberate registration exclusions. |
| `knip` in CI at `.github/workflows/ci.yml:73–81` versus `knip --production` at `package.json:13`, `tools/preflight.mjs:19`, `.aethyme/gates.toml:141` | Both passed on baseline in 2.62 s and 1.19 s respectively. Appending `export function unusedAuditProbe() {}` to a copy of `lib/atoms/button.js` made plain Knip exit 1 in 2.48 s. Production mode still exited 0 in 1.50 s. | Align local and CI detection. Plain Knip exceeded 2 s. Measure a focused fast check separately. `knip --include-entry-exports --exports` also flagged the smoke factory. Keep a separate view of browser reachability without test roots.                                                 |
| `tsc -p jsconfig.json` and the same command with `--noUnusedLocals --noUnusedParameters`                                                              | Default passed in 7.34 s. The stricter command reported only TS6133 at `public_html/lib/atoms/button.js:79` in 5.69 s.                                                                                                      | `jsconfig.json:2–13` lacks the two options. `eslint.config.js:115` skips arguments. Enable the compiler flags with the callback fix and retain a faster targeted check.                                                                                                                   |
| `stylelint "public_html/styles/**/*.css"`, `stylelint.config.mjs:29–31`                                                                               | Passed in 3.12 s despite the three selectors above.                                                                                                                                                                         | `tools/unused-selectors.mjs:26–27,51–55` accepts arbitrary words and open modifier prefixes and only walks classes. Test actual markup, closed modifier sets and data attributes with positive controls for generated markup.                                                             |
| `node tools/checks.mjs`, `eslint public_html --max-warnings 0`                                                                                        | Passed in 1.75 s and 11.26 s respectively.                                                                                                                                                                                  | Retain the comment parser at `tools/checks.mjs:223–228`. Keep broad checks separate from the fast gate.                                                                                                                                                                                   |

**At the discovery checkpoint** the new gate was still pending. Before remediation, establish test baselines and prove the focused backend gate rejects a synthetic violation in under two seconds, targeting the repository's stricter sub-second preference. Keep backend and browser batches separate. Run the relevant type, unit, integration and gate checks before and after each batch, then review the diff for contract, concurrency and error handling changes.

### Phase B and C progress · Python constants

The existing CI entry point `tools/check_dead_python.py` now checks module constants against local reads, qualified uses, named and aliased imports, explicit compatibility cases and named provider lookups. Tests and operator tools remain legitimate consumers. This is a conservative static check. Review test-only paths separately.

- A synthetic unused `STATUS` beside a used namesake produced exit 1 in 0.21 s. Adding a local read produced exit 0 in 0.143 s. Nine tests in `tests/tools/test_check_dead_python.py` exercise collisions, imports, nested scopes, comments, dynamic providers and CLI behavior.
- The baseline produced exactly nine constant findings. The three commits on `agent/audit-4-backend-unused-constant-gate` reduced that to six (`50ff1b5`), three (`c25c92f`), then zero (`ca9ee75`). The final clean run took 0.861 s. Concurrent test runs affected timings, with intermediate runs up to 1.91 s and earlier prototypes over budget.
- Targeted post-change runs passed 47, 49 and 253 tests respectively, counting repeated gate tests in each batch. The first run had 25 existing skips for legacy request-time upstream behavior. Ruff passed across 171 proxy modules. Review found no public endpoint, database, error or concurrency changes. The full local results follow. Integration is pending.
- The prerequisite dependency fix on `agent/repair-dependency-audit-blocking-pr-757` (`f4d2326`) resolves six npm findings on the original lockfile. A clean install, npm audit, dependency resolution, Stylelint, type checking and all 1,474 Vitest tests passed in the Git worktree. The first standalone archive lacked Git metadata for the ESLint scope test. The complete worktree run resolved that failure.

### Phase D · Python constants and CI prerequisite

- Baseline on the discovery branch with Python 3.12 yielded 4,201 passes and 25 skips across proxy and tooling tests. On the cleanup branch, Python 3.11 yielded 4,019 proxy passes, the same 25 skips and 191 tooling passes. The net increase of nine tests covers the new gate. The skips cover legacy upstream requests removed from the runtime.
- The configured coverage scope in `pyproject.toml:38–39` covers `app`, `backend`, `crawl` and `repository_enrichment`. The measured run covered 22,775 statements and 6,506 branches, with zero missed statements or partial branches. The separate app and crawler coverage check also passed. These measurements do not cover every job script or the browser.
- A per-module comparison of the Python syntax trees before and after the cleanup confirmed that all eight runtime files differ only by the nine named assignments. Three repeat runs of the full dead-code check under Python 3.11 returned zero findings in 0.687, 0.626 and 0.475 seconds.
- [PR #758](https://github.com/schiste/toolhub-evolved/pull/758) at `c6a6ece61783581e6a81d3974b4efa17fce80fa7` passed all eight GitHub checks, including JS coverage, browser tests, Python quality, graph verification and the secret scan. Three source files and seven required generated files were committed in groups of three, three and four.
- [PR #757](https://github.com/schiste/toolhub-evolved/pull/757) contains the original discovery ledger. The [constant cleanup branch](https://github.com/schiste/toolhub-evolved/tree/agent/audit-4-backend-unused-constant-gate) is published at `ca9ee7517a4be25bd697700a5a92681ac25019bb`. The cleanup was reapplied to the linear ledger base in three batches.

### Integration checkpoint

GitHub confirmed that PR #758 merged by fast-forward at `c6a6ece61783581e6a81d3974b4efa17fce80fa7` after all eight checks passed. The maintainer authorized GitHub CI and equivalent local checks in place of broker submission for this virtual environment. Machine trust and branch protections are unchanged.

Audit #4 remains open for the test-only Python paths, browser and CSS findings, further regression checks and integration. The dependency repair unblocks CI and does not complete audit #13.

[PR #759](https://github.com/schiste/toolhub-evolved/pull/759) landed the discovery ledger at `33fcf82496cf6b7f610af68585ee392ed0a5048e`. Its tree matches #757. The replacement commit satisfies linear history. A combined checkout with the three constant batches passed all nine gate tests, Ruff lint and formatting. The gate returned zero findings in 0.80 seconds. GitHub CI runs the same command at `.github/workflows/ci.yml:134`.

Review of `tools/check_dead_python.py:90–106` reproduced two false positives for aliased constants read in a multiline formatted string or with whitespace around a dot. The new test failed on both names before the fix. Unresolved candidates now receive a syntax tree check against potential consumers. Ten tests passed, the full gate took 0.60 seconds and a mixed control correctly identified only the unused name in 0.23 seconds.

### Frontend follow-up · #4

[PR #760](https://github.com/schiste/toolhub-evolved/pull/760) merged the Python gate and nine removals at `d56d373bd1b5c51eea7b49a2fc300ffd5860445f`. The combined local run passed 4,210 tests with 25 skips. The additional regression passed in a separate ten-test run and final GitHub CI.

Additional discovery found `.acct__loading` and `.acct__spinner` at `public_html/styles/molecules.css:1500,1513` and `public_html/index.html:444,460,484`. Both appear only in CSS. No live account renderer produces these classes. Confidence is high and risk is low if the shared login and account selectors are retained.

The export scan found five more private implementation details. `tools/audit-js.mjs:24,26` exports `AUDIT_LEVEL` and `BLOCKING`, `tools/i18n-extract.mjs:12,341` exports `MESSAGE_KEY_PATTERN` and `extractCatalogFromFiles`, and `tools/js-coverage-ratchet.mjs:10` exports `METRICS`. Repository searches found only local JS consumers. None is a published package entry. Remove just the export modifiers with high confidence and low risk.

### Frontend gate and verification · #4

- The export check found 11 internal declarations in 0.85 seconds. The selector scan found five unmatched selectors in 0.44 seconds. The snapshot check found four unused values in 0.91 seconds. Each had a passing control. The combined export and selector check took 1.46 seconds after cleanup. Knip and Stylelint remain authoritative for module and CSS syntax.
- The stricter compiler flags flagged the unused callback argument. Its slot is retained to preserve capture ordering. No published exports, routes or response formats changed. An AST comparison verified that the four template literals were the only snapshot changes and all assertions stayed intact.
- Type checks and 1,474 baseline tests passed. After cleanup, 1,477 tests passed across 93 files. Coverage cleared all configured floors with 91.36% statements, 81.31% branches, 94.79% functions and 93.67% lines. Lint, spell check, formatting, duplication, production, budget, language and feature documentation checks passed.
- These checks are conservative. Unrelated names can mask an unused export, dynamic modifier families are retained and computed snapshot keys prevent deletion. Keep compatibility and test-only helpers pending caller review.

### Private Python helpers · #4

[PR #761](https://github.com/schiste/toolhub-evolved/pull/761) merged the frontend cleanup at `d778e7bddf8082af37b98385f1057ad3bf471b9f`. The next gate identified the three private Python functions in the discovery manifest in 0.89 seconds. It distinguishes test-only callers from runtime readers and retains decorated registrations. A synthetic private function failed until a production caller was added.

Tests now exercise SQL ordering for missing metadata, null deadlines, dates and ties. Identity tests check missing, unrelated, unverified, withdrawn and verified evidence through the active reconciliation query. Discovery reuses the mapping writer with all audit fields, creation accounting and the existing flush before applying a decision. Removed the two obsolete predicates. The targeted suite passed 162 tests before and 163 afterward. Ruff passed and the full gate returned no findings in 0.99 seconds.

Keep the skill catalog parser as a protocol reference under test. Discovery imports schema constants and the server reads approved snapshots. Moving the parser changes its import path. Retain the public Python helpers under direct contract tests unless a replacement covers their operator, legacy or privacy semantics.

### Browser forwarding exports · #4

[PR #762](https://github.com/schiste/toolhub-evolved/pull/762) landed the private Python cleanup at `09e746838e460954058819aeba7ffec87f49555c`. The browser gate now checks named forwarding exports and view entry points for production readers. Before cleanup it found the six forwarding exports and registration wrapper without a route in 1.58 seconds. The browser package is private. The live router, backend endpoints, SDK contracts and account page title are unchanged.

The browser baseline passed 1,477 tests. Tests import cache, normalization and endorsement logic from their defining modules and exercise the real registration workspace. Both workspace snapshots lost only the obsolete outer container. The live page title remains covered by `tests/unit/view-account.test.mjs:231`. All 230 focused tests passed. The gate returned zero in 0.95 seconds. TypeScript, Knip and the repository checks passed.

### Test-only browser helpers · #4

PR #764 merged at `dbfd0527887ff3cc50a7d6ecb0adab271e232760` with the same tree as #763. The final cross-file review identified `public_html/lib/core/i18n.js:491` as a value-only wrapper used by `tests/unit/i18n-t.test.mjs:159–165`. Retarget those assertions to `localizedField(...).value`. High confidence, low risk. Keep the known-key injection at line 205 for mutation coverage, explicit reset hooks, the documented resolved-or-null compatibility function in `people.js:133` and the session shims documented at `session.js:2–6`.

The global graph route uses the server projection. The live backend has its own graph tests in `tests/proxy/test_graph_payload.py`. Preserve the browser's ego graph and nearest-neighbor tests. Retain the release notice storage writer and assert its real key. Replace the old people endpoint adapter tests with community paging, malformed payload and outage assertions. No server endpoint or storage key changes are proposed.

### Audit #4 disposition

The browser scan detected seven isolated exports in 0.69 seconds. Removed the six confirmed obsolete entries plus the private chains reached only through them. Preserved the maintained label in the health view and the actual release key writer. The storage test now proves failures reach the storage methods. Before cleanup the eight baseline suites passed 102 tests. The final eleven suites passed 220 tests. TypeScript, ESLint, Knip and catalog checks passed with all 2,689 message keys documented. The focused scan took 0.42 seconds after remediation and exclusions.

One graph exception remains. Automatic review declined removal of the global graph builder and its tests without equivalence evidence. On 1,024 unweighted and 1,024 weighted five-node graphs, the browser and server produced identical pairwise community membership. This does not establish parity for ranking, labels or truncation. Preserve the reference implementation and tests. The scan records this explicit exception alongside the compatibility helpers. No A+ grade is assigned.

## Wave 1 · #13 · Phase A

[PR #765](https://github.com/schiste/toolhub-evolved/pull/765) integrated the final #4 batch. Inspected startup imports, runtime manifests, actual emitted browser bundles, route edges, CI budgets and existing dependency checks.

- `proxy/backend/public_identity.py:16–26` eagerly imports the directory driver. A fresh backend process loaded 100 LDAP modules. High confidence, medium risk. Adapt the deferred driver from [PR #756](https://github.com/schiste/toolhub-evolved/pull/756), preserving filter escaping, unbind and exception behavior at the three directory entry points including `account_linking.py:236` and `toolforge_account_sync.py:177`.
- `proxy/backend/skill_snapshots.py:15,56–98` loads YAML even for read-only requests via `mcp_server.py:26`. A fresh backend loaded 18 YAML modules. High confidence, medium risk. Isolate the safe loader behind the existing parser. Preserve duplicate-key, anchor, size and depth checks.
- `public_html/views/tool.js:42`, `toolforms.js:69` and `lists.js:41` pull static pages for the fallback at `static.js:917`. High confidence, low risk. Measure and split the fallback while retaining the current public path. `tests/proxy/test_build_dist.py:175–204` caps the entry only. Budget the lazy routes and check heavy imports in `eslint.config.js:264–281`.
- All eight Python runtime requirements have users. Quality tools are separate. Preserve cryptography, XML safety and data drivers. Node dependencies are development-only. No heavy third-party browser imports surfaced. The development dependency repair in #758 already passed npm audit.

### Backend dependency gate and remediation · #13

- The gate detected three eager directory imports and one YAML import before cleanup in 1.36 seconds. A fixture verifies eager imports inside classes and optional blocks, deferred imports inside methods and misplaced development dependencies. The first combined run after remediation exceeded two seconds. After narrowing traversal, three runs of `python tools/check_dead_python.py --dependencies-only` took 0.56, 0.44 and 0.63 seconds. The full command also runs these checks and took 1.41 seconds on the last run.
- Adapted the LDAP work from #756 by Christophe Henner. Kept lookup failure handling, escaping, TLS configuration and unbind paths. Moved YAML constructor registration to a parser-only module. The same SafeLoader subclass checks mapping keys and the parser still enforces size, depth and alias restrictions. A fresh backend import went from 100 LDAP and 18 YAML modules to zero of either.
- The targeted test set grew from 90 to 92 passing cases. A fresh interpreter checks the import boundary. Ruff, formatting and diff checks passed. No route, database or payload changes.

The first CI run of #766 passed 4,020 proxy tests with 25 skips, then failed while combining statement and branch coverage. The import probe ran from the proxy directory and missed the root coverage configuration. It now runs at the repository root with an explicit proxy import path. The focused run passed 25 tests and produced branch data. Its partial coverage does not meet the full-suite threshold by itself. The dependency fixture now verifies both the focused and combined commands.

### Browser dependency gate and remediation · #13

[PR #766](https://github.com/schiste/toolhub-evolved/pull/766) passed all eight checks after the coverage correction and merged at `d4ea04d1ab9dc421dec5b3185a7b1de2ac983ca4`. The browser source check found four eager paths to static prose in 0.43 seconds. The production build test independently failed all four budgets before cleanup. ESLint now restricts full utility, date, HTTP and cloud SDK imports. The build test counts emitted static dependencies once per route, excluding the cached app and respecting the absence of compression on small files.

| Gzipped payload |  Before |   After | Budget in bytes |
| --------------- | ------: | ------: | --------------: |
| Landing         | 102,306 | 102,474 |         120,000 |
| My Tools        |  82,233 |  65,056 |          70,000 |
| Tool            |  61,594 |  44,414 |          50,000 |
| Lists           |  47,354 |  30,176 |          35,000 |
| Tool forms      |  57,473 |  40,296 |          45,000 |

Moving the unchanged missing-page renderer to the small route module costs 168 bytes at landing. The original static view still exports it. The source check passed in 0.20 seconds. The 319 view tests passed before and after the change. Twelve baseline build tests and all 21 combined build and bundler tests passed. TypeScript, ESLint, Knip, export and HTML checks passed. No URL, error or asynchronous behavior changed.

## Wave 2 · #11 · Configuration and secret isolation

### Discovery

PR #767 landed the browser budgets at `667c047c1a0227c65b9d83cfee399f006c5fd3ae`. A syntax scan identified direct environment access in the following modules. Locations are relative to `proxy/`. Counts refer to syntax nodes. Values are intentionally omitted.

| File and lines                                                  | Risk and proposed action                                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `backend/__init__.py:74,77,90,91,92,117,125,133`                | Validate proxy hops before DB setup. Preserve host and session validation.               |
| `backend/authz.py:82`                                           | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/digest_delivery.py:34,75`                              | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/digests.py:274,380,781,782,793,806,1219,1254,1308`     | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/github_issues.py:69,74,79,112`                         | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/inference_enrichment.py:1194,1195,1202,1210,1253,1259` | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/job_config.py:12,20`                                   | Dedicated numeric configuration boundary. Preserve documented defaults.                  |
| `backend/job_runner.py:58,135`                                  | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/oauth.py:65,66,81,83,135,138`                          | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/run_budget.py:80`                                      | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/token_crypto.py:49`                                    | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/tool_assets.py:73`                                     | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/toolhub.py:48,53,54`                                   | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/v1.py:122,125`                                         | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/wiki_replica.py:123`                                   | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/wikimedia_delivery.py:89,93,95`                        | Service reads deployment settings directly. Use named configuration accessors.           |
| `backend/workers.py:72`                                         | Service reads deployment settings directly. Use named configuration accessors.           |
| `cache_prewarm.py:92,97,337`                                    | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `catalog_projection.py:15`                                      | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `catalog_validation.py:13`                                      | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `digest_audit.py:46,51,54`                                      | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `digest_deliver.py:14`                                          | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `gadget_census.py:38,45`                                        | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `gadget_source.py:26`                                           | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `graph_enrichment.py:17`                                        | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `inference_enrichment.py:21`                                    | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `list_revision_sync.py:15`                                      | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `maintainer_backfill.py:240,244`                                | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `migrate.py:1243`                                               | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `people_reconcile.py:174,180,206,262`                           | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `phabricator_realname_sync.py:405,410`                          | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `projection_refresh.py:305,315`                                 | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `publish_skill.py:32,44,138`                                    | Git inherits unrelated credentials. Allow only necessary process settings.               |
| `repository_enrichment.py:82,471`                               | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `repository_scan.py:185,1579,1580,1581,1585,1591,1597,1603`     | Git inherits unrelated credentials. Allow only necessary process settings.               |
| `scoped_enrichment.py:38`                                       | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `tool_assets.py:15`                                             | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `toolforge_account_sync.py:338`                                 | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `toolinfo_discovery.py:12`                                      | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `toolinfo_sources.py:14`                                        | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |
| `userscript_sweep.py:46,86,165`                                 | Job entry point. Centralize configuration while preserving CLI precedence and fallbacks. |

- `backend/oauth.py:32–43,219,239–247` and `backend/v1_digests.py:301,307,321` log untrusted error details or account identifiers. High risk. Retain safe categories and status, test with sentinel values. `backend/observability.py:120` should log the normalized method.
- `tools/build_dist.py:287–290,413–453,479–487` accepts a raw version and copies assets before swapping output. High risk. Validate version and artifact paths and scan output before publication. Keep the existing redacted gitleaks job in `.github/workflows/ci.yml:164–181`.
- No private environment references were found in browser sources. Keep public documentation URLs and URL parser bases. Preserve runtime overrides, exact local development flags, explicitly nullable settings and documented job defaults.
- Additional privacy review found that `public_html/lib/core/diagnostics.js:144–175,233–257` and `public_html/lib/organisms/issue-drawer.js:52–59` can include sensitive keys and query values in issue reports. Redact structured values and sanitize final report URLs. Check SQL parameter masking in `backend/db.py:600–610`.

#### Backend service settings

- Phase B. The CI Python check now inspects service environment reads, including aliases. The standalone `python tools/check_dead_python.py --configuration-only` detected 52 reads in 16 modules in 1.31 seconds before migration. Dedicated configuration modules are excluded.
- Phase C. Centralize settings in `backend/config.py`. Validate proxy hops, session signing and trusted hosts before database or filesystem initialization. Preserve optional job settings at invocation and the exact local opt-in value. The standalone check returned zero findings in 0.86 seconds. CLI settings, logging and browser work remain open.
- Phase D. Static type checking passed on the settings module. Ruff and formatting passed across the proxy. The auth subset passed 44 tests. Of 456 tooling and job tests, 455 initially passed. The icon job reopened the default SQLite path in a clean checkout without a storage directory. Its test now selects an isolated in-memory database and passed on rerun. The full Python gate and 13 gate tests passed. Standalone timing varied under load, with a 0.92 second repeat after optimizing candidate selection and a 3.62 second run during concurrent tests. Diff review preserved route, database and credential fallback contracts.

#### Job settings and log privacy

- #768 merged at `876f6dff335f76fc923a7ff95a5f7988d2ffeb2c` after eight checks passed.
- Additional discovery. `repository_scan.py:185` and `publish_skill.py:32,44` copy all service secrets to Git. Limit children to process paths, temporary directories, locales and fixed Git controls. Preserve the local transport ban and partial clone restrictions.
- Phase B. The expanded syntax check caught all 47 direct reads in 24 CLI modules in 0.76 seconds. Fourteen privacy cases initially failed, including SQL parameters, unknown OAuth response fields and account identifiers.
- Phase C. Keep strict and tolerant job number parsing separate. Read database and API settings through shared accessors. Limit Git environment inheritance. Log known OAuth categories and bounded request methods, remove account details and suppress SQL parameters.
- Phase D. The CLI gate passed in 0.34 seconds. All 227 job, subprocess and tooling cases and 16 privacy cases passed. Type checking passed on both configuration modules. Ruff and the complete Python static gate passed. Reviewed explicit opt-ins, blank handling, CLI precedence, Git transport restrictions, HTTP status codes and redirects. No wire or schema changes.
- #769 follow-up. CodeQL flagged `backend/oauth.py:53` because the error category retained the upstream string after membership validation. A provider string with custom formatting reproduced the problem. Return the matching local constant instead. The regression and all 42 selected login and OAuth tests passed.
- The shared detail parameter still triggered CodeQL on the next run. Remove it, omit database exception names, and match the ten recognized protocol categories to literal labels. All 51 focused tests passed, including custom formatting for each known label.
- CodeQL continued to flag the shared reason on the provider paths. Log recognized categories directly as static messages and numeric HTTP statuses separately. The updated tests require no formatting arguments on category records. All 51 focused tests passed again.

#### Browser and production build

- #769 merged at `5fb16e982357466de273c02d1b9d4d005edf4c8f`. All eight checks passed, including CodeQL.
- Phase B. New cases failed on 21 build inputs and four browser tests before remediation. The production source gate checks browser environment markers. ESLint catches direct and bracket access even in modules that override DOM rules.
- Phase C. Restrict explicit asset versions to 1–128 URL unreserved characters. Preserve the existing empty fallback. Reject symlinks, private file names, imports outside the public tree and known private markers in generated output before replacing the distribution. Copy and redact diagnostic metadata before review. Keep user-authored title and description unchanged.
- Phase D. All 43 build tests and 17 focused browser tests passed. The full isolated browser run passed 1,483 tests. TypeScript, focused ESLint and the production build passed. The source check ran in 0.34 seconds. Review confirmed that preview and publication use the same snapshot, failed builds retain the previous distribution, and public routes and wire formats are unchanged.
- Limits. Pattern checks supplement the redacted secret scan. They cannot detect arbitrary unlabeled credentials. Optional job settings are evaluated on job invocation so absent integrations do not prevent web startup. This Flask and browser project has no React server modules.
- #770 follow-up. CodeQL flagged report data flowing to the form and preview HTML at `issue-drawer.js:145,257`. Assign values through form properties and text nodes. The new review round trip test also caught the back button replacing the draft with empty fields. Restore the saved draft and console choice directly. All five drawer tests, TypeScript and focused lint passed.
