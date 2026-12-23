"""A proof of the download queue's promises, by trying every order things can happen in. Needs only Python.

    python scripts/proofs/queue.py            # the queue as it is
    python scripts/proofs/queue.py --without  # and with each of its guards taken out, which must fail

It is a model of `pump`, `beginRun`, `stop` and `finalize` in apps/desktop/src/server/run-queue.ts: each `await` there is
a point where anything else may happen. Every folder assignment of up to four downloads and every limit is searched to
the end, so within that size nothing is left out. `run-queue.property.test.ts` holds the real code to the same rules.
Change the two together.
"""
import sys
from collections import namedtuple
from itertools import product

GUARDS = {
    "recheck after the folder is made": "a stopped download started",
    "a finished run counts while it moves its file": "two downloads in one folder",
    "look again from the top after a start": "a later request went first",
    "look again when asked during a look": "a download waits though it could start",
}

# run: "-" not asked for yet, q queued, m being started (its folder is made), r running, e ending (its file moves), o over
# pump: None, or (stage, place in the line, the line it read); stage: "settings", "held" or "folder"
State = namedtuple("State", "runs stopped pump again passed")


def search(folders: tuple[int, ...], limit: int, guards: frozenset[str]) -> tuple[int, str | None]:
    count = len(folders)
    recheck, ending, restart, asked_again = (name in guards for name in GUARDS)
    bad: str | None = None

    def busy(state: State, real: bool = False) -> list[int]:
        return [at for at in range(count) if state.runs[at] == "r" or (state.runs[at] == "e" and (ending or real))]

    def can_start(state: State, at: int, real: bool = False) -> bool:
        others = busy(state, real)
        return len(others) < limit and all(folders[other] != folders[at] for other in others)

    def with_run(state: State, at: int, status: str) -> State:
        return state._replace(runs=state.runs[:at] + status + state.runs[at + 1 :])

    def ask(state: State) -> State:
        """`pump()`: starts a look at the line, or notes that another is wanted."""
        if state.pump is None:
            return state._replace(pump=("settings", 0, ()), again=False, passed=frozenset())
        return state._replace(again=asked_again)

    def walk(state: State, at: int, line: tuple[int, ...]) -> State:
        """The loop over the line from `at`, up to the next `await` or its end."""
        passed = state.passed
        for place in range(at, len(line)):
            run = line[place]
            if state.runs[run] != "q" or (restart and folders[run] in passed):
                continue
            if not can_start(state, run):
                passed = passed | {folders[run]}
                continue
            return state._replace(pump=("held", place, line), passed=passed)
        if state.again:
            return state._replace(pump=("settings", 0, ()), again=False, passed=frozenset())
        return state._replace(pump=None, passed=frozenset())

    def after(state: State):
        nonlocal bad
        # The user asks for the next download, or stops any that isn't over.
        if "-" in state.runs:
            yield ask(with_run(state, state.runs.index("-"), "q"))
        for at, status in enumerate(state.runs):
            if status == "q":
                yield with_run(state, at, "o")._replace(stopped=state.stopped | {at})
            elif status == "r":
                # It ends by itself or by a Stop: either way it still has things to do in its folder.
                yield with_run(state, at, "e")
            elif status == "e":
                yield ask(with_run(state, at, "o"))
        if state.pump is None:
            return
        stage, place, line = state.pump
        if stage == "settings":
            yield walk(state, 0, tuple(at for at in range(count) if state.runs[at] == "q"))
        elif stage == "held":
            # `held` answered that nothing holds it back.
            if state.runs[line[place]] != "q":
                yield walk(state, place + 1, line)
            else:
                yield state._replace(pump=("folder", place, line))
        else:
            run = line[place]
            if state.runs[run] != "q" and recheck:
                yield walk(state, place + 1, line)
                return
            if run in state.stopped:
                bad = "a stopped download started"
            if any(folders[other] == folders[run] for other in busy(state, real=True)):
                bad = "two downloads in one folder"
            if len(busy(state, real=True)) >= limit:
                bad = bad or "more downloads at once than allowed"
            if any(state.runs[other] == "q" and folders[other] == folders[run] for other in range(run)):
                bad = bad or "a later request went first"
            started = with_run(state, run, "r")
            if restart:
                yield started._replace(pump=("settings", 0, ()), again=False, passed=frozenset())
            else:
                yield walk(started, place + 1, line)

    first = State("-" * count, frozenset(), None, False, frozenset())
    seen = {first}
    todo = [first]
    while todo:
        state = todo.pop()
        # Nobody is looking and nobody will be asked to: then nothing that waits could have started.
        if state.pump is None and any(state.runs[at] == "q" and can_start(state, at, real=True) for at in range(count)):
            bad = "a download waits though it could start"
        for following in after(state):
            if following not in seen:
                seen.add(following)
                todo.append(following)
        if bad:
            return len(seen), bad
    return len(seen), None


def everything(guards: frozenset[str], most: int = 4) -> tuple[int, str | None]:
    states = 0
    for count in range(1, most + 1):
        for folders in product(range(min(3, count)), repeat=count):
            for limit in range(1, 4):
                found, bad = search(folders, limit, guards)
                states += found
                if bad:
                    return states, f"{bad} (folders {folders}, {limit} at once)"
    return states, None


whole = frozenset(GUARDS)
states, bad = everything(whole)
print(f"FAILED  {bad}" if bad else f"proved  the queue keeps its promises in all {states:,} states of up to four downloads")
if "--without" in sys.argv:
    for guard in GUARDS:
        _, found = everything(whole - {guard})
        print(f"{'needed ' if found else 'IDLE   '} {guard}: {found}")
        bad = bad or (None if found else guard)
sys.exit(1 if bad else 0)
