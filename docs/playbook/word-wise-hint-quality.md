# Word Wise hint quality audits

Use this workflow for contextual short-meaning quality changes. Passing JSON validation or a mocked provider test does not prove that a hint teaches the right meaning.

## Capture and generate

1. Use authorized vocabulary and content snapshots through supported APIs. Do not change learning state as part of an evaluation. Confirm that sources provide usable text and record exclusions before sampling.
2. Keep private inputs and raw evaluation outputs in ignored local artifacts. Do not persist login responses, tokens, API keys, HTTP headers, or reasoning traces. Send only matched terms and bounded contexts to the authorized generation provider, not the entire vocabulary set. Keep private source names, excerpts, per-user counts, local artifact paths, and evaluation-session details out of tracked documentation and commit messages.
3. Reuse `buildEffectiveHighlightSets`, the core matcher, and the content interaction geometry. Keep mastered items excluded, longest-phrase precedence, exact surface matching, and the 280-character target-centered context. A reconstructed test DOM is not evidence of live-page node boundaries or exclusion rules.
4. Generate using `createAiSdkContextGlossProvider`, the actual model/settings, and batches of at most eight. Preserve separate occurrences and deduplicate only identical term/kind/context pairs. An offline full-corpus evaluation can exceed the UI's 50-context cap without changing that runtime limit.
5. Save the prompt hash, model, corpus/snapshot hashes, accepted outputs, missing IDs, safe usage metadata, and retry outcomes. Preserve baseline evidence; do not silently replace it with a better repeat run.

## Judge independently

Use a separate LLM judge or the coding assistant's direct judgments, not the generating model's confidence or a synonym-equality test. Read every occurrence in context, including duplicates and frontmatter if they are in scope.

- **Suitable:** correct contextual sense and a useful, concise learner hint. Minor wording preferences do not fail it.
- **Needs improvement:** the core meaning is usable, but avoidable difficulty, vagueness, unsupported detail, or grammar harms usefulness.
- **Unsuitable:** wrong sense, negation inversion, circular definition, or invalid phrase scope.
- Distinguish deliberate abstention from malformed/missing output and transport errors. Empty strings are omitted by the current provider parser; an all-empty response currently becomes a no-valid-meanings error and can be retried. Do not count that as a successful hint.
- Record the generated text, verdict, reason, and optional judge suggestion separately. Judge-written corrections are not provider successes and must not become hardcoded runtime word mappings.
- Check negated targets, physical versus emotional senses, word forms, compounds, slang/typos, acronyms, and metaphor. Phrase matches can cross unrelated syntactic constituents; a prompt cannot make an incorrect highlight into a valid lexical item.

Report the judge identity, whether evaluation was blind, duplicate handling, regressions, and sampling limits. Prompt tuning on the evaluated passage is **in-sample evidence**, not a general benchmark or a statistical quality claim.

For multi-document evaluation, freeze a source-disjoint sample, rubric, candidate prompt hash, and selection rule before generation. Randomize final-gloss A/B labels per occurrence and seal all judgments before opening the mapping. If a candidate fails, retain that evidence privately; a subsequent confirmation must use fresh sources and include both folds, not replace the failure. Stop rather than keep adding holdouts until one passes. Separately label screened experiments that lack complete semantic grades.

## Change and verify

The shared gloss instructions live in `packages/provider-sdk/src/index.ts`. Bump `CONTEXT_GLOSS_PROMPT_VERSION` when their semantics change. The service worker includes that version inside its hashed gloss-cache identity; the storage schema need not change to invalidate old prompt results.

Keep format/security guards, model choice, cache/request limits, and benchmark budgets separate from semantic prompt improvements. Unit tests protect the prompt/transport/cache contract; live generation plus occurrence-level judgments assess semantics.

Relevant local gates:

```sh
pnpm typecheck
pnpm test:unit
pnpm test:provider
pnpm build:extension
pnpm exec playwright test tests/e2e/highlighter.spec.ts --grep 'Word Wise'
pnpm security:audit
```

`security:audit` builds a production extension. Rebuild the test extension before subsequent E2E runs; otherwise the test bridge is absent. Do not run commands that rebuild `apps/extension/dist` concurrently.
