"""Learns from matches corrected by hand which finds are rallies, and where rallies end.

    cargo run --release --example judge -- judge.json match1.rallycut match2.rallycut ...
    python tools/train_judge.py judge.json crates/core/models

Prints how well it does on every match when learning only from the others, then
learns from all of them and writes the trees. Needs numpy and scikit-learn.
"""
import json
import sys

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

MAYBE, LIKELY = 0.25, 0.6  # the same as in judge.rs
MUCH_BETTER, MUCH_EARLIER = 4.0, 1.0
SEEDS = 5


def rally_model(x, y, seed):
    # There are few made-up ones to learn from, so they count more.
    return HistGradientBoostingClassifier(max_iter=80, learning_rate=0.06, max_leaf_nodes=6, min_samples_leaf=12, l2_regularization=5, class_weight={False: 4, True: 1}, max_features=0.5, random_state=seed).fit(x, y)


def flight_model(x, y, seed):
    return HistGradientBoostingClassifier(max_iter=120, learning_rate=0.08, max_leaf_nodes=8, min_samples_leaf=40, l2_regularization=5, max_features=0.5, random_state=seed).fit(x, y)


def rallies(matches):
    r = [r for m in matches for r in m["rallies"]]
    return np.array([q["look"]["rally"] for q in r], np.float32), np.array([q["marked"] is not None for q in r])


def flights(matches):
    s = [(s, r["marked"][1]) for m in matches for r in m["rallies"] if r["marked"] for s in r["look"]["steps"]]
    return np.array([f[3] for f, _ in s], np.float32), np.array([f[0] < dead - 0.15 for f, dead in s])


def learn(model, data, seeds):
    return [model(*data, s) for s in range(seeds)]


def value(models, x):
    return np.mean([m.decision_function(np.array(x, np.float32)) for m in models], 0)


def shorter(models, r):
    steps = [s for s in r["look"]["steps"] if s[0] < r["dead"] - 0.1]
    if not steps:
        return None
    total = np.cumsum(np.clip(value(models, [s[3] for s in steps]), -4.6, 4.6))
    k = int(np.argmax(total))
    end = max(s[1] for s in steps[: k + 1]) + 0.6 * min((max(steps[k][2] - 0.1, 0) / 4.9) ** 0.5, 0.9) + 0.2
    return end if total[k] - total[-1] > MUCH_BETTER and r["dead"] - end > MUCH_EARLIER else None


def write(path, models):
    """All models in one: the average of their starting values and trees."""
    lines = [repr(float(np.mean([np.ravel(m._baseline_prediction)[0] for m in models])))]
    for m in models:
        for (tree,) in m._predictors:
            lines.append(";".join(f"{n['value'] / len(models):.5g}" if n["is_leaf"] else f"{n['feature_idx']},{np.float32(n['num_threshold'])!s},{n['left']},{n['right']}" for n in tree.nodes))
    open(path, "w", newline="\n").write("\n".join(lines) + "\n")


def main():
    matches = json.load(open(sys.argv[1]))
    total = np.zeros(12, int)
    print("match: found, made up before/now, real ones in Maybe | to check before/now, made up and not flagged | late ends before/now, early ends before/now, ends moved better/worse")
    for m in matches:
        others = [o for o in matches if o is not m]
        real = learn(rally_model, rallies(others), SEEDS)
        ends = learn(flight_model, flights(others), 2)
        p = 1 / (1 + np.exp(-value(real, rallies([m])[0])))
        true = np.array([r["marked"] is not None for r in m["rallies"]])
        was = np.array([r["flagged"] for r in m["rallies"]])
        kept = p >= MAYBE
        flag = was | (p < LIKELY)
        row = [len(p), (~true).sum(), (~true & kept).sum(), (true & ~kept).sum(), was.sum(), (flag & kept).sum(), (~true & kept & ~flag).sum(), 0, 0, 0, 0, 0]
        moved = [0, 0]
        for r in m["rallies"]:
            if r["marked"]:
                before = r["dead"] - r["marked"][1]
                end = shorter(ends, r)
                now = (end if end is not None else r["dead"]) - r["marked"][1]
                row[7] += before > 1.5
                row[8] += now > 1.5
                row[9] += before < -1.5
                row[10] += now < -1.5
                if end is not None:
                    moved[abs(now) > abs(before)] += 1
        total += np.array(row)
        print(f"{m['name'][:28]:28}", *row[:4], "|", *row[4:7], "|", *row[7:11], moved)
    print(f"{'All':28}", *total[:4], "|", *total[4:7], "|", *total[7:11])

    write(f"{sys.argv[2]}/rally.txt", learn(rally_model, rallies(matches), SEEDS))
    write(f"{sys.argv[2]}/shorter.txt", learn(flight_model, flights(matches), 2))


main()
