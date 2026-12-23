---
name: mutation-hunt
description: Find hidden bugs and tests that are not needed with rules (property tests) and mutation testing with Stryker. Use when asked to look for anomalies or implicit invariants, to check whether the tests of a part would notice a bug, to turn a fixed bug into a property test, or to delete tests without losing what they guard.
---

# Hunt for bugs with rules and mutations

Three questions, in this order. Each one checks the answer to the one before it.

1. **What must always be true here?** (an invariant, in one sentence)
2. **Is it true?** (a property test: `holds(...)` tries it on many made-up inputs)
3. **Would we notice if it stopped being true?** (a mutation: break the code on purpose and see if a test fails)

The bugs come from 1 and 2. Question 3 shows where 1 and 2 have a hole, and which old tests say nothing new. This found 23 bugs in released
versions that no user had reported (`docs/INVARIANTS.md`, "What the rules found"). Read `docs/INVARIANTS.md` first: a rule may be there already.

## Scripts

Run them from the repo root. Neither changes a file of the repository.

| Command | What it does |
| --- | --- |
| `node .agents/skills/mutation-hunt/scripts/sabotage.mjs <test> <source> '<text>' '<replacement>'` | One bug put back for one test run, in seconds. Says **Noticed** or **NOT NOTICED** |
| `node .agents/skills/mutation-hunt/scripts/mutants.mjs lab <folder>` | A copy of the code with Stryker in it, outside the repo |
| `… mutants.mjs run <folder> <name> --app desktop --mutate '<glob>' --tests '<glob>'` | Thousands of small breaks, each against the tests that run that line |
| `… mutants.mjs survivors <report> [file]` | The breaks that no test noticed |
| `… mutants.mjs cover <report> [file]` | Which example tests can go |
| `… mutants.mjs only <report> <test>` | What one test alone notices |

## Steps

### 1. Write the rules

- Read the part and write down what it takes for granted. Look at: two things at once, a wait between a decision and its use, a clock,
  a restart in the middle, a name with two spellings, an order, a round trip (save and load, show and read), and doing it twice.
- Say what must be true of the **result**. A rule that repeats the code can't fail.
- For something that goes on for long, write a model: events in any order, and what holds after each. Put **every** kind of event in it, also those of older
  versions that are still in somebody's history. The skipped-posts model had single posts in it, but always with the same settings, and missed bug 23.
- Fakes must be slow at random. A fake that answers at once never lets anything happen in between.
- Everything is made up: temporary `GATHER_*` folders, no internet, no real account or site in a test.

### 2. Search

- `npm test -- <file>` first, then deeper: `$env:PROPERTY_RUNS = 20` with a few `PROPERTY_SEED`s, up to about a minute each.
- A counterexample is a bug in the code or in the rule. Play it by hand until you know which, and never loosen a rule before that.
- Pin every real counterexample in the rule's `examples`, with one line on what went wrong.
- **A rule that fails only now and then has found something.** Repeat it under load, with notes on every step. "It was the load" hid bugs 21 and 22 for a while.

### 3. Prove that the rule can fail

Put each bug back with `sabotage.mjs`, also those fixed long ago. **NOT NOTICED** has three causes:

- The rule is too weak: an event, a size or a setting is missing. Correct the rule. Most are this.
- Two guards protect the same thing. Put both back at once; if that is noticed, both may stay.
- The line makes no difference. Then it is dead code, and can go.

### 4. Look for holes with Stryker

1. `lab` with a folder in the scratchpad. The repository root is the media root, so the lab must never be inside it, and Stryker never becomes a dependency.
2. `run` for one part at a time, in the background. A part of 2,500 breaks takes 30 to 60 minutes. The report is written **only at the end**, so a run that is stopped
   leaves nothing: keep each part well under the time limit of the tool.
3. `survivors <report>` and then one file. Don't read for a score. Ask of each one: what would the user see? Where the answer is "a lost file, a wrong
   file, a file for somebody else, a download that never ends", go back to step 1. Words, colours and logs may survive.

### 5. Delete tests, if that was asked

1. `cover <report> <file>` marks the example tests that can go, because rules and other tests notice all the same breaks. Ask only about the tests of the
   part that was broken: a test of another part passes through these lines too, and looks useless here.
2. Before a test that is still needed for one or two breaks goes, read them with `only`. Move what matters into a rule.
3. **Keep, whatever the report says:** real files and lines of another program, stored formats that exist on somebody's disk or Drive, exact words, a clock change, every
   test of security or of deleting, and every test that is named in `docs/INVARIANTS.md`. Mutations can't show what these are for.
4. Run all tests again, also the browser's.

### 6. Write it down

- The rule and how sure it is, the counterexample, and the fixed bug with what guards it: `docs/INVARIANTS.md`.
- A post-mortem for each mistake that reached a release: `docs/postmortems/` and its `README.md`. Causes of one kind share one.
- Tell the user what was found, what it could do to them, and what could not be checked here. Never commit or push unasked.

## Traps we fell into

| Trap | What to do |
| --- | --- |
| Vitest kept a broken module in its cache, and good code failed later | `sabotage.mjs` turns the cache off. Do the same in any setup of your own |
| Random lists never got longer than 10, whatever `maxLength` said | `property.ts` sets `defaultSizeToMaxWhenMaxSpecified`. Look at what is really made (`fc.sample`) when a rule passes too easily |
| The lab's `node_modules` links lead to the unbroken shared code | The aliases in `mutants.mjs` |
| `npm i --legacy-peer-deps` in the lab removed `vite`, and Stryker found no test runner | The lab installs with `--force` |
| Broken code can delete files or call programs | `guard.cjs`: in the lab, tests may write only to temporary folders, reach only this PC, and start only harmless programs |
| Slow rules make a run endless | `--runs 0.15` gives each rule 15 % of its inputs. Leave a test of more than a few seconds out with `--tests` |
| A bug that needs an exact moment is found on one day and not on the next | Force the moment: a fake that does the other event exactly there, as "the download that waits longest for a folder gets it" in `run-queue.property.test.ts` does |
| A search that is stopped leaves its `node` processes behind | End those with your own folder in their command line, never all of `node` |
| A count of tests says little: one rule stands for thousands of inputs | Report both, and what each deleted test was covered by |
