"""Proofs of the app's arithmetic rules, for every number and not for samples. Needs `pip install z3-solver`.

    python scripts/proofs/arithmetic.py

Each rule is stated about the same formula as the code, with the constants read from the source, and z3 looks for a
counterexample. "proved" means there is none. The property tests hold the real functions to the same rules.
"""
import re
import sys
from pathlib import Path

from z3 import And, BitVec, BitVecVal, Extract, If, Implies, Int, Ints, Not, Or, Real, Reals, Solver, Sum, ToReal, ZeroExt, sat, unsat

ROOT = Path(__file__).resolve().parents[2]


def constant(file: str, pattern: str) -> int:
    match = re.search(pattern, (ROOT / file).read_text(encoding="utf8"))
    if not match:
        sys.exit(f"{file} no longer has {pattern}: the proof has to be looked at again.")
    return eval(match.group(1).replace("_", ""), {"__builtins__": {}})  # A number or a product of numbers.


failed = 0


def prove(rule: str, claim, *given) -> None:
    global failed
    solver = Solver()
    solver.set("timeout", 60_000)
    solver.add(*given, Not(claim))
    answer = solver.check()
    print(f"{'proved ' if answer == unsat else 'FAILED '} {rule}", flush=True)
    if answer != unsat:
        failed += 1
        print("        ", solver.model() if answer == sat else answer)


# Updates: a post id is newer exactly when the post is. The cutoff in `twitter-id.ts` rests on it.
POST_INFO = "packages/shared/src/lib/post-info.ts"
for site in ("x", "instagram"):
    shift = constant(POST_INFO, site + r": \{[^}]*shift: BigInt\((\d+)\)")
    t1, t2, low1, low2, epoch = Ints("t1 t2 low1 low2 epoch")
    unit = 2**shift
    make = lambda time, low: (time - epoch) * unit + low
    prove(f"{site}: a post made later has a higher id, whatever its low {shift} bits are", make(t1, low1) < make(t2, low2), t1 < t2, 0 <= low1, low1 < unit, 0 <= low2, low2 < unit)
    prove(f"{site}: the id made from a time is below every post from that time on", (t1 - epoch) * unit <= make(t2, low2), t1 <= t2, 0 <= low2)

# Parallel downloads: `workerArgv` gives worker i the files first+i-1, first+i-1+N, …
MOST = constant("packages/shared/src/lib/at-once.ts", r"AT_ONCE_MAX = (\d+)")
past, turn, rest, one, two, p, q = Ints("past turn rest one two p q")
for count in range(1, MOST + 1):
    # `past`: how many files lie between the first and this one. Worker i takes it when past - (i - 1) is a multiple.
    solver = Solver()
    solver.add(past >= 0, Or(
        # Its worker is the rest plus one, and that one does take it.
        And(past == turn * count + rest, 0 <= rest, rest < count, Not(And(rest + 1 >= 1, rest + 1 <= count, past - rest == turn * count, past >= rest))),
        # Two workers that both take it are the same one.
        And(1 <= one, one <= count, 1 <= two, two <= count, past - (one - 1) == p * count, past - (two - 1) == q * count, one != two),
    ))
    if solver.check() != unsat:
        failed += 1
        print(f"FAILED  {count} workers don't share the files")
        break
else:
    print(f"proved  1 to {MOST} workers: every file from the first on goes to exactly one of them")

# Duplicates: only photos that share a band are compared, and none at most `similar` bits apart is missed.
DUPLICATES = "packages/shared/src/lib/duplicates.ts"
source = (ROOT / DUPLICATES).read_text(encoding="utf8")
bands = [(int(a), int(b)) for a, b in re.findall(r"\[(\d+), (\d+)\],", source[source.index("const BANDS") :][:200])]
assert bands[0][0] == 0 and bands[-1][1] == 16 and all(a[1] == b[0] for a, b in zip(bands, bands[1:])), bands
a, b = BitVec("a", 64), BitVec("b", 64)
apart = a ^ b
distance = Sum([If(Extract(bit, bit, apart) == BitVecVal(1, 1), 1, 0) for bit in range(64)])
shares = Or([Extract(63 - 4 * start, 64 - 4 * end, apart) == 0 for start, end in bands])
prove(f"two photo hashes up to {len(bands) - 1} bits apart share one of the {len(bands)} bands", shares, distance <= len(bands) - 1)

# Google Drive: where a byte of the file is in its encrypted copy (`drive/crypto.ts`).
CRYPTO = "apps/desktop/src/server/drive/crypto.ts"
block = constant(CRYPTO, r"BLOCK_BYTES = (\d+ \* \d+)")
REMOTE = "packages/shared/src/lib/drive-remote.ts"
tag = constant(REMOTE, r"SEALED_TAG_BYTES = (\d+)")
header = constant(REMOTE, r"SEALED_HEADER_BYTES = (\d+)")
size, thumb, start, end, index, position = Ints("size thumb start end index position")
stride = block + tag
data = header + thumb
block_start = lambda at: data + at * stride
plain = lambda at: If(size - at * block < 0, 0, If(size - at * block > block, block, size - at * block))
blocks = If(size == 0, 1, (size + block - 1) / block)
total = header + thumb + size + blocks * tag
given = (size >= 0, thumb >= 0)
asked = (*given, 0 <= start, start <= end, end < size)
head_block, last = start / block, end / block
to = block_start(last) + plain(last) + tag - 1
prove("the bytes asked of Drive hold every byte wanted, and lie in the file", And(head_block * block <= start, end < last * block + plain(last), block_start(head_block) >= data, to < total), *asked)
prove("they are whole blocks, and no more than those the range touches", And((block_start(head_block) - data) / stride == head_block, (to - data) / stride == last, to - block_start(head_block) + 1 <= (last - head_block + 1) * stride), *asked)
prove("the last block ends where the encrypted file does", block_start(blocks - 1) + plain(blocks - 1) + tag == total, *given)
prove("two blocks never overlap", Implies(index < position, block_start(index) + plain(index) + tag <= block_start(position)), *given, 0 <= index, position < blocks)

# A byte range of a file (`parseRange` in media.ts), with the end left out or not.
lo, hi = Ints("lo hi")
got_end = If(hi < size - 1, hi, size - 1)
prove("a byte range that is answered lies in the file", And(0 <= lo, lo <= got_end, got_end < size), size > 0, lo >= 0, hi >= 0, Not(Or(lo >= size, got_end < lo)))
suffix = Int("suffix")
from_end = If(size - suffix > 0, size - suffix, 0)
prove("the last n bytes are n bytes, or the whole file", size - from_end == If(suffix < size, suffix, size), size > 0, suffix > 0)

# Requests to a site (`lib/request-budget.ts`): each step keeps the bounds, so every number of steps does.
BUDGET = "apps/desktop/src/lib/request-budget.ts"
low = constant(BUDGET, r"MIN_BUDGET = (\d+)")
high = constant(BUDGET, r"MAX_BUDGET = (\d+)")
begin = constant(BUDGET, r"START_BUDGET = (\d+)")
budget, rounded = Ints("budget rounded")
bounds = lambda value: And(low <= value, value <= high)
twentieth = And(2 * ToReal(rounded) >= 2 * ToReal(budget) / 20 - 1, 2 * ToReal(rounded) <= 2 * ToReal(budget) / 20 + 1)
grown = budget + If(rounded > 2, rounded, 2)
prove("the request budget starts in its bounds", bounds(begin))
prove("it grows within them", bounds(If(grown < high, grown, high)), bounds(budget), twentieth)
prove("it shrinks within them", bounds(If((budget * 7) / 10 > low, (budget * 7) / 10, low)), bounds(budget))
now, window_start, cooldown = Reals("now window_start cooldown")
WINDOW = 15 * 60_000
DAY = 24 * 60 * 60_000
fresh = And(now - window_start >= 0, now - window_start < WINDOW)
rolled_start = If(fresh, window_start, now)
rolled_cooldown = If(fresh, cooldown, If(cooldown < now + DAY, cooldown, now + DAY))
prove("a window always ends within 15 minutes, also after the clock was set back", And(rolled_start + WINDOW > now, rolled_start + WINDOW <= now + WINDOW))
prove("a new window holds a site for a day at most", rolled_cooldown <= now + DAY, Not(fresh))

# Glass (`lib/frame-cap.ts`): a refresh is skipped while `now - last + refresh` is within the limit, so it is drawn on
# the n-th refresh, the first n with (n + 1) refreshes past the limit.
slack = float(re.search(r"SLACK_MS = ([\d.]+)", (ROOT / "apps/desktop/src/lib/frame-cap.ts").read_text(encoding="utf8")).group(1))
limit = 1000 / 60 + slack
refresh, turns = Real("refresh"), Int("turns")
drawn = (refresh > 0, turns >= 1, (ToReal(turns) + 1) * refresh > limit, Or(turns == 1, ToReal(turns) * refresh <= limit))
gap = ToReal(turns) * refresh
prove(f"glass is drawn at {1000 / limit:.1f} frames a second or more, or on every refresh of a slower screen", Or(gap <= limit, turns == 1), *drawn)
prove(f"and at no more than {2000 / limit:.1f}, however fast the screen is", gap >= limit / 2, *drawn)

# The phone's grid (`grid-geometry.ts`): the list guesses heights above a row, and `wrong` is by how much.
head, top, offset, wrong, y = Reals("head top offset wrong y")
list_top = head + top + wrong
to_list = list_top + (offset - head) - top
prove("the list's distance and the grid's turn into each other, however wrong the list's guess is", head + top + (to_list - list_top) == offset)
high_end = Real("high_end")
clamped = If(high_end < If(offset > 0, offset, 0), high_end, If(offset > 0, offset, 0))
prove("a place the grid scrolls to is always in the list", And(0 <= clamped, clamped <= high_end), high_end >= 0)

print()
sys.exit(f"{failed} rules don't hold." if failed else 0)
