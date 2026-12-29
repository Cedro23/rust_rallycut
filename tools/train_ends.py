"""Learns where rallies end from matches that were corrected by hand.

    cargo run --release --example ends -- ends.json match1.rallycut match2.rallycut ...
    python tools/train_ends.py ends.json crates/core/models/ends.txt

Prints how well it does on every match when learning only from the others, then
learns from all of them and writes the trees. Needs numpy and scikit-learn.
"""
import json
import sys

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

MUCH_EARLIER = 3.0  # the same as in ends.rs


def model(rallies):
    x = np.array([s[3] for r in rallies for s in r["steps"]], dtype=np.float32)
    # A flight is play when most of it comes before the real end.
    y = np.array([(s[0] + s[1]) / 2 < r["real"] + 0.15 for r in rallies for s in r["steps"]])
    return HistGradientBoostingClassifier(max_iter=150, learning_rate=0.05, max_leaf_nodes=12, l2_regularization=2, min_samples_leaf=25, random_state=0, early_stopping=False).fit(x, y)


def learned(m, r):
    if not r["steps"]:
        return None
    score = np.cumsum(np.clip(m.decision_function(np.array([s[3] for s in r["steps"]], dtype=np.float32)), -4.6, 4.6))
    k = int(np.argmax(score))
    fall = min(np.sqrt(max(r["steps"][k][2] - 0.1, 0) / 4.9), 0.9)
    return max(s[1] for s in r["steps"][: k + 1]) + 0.6 * fall + 0.2


def report(name, off):
    off = np.array(off)
    print(f"  {name:8} early >1 s {(off < -1).sum():3}, >2 s {(off < -2).sum():3} | late >1 s {(off > 1).sum():3}, >2 s {(off > 2).sum():3}, >4 s {(off > 4).sum():3} | of {len(off)}")


def main():
    matches = json.load(open(sys.argv[1]))
    rules, checked = [], []
    for i, m in enumerate(matches):
        trained = model([r for k, o in enumerate(matches) if k != i for r in o["rallies"]])
        a = [r["rules"] - r["real"] for r in m["rallies"]]
        b = []
        for r in m["rallies"]:
            e = learned(trained, r)
            b.append((e if e is not None and r["rules"] - e > MUCH_EARLIER else r["rules"]) - r["real"])
        print(m["name"])
        report("rules", a)
        report("checked", b)
        rules += a
        checked += b
    print("All, always learning from the other matches")
    report("rules", rules)
    report("checked", checked)

    final = model([r for m in matches for r in m["rallies"]])
    lines = [repr(float(np.ravel(final._baseline_prediction)[0]))]
    for (tree,) in final._predictors:
        lines.append(";".join(f"{n['value']:.5g}" if n["is_leaf"] else f"{n['feature_idx']},{np.float32(n['num_threshold'])!s},{n['left']},{n['right']}" for n in tree.nodes))
    open(sys.argv[2], "w", newline="\n").write("\n".join(lines) + "\n")


main()
